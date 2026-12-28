import { randomUUID, timingSafeEqual } from 'node:crypto';
import { Driver, AccessTokenCredentialsProvider, query } from './vendor.mjs';
import { SESSION_LIFETIME_MS, SESSION_RENEWAL_INTERVAL_MS } from './auth-policy.mjs';

/** @typedef {{id: string, displayName: string, email: string|null, avatarUrl: string|null}} AuthUser */
/** @typedef {ReturnType<import('./yandex.mjs').normalizeYandexProfile>} Profile */
/** @typedef {{stateHash: string, bindingHash: string, verifier: string, expiresAt: number, flow:string}} Attempt */
/** @typedef {{user: AuthUser, expiresAt: number, renewed: boolean}} Session */
/** @typedef {{
 * saveAttempt: (a: Attempt, now: number) => Promise<void>,
 * consumeAttempt: (stateHash: string, bindingHash: string, now: number, provider: string, sessionHash:string|null) => Promise<{verifier:string, flow:string}|null>,
 * login: (profile: Profile, tokenHash: string, now: number, create:boolean) => Promise<AuthUser|null>,
 * link: (profile:Profile, tokenHash:string, now:number) => Promise<'linked'|'conflict'|'expired'>,
 * methods: (userId:string) => Promise<string[]>,
 * directory: () => Promise<{id:string,displayName:string}[]>,
 * session: (tokenHash: string, now: number) => Promise<Session|null>,
 * logout: (tokenHash: string) => Promise<void>, close: () => Promise<void>
 * }} AuthStore */

/** @param {unknown[][]} results @returns {Record<string, any>|undefined} */
const first = (results) => /** @type {Record<string, any>|undefined} */ (results[0]?.[0]);
/** @param {unknown} value */
const nullableString = (value) => typeof value === 'string' ? value : null;
/** @param {Record<string, any>} row @returns {AuthUser} */
function userFromRow(row) {
  if (typeof row.user_id !== 'string' || !row.user_id) throw new Error('Invalid user record');
  return { id: row.user_id, displayName: nullableString(row.display_name) ?? 'Пользователь',
    email: nullableString(row.email), avatarUrl: nullableString(row.avatar_url) };
}

/** @param {string} connectionString @param {string} token @param {AbortSignal} signal @returns {Promise<AuthStore>} */
export async function createAuthStore(connectionString, token, signal) {
  const driver = new Driver(connectionString, { credentialsProvider: new AccessTokenCredentialsProvider({ token }) });
  const sql = query(driver, { poolOptions: { maxSize: 1 } });
  try { await driver.ready(signal); } catch (error) { driver.close(); throw error; }
  /** @template T @param {(tx: import('@ydbjs/query').TX) => Promise<T>} fn */
  const transaction = (fn) => sql.begin({ idempotent: true, signal }, fn);
  return {
    async directory() {
      const [rows] = await sql`SELECT user_id, display_name FROM auth_users ORDER BY display_name LIMIT 500`.signal(signal);
      return rows.map(row => {
        const { id, displayName } = userFromRow(/** @type {Record<string, unknown>} */ (row));
        return { id, displayName };
      });
    },
    async saveAttempt(a, now) {
      await sql`INSERT INTO auth_requests (state_hash, browser_binding_hash, provider, pkce_verifier, created_at, expires_at)
        VALUES (${a.stateHash}, ${a.bindingHash}, ${a.flow}, ${a.verifier},
        CAST(${new Date(now)} AS Timestamp), CAST(${new Date(a.expiresAt)} AS Timestamp))`.signal(signal);
    },
    async consumeAttempt(stateHash, bindingHash, now, provider, sessionHash) {
      return transaction(async tx => {
        const a = first(await tx`SELECT * FROM auth_requests WHERE state_hash = ${stateHash}`);
        if (!a || !(a.expires_at instanceof Date) || a.expires_at.getTime() <= now
          || typeof a.browser_binding_hash !== 'string' || typeof a.pkce_verifier !== 'string') return null;
        const flow = a.provider;
        if (flow !== provider && flow !== provider + ':link' && !(provider === 'pocket-id' && flow === 'pocket-id:create')) return null;
        if (flow === provider + ':link' && !sessionHash) return null;
        const actual = Buffer.from(a.browser_binding_hash);
        const expected = Buffer.from(flow === provider + ':link' ? bindingHash + ':' + sessionHash : bindingHash);
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
        await tx`DELETE FROM auth_requests WHERE state_hash = ${stateHash}`;
        return { verifier: a.pkce_verifier, flow };
      });
    },
    async methods(userId) {
      const [rows] = await sql`SELECT provider FROM auth_identities WHERE user_id = ${userId}`.signal(signal);
      return rows.map(row => /** @type {{provider:string}} */ (row).provider);
    },
    async link(profile, tokenHash, now) {
      return transaction(async tx => {
        // Revalidate the original session in the same serializable transaction as the INSERT.
        const session = first(await tx`SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ${tokenHash}`);
        if (!session || !(session.expires_at instanceof Date) || session.expires_at.getTime() <= now) return 'expired';
        const id = session.user_id;
        if (!id || !first(await tx`SELECT user_id FROM auth_users WHERE user_id = ${id}`)) return 'expired';
        const owner = first(await tx`SELECT user_id FROM auth_identities
          WHERE provider = ${profile.provider} AND provider_subject = ${profile.subject}`);
        if (owner) return owner.user_id === id ? 'linked' : 'conflict';
        const other = first(await tx`SELECT user_id FROM auth_identities
          WHERE provider = ${profile.provider} AND user_id = ${id} LIMIT 1`);
        if (other) return 'conflict';
        await tx`INSERT INTO auth_identities (provider, provider_subject, user_id, created_at)
          VALUES (${profile.provider}, ${profile.subject}, ${id}, CAST(${new Date(now)} AS Timestamp))`;
        return 'linked';
      });
    },
    async login(profile, tokenHash, now, create) {
      const candidateId = randomUUID();
      return transaction(async tx => {
        let account;
        const identity = first(await tx`SELECT user_id FROM auth_identities
          WHERE provider = ${profile.provider} AND provider_subject = ${profile.subject}`);
        const id = identity?.user_id ?? candidateId;
        if (typeof id !== 'string' || !id) throw new Error('Invalid identity record');
        if (!identity) {
          if (!create) return null;
          await tx`INSERT INTO auth_users (user_id, display_name, email, avatar_url, created_at)
            VALUES (${id}, ${profile.displayName}, NULLIF(${profile.email ?? ''}, CAST('' AS Utf8)),
              NULLIF(${profile.avatarUrl ?? ''}, CAST('' AS Utf8)), CAST(${new Date(now)} AS Timestamp))`;
          await tx`INSERT INTO auth_identities (provider, provider_subject, user_id, created_at)
            VALUES (${profile.provider}, ${profile.subject}, ${id}, CAST(${new Date(now)} AS Timestamp))`;
        } else {
          const existing = first(await tx`SELECT * FROM auth_users WHERE user_id = ${id}`);
          if (!existing) throw new Error('Identity owner missing');
          // Keep a stable WebCAD profile when alternating sign-in methods.
          const second = first(await tx`SELECT provider FROM auth_identities
            WHERE user_id = ${id} AND provider != ${profile.provider} LIMIT 1`);
          if (second) account = userFromRow(existing);
          else await tx`UPDATE auth_users SET display_name = ${profile.displayName}, email = NULLIF(${profile.email ?? ''}, CAST('' AS Utf8)),
            avatar_url = NULLIF(${profile.avatarUrl ?? ''}, CAST('' AS Utf8)) WHERE user_id = ${id}`;
        }
        await tx`INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at)
          VALUES (${tokenHash}, ${id}, CAST(${new Date(now)} AS Timestamp), CAST(${new Date(now + SESSION_LIFETIME_MS)} AS Timestamp))`;
        return account ?? { id, displayName: profile.displayName, email: profile.email, avatarUrl: profile.avatarUrl };
      });
    },
    async session(tokenHash, now) {
      return transaction(async tx => {
        const session = first(await tx`SELECT user_id, expires_at FROM auth_sessions WHERE token_hash = ${tokenHash}`);
        if (!session || !(session.expires_at instanceof Date) || session.expires_at.getTime() <= now) return null;
        const user = first(await tx`SELECT * FROM auth_users WHERE user_id = ${session.user_id}`);
        if (!user) return null;
        let expiresAt = session.expires_at.getTime();
        const renewed = now >= expiresAt - SESSION_LIFETIME_MS + SESSION_RENEWAL_INTERVAL_MS;
        if (renewed) {
          expiresAt = now + SESSION_LIFETIME_MS;
          await tx`UPDATE auth_sessions SET expires_at = CAST(${new Date(expiresAt)} AS Timestamp) WHERE token_hash = ${tokenHash}`;
        }
        return { user: userFromRow(user), expiresAt, renewed };
      });
    },
    async logout(tokenHash) { await sql`DELETE FROM auth_sessions WHERE token_hash = ${tokenHash}`.signal(signal); },
    async close() { try { await sql[Symbol.asyncDispose](); } finally { driver.close(); } },
  };
}

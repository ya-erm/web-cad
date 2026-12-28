import { createHmac, randomBytes } from 'node:crypto';
import { createAuthStore } from './auth-store.mjs';
import { createPocketClient, ISSUER } from './pocket-id.mjs';
import { createLoginAttempt, createYandexClient, hashSecret } from './yandex.mjs';
import { SESSION_LIFETIME_MS, OAUTH_ATTEMPT_LIFETIME_MS } from './auth-policy.mjs';

export const APP_ORIGIN = 'https://cad.ya-erm.ru';
export const SESSION_COOKIE = '__Host-webcad_session';
export const ATTEMPT_COOKIE = '__Host-webcad_oauth';
const SSO_COOKIE = '__Host-webcad_sso';
const SIGNED_OUT = '__Host-webcad_signed_out';
export const AUTH_ROUTES = new Map([
  ['/auth/yandex/start', 'GET'], ['/auth/yandex/callback', 'GET'],
  ['/auth/pocket-id/start', 'GET'], ['/auth/pocket-id/callback', 'GET'],
  ['/auth/pocket-id/create', 'POST'], ['/auth/pocket-id/link', 'POST'], ['/auth/yandex/link', 'POST'],
  ['/auth/session', 'GET'], ['/auth/logout', 'POST'],
]);
/** @typedef {{httpMethod?: string, path?: string, headers?: Record<string,string>, multiValueHeaders?: Record<string,string[]>,
 * queryStringParameters?: Record<string,string>, multiValueQueryStringParameters?: Record<string,string[]>}} AuthEvent */

/** @param {AuthEvent} event @param {string} name */
export function header(event, name) {
  const multiple = Object.entries(event.multiValueHeaders ?? {}).find(([key]) => key.toLowerCase() === name);
  if (multiple) return multiple[1].length === 1 ? multiple[1][0] : '';
  return Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1] ?? '';
}
/** @param {AuthEvent} event @param {string} name */
export function cookie(event, name) {
  const values = header(event, 'cookie').split(';').map(v => v.trim()).filter(v => v.startsWith(name + '='));
  if (values.length !== 1) return null;
  const value = values[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
/** @param {AuthEvent} event @param {string} key */
function param(event, key) {
  const values = event.multiValueQueryStringParameters?.[key];
  if (values && values.length !== 1) return '';
  return values?.[0] ?? event.queryStringParameters?.[key] ?? '';
}
/** @param {string} name @param {string} value @param {number} maxAge */
const setCookie = (name, value, maxAge) => `${name}=${value}; Path=/; Max-Age=${Math.max(0, Math.floor(maxAge))}; HttpOnly; Secure; SameSite=Lax`;

/** @param {{store?: typeof createAuthStore, provider?: typeof createYandexClient, pocket?: typeof createPocketClient, now?: () => number}} dependencies */
export function createAuthHandler({ store = createAuthStore, provider = createYandexClient, pocket = createPocketClient, now = Date.now } = {}) {
  /** @param {AuthEvent} event @param {{token?:{access_token?:string}}} context */
  return async (event, context) => {
    const path = event.path ?? '';
    const method = event.httpMethod;
    const origin = header(event, 'origin');
    /** @type {Record<string,string>} */
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer', Vary: 'Origin' };
    if (origin === APP_ORIGIN) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    /** @param {number} statusCode @param {object} body @param {string[]} cookies */
    const respond = (statusCode, body, cookies = []) => ({ statusCode, headers: { ...headers },
      multiValueHeaders: cookies.length ? { 'Set-Cookie': cookies } : {}, body: JSON.stringify(body), isBase64Encoded: false });
    /** @param {string} result @param {string[]} cookies */
    const redirect = (result, cookies) => ({ ...respond(303, {}, cookies), headers: { ...headers, Location: `${APP_ORIGIN}/?auth=${result}` } });
    const expected = AUTH_ROUTES.get(path);
    if (!expected) return respond(404, { error: 'not_found' });
    if (method === 'OPTIONS') {
      if (origin !== APP_ORIGIN || paramHeaderMethod(event) !== expected) return respond(403, { error: 'origin_not_allowed' });
      return { ...respond(204, {}), headers: { ...headers, 'Access-Control-Allow-Methods': expected,
        'Access-Control-Allow-Headers': 'Content-Type, X-WebCAD-User', 'Access-Control-Max-Age': '600' }, body: '' };
    }
    if (method !== expected) return { ...respond(405, { error: 'method_not_allowed' }), headers: { ...headers, Allow: expected } };
    if (origin && origin !== APP_ORIGIN) return respond(403, { error: 'origin_not_allowed' });
    // Every cookie-authenticated mutation must be a same-origin application request.
    if (method === 'POST' && origin !== APP_ORIGIN) return respond(403, { error: 'origin_not_allowed' });

    const sessionToken = cookie(event, SESSION_COOKIE);
    const sessionHash = sessionToken ? hashSecret(sessionToken) : null;
    const enabled = !!(process.env.POCKET_ID_CLIENT_ID && process.env.POCKET_ID_CLIENT_SECRET);
    const features = enabled ? { pocketId: true } : {};
    const isPocket = path.startsWith('/auth/pocket-id/');
    const name = isPocket ? 'pocket-id' : 'yandex';
    const linking = path.endsWith('/link');
    const callback = path.endsWith('/callback');
    if ((isPocket || linking) && !enabled) return respond(503, { error: 'provider_unavailable' });
    if (linking && !sessionHash) return respond(401, { error: 'session_required' });
    if (path === '/auth/session' && !sessionToken) return respond(200, { user: null, ...features });
    const state = param(event, 'state');
    const silent = isPocket && (callback ? state.startsWith('sso.') : path.endsWith('/start') && param(event, 'sso') === '1');
    const attemptName = silent ? SSO_COOKIE : ATTEMPT_COOKIE;
    const clearAttempt = setCookie(attemptName, '', 0);
    const binding = cookie(event, attemptName);
    const signedOut = header(event, 'cookie').split(';').some(item => item.trim() === SIGNED_OUT + '=1');
    // The hidden frame never navigates to the app, creates accounts or replaces a session.
    if (silent) {
      headers['Content-Security-Policy'] = 'default-src \'none\'; frame-ancestors ' + APP_ORIGIN;
      if (signedOut || sessionToken) return respond(200, {}, [clearAttempt]);
    }
    if (callback && (!/^[A-Za-z0-9_-]{43}$/.test(silent ? state.slice(4) : state) || !binding)) {
      return respond(400, { error: 'invalid_oauth_attempt' }, [clearAttempt]);
    }
    const token = context.token?.access_token;
    if (!token) return respond(503, { error: 'service_credentials_unavailable' });
    /** @type {import('./auth-store.mjs').AuthStore|undefined} */
    let db;
    try {
      const connection = process.env.YDB_CONNECTION_STRING;
      if (!connection) throw new Error('Database configuration missing');
      const signal = AbortSignal.timeout(10000);
      db = await store(connection, token, signal);
      const at = now();
      if (path === '/auth/session') {
        const current = await db.session(hashSecret(/** @type {string} */ (sessionToken)), at);
        if (!current) return respond(200, { user: null, ...features }, [setCookie(SESSION_COOKIE, '', 0)]);
        const cookies = current.renewed ? [setCookie(SESSION_COOKIE, /** @type {string} */ (sessionToken), (current.expiresAt - at) / 1000)] : [];
        const purpose = param(event, 'assistant');
        if (purpose) {
          const key = process.env.ASSISTANT_SECRET;
          const id = current.user.id;
          if (!key || key.length < 43 || origin !== APP_ORIGIN || header(event, 'x-webcad-user') !== id ||
              !['access', 'chat', 'admin', 'grant'].includes(purpose)) return respond(403, { error: 'denied' });
          const admin = process.env.ASSISTANT_OWNER === id;
          if ((purpose === 'admin' || purpose === 'grant') && !admin) return respond(403, { error: 'denied' });
          const users = purpose === 'admin' || purpose === 'grant' ? await db.directory() : undefined;
          const target = purpose === 'grant' ? param(event, 'target') : undefined;
          if (purpose === 'grant' && !users?.some(u => u.id === target)) return respond(403, { error: 'unknown_user' });
          const payload = Buffer.from(JSON.stringify({ id, purpose, target, expires: at + 60000,
            nonce: randomBytes(16).toString('base64url') })).toString('base64url');
          const mac = createHmac('sha256', key).update(payload).digest('base64url');
          return respond(200, { ticket: payload + '.' + mac, users: purpose === 'admin' ? users : undefined }, cookies);
        }
        const methods = enabled ? await db.methods(current.user.id) : undefined;
        return respond(200, { user: current.user, ...features, methods }, cookies);
      }
      if (path === '/auth/logout') {
        if (sessionToken) await db.logout(hashSecret(sessionToken));
        return respond(200, { user: null }, [setCookie(SESSION_COOKIE, '', 0), setCookie(SIGNED_OUT, '1', 365 * 86400), setCookie(SSO_COOKIE, '', 0)]);
      }
      const client = isPocket
        ? pocket({ clientId: process.env.POCKET_ID_CLIENT_ID ?? '', clientSecret: process.env.POCKET_ID_CLIENT_SECRET ?? '' })
        : provider({ clientId: process.env.YANDEX_CLIENT_ID ?? '', clientSecret: process.env.YANDEX_CLIENT_SECRET ?? '' });
      if (!callback) {
        if (linking && sessionHash) {
          const current = await db.session(sessionHash, at);
          if (!current || current.user.id !== header(event, 'x-webcad-user')) return respond(401, { error: 'session_changed' });
        }
        const creating = path.endsWith('/create');
        if (creating && sessionHash && await db.session(sessionHash, at)) return respond(409, { error: 'already_signed_in' });
        const attempt = createLoginAttempt();
        const flow = linking ? name + ':link' : creating ? name + ':create' : name;
        const requestState = silent ? 'sso.' + attempt.state : attempt.state;
        await db.saveAttempt({ stateHash: hashSecret(requestState), flow,
          bindingHash: linking ? attempt.bindingHash + ':' + sessionHash : attempt.bindingHash,
          verifier: attempt.verifier, expiresAt: at + OAUTH_ATTEMPT_LIFETIME_MS }, at);
        const target = new URL(client.authorizeUrl(requestState, attempt.challenge, attempt.verifier));
        if (silent) target.searchParams.set('prompt', 'none');
        if (isPocket && (linking || creating)) target.searchParams.set('prompt', 'login');
        const url = target.href;
        const cookies = [setCookie(attemptName, attempt.browserBinding, OAUTH_ATTEMPT_LIFETIME_MS / 1000)];
        if (method === 'POST') return respond(200, { url }, cookies);
        return { ...respond(302, {}, cookies), headers: { ...headers, Location: url } };
      }
      const attempt = await db.consumeAttempt(hashSecret(state), hashSecret(/** @type {string} */ (binding)), at, name, sessionHash);
      if (silent && (!attempt || attempt.flow !== 'pocket-id' || param(event, 'error'))) return respond(200, {}, [clearAttempt]);
      if (!attempt) return redirect('expired', [clearAttempt]);
      if (param(event, 'error')) return redirect('denied', [clearAttempt]);
      if (isPocket && (event.queryStringParameters?.iss !== undefined || event.multiValueQueryStringParameters?.iss)
        && param(event, 'iss') !== ISSUER) return silent ? respond(200, {}, [clearAttempt]) : redirect('failed', [clearAttempt]);
      const code = param(event, 'code');
      if (!code || code.length > 4096) return respond(400, { error: 'invalid_oauth_code' }, [clearAttempt]);
      const profile = await client.profileFromCode(code, attempt.verifier, signal);
      if (profile.provider !== name) return silent ? respond(200, {}, [clearAttempt]) : redirect('failed', [clearAttempt]);
      if (attempt.flow === name + ':link') {
        if (!sessionHash) return redirect('expired', [clearAttempt]);
        return redirect(await db.link(profile, sessionHash, now()), [clearAttempt]);
      }
      const secret = randomBytes(32).toString('base64url');
      const user = await db.login(profile, hashSecret(secret), now(), !isPocket || attempt.flow === 'pocket-id:create');
      if (silent) return respond(200, {}, user ? [clearAttempt, setCookie(SESSION_COOKIE, secret, SESSION_LIFETIME_MS / 1000)] : [clearAttempt]);
      if (!user) return redirect('unlinked', [clearAttempt]);
      // Replace and revoke an existing browser session only after the new login succeeds.
      if (sessionToken) await db.logout(hashSecret(sessionToken));
      const cookies = [clearAttempt, setCookie(SESSION_COOKIE, secret, SESSION_LIFETIME_MS / 1000)];
      if (signedOut) cookies.push(setCookie(SIGNED_OUT, '', 0));
      return redirect('success', cookies);
    } catch {
      // Do not log errors: OAuth/SDK errors can carry callback codes and credentials.
      if (silent) return respond(200, {}, [clearAttempt]);
      if (callback && isPocket) return redirect('failed', [clearAttempt]);
      return respond(503, { error: 'authentication_unavailable' }, callback ? [clearAttempt] : []);
    } finally {
      try { await db?.close(); } catch { /* Cleanup must not replace the response or leak SDK errors. */ }
    }
  };
}
/** @param {AuthEvent} event */
const paramHeaderMethod = event => header(event, 'access-control-request-method');

export const authHandler = createAuthHandler();

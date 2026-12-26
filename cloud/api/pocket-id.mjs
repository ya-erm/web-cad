import { createRemoteJWKSet, jwtVerify } from './vendor.mjs';
import { hashSecret } from './yandex.mjs';

export const ISSUER = 'https://id.ya-erm.ru';
export const REDIRECT = 'https://api.cad.ya-erm.ru/auth/pocket-id/callback';
/** @type {ReturnType<typeof createRemoteJWKSet> | undefined} */
let keys;
function remoteKeys() {
  return keys ??= createRemoteJWKSet(new URL('/.well-known/jwks.json', ISSUER), { timeoutDuration: 3500 });
}

// Each attempt has a fresh high-entropy verifier. Derive an independent public nonce.
/** @param {string} verifier */
export const nonceFor = verifier => hashSecret('webcad-oidc-nonce:' + verifier);

/** @param {{clientId: string, clientSecret: string, request?: typeof fetch, jwks?: import('jose').JWTVerifyGetKey}} options */
export function createPocketClient({ clientId, clientSecret, request = fetch, jwks = remoteKeys() }) {
  if (!clientId.trim() || !clientSecret.trim()) throw new Error('Missing OIDC configuration');
  return {
    /** @param {string} state @param {string} challenge @param {string} verifier */
    authorizeUrl(state, challenge, verifier) {
      const url = new URL('/authorize', ISSUER);
      url.search = new URLSearchParams({
        client_id: clientId, redirect_uri: REDIRECT, response_type: 'code', scope: 'openid profile email',
        state, nonce: nonceFor(verifier), code_challenge: challenge, code_challenge_method: 'S256',
      }).toString();
      return url.href;
    },
    /** @param {string} code @param {string} verifier @param {AbortSignal} signal */
    async profileFromCode(code, verifier, signal) {
      const response = await request(ISSUER + '/api/oidc/token', {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Basic ' + Buffer.from(clientId + ':' + clientSecret).toString('base64'),
          'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT }),
      });
      if (!response.ok) throw new Error('OIDC exchange failed');
      const tokens = await response.json();
      if (!tokens || typeof tokens !== 'object' || !('id_token' in tokens) || typeof tokens.id_token !== 'string') throw new Error('Missing ID token');
      const { payload } = await jwtVerify(tokens.id_token, jwks, {
        issuer: ISSUER, audience: clientId, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'sub', 'nonce'],
        maxTokenAge: '10m', clockTolerance: 5,
      });
      if (payload.nonce !== nonceFor(verifier) || (payload.azp !== undefined && payload.azp !== clientId)
        || (Array.isArray(payload.aud) && payload.aud.length !== 1)
        || typeof payload.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(payload.sub)) throw new Error('Invalid ID token');
      const name = [payload.name, payload.display_name, payload.preferred_username].find(v => typeof v === 'string' && v.trim());
      return { provider: 'pocket-id', subject: payload.sub,
        displayName: typeof name === 'string' ? name.trim().slice(0, 200) : 'Pocket ID',
        email: typeof payload.email === 'string' && payload.email_verified === true ? payload.email.slice(0, 320) : null,
        avatarUrl: null };
    },
  };
}

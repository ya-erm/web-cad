import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthHandler, APP_ORIGIN, SESSION_COOKIE, ATTEMPT_COOKIE } from './auth.mjs';
import { hashSecret } from './yandex.mjs';
import { SESSION_LIFETIME_MS } from './auth-policy.mjs';
import type { AuthStore } from './auth-store.mjs';

const token = 'a'.repeat(43);
const state = 'b'.repeat(43);
const binding = 'c'.repeat(43);
const profile = { provider: 'yandex', subject: '1', displayName: 'User', email: null, avatarUrl: null };
const user = { id: 'user-id', displayName: 'User', email: null, avatarUrl: null };
function setup() {
  const db = {
    directory: vi.fn().mockResolvedValue([{ id: 'other', displayName: 'Other' }]),
    saveAttempt: vi.fn<AuthStore['saveAttempt']>().mockResolvedValue(),
    consumeAttempt: vi.fn<AuthStore['consumeAttempt']>().mockResolvedValue({ verifier: 'verifier', flow: 'yandex' }),
    methods: vi.fn<AuthStore['methods']>().mockResolvedValue(['yandex']),
    link: vi.fn<AuthStore['link']>().mockResolvedValue('linked'),
    login: vi.fn<AuthStore['login']>().mockResolvedValue(user),
    session: vi.fn<AuthStore['session']>().mockResolvedValue(null),
    logout: vi.fn<AuthStore['logout']>().mockResolvedValue(), close: vi.fn<AuthStore['close']>().mockResolvedValue(),
  };
  const store = vi.fn(async () => db);
  const client = { authorizeUrl: vi.fn(() => 'https://oauth.yandex.ru/authorize?response_type=code'), profileFromCode: vi.fn(async () => profile) };
  const provider = vi.fn(() => client);
  const pocket = { authorizeUrl: vi.fn(() => 'https://id.ya-erm.ru/authorize'),
    profileFromCode: vi.fn(async () => ({ ...profile, provider: 'pocket-id' })) };
  return { db, store, client, pocket, handle: createAuthHandler({ store, provider, pocket: () => pocket, now: () => 1000000 }) };
}
const ctx = { token: { access_token: 'IAM-TOKEN-SECRET' } };
const callback = (extra = {}) => ({ httpMethod: 'GET', path: '/auth/yandex/callback',
  headers: { Cookie: `${ATTEMPT_COOKIE}=${binding}` }, queryStringParameters: { state, code: 'oauth-code', ...extra } });

beforeEach(() => {
  vi.stubEnv('POCKET_ID_CLIENT_ID', '');
  vi.stubEnv('POCKET_ID_CLIENT_SECRET', '');
  vi.stubEnv('YDB_CONNECTION_STRING', 'grpcs://db.test/database');
  vi.stubEnv('YANDEX_CLIENT_ID', 'id');
  vi.stubEnv('YANDEX_CLIENT_SECRET', 'client-secret');
});
describe('authentication routes', () => {
  it('binds assistant tickets to the current WebCAD login, origin and owner', async () => {
    vi.stubEnv('ASSISTANT_SECRET', 's'.repeat(48));
    const { handle, db } = setup();
    db.session.mockResolvedValue({ user, expiresAt: 2000000, renewed: false });
    const call = (assistant: string, id = user.id, origin = APP_ORIGIN, target = '') => handle({
      path: '/auth/session', httpMethod: 'GET', queryStringParameters: { assistant, target },
      headers: { Origin: origin, 'X-WebCAD-User': id, Cookie: `${SESSION_COOKIE}=${token}` },
    }, ctx);
    expect((await call('chat', 'other')).statusCode).toBe(403);
    expect((await call('chat', user.id, '')).statusCode).toBe(403);
    expect((await call('admin')).statusCode).toBe(403);
    expect(db.directory).not.toHaveBeenCalled();
    const chat = JSON.parse((await call('chat')).body);
    expect(chat.ticket).toBeTruthy();
    expect(chat.users).toBeUndefined();
    vi.stubEnv('ASSISTANT_OWNER', user.id);
    expect(JSON.parse((await call('admin')).body).users[0].id).toBe('other');
    expect((await call('grant', user.id, APP_ORIGIN, 'unknown')).statusCode).toBe(403);
    expect((await call('grant', user.id, APP_ORIGIN, 'other')).statusCode).toBe(200);
    vi.unstubAllEnvs();
  });
  it('does not contact the database for an anonymous session', async () => {
    const { handle, store } = setup();
    const r = await handle({ path: '/auth/session', httpMethod: 'GET', headers: { Origin: APP_ORIGIN } }, {});
    expect(JSON.parse(r.body)).toEqual({ user: null });
    expect(r.headers['Access-Control-Allow-Origin']).toBe(APP_ORIGIN);
    expect(r.headers['Access-Control-Allow-Credentials']).toBe('true');
    expect(store).not.toHaveBeenCalled();
  });
  it.each(['https://evil.test', 'https://other.ya-erm.ru', 'null', ''])('rejects logout Origin %s before accessing data', async origin => {
    const { handle, store } = setup();
    const r = await handle({ path: '/auth/logout', httpMethod: 'POST', headers: { Origin: origin, Cookie: `${SESSION_COOKIE}=${token}` } }, ctx);
    expect(r.statusCode).toBe(403);
    expect(store).not.toHaveBeenCalled();
  });
  it('allows preflight only from the app for the configured method', async () => {
    const { handle, store } = setup();
    const r = await handle({ path: '/auth/logout', httpMethod: 'OPTIONS', headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'POST' } }, {});
    expect(r.statusCode).toBe(204);
    expect(r.headers['Access-Control-Allow-Methods']).toBe('POST');
    const denied = await handle({ path: '/auth/logout', httpMethod: 'OPTIONS', headers: { Origin: APP_ORIGIN, 'Access-Control-Request-Method': 'DELETE' } }, {});
    expect(denied.statusCode).toBe(403);
    expect(store).not.toHaveBeenCalled();
  });
  it('creates a short-lived attempt, stores hashes and sets a host-only secure cookie', async () => {
    const { handle, db } = setup();
    const r = await handle({ path: '/auth/yandex/start', httpMethod: 'GET' }, ctx);
    expect(r.statusCode).toBe(302);
    const saved = db.saveAttempt.mock.calls[0][0];
    expect(saved.expiresAt).toBe(1600000);
    const cookie = r.multiValueHeaders['Set-Cookie']![0];
    expect(cookie).toMatch(/Max-Age=600; HttpOnly; Secure; SameSite=Lax/);
    expect(cookie).not.toContain('Domain=');
    const secret = cookie.split(';')[0].split('=')[1];
    expect(saved.bindingHash).toBe(hashSecret(secret));
    expect(JSON.stringify(saved)).not.toContain(secret);
    expect(db.close).toHaveBeenCalledOnce();
  });
  it('requires state and browser binding before opening a database connection', async () => {
    const { handle, store } = setup();
    for (const e of [ { ...callback(), headers: {} }, callback({ state: 'bad' }),
      { ...callback(), headers: { Cookie: `${ATTEMPT_COOKIE}=${binding}; ${ATTEMPT_COOKIE}=${binding}` } },
      { ...callback(), multiValueQueryStringParameters: { state: [state, state] } } ]) {
      expect((await handle(e, ctx)).statusCode).toBe(400);
    }
    expect(store).not.toHaveBeenCalled();
  });
  it('refuses expired, mismatched or already consumed attempts before token exchange', async () => {
    const { handle, db, client } = setup();
    db.consumeAttempt.mockResolvedValue(null);
    const r = await handle(callback(), ctx);
    expect(r.headers.Location).toBe(APP_ORIGIN + '/?auth=expired');
    expect(client.profileFromCode).not.toHaveBeenCalled();
    expect(db.login).not.toHaveBeenCalled();
  });
  it('consumes a denied attempt without exchanging a code', async () => {
    const { handle, db, client } = setup();
    const r = await handle(callback({ error: 'access_denied' }), ctx);
    expect(r.statusCode).toBe(303);
    expect(r.headers.Location).toBe(`${APP_ORIGIN}/?auth=denied`);
    expect(db.consumeAttempt).toHaveBeenCalledWith(hashSecret(state), hashSecret(binding), 1000000, 'yandex', null);
    expect(client.profileFromCode).not.toHaveBeenCalled();
  });
  it('creates an independent random session without placing secrets in the redirect URL', async () => {
    const { handle, db } = setup();
    const r = await handle(callback({ returnTo: 'https://evil.test' }), ctx);
    expect(r.statusCode).toBe(303);
    expect(r.headers.Location).toBe(`${APP_ORIGIN}/?auth=success`);
    const cookies = r.multiValueHeaders['Set-Cookie']!;
    expect(cookies).toHaveLength(2);
    const session = cookies.find(s => s.startsWith(SESSION_COOKIE + '='))!;
    const secret = session.split(';')[0].split('=')[1];
    expect(session).toContain(`Max-Age=${SESSION_LIFETIME_MS / 1000}`);
    expect(db.login).toHaveBeenCalledWith(profile, hashSecret(secret), 1000000, true);
    expect(JSON.stringify(db.login.mock.calls)).not.toContain(secret);
    expect(r.headers.Location).not.toMatch(/oauth-code|IAM-TOKEN|evil/);
  });
  it('renews a session cookie only when storage reports renewal', async () => {
    const { handle, db } = setup();
    const e = { path: '/auth/session', httpMethod: 'GET', headers: { Origin: APP_ORIGIN, Cookie: `${SESSION_COOKIE}=${token}` } };
    db.session.mockResolvedValue({ user, expiresAt: 1000000 + SESSION_LIFETIME_MS, renewed: false });
    expect((await handle(e, ctx)).multiValueHeaders).toEqual({});
    db.session.mockResolvedValue({ user, expiresAt: 1000000 + SESSION_LIFETIME_MS, renewed: true });
    const renewed = await handle(e, ctx);
    expect(renewed.multiValueHeaders['Set-Cookie']![0]).toContain(`Max-Age=${SESSION_LIFETIME_MS / 1000}`);
    db.session.mockResolvedValue(null);
    expect((await handle(e, ctx)).multiValueHeaders['Set-Cookie']![0]).toContain('Max-Age=0');
  });
  it('revokes the hashed session and clears its cookie on logout', async () => {
    const { handle, db } = setup();
    const r = await handle({ path: '/auth/logout', httpMethod: 'POST', headers: { Origin: APP_ORIGIN, Cookie: `${SESSION_COOKIE}=${token}` } }, ctx);
    expect(db.logout).toHaveBeenCalledWith(hashSecret(token));
    expect(r.multiValueHeaders['Set-Cookie']![0]).toContain('Max-Age=0');
  });
  it('sanitizes failures and always closes the store', async () => {
    const { handle, db, client } = setup();
    client.profileFromCode.mockRejectedValue(new Error('client-secret oauth-code IAM-TOKEN-SECRET'));
    const r = await handle(callback(), ctx);
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toMatch(/client-secret|oauth-code|IAM-TOKEN/);
    expect(db.close).toHaveBeenCalledOnce();
    expect(db.login).not.toHaveBeenCalled();
  });
});

describe('additional sign-in methods', () => {
  beforeEach(() => {
    vi.stubEnv('POCKET_ID_CLIENT_ID', 'client');
    vi.stubEnv('POCKET_ID_CLIENT_SECRET', 'secret');
  });
  const headers = { Origin: APP_ORIGIN, 'X-WebCAD-User': user.id, Cookie: SESSION_COOKIE + '=' + token };
  const link = { path: '/auth/pocket-id/link', httpMethod: 'POST', headers };
  const cb = { ...callback(), path: '/auth/pocket-id/callback',
    headers: { Cookie: callback().headers.Cookie + '; ' + headers.Cookie } };
  it('requires an explicit request by the active account and binds the original session', async () => {
    const { handle, db } = setup();
    db.session.mockResolvedValue({ user, expiresAt: 2000000, renewed: false });
    expect((await handle({ ...link, httpMethod: 'GET' }, ctx)).statusCode).toBe(405);
    expect((await handle({ ...link, headers: { ...headers, Origin: 'https://other.ya-erm.ru' } }, ctx)).statusCode).toBe(403);
    expect((await handle({ ...link, headers: { ...headers, Cookie: '' } }, ctx)).statusCode).toBe(401);
    expect((await handle({ ...link, headers: { ...headers, 'X-WebCAD-User': 'other' } }, ctx)).statusCode).toBe(401);
    expect(db.saveAttempt).not.toHaveBeenCalled();
    const result = await handle(link, ctx);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).url).toBe('https://id.ya-erm.ru/authorize?prompt=login');
    const binding = result.multiValueHeaders['Set-Cookie']![0].split(';')[0].split('=')[1];
    expect(db.saveAttempt.mock.calls[0][0]).toMatchObject({ flow: 'pocket-id:link', bindingHash: hashSecret(binding) + ':' + hashSecret(token) });
    expect(JSON.parse((await handle({ path: '/auth/session', httpMethod: 'GET', headers }, ctx)).body).methods).toEqual(['yandex']);
  });
  it.each(['linked', 'conflict', 'expired'] as const)('keeps the current account for %s', async outcome => {
    const { handle, db } = setup();
    db.consumeAttempt.mockResolvedValue({ verifier: 'test', flow: 'pocket-id:link' });
    db.link.mockResolvedValue(outcome);
    const r = await handle(cb, ctx);
    expect(db.consumeAttempt).toHaveBeenCalledWith(hashSecret(state), hashSecret(binding), 1000000, 'pocket-id', hashSecret(token));
    expect(db.link).toHaveBeenCalledWith(expect.objectContaining({ provider: 'pocket-id' }), hashSecret(token), 1000000);
    expect(r.headers.Location).toBe(APP_ORIGIN + '/?auth=' + outcome);
    expect(r.multiValueHeaders['Set-Cookie']!.join()).not.toContain(SESSION_COOKIE);
    expect(db.login).not.toHaveBeenCalled();
    expect(db.logout).not.toHaveBeenCalled();
  });
  it('supports linking Yandex to an existing Pocket ID account', async () => {
    const { handle, db } = setup();
    db.consumeAttempt.mockResolvedValue({ verifier: 'test', flow: 'yandex:link' });
    await handle({ ...cb, path: '/auth/yandex/callback' }, ctx);
    expect(db.link).toHaveBeenCalledWith(profile, hashSecret(token), 1000000);
    expect(db.login).not.toHaveBeenCalled();
  });
  it('requires a separate creation decision for an unknown Pocket ID', async () => {
    const { handle, db } = setup();
    db.login.mockResolvedValueOnce(null);
    db.consumeAttempt.mockResolvedValue({ verifier: 'test', flow: 'pocket-id' });
    const anonymous = { ...cb, headers: callback().headers };
    expect((await handle(anonymous, ctx)).headers.Location).toBe(APP_ORIGIN + '/?auth=unlinked');
    expect(db.login.mock.calls[0][3]).toBe(false);
    db.consumeAttempt.mockResolvedValue({ verifier: 'test', flow: 'pocket-id:create' });
    expect((await handle(anonymous, ctx)).headers.Location).toBe(APP_ORIGIN + '/?auth=success');
    expect(db.login.mock.calls[1][3]).toBe(true);
  });
  it('uses a separate silent flow, without signup, replacing a session or opening the application', async () => {
    const { db, handle } = setup();
    const start = { path: '/auth/pocket-id/start', httpMethod: 'GET', queryStringParameters:{ sso:'1' } };
    const r = await handle(start, ctx);
    expect(new URL(r.headers.Location).searchParams.get('prompt')).toBe('none');
    expect(r.multiValueHeaders['Set-Cookie']![0]).toMatch(/^__Host-webcad_sso=/);
    const call = { ...cb, headers:{ Cookie:'__Host-webcad_sso=' + binding }, queryStringParameters:{state:'sso.' + state, code:'test'} };
    db.consumeAttempt.mockResolvedValue({ verifier:'test', flow:'pocket-id' });
    db.login.mockResolvedValueOnce(null);
    const unknown = await handle(call, ctx);
    expect(unknown.headers.Location).toBeUndefined();
    expect(unknown.multiValueHeaders['Set-Cookie']).toHaveLength(1);
    expect(db.login.mock.calls[0][3]).toBe(false);
    const success = await handle(call, ctx);
    expect(success.multiValueHeaders['Set-Cookie']![1]).toContain(SESSION_COOKIE);
    expect(success.headers.Location).toBeUndefined();
    const logout = await handle({ path:'/auth/logout', httpMethod:'POST', headers }, ctx);
    const off = logout.multiValueHeaders['Set-Cookie']![1].split(';')[0];
    for (const Cookie of [off, headers.Cookie]) {
      expect((await handle({ ...start, headers:{Cookie} }, ctx)).headers.Location).toBeUndefined();
      expect((await handle({ ...call, headers:{Cookie:Cookie+'; '+call.headers.Cookie} }, ctx)).headers.Location).toBeUndefined();
    }
    expect(db.login).toHaveBeenCalledTimes(2);
    expect(db.saveAttempt).toHaveBeenCalledOnce();
  });
});

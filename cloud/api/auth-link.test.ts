import { describe, it, expect, vi } from 'vitest';
import { createAuthStore } from './auth-store.mjs';

// Exercise the actual transaction decisions without a cloud database.
const query = vi.hoisted(() => vi.fn());
vi.mock('./vendor.mjs', () => ({
  Driver: class { ready() {} close() {} },
  AccessTokenCredentialsProvider: class {},
  query: () => ({ begin: (_options: unknown, run: (tx: typeof query) => unknown) => run(query) }),
}));
const db = await createAuthStore('test', 'test', AbortSignal.timeout(5000));
const profile = { provider:'pocket-id', subject:'sub-1', displayName:'Other', email:null, avatarUrl:null };
const session = { user_id:'owner', expires_at:new Date(2000) };
const user = { user_id:'owner', display_name:'Original' };
function rows(...results: unknown[]) {
  query.mockReset();
  for (const result of results) query.mockResolvedValueOnce([result ? [result] : []]);
}
describe('WebCAD identity ownership', () => {
  it('refuses switched, expired or missing sessions and provider mix-ups', async () => {
    const attempt = { provider:'pocket-id:link', browser_binding_hash:'binding:session', pkce_verifier:'pkce', expires_at:new Date(2000) };
    for (const [provider, hash] of [['pocket-id','switched'],['yandex','session'],['pocket-id',null]] as const) {
      rows(attempt);
      expect(await db.consumeAttempt('state','binding',1000,provider,hash)).toBeNull();
      expect(query).toHaveBeenCalledOnce();
    }
    rows(attempt);
    expect(await db.consumeAttempt('state','binding',1000,'pocket-id','session')).toEqual({ verifier:'pkce',flow:'pocket-id:link' });
    expect(query.mock.calls[1][0].join('')).toContain('DELETE FROM auth_requests');
    rows(session);
    expect(await db.link(profile,'session',2000)).toBe('expired');
    expect(query).toHaveBeenCalledOnce();
  });
  it('never overwrites a different owner or another subject for the same provider', async () => {
    rows(session,user,{user_id:'someone-else'});
    expect(await db.link(profile,'session',1000)).toBe('conflict');
    expect(query).toHaveBeenCalledTimes(3);
    rows(session,user,null,user);
    expect(await db.link(profile,'session',1000)).toBe('conflict');
    expect(query).toHaveBeenCalledTimes(4);
  });
  it('links by inserting only an identity and signs in to the original profile', async () => {
    rows(session,user,null,null);
    expect(await db.link(profile,'session',1000)).toBe('linked');
    expect(query.mock.calls[4][0].join('')).toContain('INSERT INTO auth_identities');
    expect(query.mock.calls[4].slice(1,4)).toEqual(['pocket-id','sub-1','owner']);
    rows(user,user,{provider:'yandex'});
    expect(await db.login(profile,'new-session',1000,false)).toMatchObject({id:'owner',displayName:'Original'});
    expect(query.mock.calls[3][0].join('')).toContain('INSERT INTO auth_sessions');
    expect(query.mock.calls[3][2]).toBe('owner');
    rows(null);
    expect(await db.login(profile,'session',1000,false)).toBeNull();
    expect(query).toHaveBeenCalledOnce();
  });
});

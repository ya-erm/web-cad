import { describe, it, expect, vi } from 'vitest';
import { SignJWT, generateKeyPair } from 'jose';
import { createPocketClient, ISSUER, REDIRECT, nonceFor } from './pocket-id.mjs';

const key = await generateKeyPair('RS256');
const claims = { iss: ISSUER, sub: 'person', aud: 'webcad', name: 'Test', email: 'test@example.org',
  email_verified: true, nonce: nonceFor('verifier'), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 300 };
async function setup(changes = {}, privateKey = key.privateKey) {
  const id_token = await new SignJWT({ ...claims, ...changes }).setProtectedHeader({ alg: 'RS256' }).sign(privateKey);
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ id_token, access_token: 'not-forwarded' }));
  const client = createPocketClient({ clientId: 'webcad', clientSecret: 'fixture', request, jwks: async () => key.publicKey });
  return { client, request, login: () => client.profileFromCode('code', 'verifier', AbortSignal.timeout(5000)) };
}
describe('Pocket ID', () => {
  it('uses fixed destinations, S256 and a verified ID token', async () => {
    const { client, request, login } = await setup();
    const url = new URL(client.authorizeUrl('state', 'challenge', 'verifier'));
    expect(url.origin).toBe(ISSUER);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ state:'state', nonce:claims.nonce,
      code_challenge_method:'S256', code_challenge:'challenge', redirect_uri:REDIRECT });
    expect(await login()).toEqual({ provider:'pocket-id', subject:'person', displayName:'Test', email:claims.email, avatarUrl:null });
    expect(request.mock.calls[0][0]).toBe(ISSUER + '/api/oidc/token');
    expect(request.mock.calls[0][1]?.redirect).toBe('error');
    expect((request.mock.calls[0][1]?.body as URLSearchParams).get('code_verifier')).toBe('verifier');
  });
  it.each([{ iss:'https://invalid.example' }, { sub:'' }, { nonce:'other' }, { aud:'another' }, { azp:'other' },
    { aud:['webcad','another'] }, { exp:0 }, { iat:0 }])('rejects wrong claims %j', async changes => {
    await expect((await setup(changes)).login()).rejects.toThrow();
  });
  it('rejects a signature from another issuer key', async () => {
    await expect((await setup({}, (await generateKeyPair('RS256')).privateKey)).login()).rejects.toThrow();
  });
});

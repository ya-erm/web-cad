import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { it, expect, vi } from 'vitest';
import { assistantServer } from './server.mjs';

it('requires fresh scoped tickets, limits grants to the owner and enforces role and quota on the server', async () => {
  const owner = randomUUID(), user = randomUUID(), key = randomUUID() + randomUUID();
  const dir = mkdtempSync(join(tmpdir(), 'assistant-test-'));
  const generate = vi.fn(async () => ({ answer: 'OK', ops: [], tokens: 17 }));
  const server = assistantServer({ ASSISTANT_OWNER: owner, ASSISTANT_SECRET: key }, join(dir,'state.json'), generate);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  function ticket(purpose: string, id = owner, expires = Date.now() + 60000) {
    const payload = Buffer.from(JSON.stringify({ purpose, id, target: user, expires, nonce: randomUUID() })).toString('base64url');
    return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url');
  }
  const post = (action: string, token: string, body: object = {}, origin = 'https://cad.ya-erm.ru') =>
    fetch(base + action, { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
  try {
    const token = ticket('access');
    expect((await post('access', token, {}, 'https://other.test')).status).toBe(403);
    expect((await post('access', token + 'a')).status).toBe(401);
    expect((await post('access', ticket('access', owner, Date.now() - 1))).status).toBe(401);
    expect((await post('admin', token)).status).toBe(401);
    expect(await (await post('access', token)).json()).toEqual({ role: 'edit', admin: true });
    expect((await post('access', token)).status).toBe(401);
    expect((await post('admin', ticket('admin',user))).status).toBe(403);
    const conversation = { document: 'doc', workspace: 'main', thread: 'thread' };
    const read = { ...conversation, action: 'read' };
    const input = { mode: 'ask', message: 'size?', context: {}, conversation };
    expect((await post('history', ticket('chat',user), read)).status).toBe(403);
    expect((await post('history', ticket('access'), read)).status).toBe(401);
    expect((await post('chat', ticket('chat',user), input)).status).toBe(403);
    const settings = { role: 'ask', limit: 1 };
    expect((await post('grant', ticket('grant',user), settings)).status).toBe(403);
    expect((await post('grant', ticket('grant'), settings)).status).toBe(200);
    expect((await post('chat', ticket('chat',user), { ...input, mode: 'edit' })).status).toBe(403);
    expect(await (await post('chat', ticket('chat',user), input)).text()).toContain('"answer":"OK"');
    expect((await post('chat', ticket('chat',user), input)).status).toBe(429);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await (await post('history', ticket('chat', user), read)).json()).messages)
      .toMatchObject([{ who: 'user', text: 'size?' }, { who: 'assistant', text: 'OK' }]);
    expect((await (await post('history', ticket('chat'), read)).json()).messages).toEqual([]);
    const admin = await (await post('admin', ticket('admin'))).json();
    expect(admin.usage[user]).toEqual({ requests: 1, tokens: 17 });
    expect((await post('grant', ticket('grant'), { ...settings, role: 'off' })).status).toBe(200);
    expect((await post('history', ticket('chat',user), read)).status).toBe(403);
    expect((await post('chat', ticket('chat',user), input)).status).toBe(403);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

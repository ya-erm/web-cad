import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { codex } from './codex.mjs';
import { openHistory } from './history.mjs';
import { gunzipSync } from 'node:zlib';

const origin = 'https://cad.ya-erm.ru';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function assistantServer({ ASSISTANT_OWNER: owner, ASSISTANT_SECRET: key }, file, generate = codex) {
  if (!uuid.test(owner) || !key || key.length < 43) throw Error('Missing assistant configuration');
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { grants: {}, usage: {} };
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 });
    renameSync(file + '.new', file);
  };
  const used = new Map();
  function consume(auth, purpose) {
    const match = /^Bearer ([\w-]{1,600})\.([\w-]{43})$/.exec(auth);
    if (!match) return;
    const mac = createHmac('sha256', key).update(match[1]).digest('base64url');
    if (!timingSafeEqual(Buffer.from(mac), Buffer.from(match[2]))) return;
    const ticket = JSON.parse(Buffer.from(match[1], 'base64url'));
    const now = Date.now();
    for (const [nonce, expiry] of used) if (expiry <= now) used.delete(nonce);
    if (!uuid.test(ticket.id) || ticket.purpose !== purpose || !(ticket.expires > now && ticket.expires <= now + 65000)
        || !ticket.nonce || used.has(ticket.nonce)) return;
    used.set(ticket.nonce, ticket.expires);
    return ticket;
  }
  const history = openHistory(file + '.sqlite');
  let running;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    const finish = (code, data = {}) => { res.statusCode = code; res.end(JSON.stringify(data)); };
    if (req.headers.origin !== origin) return finish(403);
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST' || !/^\/(access|chat|history|admin|grant)$/.test(req.url)) return finish(404);
    const purpose = req.url.slice(1);
    try {
      // Both parts of the conversation use a fresh, one-time chat capability.
      const ticket = consume(req.headers.authorization, purpose === 'history' ? 'chat' : purpose);
      if (!ticket) return finish(401);
      const { id, target } = ticket;
      const admin = id === owner;
      if ((purpose === 'admin' || purpose === 'grant') && !admin) return finish(403);
      const role = admin ? 'edit' : state.grants[id]?.role ?? 'off';
      if (purpose === 'access') return finish(200, { role, admin });
      const day = new Date().toISOString().slice(0, 10);
      if (purpose === 'admin') return finish(200, { grants: state.grants, usage: state.day === day ? state.usage : {} });
      if (role === 'off') return finish(403);
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > 160000) return finish(413);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const json = purpose === 'chat' && req.headers['content-type'] === 'application/gzip'
        ? gunzipSync(bytes, { maxOutputLength: 480000 }) : bytes;
      const input = JSON.parse(json.toString());
      if (purpose === 'history') return finish(200, history.open(id, input).history(input));
      if (purpose === 'grant') {
        if (!uuid.test(target) || target === owner || !['off','ask','edit'].includes(input.role)
            || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) return finish(400);
        const prev = state.grants[target];
        state.grants[target] = { role: input.role, limit: input.limit };
        try { save(); } catch { state.grants[target] = prev; return finish(503); }
        if (running?.id === target) running.controller.abort();
        return finish(200, { ok: true });
      }
      if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 6000 ||
          !['ask', 'edit'].includes(input.mode) || !input.context) return finish(400);
      if (input.mode === 'edit' && role !== 'edit') return finish(403);
      if (running) return finish(409);
      if (state.day !== day) { state.day = day; state.usage = {}; }
      const usage = state.usage[id] ??= { requests: 0, tokens: 0 };
      if (!admin && usage.requests >= state.grants[id].limit) return finish(429);
      // Older, cached clients supply their own recent messages until the next reload.
      const { conversation, label, messageId, ...prompt } = input;
      const dialog = conversation && history.open(id, conversation);
      if (dialog) {
        prompt.history = dialog.context();
        dialog.append('user', input.message, label, messageId);
      }
      usage.requests++;
      save();
      const controller = new AbortController();
      running = { id, controller };
      res.on('close', () => controller.abort());
      res.setHeader('Content-Type', 'application/x-ndjson');
      const emit = data => res.write(JSON.stringify(data) + '\n');
      const status = status => emit({ status });
      status('starting');
      const timer = setInterval(() => status('working'), 12000);
      try {
        const result = await generate(prompt, AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]), status);
        if (controller.signal.aborted) throw Error('cancelled');
        if (dialog && result.ops[0]?.op !== 'inspect' && !dialog.append('assistant', result.answer)) throw Error('Deleted thread');
        usage.tokens += result.tokens;
        save();
        emit(result);
      } catch {
        emit({ error: 'codex_failed' });
      } finally {
        clearInterval(timer);
        running = undefined;
        res.end();
      }
    } catch { finish(400); }
  });
  server.once('close', history.close);
  server.requestTimeout = 15000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assistantServer(JSON.parse(readFileSync('/run/assistant.json', 'utf8')), '/data/state.json').listen(4180);
}

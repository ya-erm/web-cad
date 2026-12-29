import { createServer } from 'node:http';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { jobs } from './jobs.mjs';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { codex } from './codex.mjs';
import { openHistory } from './history.mjs';
import { gunzipSync } from 'node:zlib';

const origin = 'https://cad.ya-erm.ru';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

export function assistantServer({ ASSISTANT_OWNER: owner, ASSISTANT_SECRET: key }, file, generate = codex, options = {}) {
  if (!uuid.test(owner) || !key || key.length < 43) throw Error('Missing assistant configuration');
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { grants: {}, usage: {} };
  let durable=Promise.resolve();
  const save = () => {
    writeFileSync(file + '.new', JSON.stringify(state), { mode: 0o600 });
    renameSync(file + '.new', file);
    if (options.cloud) {
      durable=durable.then(()=>options.cloud.save(state));
      // Never serve an uncommitted cache after an ambiguous write. On restart
      // load the actual committed revision, including any accepted jobs.
      void durable.catch(()=>{ console.error('Cloud commit failed'); process.exit(1); });
    }
    return durable;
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
  const sessions = new Map();
  const roleOf = id => id===owner ? 'edit' : state.grants[id]?.role ?? 'off';
  function charge(id) {
    const day = new Date().toISOString().slice(0,10);
    if (state.day !== day) {
      if (state.day) for (const [user,u] of Object.entries(state.usage))
        history.db.prepare('INSERT OR REPLACE INTO daily_usage VALUES(?,?,?,?)').run(state.day,user,u.requests,u.tokens);
      state.day=day; state.usage={};
    }
    const usage=state.usage[id] ??= {requests:0,tokens:0};
    if (id!==owner && usage.requests >= (state.grants[id]?.limit ?? 0)) return;
    usage.requests++;
    return usage;
  }
  const tasks=jobs({history,save,charge,generate,role:roleOf,render:options.render,legacyBusy:()=>!!running});
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    const finish = (code, data = {}) => { res.statusCode = code; res.end(JSON.stringify(data)); };
    if (req.headers.origin !== origin) return finish(403);
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (req.method !== 'POST' || !/^\/(access|chat|history|admin|grant|jobs|session|logout)$/.test(req.url)) return finish(404);
    const purpose = req.url.slice(1);
    try {
      await durable;
      for (const [token,s] of sessions) if (s.expires <= Date.now()) sessions.delete(token);
      const auth=req.headers.authorization;
      const session = /^Session [\w-]{43}$/.test(auth) && sessions.get(auth.slice(8));
      const ticket = session && ['history','access','jobs','logout'].includes(purpose) ? session :
        consume(auth, ['history','session'].includes(purpose) ? 'chat' : purpose);
      if (!ticket) return finish(401);
      const { id, target } = ticket;
      const admin = id === owner;
      if ((purpose === 'admin' || purpose === 'grant') && !admin) return finish(403);
      const role = roleOf(id);
      if (purpose==='session') {
        const token=randomBytes(32).toString('base64url'), expires=Date.now()+15*60*1000;
        sessions.set(token,{id,expires});
        return finish(200,{token,expires,id});
      }
      if (purpose==='logout') { sessions.delete(auth.slice(8));return finish(200); }
      if (purpose === 'access') return finish(200, { role, admin });
      const day = new Date().toISOString().slice(0, 10);
      if (role === 'off') return finish(403);
      let size = 0;
      const chunks = [];
      for await (const chunk of req) {
        if ((size += chunk.length) > (purpose==='jobs' ? 8*1024*1024 : 160000)) return finish(413);
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks);
      const json = ['chat','jobs'].includes(purpose) && req.headers['content-type'] === 'application/gzip'
        ? gunzipSync(bytes, { maxOutputLength: purpose==='jobs' ? 32*1024*1024 : 480000 }) : bytes;
      const input = purpose==='admin' && !json.length ? {} : JSON.parse(json.toString());
      await durable;
      if (session && !sessions.has(auth.slice(8))) return finish(401);
      if (role!==roleOf(id)) return finish(403);
      if (purpose === 'admin') {
        if (input.action==='review') {
          if (!uuid.test(input.owner)) return finish(400);
          return finish(200,tasks.review(input));
        }
        if (input.action!=null) return finish(400);
        const metrics=tasks.metrics();
        if (state.day && state.day!==day) for (const [owner,u] of Object.entries(state.usage))
          metrics.days.unshift({owner,day:state.day,...u});
        return finish(200,{day,grants:state.grants,usage:state.day===day ? state.usage : {},metrics});
      }
      if (purpose==='jobs') return finish(200,await tasks.handle(id,input));
      if (purpose === 'history') {
        const result=tasks.history(id,input);
        if (!['read','list'].includes(input.action)) await save();
        return finish(200,result);
      }
      if (purpose === 'grant') {
        if (!uuid.test(target) || target === owner || !['off','ask','edit'].includes(input.role)
            || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 500) return finish(400);
        const prev = state.grants[target];
        state.grants[target] = { role: input.role, limit: input.limit };
        for (const [token,s] of sessions) if (s.id===target) sessions.delete(token);
        if (prev?.role!==input.role) tasks.revoke(target);
        try { await save(); } catch { state.grants[target] = prev; return finish(503); }
        if (running?.id === target) running.controller.abort();
        return finish(200, { ok: true });
      }
      if (typeof input.message !== 'string' || !input.message.trim() || input.message.length > 6000 ||
          !['ask', 'edit'].includes(input.mode) || !input.context) return finish(400);
      if (input.mode === 'edit' && role !== 'edit') return finish(403);
      if (running || tasks.busy()) return finish(409);
      const usage=charge(id);
      if (!usage) return finish(429);
      // Older, cached clients supply their own recent messages until the next reload.
      const { conversation, label, messageId, ...prompt } = input;
      const dialog = conversation && history.open(id, conversation);
      if (dialog) {
        prompt.history = dialog.context();
        dialog.append('user', input.message, label, messageId);
      }
      const controller = new AbortController();
      running = { id, controller };
      await save();
      res.on('close', () => controller.abort());
      res.setHeader('Content-Type', 'application/x-ndjson');
      const emit = data => res.write(JSON.stringify(data) + '\n');
      const status = status => emit({ status });
      status('starting');
      const timer = setInterval(() => status('working'), 12000);
      try {
        const result = await generate(prompt, AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]), status, conversation?.document);
        if (controller.signal.aborted) throw Error('cancelled');
        if (dialog && result.ops[0]?.op !== 'inspect' && !dialog.append('assistant', result.answer)) throw Error('Deleted thread');
        usage.tokens += result.tokens;
        await save();
        emit(result);
      } catch {
        await save();
        emit({ error: 'codex_failed' });
      } finally {
        clearInterval(timer);
        running = undefined;
        res.end();
      }
    } catch (e) { finish(e.status || (e.code==='ERR_BUFFER_TOO_LARGE' ? 413 : 400)); }
  });
  server.once('close', ()=>{ tasks.close(); history.close(); });
  server.requestTimeout = 15000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {storage,checkpoint}=await import('./cloud.mjs');
  const file='/data/state.json';
  const cloud=checkpoint(await storage(JSON.parse(readFileSync('/run/storage.json','utf8'))),file);
  await cloud.restore();
  assistantServer(JSON.parse(readFileSync('/run/assistant.json','utf8')),file,codex,{cloud}).listen(4180);
}

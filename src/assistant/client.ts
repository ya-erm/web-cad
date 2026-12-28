import { useCloudSync } from '../cloud/syncState';

const service = 'https://vm.ya-erm.ru/webcad-ai/';
export type Role = 'off' | 'ask' | 'edit';
export type Access = { role: Role; admin: boolean };
interface Users { id: string; displayName: string }
interface Settings {
  grants: Record<string, { role: Role; limit: number }>;
  usage: Record<string, { tokens: number; requests: number }>;
}

async function request(user: string, action: 'access' | 'chat' | 'history' | 'admin' | 'grant', data: unknown, signal?: AbortSignal, target?: string) {
  const timeout = AbortSignal.timeout(action === 'chat' ? 205000 : 20000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const query = new URLSearchParams({ assistant: action === 'history' ? 'chat' : action });
  if (target) query.set('target', target);
  const auth = await fetch('https://api.cad.ya-erm.ru/auth/session?' + query, {
    headers: { 'X-WebCAD-User': user }, cache: 'no-store', credentials: 'include', signal: stop, redirect: 'error',
  });
  const { ticket, users } = await auth.json() as { ticket?: string; users?: Users[] };
  if (!auth.ok || !ticket || user !== useCloudSync.getState().accountId) throw Error('403');
  let body: BodyInit = JSON.stringify(data);
  const size = new TextEncoder().encode(body).length;
  if (size > 159000) {
    if (action !== 'chat' || size > 480000) throw Error('413');
    body = await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    if (body.size > 159000) throw Error('413');
  }
  const response = await fetch(service + action, {
    method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: stop,
    headers: { Authorization: 'Bearer ' + ticket, 'Content-Type': typeof body === 'string' ? 'application/json' : 'application/gzip' }, body,
  });
  if (!response.ok) throw Error(String(response.status));
  return { response, users };
}

export async function access(user: string, signal?: AbortSignal): Promise<Access> {
  return (await request(user, 'access', {}, signal)).response.json();
}
export async function historyRequest(user: string, body: unknown, signal?: AbortSignal) {
  return (await request(user, 'history', body, signal)).response.json();
}
export async function directory(user: string) {
  const { response, users } = await request(user, 'admin', {});
  return { ...await response.json() as Settings, users: users ?? [] };
}
export async function grant(user: string, target: string, role: Role, limit: number) {
  await request(user, 'grant', { role, limit }, undefined, target);
}

// Serialize calls from this editor before asking for a short-lived authorization ticket.
let queue: Promise<void> | undefined;
export async function chat(user: string, input: unknown, signal: AbortSignal, status: (s: string) => void) {
  const previous = queue;
  if (previous) status('queued');
  const run = (previous ?? Promise.resolve()).then(() => {
    signal.throwIfAborted();
    status('starting');
    return stream(user,input,signal,status);
  });
  const tail = queue = run.then(() => {}, () => {});
  void tail.then(() => { if (queue === tail) queue = undefined; });
  // Stop a waiting request immediately, without releasing the slot held by another chat.
  const cancel = new Promise<never>((_,reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort',abort,{ once:true });
    void tail.then(() => signal.removeEventListener('abort',abort));
  });
  return Promise.race([run,cancel]);
}

async function stream(user: string, input: unknown, signal: AbortSignal, status: (s: string) => void) {
  const { response } = await request(user, 'chat', input, signal);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += value;
    const lines = pending.split('\n');
    pending = lines.pop()!;
    for (const line of lines) {
      const event = JSON.parse(line);
      if (event.error) throw Error('codex');
      if (event.status === 'thinking') status('thinking');
      if (typeof event.answer === 'string' && Array.isArray(event.ops)) {
        return event as { answer: string; ops: unknown[] };
      }
    }
  }
  throw Error('codex');
}

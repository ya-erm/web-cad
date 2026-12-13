import init, { build_prism } from './wasm/truck.js';
import createManifold, { type Manifold } from 'manifold-3d';
import manifoldUrl from 'manifold-3d/manifold.wasm?url';
import { combine, fromTriangleSoup, revolveMesh, toTriangleSoup } from './meshOps';
import type { Command } from './model';
import wasmUrl from './wasm/truck_bg.wasm?url';

const ready = init({ module_or_path: wasmUrl });
void ready.then(() => self.postMessage({ ready: true }), (error) => self.postMessage({ error: String(error) }));

function build(commands: Command[]) {
  const parts: Float32Array[] = [];
  for (const c of commands) {
    if (c.kind !== 'geometry' || c.op !== 'new') throw Error('Операция доступна только в сеточном режиме');
    try { for (const { prism } of c.tools) parts.push(build_prism(JSON.stringify(prism))); }
    catch (e) { throw Error(`${c.name}: ${String(e)}`); }
  }
  return parts;
}

let manifoldPromise: ReturnType<typeof createManifold> | undefined;
function manifold() {
  return manifoldPromise ??= createManifold({ locateFile: () => manifoldUrl }).then(m => { m.setup(); return m; });
}
async function meshBuild(commands: Command[]) {
  const m = await manifold();
  const bodies = new Map<string, Manifold>();
  const get = (id: string) => {
    const body = bodies.get(id);
    if (!body) throw Error(`Тело ${id} не найдено`);
    return body;
  };
  const remove = (id: string) => { get(id).delete(); bodies.delete(id); };
  const store = (id: string, body: Manifold) => { bodies.get(id)?.delete(); bodies.set(id, body); };
  const replace = (id: string, fid: string, body: Manifold) => {
    const parts = body.decompose();
    body.delete();
    if (!parts.length) throw Error('Операция удалила тело полностью');
    parts.forEach((p, i) => store(i ? `${id}~${fid}${i === 1 ? '' : `.${i-1}`}` : id, p));
  };
  try {
    for (const cmd of commands) {
      try {
        if (cmd.kind === 'boolean') {
          if (cmd.op === 'union' || cmd.op === 'intersect' && !cmd.keep) {
            const inputs = cmd.tools.map(get);
            const result = cmd.op === 'union' ? m.Manifold.union(inputs) : m.Manifold.intersection(inputs);
            if (result.status() !== 'NoError' || result.isEmpty()) { result.delete(); throw Error('Не получено непустое замкнутое тело'); }
            cmd.tools.slice(1).forEach(remove);
            replace(cmd.tools[0], cmd.id, result);
          } else {
            for (const id of cmd.targets) {
              const input = [get(id), ...cmd.tools.map(get)];
              const res = cmd.op === 'subtract' ? m.Manifold.difference(input) : m.Manifold.intersection(input);
              if (res.status() !== 'NoError') { res.delete(); throw Error('Не получено замкнутое тело'); }
              if (res.isEmpty() && cmd.op === 'subtract') { res.delete(); remove(id); }
              else replace(id, cmd.id, res);
            }
            if (!cmd.keep) cmd.tools.forEach(remove);
          }
          continue;
        }
        if (cmd.kind === 'transform') {
          if (cmd.copy) throw Error('Копирование при смещении пока не поддерживается');
          for (const id of cmd.parts) store(id, get(id).translate(cmd.offset));
          continue;
        }
        for (let i = 0; i < cmd.tools.length; i++) {
          const spec = cmd.tools[i];
          const tool = spec.revolution ? revolveMesh(m, spec.revolution) : fromTriangleSoup(m, build_prism(JSON.stringify(spec.prism)));
          if (cmd.op === 'new') store(`${cmd.id}.${i}`, tool);
          else {
            try {
              if (bodies.size !== 1) throw Error('нужно одно существующее тело');
              const [id, body] = bodies.entries().next().value!;
              const combined = combine(m, body, tool, cmd.op);
              // Keep the target id through a tool group. New/split pieces get stable ids on the final tool.
              if (i === cmd.tools.length - 1) replace(id, cmd.id, combined);
              else store(id, combined);
            } finally { tool.delete(); }
          }
        }
      } catch (e) { throw Error(`${cmd.name}: ${String(e)}`); }
    }
    return [...bodies.values()].flatMap((solid) => {
      const pieces = solid.decompose();
      try { return pieces.map(toTriangleSoup); } finally { pieces.forEach(x => x.delete()); }
    });
  } finally { bodies.forEach(x => x.delete()); }
}

self.addEventListener('message', async (e: MessageEvent<{ id: number; commands: Command[]; meshOps?: boolean }>) => {
  try {
    await ready;
    const t = performance.now();
    const parts = e.data.meshOps && e.data.commands.some(c => c.kind === 'boolean' || c.kind === 'transform' || c.kind === 'geometry' && (c.op !== 'new' || c.tools.some(t => t.revolution)))
      ? await meshBuild(e.data.commands) : build(e.data.commands);
    const ms = performance.now() - t;
    self.postMessage({ id: e.data.id, parts, ms }, { transfer: parts.map((p) => p.buffer) });
  } catch (error) {
    self.postMessage({ id: e.data.id, error: String(error) });
  }
});

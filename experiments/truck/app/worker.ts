import { stepImportPath, type ImportPath } from './truckAttempt';
import { directStepBodyOrder } from './stepBodyOrder';
import init, { BrepModel, build_prism, display_import_cuts } from './wasm/truck.js';
import createManifold, { type Manifold } from 'manifold-3d';
import manifoldUrl from 'manifold-3d/manifold.wasm?url';
import { combine, fromTriangleSoup, revolveMesh, toTriangleSoup } from './meshOps';
import type { Command } from './model';
import wasmUrl from './wasm/truck_bg.wasm?url';

const ready = init({ module_or_path: wasmUrl });
void ready.then(() => self.postMessage({ ready: true }), (error) => self.postMessage({ error: String(error) }));

let brep: BrepModel | undefined;
function freeBrep() { const old=brep; brep=undefined; old?.free(); }
function decodeStep(data:string){
  const decoded=atob(data);
  const bytes=new Uint8Array(decoded.length);
  for(let i=0;i<bytes.length;i++)bytes[i]=decoded.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
type DisplayTrace = (stage: string, solid: number, shell: number, faces: number, triangles: number) => void;
function build(
  commands: Command[], trimmed = false, report:(stage:string,path?:ImportPath)=>void,
  trace?: DisplayTrace, inspectSolid?: number, inspectFaces?: boolean, inspectEdges?: number,
) {
  const edited=commands.find(c=>c.kind==='import' && c.cuts?.length);
  if(edited?.kind==='import'){
    if(commands.length!==1)throw Error('Точная обработка STEP требует ровно одного тела');
    report('построение STEP с вырезами','cuts');
    const mesh=display_import_cuts(decodeStep(edited.data),JSON.stringify(edited.cuts));
    return {parts:[mesh],groups:[{id:edited.id+'.0',count:1}]};
  }
  const groups: { id: string; count: number }[] = [];
  const prisms = commands.flatMap(c => {
    if (c.kind === 'import' || c.kind === 'composite') return [];
    if (c.kind !== 'geometry' || c.op !== 'new' || c.tools.some(t => t.revolution))
      throw Error('Нативная булева операция для этой геометрии не поддерживается');
    return c.tools.map((t, i) => {
      groups.push({ id: c.id + '.' + i, count: 1 });
      return t.prism;
    });
  });
  report('чтение STEP');
  const stepCommands = commands.filter(c => c.kind === 'import').map(c => ({c,step:decodeStep(c.data)}));
  const path = stepImportPath(false,stepCommands.length>0,stepCommands.some(({step})=>/\bITEM_DEFINED_TRANSFORMATION\s*\(/i.test(step)),trimmed);
  const exactTrims = path==='trimmed';
  report('построение тел');
  brep = new BrepModel(JSON.stringify(prisms));
  for (const {c,step} of stepCommands) {
    try {
      report(exactTrims?'импорт STEP с точными обрезками':'импорт STEP',path);
      const count = exactTrims ? brep.import_trimmed_step(step) : brep.import_step(step);
      if (c.composite || count === 1) groups.push({ id: c.id + '.0', count });
      else {
        if (!directStepBodyOrder(step,count,exactTrims)) throw Error('Порядок тел STEP нельзя однозначно сопоставить с исходником');
        for (let i = 0; i < count; i++) groups.push({ id: c.id + '.' + i, count: 1 });
      }
    }
    catch (e) { throw Error(`${c.name}: ${String(e)}`); }
  }
  report('тесселяция для экрана');
  if (inspectSolid !== undefined) {
    if (!exactTrims || !trace || !Number.isInteger(inspectSolid) || inspectSolid < 0 || inspectSolid >= 500)
      throw Error('Некорректный запрос диагностики STEP');
    if (inspectEdges !== undefined) {
      if (!Number.isInteger(inspectEdges) || inspectEdges < 0 || inspectEdges > 5000)
        throw Error('Некорректный номер грани');
      return { inspection: {solid: inspectSolid, edgeFace:inspectEdges,
        edges:Array.from(brep.inspect_trimmed_edges(inspectSolid,inspectEdges))} };
    }
    if (inspectFaces) {
      return { inspection: {solid: inspectSolid, faces: Array.from(brep.inspect_trimmed_faces(inspectSolid))} };
    }
    const triangles = brep.inspect_trimmed_solid(inspectSolid, trace);
    return { inspection: {solid: inspectSolid, triangles} };
  }
  const flat = exactTrims && trace ? brep.display_meshes_traced(trace) : brep.display_meshes();
  const count = flat[0];
  if (!Number.isInteger(count) || count < 1 || count > 500) throw Error('Некорректный ответ Truck');
  let cursor = 1;
  const parts: Float32Array[] = [];
  for (let i = 0; i < count; i++) {
    const size = flat[cursor++];
    if (!Number.isInteger(size) || size <= 0 || size % 9 || cursor + size > flat.length)
      throw Error('Некорректная сетка для отображения');
    parts.push(flat.slice(cursor, cursor + size));
    cursor += size;
  }
  if (cursor !== flat.length) throw Error('Некорректный ответ Truck');
  if(!commands.some(c=>c.kind==='composite'))return {parts,groups};
  const logical:{id:string; meshes:Float32Array[]}[]=[];
  let at=0;
  for(const g of groups){logical.push({id:g.id,meshes:parts.slice(at,at+g.count)});at+=g.count;}
  if(at!==parts.length)throw Error('Неполное соответствие тел композиту');
  for(const c of commands)if(c.kind==='composite'){
    const members=c.members.map(id=>{
      const matches=logical.filter(g=>g.id===id);
      if(matches.length!==1)throw Error(c.name+': не найдена деталь '+id);
      return matches[0];
    });
    for(const m of members)logical.splice(logical.indexOf(m),1);
    logical.push({id:c.id+'.0',meshes:members.flatMap(m=>m.meshes)});
  }
  return {parts:logical.flatMap(g=>g.meshes),groups:logical.map(g=>({id:g.id,count:g.meshes.length}))};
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
        if (cmd.kind === 'composite') throw Error('Композиты недоступны в сеточном режиме');
        if (cmd.kind === 'import') throw Error('Точный импорт STEP доступен только в режиме Truck B-Rep');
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

type Request = { id: number; type: 'build'; commands: Command[]; meshOps: boolean; trimmed?: boolean; traceDisplay?: boolean; inspectSolid?: number; inspectFaces?: boolean; inspectEdges?: number }
  | { id: number; type: 'step' };
self.addEventListener('message', async (e: MessageEvent<Request>) => {
  try {
    await ready;
    const r = e.data;
    if (r.type === 'step') {
      if (!brep) throw Error('Нет точного тела Truck для экспорта');
      const step = brep.export_step();
      self.postMessage({ id: r.id, step });
      return;
    }
    freeBrep();
    const t = performance.now();
    const trace: DisplayTrace | undefined = r.traceDisplay === true || r.inspectSolid !== undefined
      ? (stage,solid,shell,faces,triangles) => self.postMessage({
        traceDisplay: {id:r.id,stage,solid,shell,faces,triangles,ms:performance.now()-t},
      }) : undefined;
    if (r.inspectSolid !== undefined && (r.meshOps || r.commands.some(c=>c.kind==='import'&&c.cuts?.length)))
      throw Error('Диагностика доступна только для STEP с точными обрезками');
    const result = r.meshOps && r.commands.some(c => c.kind === 'boolean' || c.kind === 'transform' || c.kind === 'geometry' && (c.op !== 'new' || c.tools.some(t => t.revolution)))
      ? {parts:await meshBuild(r.commands), groups:undefined} : build(r.commands, r.trimmed,
        (stage,path)=>self.postMessage({id:r.id,stage,path}), trace, r.inspectSolid, r.inspectFaces, r.inspectEdges);
    const ms = performance.now() - t;
    if ('inspection' in result && result.inspection) {
      freeBrep();
      self.postMessage({id:r.id,inspection:result.inspection,ms});
      return;
    }
    const {parts,groups} = result;
    if (!parts) throw Error('Некорректный ответ Truck');
    // In the mesh mode never let caller mistake its output for a STEP-ready model.
    if (r.meshOps) freeBrep();
    self.postMessage({ id: r.id, parts, groups, ms }, { transfer: parts.map((p) => p.buffer) });
  } catch (error) {
    // A Rust panic can trap while the exported object is borrowed. Do not
    // replace the original failing feature or strand a pending UI request.
    try { freeBrep(); } catch { /* worker is discarded by the caller on build failure */ }
    self.postMessage({ id: e.data.id, error: String(error) });
  }
});

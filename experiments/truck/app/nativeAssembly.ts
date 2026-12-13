import type { AssemblyTab, CadDocument, PartStudioTab, Vec3 } from '../../../src/core/types';
import type { PartMesh, MateResult } from '../../../src/kernel/protocol';
import { sourceKey, variantStudio } from '../../../src/core/config';
import { composeAssembly, type AssemblySources } from '../../../src/assembly/compose';
import { expandAssembly, usedTabs } from '../../../src/assembly/expand';
import { applySolve } from '../../../src/assembly/mates';
import type { ReferenceResult } from './reference';

export type BodyGroup = { id: string; count: number };
export function groupBodies(studio: PartStudioTab, meshes: Float32Array[], groups: BodyGroup[]): PartMesh[] {
  let offset = 0;
  const ids = new Set<string>();
  const result = groups.map(({ id, count }): PartMesh => {
    if (!id || ids.has(id) || !Number.isInteger(count) || count < 1 || offset + count > meshes.length)
      throw Error('Truck не может однозначно сопоставить тела с идентификаторами WebCAD');
    ids.add(id);
    const chunks = meshes.slice(offset, offset += count);
    if (chunks.some(c => !c.length || c.length % 9)) throw Error('Некорректная сетка Truck');
    const positions = count === 1 ? chunks[0] : new Float32Array(chunks.reduce((n, p) => n + p.length, 0));
    if (count > 1) {
      let at = 0;
      for (const chunk of chunks) { positions.set(chunk, at); at += chunk.length; }
    }
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
      const v = positions[i], a = i % 3;
      if (!Number.isFinite(v)) throw Error('Нечисловая координата в модели Truck');
      lo[a] = Math.min(lo[a], v); hi[a] = Math.max(hi[a], v);
    }
    const meta = studio.parts[id];
    return { id, name: meta?.name ?? id, color: meta?.color ?? '#64dfb2', hidden: !!meta?.hidden,
      positions, bbox: [lo, hi], normals: new Float32Array(), indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
      faceRanges: new Int32Array(), edgeRanges: new Int32Array(), faces: [], edges: [], edgePositions: new Float32Array(), vertices: new Float32Array() };
  });
  if (offset !== meshes.length) throw Error('Некоторые тела Truck остались без идентификатора');
  return result;
}

/** Build sources with Truck only; solve using kernel-independent WebCAD placement code. */
export async function truckAssembly(doc: CadDocument, tab: AssemblyTab,
  load: (studio: PartStudioTab, bodyIds: ReadonlySet<string>) => Promise<{ parts: PartMesh[]; mates?: MateResult[]; failures?: string[]; cached: boolean }>): Promise<ReferenceResult> {
  const start = performance.now();
  const sources: AssemblySources = new Map();
  const failedMates: string[] = [], failures: string[] = [];
  const byId = new Map(doc.tabs.map(t => [t.id, t]));
  const { studios, subs, variants } = usedTabs(doc.tabs, tab);
  const requested = new Map<string, Set<string>>();
  // A hidden occurrence may still define a mate, so include hidden sources.
  for (const assembly of [tab, ...subs]) for (const instance of assembly.instances) {
    if (instance.assemblyId) continue;
    const key = sourceKey(instance);
    const ids = requested.get(key) ?? new Set();
    ids.add(instance.partId);
    requested.set(key, ids);
  }
  let cached = true;
  async function add(id: string, configuration?: Parameters<typeof variantStudio>[1]) {
    const studio = byId.get(id);
    const key = sourceKey({ studioId: id, configuration });
    const ids = requested.get(key);
    if (studio?.type !== 'partStudio' || !ids) return;
    try {
      const r = await load(configuration ? variantStudio(studio, configuration) : studio, ids);
      cached &&= r.cached;
      failures.push(...(r.failures ?? []).map(f => studio.name + ": " + f));
      sources.set(key, { parts: new Map(r.parts.map(p => [p.id, p])), mates: r.mates ?? [] });
    } catch (e) {
      cached = false;
      failures.push(studio.name + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  }
  for (const id of studios) await add(id);
  for (const variant of variants) await add(variant.studioId, variant.configuration);
  const solve = (a: AssemblyTab) => {
    const clone = structuredClone(a);
    // Only explicit Truck-backed connector frames are available. Missing
    // face/edge anchors are reported by the same solver, never fabricated.
    failedMates.push(...applySolve(clone, sources).map(id => a.name + ': ' +
      ((a.mates ?? []).find(m => m.id === id)?.name ?? id)));
    return clone;
  };
  for (const sub of subs) sources.set(sub.id, { parts: new Map(), mates: [], assembly: solve(sub) });
  const solved = solve(tab);
  const visible = expandAssembly(solved, sources).instances.filter(i => !i.hidden);
  const { build, missing } = composeAssembly(solved, sources);
  const visibleIds = new Map(visible.map(i => [i.id, i.name]));
  const visibleTop = new Set([tab, ...subs].flatMap(a => a.instances.filter(i => !i.hidden && i.assemblyId).map(i => i.id)));
  const parts = build.parts.filter(p => !p.hidden);
  return { parts, prepMs: performance.now() - start, cached, failures,
    wanted: visible.length, shown: parts.length, failedMates,
    missing: missing.filter(id => visibleIds.has(id) || visibleTop.has(id)).map(id => visibleIds.get(id) ?? id) };
}

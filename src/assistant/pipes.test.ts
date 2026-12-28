import { it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { emptyDocument, initOpenCascade, nodeKernel } from '../agent/headless';
import { runOps } from '../agent/runner';
import type { PartStudioTab, SelRef } from '../core/types';
import { v3 } from '../core/math';
import { ports, pipePlan } from './pipes';
import { nameCopies } from './naming';
import { studioChanges } from './changes';
import { partEdges } from '../viewport/partEdges';
import { getLang, setLang } from '../i18n';

it('copies two 90° elbows and trims straight copies to meet every annular end', async () => {
  await initOpenCascade(fileURLToPath(new URL('../../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)));
  const doc = emptyDocument('Pipe test');
  const kernel = nodeKernel(doc.units);
  const ring = (x: number) => [12,10].map(r => ({ type: 'circle' as const, c: [x,0] as [number,number], r }));
  const base = await runOps(doc.tabs[0] as PartStudioTab, doc.units, [
    { op: 'sketch', shapes: ring(24) }, { op: 'revolve', axis: 'y', angle: 90, boolean: 'new' },
    { op: 'sketch', shapes: ring(100) }, { op: 'extrude', depth: 60, boolean: 'new' },
    { op: 'sketch', shapes: ring(259) }, { op: 'extrude', depth: 108, boolean: 'new' },
  ], kernel);
  expect(base.report.ok, base.report.error).toBe(true);
  const baseline = await kernel.build(base.studio.features);
  const { parts } = baseline;
  const rim = partEdges(parts[0]);
  expect(parts[0].edges.some(e => e.seam)).toBe(true);
  expect(rim.edgeOf.length).toBeGreaterThan(0);
  expect(rim.edgeOf.every(i => !parts[0].edges[i].seam)).toBe(true);
  expect(rim.segs.length).toBe(rim.edgeOf.length * 3);
  const ends = parts.slice(1).map(p => ports(p).find(f => f.normal[2] > .99)!);
  const selection: SelRef[] = ends.map((f,i) => ({
    kind:'face', partId: parts[i+1].id, index:f.index, sig:{ type:'PLANE',center:f.center,size:1 },
  }));
  const plan = pipePlan(parts, selection, 1)!;
  expect(plan.lengthsMm[0]).toBeCloseTo(48);
  expect(plan.lengthsMm[1]).toBeCloseTo(111);
  const result = await runOps(base.studio, doc.units, plan.ops, kernel);
  expect(result.report.ok, JSON.stringify(result.report.failed) + result.report.error).toBe(true);
  const built = await kernel.build(result.studio.features);
  const after = built.parts;
  expect(after).toHaveLength(7);
  const diff = studioChanges(base.studio,result.studio,baseline,built,'mm');
  expect([...diff.changed]).toEqual(after.slice(3).map(p => p.id));
  expect(diff.operations.map(e => diff.targets.get(e))).toEqual([3,3,4,5,6,6].map(i => [after[i].id]));
  expect(diff.parts.map(e => diff.targets.get(e))).toEqual(after.slice(3).map(p => [p.id]));
  const language = getLang();
  try {
    setLang('ru');
    result.studio.parts[parts[0].id] = { name:'Отвод' };
    nameCopies(base.studio,result.studio,after,'mm');
    const names = after.slice(3).map(p => result.studio.parts[p.id]?.name);
    expect(names).toEqual(['Прямая труба 48 мм','Отвод 2','Отвод 3','Прямая труба 111 мм']);
    expect(result.studio.features.slice(-6).map(f => f.name)).toEqual([
      'Копия · Прямая труба 48 мм','Длина трубы · 48 мм','Копия · Отвод 2','Копия · Отвод 3',
      'Копия · Прямая труба 111 мм','Длина трубы · 111 мм',
    ]);
    expect(base.studio.parts).toEqual({});
  } finally { setLang(language); }
  const joints = [...ends, ...after.slice(3).flatMap(ports)];
  expect(joints).toHaveLength(10);
  for (const p of joints) {
    expect(joints.filter(q => v3.dist(p.center, q.center) < 1e-5 && v3.dot(p.normal,q.normal) < -.99999)).toHaveLength(1);
  }
});

import { it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { emptyDocument, initOpenCascade, nodeKernel } from '../agent/headless';
import { runOps } from '../agent/runner';
import type { PartStudioTab, SelRef } from '../core/types';
import { v3 } from '../core/math';
import { ports, pipePlan } from './pipes';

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
  const { parts } = await kernel.build(base.studio.features);
  const ends = parts.slice(1).map(p => ports(p).find(f => f.normal[2] > .99)!);
  const selection: SelRef[] = ends.map((f,i) => ({
    kind:'face', partId: parts[i+1].id, index:f.index, sig:{ type:'PLANE',center:f.center,size:1 },
  }));
  const plan = pipePlan(parts, selection, 1)!;
  expect(plan.lengthsMm[0]).toBeCloseTo(48);
  expect(plan.lengthsMm[1]).toBeCloseTo(111);
  const result = await runOps(base.studio, doc.units, plan.ops, kernel);
  expect(result.report.ok, JSON.stringify(result.report.failed) + result.report.error).toBe(true);
  const after = (await kernel.build(result.studio.features)).parts;
  expect(after).toHaveLength(7);
  const joints = [...ends, ...after.slice(3).flatMap(ports)];
  expect(joints).toHaveLength(10);
  for (const p of joints) {
    expect(joints.filter(q => v3.dist(p.center, q.center) < 1e-5 && v3.dot(p.normal,q.normal) < -.99999)).toHaveLength(1);
  }
});

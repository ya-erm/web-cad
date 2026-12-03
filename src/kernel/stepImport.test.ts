import { beforeAll, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { makeBaseBox, makeCylinder } from 'replicad';
import { initOpenCascade } from '../agent/headless';
import { defaultParams } from '../core/features';
import { base64Of } from '../core/projectFile';
import type { Feature, Vec3 } from '../core/types';
import { assemblyStepOf, stepOf, StudioBuilder } from './build';
import { setFaceColors } from './faceColors';
import { bboxOf } from './geom';
import { topologyOf } from './meshing';
import { readStep } from './stepImport';

beforeAll(() => initOpenCascade(fileURLToPath(new URL('../../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url))), 60000);

const rounded = (box: [Vec3, Vec3]) => box.map((p) => p.map((v) => Math.round(v * 1e5) / 1e5 + 0));
const run = (builder: StudioBuilder, features: Feature[]) =>
  builder.build({ type: 'build', reqId: features.length, features, upTo: features.length, units: { length: 'mm', angle: 'deg' }, partMeta: {} });

it('round trips a named, colored board with a face override and an analytic, offset cylinder', async () => {
  const plate = makeBaseBox(20, 10, 2);
  const pin = makeCylinder(2, 7).translate([28, 4, 2]);
  const curved = topologyOf(pin).faces.findIndex((f) => f.geomType === 'CYLINDRE');
  const colors = topologyOf(pin).faces.map((_, i) => i === curved ? '#d24015' : undefined);
  expect(curved).toBeGreaterThanOrEqual(0);
  setFaceColors(pin, colors);
  const bytes = await stepOf([{ name: 'Плата', color: '#287440', shape: plate }, { name: 'USB pin', color: '#123456', shape: pin }], 'in');
  const parts = readStep(bytes).bodies;
  expect(parts.map((p) => [p.name, p.color])).toEqual([['Плата', '#287440'], ['USB pin', '#123456']]);
  expect(rounded(bboxOf(parts[1].shape))).toEqual(rounded(bboxOf(pin)));
  expect(parts[1].faceColors?.[curved]).toBe('#d24015');

  const builder = new StudioBuilder();
  const imported: Feature = { type: 'import', id: 'step', name: 'Контроллер', params: { fileName: 'board.step', format: 'step', data: base64Of(bytes) } };
  const separate = await run(builder, [imported]);
  expect(separate.parts.map((p) => p.id)).toEqual(['step.0', 'step.1']);
  const combined: Feature = { ...imported, params: { ...imported.params, composite: true } };
  const composite = await run(builder, [combined]);
  expect(composite.parts).toHaveLength(1);
  expect(composite.parts[0].composite?.members.map((p) => p.name)).toEqual(['Плата', 'USB pin']);
  expect(composite.parts[0].faceColors).toEqual(expect.arrayContaining(['#287440', '#123456', '#d24015']));
  const transform: Feature = { type: 'transform', id: 'move', name: 'Move', params: {
    ...defaultParams('transform'), mode: 'translateXYZ', parts: [{ kind: 'part', partId: 'step.0' }], dx: '50', dz: '0',
  } };
  const moved = await run(builder, [combined, transform]);
  const model = moved.parts[0];
  expect(rounded(model.bbox)[1][0]).toBe(80);
  expect(model.faces.some((f) => f.type === 'CYLINDRE' && Math.abs((f.radius ?? 0) - 2) < 1e-6)).toBe(true);
  expect(model.faceColors).toEqual(composite.parts[0].faceColors);

  const reimport = readStep(await builder.exportStep([]));
  expect(reimport.name).toBe('Контроллер');
  expect(reimport.bodies.map((p) => [p.name, p.color])).toEqual([['Плата', '#287440'], ['USB pin', '#123456']]);
  expect(reimport.bodies[1].faceColors).toContain('#d24015');
  expect(rounded(bboxOf(reimport.bodies[1].shape))[1]).toEqual([80, 6, 9]);

  const fromAssembly = readStep(await assemblyStepOf([{
    name: 'Device',
    components: [{ name: 'Board <1>', partId: 'step.0', position: [10, 0, 0], rotation: [0, 0, 0] }],
  }], () => builder.shapesFor(['step.0'])[0]));
  expect(fromAssembly.bodies.map((p) => [p.name, p.color])).toEqual([['Плата', '#287440'], ['USB pin', '#123456']]);
  expect(fromAssembly.bodies[1].faceColors).toContain('#d24015');
  expect(rounded(bboxOf(fromAssembly.bodies[1].shape))[1]).toEqual([90, 6, 9]);
}, 60000);

it('reads the names and placements of separate instances of a shared part', async () => {
  const shape = makeCylinder(3, 10);
  setFaceColors(shape, topologyOf(shape).faces.map((f) => f.geomType === 'CYLINDRE' ? '#eb263a' : undefined));
  const step = await assemblyStepOf([{
    name: 'Rig',
    components: [
      { name: 'First', partId: 'p', position: [10, 0, 0], rotation: [0, 0, 0] },
      { name: 'Mount', assembly: 1, position: [0, 0, 15], rotation: [0, 0, 0] },
    ],
  }, {
    name: 'Bracket',
    components: [{ name: 'Second', partId: 'p', position: [20, 0, 0], rotation: [0, 90, 0] }],
  }], () => ({ name: 'Cylinder', color: '#34a0cd', shape }));
  const result = readStep(step);
  expect(result.name).toBe('Rig');
  expect(result.bodies.map((b) => [b.name, b.color, rounded(bboxOf(b.shape))[1]])).toEqual([
    ['First', '#34a0cd', [13, 3, 10]],
    ['Second', '#34a0cd', [30, 3, 18]],
  ]);
  const builder = new StudioBuilder();
  await run(builder, [{ type: 'import', id: 'step', name: 'Rig', params: { fileName: 'rig.step', format: 'step', data: base64Of(step), composite: true } }]);
  const reopened = readStep(await builder.exportStep([]));
  expect(reopened.bodies.map((b) => [b.name, b.color, rounded(bboxOf(b.shape))[1], b.faceColors?.filter(Boolean)])).toEqual([
    ['First', '#34a0cd', [13, 3, 10], ['#eb263a']],
    ['Second', '#34a0cd', [30, 3, 18], ['#eb263a']],
  ]);
}, 60000);

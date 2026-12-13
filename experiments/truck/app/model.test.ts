import { expect, test } from 'vitest';
import { demo, prepare, timeline } from './model';
import { archiveProject, decodeProject } from '../../../src/core/projectFile';
import type { Feature, PartStudioTab } from '../../../src/core/types';

test('same plan after reading a .webcad archive; converts units and keeps exact arc segments', () => {
  const doc = decodeProject(archiveProject(demo('1.2 cm', true)));
  const studio = doc.tabs[0] as PartStudioTab;
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].sweep).toEqual([0, 0, 12]);
  expect(result.prisms[0].loops).toHaveLength(2);
  expect(result.prisms[0].loops[1]).toHaveLength(4);
  expect(result.prisms[0].loops[1].every((segment) => segment.via)).toBe(true);
});

test('comparison stops at the first unsupported operation, and does not append later bodies', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const modify = { ...studio.features[1], id: 'cut', name: 'Вырез', params: { ...studio.features[1].params, thin: true } } as Feature;
  studio.features.push(modify, { ...studio.features[1], id: 'another' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.prefix).toBe(2);
  expect(result.prisms).toHaveLength(1);
  expect(result.issues.map((r) => r.feature)).toEqual(['3. Вырез']);
  studio.rollback = 2;
  expect(prepare(timeline(studio), doc.units).issues).toEqual([]);
});

test.each([
  ['0 mm', false, false, 'blind', 0, 12],
  ['0.7 cm', false, false, 'blind', 7, 12],
  ['0.7 cm', true, false, 'blind', -7, 12],
  ['0.7 cm', false, true, 'blind', -7, -12],
  ['0.7 cm', true, true, 'symmetric', 13, -12],
] as const)('matches start distance and direction: %s %s %s %s', (startDistance, startFlip, flip, endType, z, sweepZ) => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  Object.assign(extrusion.params, { startOffset: true, startType: 'blind', startDistance, startFlip, flip, endType });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].sweep[2]).toBe(sweepZ);
  expect(result.prisms[0].loops[0].every((segment) => segment.from[2] === z)).toBe(true);
});

test('refuses entity-based start instead of silently placing the prism on the sketch plane', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  Object.assign(extrusion.params, { startOffset: true, startType: 'entity' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.prisms).toEqual([]);
  expect(result.prefix).toBe(1);
  expect(result.issues[0].reason).toContain('плоскости');
});

test('evaluates a variable in the starting offset', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  studio.features.unshift({
    id: 'var-start', type: 'variable', name: 'Offset',
    params: { name: 'lift', value: '2 mm', varType: 'length', description: '' },
  });
  Object.assign(extrusion.params, { startOffset: true, startType: 'blind', startDistance: '#lift + 1 mm' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].loops[0][0].from[2]).toBe(3);
});

test('prepares offset planes and two-direction extrusions', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const [sk, ex] = studio.features;
  if (sk.type !== 'sketch' || ex.type !== 'extrude') throw Error('Bad demo');
  studio.features.unshift({
    id: 'shift', type: 'plane', name: 'Shift',
    params: { planeType: 'offset', refs: [{ kind: 'plane', planeId: 'top' }], offset: '5 mm', angle: '', flip: false, size: '' },
  });
  sk.params.plane = { kind: 'feature', featureId: 'shift' };
  Object.assign(ex.params, { secondEnd: true, endType2: 'blind', depth: '9 mm', depth2: '2 mm' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].loops[0][0].from[2]).toBe(3);
  expect(result.prisms[0].sweep[2]).toBe(11);
});

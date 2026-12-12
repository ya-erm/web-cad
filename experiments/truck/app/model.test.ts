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
  const modify = { ...studio.features[1], id: 'cut', name: 'Вырез', params: { ...studio.features[1].params, op: 'remove' } } as Feature;
  studio.features.push(modify, { ...studio.features[1], id: 'another' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.prefix).toBe(2);
  expect(result.prisms).toHaveLength(1);
  expect(result.issues.map((r) => r.feature)).toEqual(['3. Вырез']);
  studio.rollback = 2;
  expect(prepare(timeline(studio), doc.units).issues).toEqual([]);
});

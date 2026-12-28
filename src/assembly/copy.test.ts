import { describe, expect, it } from 'vitest';
import { OrthographicCamera } from 'three';
import type { AssemblyTab } from '../core/types';
import type { PartMesh } from '../kernel/protocol';
import { copyIds, duplicateInstances, pasteOffset } from './copy';

const tab: AssemblyTab = {
  id: 'test', type: 'assembly', name: 'Test',
  instances: [
    { id: 'a', name: 'Pin <1>', position: [1, 2, 3], rotation: [0, 90, 0], studioId: 'ps', partId: 'pin', fixed: true, configuration: { size: 'm3' } },
    { id: 'b', name: 'Pin <2>', position: [8, 2, 3], rotation: [0, 0, 0], studioId: 'ps', partId: 'pin', hidden: true },
    { id: 'c', name: 'Group', position: [5, 9, 10], rotation: [90, 0, 0], studioId: 'sub', assemblyId: 'sub', partId: '' },
  ],
};

describe('assembly copies', () => {
  it('preserves relative placement and sources, with fresh names and no fix', () => {
    const copies = duplicateInstances(tab, ['a', 'b'], [-4, 2, 1]);
    expect(copies.map((i) => i.position)).toEqual([[-3, 4, 4], [4, 4, 4]]);
    expect(copies.map((i) => i.name)).toEqual(['Pin <3>', 'Pin <4>']);
    expect(copies.every((i) => !i.fixed && !i.hidden)).toBe(true);
    expect(copies[0]).toMatchObject({ partId: 'pin', studioId: 'ps', rotation: [0, 90, 0], configuration: { size: 'm3' } });
    expect(copies[0].configuration).not.toBe(tab.instances[0].configuration);
    expect(tab.instances[0].fixed).toBe(true);
    expect(new Set([...copies, ...tab.instances].map((i) => i.id)).size).toBe(5);
  });

  it('copies a subassembly once, even if several of its leaves are selected', () => {
    const ids = copyIds(tab, [{ kind: 'part', partId: 'c/leaf' }, { kind: 'part', partId: 'c/second' }], 'c/leaf');
    expect(ids).toEqual(['c']);
    expect(duplicateInstances(tab, ids, [1, 0, 0])[0].assemblyId).toBe('sub');
  });

  it('finds visible placement around obstacles without moving the camera', () => {
    const camera = new OrthographicCamera(-50, 50, 50, -50, 1, 100);
    camera.position.z = 50;
    camera.updateMatrixWorld();
    const parts = [{ id: 'a', bbox: [[20, 0, 0], [40, 10, 10]] }, { id: 'b', bbox: [[0, 0, 0], [10, 10, 10]] }] as PartMesh[];
    expect(pasteOffset(parts, ['a'], camera)).toEqual([-45, 0, 0]);
  });
});

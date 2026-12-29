import { describe, expect, it } from 'vitest';
import type { PartMesh } from '../kernel/protocol';
import type { SelRef } from '../core/types';
import { dimensionContours } from './partEdges';

const part = {
  id: 'flange',
  faces: [{ edges: [0, 1, 2] }],
  edges: [{}, { seam: true }, {}],
  edgeRanges: new Int32Array([0, 3, 3, 2, 5, 2]),
  edgePositions: new Float32Array([0,0,0, 1,0,0, 1,1,0, 4,0,0, 4,1,0, 8,0,0, 9,0,0]),
} as PartMesh;
const edge = { kind: 'edge', partId: 'flange', index: 0 } as SelRef;
const face = { kind: 'face', partId: 'flange', index: 0 } as SelRef;

describe('pinned dimension contours', () => {
  it('uses the referenced instance and the full selected polyline', () => {
    const neighbour = { ...part, id: 'valve', edgePositions: new Float32Array(21) };
    expect(dimensionContours([neighbour, part], [edge])).toEqual([0,0,0, 1,0,0, 1,0,0, 1,1,0]);
  });
  it('outlines face boundaries without seams, duplicates or links between loops', () => {
    expect(dimensionContours([part], [face, edge])).toEqual([...dimensionContours([part], [edge]), 8,0,0, 9,0,0]);
  });
  it('skips hidden and absent geometry', () => {
    expect(dimensionContours([{ ...part, hidden: true }], [edge])).toEqual([]);
    expect(dimensionContours([], [face])).toEqual([]);
  });
});

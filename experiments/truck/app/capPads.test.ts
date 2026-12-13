import { describe, expect, it } from 'vitest';
import { addCapPads } from './capPads';
import type { Prism } from './model';
import type { Vec3 } from '../../../src/core/types';

const rect = (x: number, y: number, w: number, z: number, dz: number): Prism => ({
  loops: [[[x, y, z], [x + w, y, z], [x + w, y + w, z], [x, y + w, z]]
    .map(p => ({from: p as Vec3}))], sweep: [0, 0, dz], tolerance: .001,
});
const m = 5 / Math.SQRT2;
const base: Prism = {
  loops: [[{from: [4,-3,0]}, {from: [4,3,0], via: [m,m,0]},
    {from: [3,4,0]}, {from: [-3,4,0], via: [-m,m,0]},
    {from: [-4,3,0]}, {from: [-4,-3,0], via: [-m,-m,0]},
    {from: [-3,-4,0]}, {from: [3,-4,0], via: [m,-m,0]}]],
  sweep: [0,0,4], tolerance: .001,
};

describe('exact union of cap pads', () => {
  it('allows material beyond the inner chords without replacing the original arcs', () => {
    const result = addCapPads(base, [rect(3.48, 3.48, .04, 3.75, .5), rect(-2, -2, 1, 3.9, .9)]);
    expect(result?.loops).toBe(base.loops);
    expect(result?.pads?.onEnd).toBe(true);
    expect(result?.pads?.patches[0].sweep[2]).toBeCloseTo(.25);
    expect(result?.pads?.patches[1].sweep[2]).toBeCloseTo(.8);
    expect(result?.pads?.patches[0].loop.every(p => p.from[2] === 4)).toBe(true);
  });
  it('accepts a nonorthogonal convex pad but refuses a concave outline', () => {
    const asPad = (xy: number[][]): Prism => ({
      sweep: [0,0,.8], tolerance: .001,
      loops: [xy.map(([x,y]) => ({from: [x,y,3.8]}))],
    });
    const convex = asPad([[2.6,1.5],[1.5,2.6],[1.1,2.05],[2.05,1.1]]);
    expect(addCapPads(base, [convex])?.pads?.patches[0].loop.map(p => p.from.slice(0,2)))
      .toEqual(convex.loops[0].map(p => p.from.slice(0,2)));
    expect(addCapPads(base, [asPad([[2.6,1.5],[1.5,2.6],[1.9,1.9],[2.05,1.1]])])).toBeUndefined();
  });
  it('rejects overflow, tangency, overlapping pads, and disconnected pads', () => {
    expect(addCapPads(base, [rect(3.49, 3.49, .06, 3, 2)])).toBeUndefined();
    expect(addCapPads(base, [rect(2.5, -.5, 1.5, 3, 2)])).toBeUndefined();
    expect(addCapPads(base, [rect(0,0,1,3,2), rect(.5,.5,1,3,2)])).toBeUndefined();
    expect(addCapPads(base, [rect(0,0,1,4,2)])).toBeUndefined();
    expect(addCapPads(base, [rect(0,0,1,5,2)])).toBeUndefined();
    expect(addCapPads(base, [rect(0,0,1,-1,6)])).toBeUndefined();
  });
  it('allows the opposite cap above the floor of an existing blind opening', () => {
    const pocket = {floor: [{from: [0,0,.5] as Vec3}], sweep: [0,0,-.5] as Vec3, onEnd: false};
    expect(addCapPads({...base, pocket}, [rect(0,0,1,3,2)])?.pocket).toBe(pocket);
    expect(addCapPads({...base, pocket}, [rect(0,0,1,.25,5)])).toBeUndefined();
    expect(addCapPads({...base, pocket}, [rect(0,0,1,-1,2)])).toBeUndefined();
    expect(addCapPads(base, [rect(0,0,1,.2,-.7)])?.pads?.onEnd).toBe(false);
  });
});

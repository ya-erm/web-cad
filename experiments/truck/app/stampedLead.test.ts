import { expect, it } from 'vitest';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';
import { isolated, joinStampedStem } from './stampedLead';
const stem:Prism={
  loops:[[[0,0,4],[1,0,4],[1,0.5,4],[0,0.5,4]].map(from=>({from:from as Vec3}))],
  sweep:[0,0,-3],tolerance:.02,
};
const shape=(seam=2,width=1):Prism=>({
  loops:[[[0,0,seam],[width,0,seam],[width,0,.8],[1.3,0,.7],[1.3,0,.1],
    [0.5,0,-.3],[-.3,0,.1],[-.3,0,.7],[0,0,.8]].map(from=>({from:from as Vec3}))],
  sweep:[0,.5,0], tolerance:.02,
});
it('replaces only the two seam vertices and retains the stamped edges',()=>{
  const stamp=shape();
  const out=joinStampedStem(stem,stamp);
  expect(out?.loops[0].slice(0,2).map(e=>e.from)).toEqual([[0,0,4],[1,0,4]]);
  expect(out?.loops[0].slice(2)).toEqual(stamp.loops[0].slice(2));
  expect(out?.sweep).toEqual(stamp.sweep);
});
it('does not join gaps, unequal lips, or mismatched sweep thickness',()=>{
  expect(joinStampedStem(stem,shape(.99))).toBeUndefined();
  expect(joinStampedStem(stem,shape(2,.98))).toBeUndefined();
  expect(joinStampedStem(stem,{...shape(),sweep:[0,.6,0]})).toBeUndefined();
  expect(isolated(stem,shape(.4))).toBe(true);
  expect(isolated(stem,shape())).toBe(false);
});

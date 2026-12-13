import { expect,test } from 'vitest';
import { capPocket, coaxialThroughCut, rectThroughCut } from './axialCut';
import type { Prism } from './model';
import type { Vec3 } from '../../../src/core/types';

const base:Prism={loops:[[[0,0,0],[10,0,0],[10,8,0],[0,8,0]].map(from=>({from:from as Vec3}))],sweep:[0,0,1],tolerance:0.01};
const round=(cx:number,cy:number,r:number,z:number,order=1)=>{
  const at=(i:number):Vec3=>[cx+r*Math.cos(i*Math.PI*order/2),cy+r*Math.sin(i*Math.PI*order/2),z];
  return Array.from({length:4},(_,i)=>({from:at(i),via:at(i+.5)}));
};
const drill=(cx:number,cy:number,r=0.5,z=-1,depth=3):Prism=>({loops:[round(cx,cy,r,z)],sweep:[0,0,depth],tolerance:0.01});
test('retains authored circle and puts it on the target cap in opposite winding',()=>{
  const result=coaxialThroughCut(base,[drill(2,2),drill(8,6)]);
  expect(result?.loops).toHaveLength(3);
  expect(result?.loops[1][0].from).toEqual([2.5,2,0]);
  expect(result?.loops[1][1].from[1]).toBeCloseTo(1.5);
  expect(base.loops).toHaveLength(1);
});
test('annular tool can enlarge an exactly matching bore while an isolated annulus would create an island',()=>{
  const one=coaxialThroughCut(base,[drill(2,2)])!;
  const annulus={...drill(2,2,0.85),loops:[round(2,2,0.85,-1),round(2,2,.5,-1,-1)]};
  expect(coaxialThroughCut(base,[annulus])).toBeUndefined();
  expect(coaxialThroughCut(one,[annulus])?.loops[1][0].from[0]).toBeCloseTo(2.85,12);
  expect(one.loops[1][0].from).toEqual([2.5,2,0]);
});
test('refuses blind, offset depth, intersecting, tangent and skew cuts',()=>{
  expect(coaxialThroughCut(base,[drill(2,2,0.5,0.5,2)])).toBeUndefined();
  expect(coaxialThroughCut(base,[drill(2,2,0.5,-1,1.5)])).toBeUndefined();
  expect(coaxialThroughCut(base,[drill(2,2),drill(2.4,2)])).toBeUndefined();
  expect(coaxialThroughCut(base,[drill(0.5,2)])).toBeUndefined();
  expect(coaxialThroughCut(base,[{...drill(2,2),sweep:[0.02,0,3]}])).toBeUndefined();
});

test('converts an exact circle opening into a blind cap pocket without cutting through',()=>{
  const top=capPocket(base,drill(2,2,.5,.75,2));
  expect(top?.pocket?.onEnd).toBe(true);
  expect(top?.pocket?.floor[0].from[2]).toBeCloseTo(.75);
  expect(top?.pocket?.sweep[2]).toBeCloseTo(.25);
  expect(capPocket(base,drill(2,2,.5,-1,3))).toBeUndefined();
  expect(capPocket(base,drill(.1,2,.5,.75,2))).toBeUndefined();
});

test('accepts a straight pin between its bevels, rejects one with the bevel inside the cut',()=>{
  const pin:Prism={loops:[[[2,2,-1],[3,2,-1],[3,3,-1],[2,3,-1]].map(from=>({from:from as Vec3}))],
    sweep:[0,0,3],tolerance:.01,bevel:{distance:.2,start:true,end:true}};
  expect(rectThroughCut(base,[pin])?.loops).toHaveLength(2);
  expect(rectThroughCut(base,[{...pin,sweep:[0,0,2.1]}])).toBeUndefined();
});

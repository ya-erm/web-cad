import { expect, test } from 'vitest';
import { importedCut, type Tool } from './model';
const rectangle = { prism:{ loops:[[
  {from:[-5,-6,7]}, {from:[5,-6,7]}, {from:[5,6,7]}, {from:[-5,6,7]},
]], sweep:[0,0,4], tolerance:0.004 }} satisfies Tool;
const profile=Array.from({length:4},(_,i)=>{
  const p=(a:number):[number,number,number]=>[-2,4+2*Math.cos(a),9+2*Math.sin(a)];
  return {from:p(i*Math.PI/2),via:p((i+0.5)*Math.PI/2)};
});
const circle = { prism:{ loops:[profile], sweep:[4,0,0], tolerance:0.004 }} satisfies Tool;

test('uses solved profile and start offset for the exact cutter',()=>{
 const trim=importedCut(rectangle,[]);
 expect(trim).toEqual({kind:'trim',min:[-5,-6,7],max:[5,6,11]});
 if(!trim)throw Error('No trim');
 expect(importedCut(circle,[trim])).toEqual({kind:'bore',origin:[-2,4,9],radius:2,depth:4});
});
test('rejects bow-tie profiles and non-orthogonal axes',()=>{
 const [a,b,c,d]=rectangle.prism.loops[0];
 expect(importedCut({prism:{...rectangle.prism,loops:[[a,c,b,d]]}},[])).toBeUndefined();
 expect(importedCut(circle,[])).toBeUndefined();
 expect(importedCut({prism:{...rectangle.prism,sweep:[1,0,4]}},[])).toBeUndefined();
});

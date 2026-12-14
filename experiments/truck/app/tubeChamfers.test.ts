import { expect,test } from 'vitest';
import { tubeChamfers } from './axisStack';
import type { SelRef,Vec3 } from '../../../src/core/types';

test('revolves exact inner and outer tube chamfers without closing the bore',()=>{
  const ring=(r:number)=>Array.from({length:4},(_,i)=>{
    const at=(a:number):Vec3=>[r*Math.cos(a*Math.PI/2),r*Math.sin(a*Math.PI/2),0];
    return {from:at(i),via:at(i+.5)};
  });
  const p={loops:[ring(12),ring(8)],sweep:[0,0,20] as Vec3,tolerance:0.01};
  const refs=([12,8] as const).flatMap(radius=>[0,20].map((z,index):SelRef=>({
    kind:'edge',partId:'tube.0',index,sig:{type:'CIRCLE',center:[radius,0,z],size:2*Math.PI*radius,radius},
  })));
  const out=tubeChamfers(p,refs,'tube.0',.3)!;
  expect(out.revolve?.radians).toBe(2*Math.PI);
  expect(out.loops[0]).toHaveLength(8);
  const radii=out.loops[0].map(x=>Math.hypot(x.from[0],x.from[1]));
  expect(Math.min(...radii)).toBeCloseTo(8);
  expect(Math.max(...radii)).toBeCloseTo(12);
  expect(tubeChamfers(p,refs,'tube.0',2)).toBeUndefined();
  expect(tubeChamfers(p,refs,'wrong.0',.3)).toBeUndefined();
});

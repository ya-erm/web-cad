import { expect, it } from 'vitest';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';
import { cutAnnulusAtPadTips } from './annularNotches';

const circle=(r:number,z:number,sign:number)=>Array.from({length:4},(_,i)=>{
  const at=(u:number):Vec3=>[r*Math.cos(u*sign*Math.PI/2),r*Math.sin(u*sign*Math.PI/2),z];
  return {from:at(i), via:at(i+.5)};
});
const pad=(x:number,y:number,w:number,h:number,z=2)=>{
  const corners:Vec3[]=[[x,y,z],[x+w,y,z],[x+w,y+h,z],[x,y+h,z]];
  return {loop:corners.map(from=>({from})), sweep:[0,0,1] as Vec3};
};
const ring: Prism={loops:[circle(5,2,1),circle(2,2,-1)],sweep:[0,0,.5],tolerance:.002};
const base: Prism={loops:[circle(6,0,1)],sweep:[0,0,2],tolerance:.001};

it('keeps exact circular arcs and uses pad sides for two independent peripheral notches',()=>{
  const tool={...base,pads:{onEnd:true,patches:[pad(4,-1,1.5,2),pad(-1,4,2,1.5)]}};
  const result=cutAnnulusAtPadTips(ring,tool);
  expect(result?.loops[1]).toBe(ring.loops[1]);
  const wire=result!.loops[0];
  expect(wire.filter(s=>!s.via)).toHaveLength(6);
  expect(wire.filter(s=>s.via).every(({from,via})=>
    Math.abs(Math.hypot(from[0],from[1])-5)<1e-10 && Math.abs(Math.hypot(via![0],via![1])-5)<1e-10)).toBe(true);
  expect(wire.find(s=>Math.abs(s.from[0]-4)<1e-10 && Math.abs(s.from[1]-1)<1e-10)).toBeDefined();
});
it('refuses inner-hole contact, blind cuts, slab intersections, and pads not crossing the outside circle',()=>{
  const tool=(x:number,h=1)=>({...base,pads:{onEnd:true,patches:[{...pad(x,-1,3.2,2),sweep:[0,0,h] as Vec3}]}});
  expect(cutAnnulusAtPadTips(ring,tool(1.9))).toBeUndefined();
  expect(cutAnnulusAtPadTips(ring,tool(4,.25))).toBeUndefined();
  expect(cutAnnulusAtPadTips({...ring,loops:[circle(5,1.9,1),circle(2,1.9,-1)]},tool(4))).toBeUndefined();
  expect(cutAnnulusAtPadTips(ring,tool(6))).toBeUndefined();
});

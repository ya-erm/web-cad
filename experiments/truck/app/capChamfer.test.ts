import { expect,test } from 'vitest';
import { capChamfers } from './capChamfer';
import type { Prism } from './model';
import type { SelRef,Vec3 } from '../../../src/core/types';

const corners:Vec3[]=[[0,0,0],[4,0,0],[4,3,0],[0,3,0]];
const p:Prism={loops:[corners.map(from=>({from}))],sweep:[0,0,8],tolerance:.01};
const edge=(i:number,z:number):SelRef=>{
  const [a,b]=[corners[i],corners[(i+1)%4]];
  const d:Vec3=[b[0]-a[0],b[1]-a[1],0], size=Math.hypot(...d);
  return {kind:'edge',partId:'p.0',index:i,sig:{type:'LINE',center:[(a[0]+b[0])/2,(a[1]+b[1])/2,z],
    dir:[d[0]/size,d[1]/size,0],size,rel:[.5,.5,z/8]}};
};
test('accepts complete authored cap rings, not partial or ambiguous edge matches',()=>{
  const ends=Array.from({length:4},(_,i)=>edge(i,8));
  expect(capChamfers(p,ends,.15)?.bevel).toEqual({start:false,end:true,distance:.15});
  expect(capChamfers(p,[...ends,...Array.from({length:4},(_,i)=>edge(i,0))],.15)?.bevel?.start).toBe(true);
  expect(capChamfers(p,ends.slice(1),.15)).toBeUndefined();
  expect(capChamfers(p,[...ends,ends[0]],.15)).toBeUndefined();
  expect(capChamfers(p,ends,2)).toBeUndefined();
});

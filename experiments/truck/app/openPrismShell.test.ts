import { expect,test } from 'vitest';
import { openPrismShell } from './openPrismShell';
import type { Prism } from './model';
import type { SelRef,Vec3 } from '../../../src/core/types';

test('shells a rounded prism by offsetting its tangent profile, keeping its floor',()=>{
  const q=(x:number,y:number):Vec3=>[x,y,0], k=Math.SQRT2;
  const p:Prism={loops:[[
    {from:q(2,0)},{from:q(8,0),via:q(8+k,2-k)},
    {from:q(10,2)},{from:q(10,6),via:q(8+k,6+k)},
    {from:q(8,8)},{from:q(2,8),via:q(2-k,6+k)},
    {from:q(0,6)},{from:q(0,2),via:q(2-k,2-k)}
  ]],sweep:[0,0,6],tolerance:.002};
  const face:SelRef={kind:'face',partId:'box.0',index:0,sig:{type:'PLANE',center:[5,4,6],normal:[0,0,1],size:80-4*(4-Math.PI)}};
  const out=openPrismShell(p,face,.5);
  expect(out?.slab?.plan.levels).toContain(.5);
  expect(out?.slab?.edits[1]?.part.loops[0].filter(x=>x.via)).toHaveLength(4);
  expect(openPrismShell(p,face,2)).toBeUndefined();
});

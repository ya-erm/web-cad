import { expect, test } from 'vitest';
import { diskOf, revolveStack, unionDisks } from './axisStack';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

const disk = (r:number,z:number,h:number,x=0): Prism => {
  const at=(i:number):Vec3=>[x+r*Math.cos(Math.PI*i/2),r*Math.sin(Math.PI*i/2),z];
  return { loops:[[0,1,2,3].map(i=>({from:at(i),via:at(i+.5)}))], sweep:[0,0,h],tolerance:0.01 };
};

test('unions tangent coaxial disks and adds exact circular-top fillet/chamfer without a mesh',()=>{
 const a=diskOf(disk(4.45,0,.8))!, b=diskOf(disk(3.4,.8,3.7))!;
 const stack=unionDisks(a,b)!;
 expect(stack.bands).toEqual([{low:0,high:.8,radius:4.45},{low:.8,high:4.5,radius:3.4}]);
 expect(unionDisks(a,diskOf(disk(3.4,.8,3.7,1))!)).toBeUndefined();
 expect(unionDisks(a,diskOf(disk(3.4,1,3.7))!)).toBeUndefined();
 const args={partId:'part.0',amount:.6,refs:[{kind:'edge' as const,partId:'part.0',index:5,sig:{type:'CIRCLE',center:[-3.4,0,4.5] as Vec3,radius:3.4,size:Math.PI*6.8}}]};
 const round=revolveStack(stack,{...args,kind:'round'});
 expect(round.revolve?.axisEdge).toBe(true);
 expect(round.loops[0].filter(x=>x.via)).toHaveLength(1);
 expect(revolveStack(stack,{...args,kind:'chamfer'}).loops[0].filter(x=>x.via)).toHaveLength(0);
});

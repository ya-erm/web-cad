import { expect, it } from 'vitest';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';
import { attachOnSlab } from './slabAttachment';
import { editParallelPrism,reframeBox } from './slabBoolean';

const box=(x:number,y:number,w:number,h:number,z:number,d:number):Prism=>({
  loops:[[[x,y,z],[x+w,y,z],[x+w,y+h,z],[x,y+h,z]].map(from=>({from:from as Vec3}))],
  sweep:[0,0,d],tolerance:.001,
});
const ring=(r:number,z:number,s:number)=>Array.from({length:4},(_,i)=>{
  const p=(t:number):Vec3=>[r*Math.cos(t*s*Math.PI/2),r*Math.sin(t*s*Math.PI/2),z];
  return {from:p(i),via:p(i+.5)};
});
const disk=(r:number,z:number,d:number):Prism=>({loops:[ring(r,z,1)],sweep:[0,0,d],tolerance:.001});
it('retains a thin blind floor, annular ledge, and analytically circular side walls',()=>{
  const collar={...disk(2,1,2),loops:[ring(2,1,1),ring(1,1,-1)]};
  const attached=editParallelPrism(box(-4,-3,8,6,0,1),[collar],true)!;
  const drilled=editParallelPrism(attached,[disk(.5,.2,.9)],false)!;
  const p=drilled.slab!.plan;
  expect(p.levels).toEqual([0,.2,1,1.1,3]);
  const shoulder=p.faces.filter(f=>f.level===2&&f.up);
  expect(shoulder.map(f=>f.wires.length).sort()).toEqual([2,2]);
  expect(p.faces.some(f=>f.level===1&&f.up&&f.wires.length===1&&
    f.wires[0].every(i=>!!p.edges[Math.abs(i)-1].via))).toBe(true);
  expect(p.faces.some(f=>f.level===3)).toBe(false);
});
it('splices circle-line intersections without replacing arcs by chords',()=>{
  const p=editParallelPrism(box(-2,-4,4,8,0,1),[disk(3,0,1)],true)!.slab!.plan;
  expect(p.faces).toHaveLength(2);
  const top=p.faces.find(f=>f.up)!;
  expect(top.wires).toHaveLength(1);
  const boundary=top.wires[0].map(i=>p.edges[Math.abs(i)-1]);
  expect(boundary.some(e=>e.via)).toBe(true);
  expect(boundary.some(e=>!e.via)).toBe(true);
  expect(p.points.some(([x,y])=>Math.abs(Math.abs(x)-2)<1e-7&&Math.abs(Math.abs(y)-Math.sqrt(5))<1e-7)).toBe(true);
});

it('reframes a rectangular support onto a perpendicular sweep without changing its eight vertices',()=>{
  const a=box(-2,-4,4,8,.1,1), b=reframeBox(a,[0,-1,0])!;
  const corners=(p:Prism)=>p.loops[0].flatMap(({from})=>[from,from.map((v,i)=>v+p.sweep[i])])
    .map(xs=>xs.map(n=>n.toFixed(6)).join(',')).sort();
  expect(b.sweep).toEqual([0,-8,0]);
  expect(corners(b)).toEqual(corners(a));
  expect(reframeBox(a,[1,1,0])).toBeUndefined();
});

it('certifies a perpendicular rail on one cap and rejects a covered existing hole',()=>{
  const b=editParallelPrism(box(-4,-3,8,6,0,1),[disk(.75,.2,1)],false)!;
  const rail:Prism={loops:[[[3,-2.9,1],[3.5,-2.9,1],[3.5,-2.9,2.3],[3,-2.9,2.3]]
    .map(from=>({from:from as Vec3}))],sweep:[0,1,0],tolerance:.001};
  const p=attachOnSlab(b,[rail]);
  expect(p?.slab?.plan.attachments?.[0].tool).toBe(rail);
  expect(attachOnSlab(p!,[rail])).toBeUndefined();
  expect(attachOnSlab(b,[box(-1.2,-1.2,2.4,2.4,1,.3)])).toBeUndefined();
  expect(attachOnSlab(b,[box(2,2,1,1,1.05,1)])).toBeUndefined();
});

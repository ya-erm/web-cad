import { expect,test } from 'vitest';
import { treatPrismEdges } from './prismEdges';
import type { Prism } from './model';
import type { SelRef,Vec3 } from '../../../src/core/types';

test('matches a resized rectangular prism corner by normalized selection',()=>{
  const points:Vec3[]=[[0,0,3],[10,0,3],[10,8,3],[0,8,3]];
  const box:Prism={loops:[points.map(from=>({from}))],sweep:[0,0,2],tolerance:.002};
  const ref:SelRef={kind:'edge',partId:'box.0',index:0,sig:{type:'LINE',dir:[0,0,1],center:[0,0,0],size:8,rel:[0,0,.5]}};
  expect(treatPrismEdges(box,'box.0',[ref],1,'round').loops[0].filter(x=>x.via)).toHaveLength(1);
  expect(()=>treatPrismEdges(box,'box.0',[{...ref,sig:{...ref.sig,rel:[.5,.5,.5]}}],1,'round')).toThrow();
});

test('rounds both rims of a rectangular frame without closing the opening',()=>{
  const outline=(w:number,h:number):Vec3[]=>[[-w,-h,0],[w,-h,0],[w,h,0],[-w,h,0]];
  const outer=outline(6,5), inner=outline(3,2).reverse();
  const body:Prism={loops:[outer,inner].map(ps=>ps.map(from=>({from}))),sweep:[0,0,2],tolerance:.002};
  const refs=[...outer,...inner].map(([x,y],index):SelRef=>({kind:'edge',partId:'frame.0',index,sig:{
    type:'LINE',dir:[0,0,1],center:[x,y,1],size:2,
  }}));
  const result=treatPrismEdges(body,'frame.0',refs,1,'round');
  expect(result.loops.map(r=>r.filter(e=>e.via).length)).toEqual([4,4]);
  expect(()=>treatPrismEdges(body,'frame.0',refs,3.01,'round')).toThrow();
});

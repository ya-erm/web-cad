import { expect, test } from 'vitest';
import { treatPrismEdges } from './prismEdges';
import type { Prism } from './model';
import type { SelRef, Vec3 } from '../../../src/core/types';

const p: Prism = { loops: [[[0,0,0],[40,0,0],[40,30,0],[0,30,0]].map(from=>({from:from as Vec3}))], sweep:[0,0,12], tolerance:0.02 };
const e: SelRef = { kind:'edge',partId:'f.0',index:0,sig:{type:'LINE',center:[0,0,6],size:12,dir:[0,0,1]} };

test('cuts an exact straight chamfer and creates an exact circular arc for a prismatic fillet',()=>{
 const chamfer=treatPrismEdges(p,'f.0',[e],2,'chamfer').loops[0];
 expect(chamfer[0].from).toEqual([0,2,0]);
 expect(chamfer[1].from).toEqual([2,0,0]);
 expect(chamfer[0].via).toBeUndefined();
 const round=treatPrismEdges(p,'f.0',[e],2,'round').loops[0];
 expect(round[0].via?.[0]).toBeCloseTo(2-Math.sqrt(2),8);
 expect(round[0].via?.[1]).toBeCloseTo(2-Math.sqrt(2),8);
 expect(p.loops[0]).toHaveLength(4);
 expect(()=>treatPrismEdges(p,'f.0',[e],40,'round')).toThrow('слишком велики');
 expect(()=>treatPrismEdges(p,'other.0',[e],2,'round')).toThrow('Ребро');
});

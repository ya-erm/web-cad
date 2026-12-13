import { expect, test } from 'vitest';
import type { AssemblyInstance, AssemblyTab, PartStudioTab } from '../../../src/core/types';
import { demo } from './model';
import { groupBodies, truckAssembly } from './nativeAssembly';

const triangle = () => new Float32Array([0,0,0, 2,0,0, 0,2,0]);
test('STEP solid groups use stable feature IDs and fail closed on ambiguous indexing', () => {
  const studio = demo().tabs[0] as PartStudioTab;
  const [part] = groupBodies(studio, [triangle(),triangle()], [{id:'step.0', count:2}]);
  expect(part.id).toBe('step.0');
  expect(part.positions).toHaveLength(18);
  expect(() => groupBodies(studio,[triangle()],[{id:'',count:1}])).toThrow();
  expect(() => groupBodies(studio,[triangle(),triangle()],[{id:'step.0',count:1}])).toThrow();
});
test('Truck-only placement uses stable body IDs, multiplies nested transforms, and exposes missing sources', async () => {
  const doc = demo(), studio = doc.tabs[0] as PartStudioTab;
  const item = (id:string, partId='step.0'):AssemblyInstance =>
    ({ id, name:id, studioId:studio.id, partId, position:[2,0,0], rotation:[0,0,0] });
  const sub:AssemblyTab = {id:'sub',name:'Nested',type:'assembly', instances:[item('real'),{...item('hidden','hidden.0'),hidden:true},item('missing','absent')]};
  const asm:AssemblyTab = {id:'root',name:'Root',type:'assembly',instances:[{
    ...item('parent'), studioId:'sub', assemblyId:'sub',position:[10,0,0],rotation:[0,0,90]
  }]};
  doc.tabs.push(sub,asm);
  const parts = groupBodies(studio,[triangle()],[{id:'step.0',count:1}]);
  const loaded:string[] = [];
  const result = await truckAssembly(doc,asm,async (s, ids) => {
    loaded.push(s.id);
    expect([...ids].sort()).toEqual(['absent','hidden.0','step.0']);
    return {parts,cached:false};
  });
  expect(loaded).toEqual([studio.id]);
  expect(result.wanted).toBe(2);
  expect(result.shown).toBe(1);
  expect(result.missing).toEqual(['parent / missing']);
  expect([...result.parts[0].positions.slice(0,3)]).toEqual([10,2,0]);
  expect([...parts[0].positions.slice(0,3)]).toEqual([0,0,0]);
  expect(asm.instances[0].position).toEqual([10,0,0]);
});

test('assembly solves connectors supplied by the native source rather than the saved snapshot', async () => {
  const doc=demo(), studio=doc.tabs[0] as PartStudioTab;
  const asm: AssemblyTab = {id:'fastened',name:'Fastened',type:'assembly',instances:[
    {id:'a',name:'A',studioId:studio.id,partId:'one.0',position:[0,0,0],rotation:[0,0,0],fixed:true},
    {id:'b',name:'B',studioId:studio.id,partId:'two.0',position:[50,0,0],rotation:[0,0,0]},
  ],mates:[{id:'mate',name:'Mate',type:'fastened',flip:false,
    a:{instance:'a',connector:{kind:'connector',featureId:'ca'}},
    b:{instance:'b',connector:{kind:'connector',featureId:'cb'}}}]};
  doc.tabs.push(asm);
  const parts=groupBodies(studio,[triangle(),triangle()],[{id:'one.0',count:1},{id:'two.0',count:1}]);
  const use=async () => ({ parts,cached:false,mates:[
    {featureId:'ca',name:'A',owner:'one.0',frame:{origin:[5,0,0] as [number,number,number],normal:[0,0,1] as [number,number,number],xDir:[1,0,0] as [number,number,number],yDir:[0,1,0] as [number,number,number]}},
    {featureId:'cb',name:'B',owner:'two.0',frame:{origin:[0,0,0] as [number,number,number],normal:[0,0,1] as [number,number,number],xDir:[1,0,0] as [number,number,number],yDir:[0,1,0] as [number,number,number]}},
  ]});
  const r=await truckAssembly(doc,asm,use);
  expect(r.failedMates).toEqual([]);
  expect(r.shown).toBe(2);
  expect(r.parts[1].positions[0]).toBeCloseTo(5);
  expect(asm.instances[1].position[0]).toBe(50);
  const missing=await truckAssembly(doc,asm,async()=>({parts,cached:false}));
  expect(missing.failedMates).toEqual(['Fastened: Mate']);
});

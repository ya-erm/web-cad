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
  const sub:AssemblyTab = {id:'sub',name:'Nested',type:'assembly', instances:[item('real'),{...item('hidden'),hidden:true},item('missing','absent')]};
  const asm:AssemblyTab = {id:'root',name:'Root',type:'assembly',instances:[{
    ...item('parent'), studioId:'sub', assemblyId:'sub',position:[10,0,0],rotation:[0,0,90]
  }]};
  doc.tabs.push(sub,asm);
  const parts = groupBodies(studio,[triangle()],[{id:'step.0',count:1}]);
  const loaded:string[] = [];
  const result = await truckAssembly(doc,asm,async s => { loaded.push(s.id); return {parts,cached:false}; });
  expect(loaded).toEqual([studio.id]);
  expect(result.wanted).toBe(2);
  expect(result.shown).toBe(1);
  expect(result.missing).toEqual(['parent / missing']);
  expect([...result.parts[0].positions.slice(0,3)]).toEqual([10,2,0]);
  expect([...parts[0].positions.slice(0,3)]).toEqual([0,0,0]);
  expect(asm.instances[0].position).toEqual([10,0,0]);
});

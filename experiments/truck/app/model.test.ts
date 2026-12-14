import { expect, test } from 'vitest';
import { demo, prepare, timeline } from './model';
import { archiveProject, decodeProject } from '../../../src/core/projectFile';
import type { Feature, PartStudioTab } from '../../../src/core/types';

test('same plan after reading a .webcad archive; converts units and keeps exact arc segments', () => {
  const doc = decodeProject(archiveProject(demo('1.2 cm', true)));
  const studio = doc.tabs[0] as PartStudioTab;
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].sweep).toEqual([0, 0, 12]);
  expect(result.prisms[0].loops).toHaveLength(2);
  expect(result.prisms[0].loops[1]).toHaveLength(4);
  expect(result.prisms[0].loops[1].every((segment) => segment.via)).toBe(true);
});

test('comparison stops at the first unsupported operation, and does not append later bodies', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const modify = { ...studio.features[1], id: 'cut', name: 'Вырез', params: { ...studio.features[1].params, thin: true } } as Feature;
  studio.features.push(modify, { ...studio.features[1], id: 'another' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.prefix).toBe(2);
  expect(result.prisms).toHaveLength(1);
  expect(result.issues.map((r) => r.feature)).toEqual(['3. Вырез']);
  studio.rollback = 2;
  expect(prepare(timeline(studio), doc.units).issues).toEqual([]);
});

test.each([
  ['0 mm', false, false, 'blind', 0, 12],
  ['0.7 cm', false, false, 'blind', 7, 12],
  ['0.7 cm', true, false, 'blind', -7, 12],
  ['0.7 cm', false, true, 'blind', -7, -12],
  ['0.7 cm', true, true, 'symmetric', 13, -12],
] as const)('matches start distance and direction: %s %s %s %s', (startDistance, startFlip, flip, endType, z, sweepZ) => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  Object.assign(extrusion.params, { startOffset: true, startType: 'blind', startDistance, startFlip, flip, endType });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].sweep[2]).toBe(sweepZ);
  expect(result.prisms[0].loops[0].every((segment) => segment.from[2] === z)).toBe(true);
});

test('refuses entity-based start instead of silently placing the prism on the sketch plane', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  Object.assign(extrusion.params, { startOffset: true, startType: 'entity' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.prisms).toEqual([]);
  expect(result.prefix).toBe(1);
  expect(result.issues[0].reason).toContain('плоскости');
});

test('evaluates a variable in the starting offset', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const extrusion = studio.features[1];
  if (extrusion.type !== 'extrude') throw Error('Expected an extrusion');
  studio.features.unshift({
    id: 'var-start', type: 'variable', name: 'Offset',
    params: { name: 'lift', value: '2 mm', varType: 'length', description: '' },
  });
  Object.assign(extrusion.params, { startOffset: true, startType: 'blind', startDistance: '#lift + 1 mm' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].loops[0][0].from[2]).toBe(3);
});

test('prepares offset planes and two-direction extrusions', () => {
  const doc = demo();
  const studio = doc.tabs[0] as PartStudioTab;
  const [sk, ex] = studio.features;
  if (sk.type !== 'sketch' || ex.type !== 'extrude') throw Error('Bad demo');
  studio.features.unshift({
    id: 'shift', type: 'plane', name: 'Shift',
    params: { planeType: 'offset', refs: [{ kind: 'plane', planeId: 'top' }], offset: '5 mm', angle: '', flip: false, size: '' },
  });
  sk.params.plane = { kind: 'feature', featureId: 'shift' };
  Object.assign(ex.params, { secondEnd: true, endType2: 'blind', depth: '9 mm', depth2: '2 mm' });
  const result = prepare(timeline(studio), doc.units);
  expect(result.issues).toEqual([]);
  expect(result.prisms[0].loops[0][0].from[2]).toBe(3);
  expect(result.prisms[0].sweep[2]).toBe(11);
});

test('drills both independent plates and leaves a separated plate intact', () => {
  const d=demo(), studio=d.tabs[0] as PartStudioTab;
  const [sk, ex]=studio.features;
  if(sk.type!=='sketch'||ex.type!=='extrude')throw Error('Bad fixture');
  const plate=(id:string,z:number):Feature=>({...ex,id,params:{...ex.params,
    startOffset:true,startType:'blind',startDistance:`${z} mm`,startFlip:false}});
  studio.features.push(plate('upper',14),plate('spare',30));
  studio.features.push(
    {...sk,id:'holes',params:{...sk.params,entities:[
      {type:'point',id:'center',x:10,y:10},{type:'circle',id:'drill',r:1,c:'center'}
    ]}},
    {...ex,id:'cut',params:{...ex.params,op:'remove',depth:'28 mm',mergeAll:true,parts:[],
      startOffset:true,startType:'blind',startDistance:'1 mm',startFlip:true,
      profiles:[{kind:'region',sketchId:'holes',key:{ents:['drill'],pt:[10,10]}}]
    }},
  );
  const r=prepare(timeline(studio),d.units);
  expect(r.issues).toEqual([]);
  expect(r.commands.map(c=>c.id)).toEqual(['extrude','upper','spare']);
  expect(r.prisms.map(p=>p.loops.length)).toEqual([2,2,1]);
  expect(r.prisms.slice(0,2).every(p=>p.loops[1].every(e=>e.via))).toBe(true);
});

test('unused unsupported sketch does not prevent already modeled solids from opening',()=>{
  const doc=demo(), studio=doc.tabs[0] as PartStudioTab;
  const [sk, ex]=studio.features;
  if(sk.type!=='sketch'||ex.type!=='extrude')throw Error('Bad fixture');
  studio.features.push({...sk,id:'annotation-sketch',params:{...sk.params,entities:[
    {type:'unsupportedAnnotation'} as unknown as typeof sk.params.entities[number]
  ]}});
  expect(prepare(timeline(studio),doc.units).issues).toEqual([]);
  studio.features.push({...ex,id:'consume-annotation',params:{...ex.params,profiles:[
    {kind:'region',sketchId:'annotation-sketch',key:{ents:[],pt:[0,0]}}
  ]}});
  expect(prepare(timeline(studio),doc.units).issues[0]?.reason).toContain('не поддерживаются');
});

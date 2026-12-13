import { expect,it,vi } from 'vitest';
import type {AssemblyInstance,AssemblyTab} from '../../../src/core/types';
import type {PartMesh,BuildResult} from '../../../src/kernel/protocol';
import { demo } from './model';
import { modelTabs, Reference } from './reference';

const { build }=vi.hoisted(()=>({build:vi.fn()}));
vi.mock('../../../src/kernel/client',()=>({KernelClient:class{
  ready=async()=>undefined;
  build=build;
  dispose=()=>undefined;
}}));
function mesh():PartMesh{
  return {id:'p1',name:'Part',color:'#112233',hidden:false,positions:new Float32Array([0,0,0, 2,0,0, 0,2,0]),
    normals:new Float32Array(9),indices:new Uint32Array([0,1,2]),faceRanges:new Int32Array([0,3]),edgePositions:new Float32Array(),
    edgeRanges:new Int32Array(),vertices:new Float32Array(),faces:[],edges:[],bbox:[[0,0,0],[2,2,0]]};
}
it('builds nested configured instances, counts visible missing parts and reuses immutable source results',async()=>{
  const doc=demo();
  const ps=doc.tabs[0];
  const item=(id:string,partId='p1'):AssemblyInstance=>({id,name:id,studioId:ps.id,partId,position:[2,0,0],rotation:[0,0,0]});
  const sub:AssemblyTab={id:'sub',name:'Sub',type:'assembly',instances:[
    item('visible'),{...item('hidden'),hidden:true},item('missing','not-a-part'),
  ]};
  const asm:AssemblyTab={id:'top',name:'Root',type:'assembly',instances:[
    {...item('parent',''),studioId:'sub',assemblyId:'sub',position:[10,0,0],rotation:[0,0,90]},
    {...item('variant'),configuration:{which:'b'}},
  ]};
  doc.tabs.push(sub,asm);
  const result:BuildResult={type:'build',reqId:1,parts:[mesh()],sketches:[],planes:[],curves:[],mates:[],partOrder:['p1'],statuses:{},timeMs:1};
  build.mockClear();build.mockImplementation(async()=>({...result,parts:[mesh()]}));
  const ref=new Reference(doc,[]);
  try{
    const a=await ref.build(asm);
    expect(modelTabs(doc).map(t=>t.id)).toEqual([ps.id,'sub','top']);
    expect(a.wanted).toBe(3);expect(a.shown).toBe(2);
    expect(a.missing).toEqual(['parent / missing']);
    expect(a.parts.map(p=>p.id)).toEqual(['parent/visible','variant']);
    expect(Array.from(a.parts[0].positions.slice(0,3))).toEqual([10,2,0]);
    expect(a.cached).toBe(false);
    const b=await ref.build(asm);
    expect(b.cached).toBe(true);
    expect(build.mock.calls.map(c=>c[0])).toEqual([`ref:${ps.id}`,`ref:${ps.id}#which=b`]);
    expect(asm.instances[0].position).toEqual([10,0,0]);
  }finally{ref.dispose();}
});

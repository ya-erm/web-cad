import { expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { emptyDocument, openHeadless } from './headless';
import { documentTabs, removeTab, type DeleteTabOp } from './tabs';
import { needsDocument } from './document';

const wasm = fileURLToPath(new URL('../../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url));
const start = () => openHeadless(emptyDocument('Pipeline'), wasm);

it('deletes an unused studio from the assembly, then the active sheet and assembly', async () => {
  const s = await start();
  const id = s.doc.activeTab;
  expect(needsDocument([{op:'deleteTab',id}])).toBe(true);
  const result = await s.run([
    {op:'studio',name:'Pipe'}, {op:'sketch',shapes:[{type:'circle',r:12},{type:'circle',r:10}]},
    {op:'extrude',depth:56}, {op:'assembly',name:'Route'}, {op:'insert',part:'Part 1',studio:'Pipe'},
    {op:'deleteTab',name:'Part Studio 1'},
  ]);
  expect(result.ok,result.error).toBe(true);
  expect(result.removed).toEqual(['Part Studio 1']);
  expect(result.removedTabs).toEqual([{id,name:'Part Studio 1',type:'partStudio'}]);
  const state = await s.state();
  expect(state.tabs.map(t => [t.name,t.active,t.usedBy])).toEqual([['Pipe',false,['Route']],['Route',true,[]]]);
  expect('assembly' in state && state.assembly.instances).toHaveLength(1);
  expect((await s.run([{op:'drawing',name:'Sheet'}])).ok).toBe(true);
  expect((await s.run([{op:'deleteTab',id:s.doc.activeTab}])).ok).toBe(true);
  expect(s.doc.activeTab).toBe(state.tabs[0].id);
  expect((await s.run([{op:'deleteTab',name:'Route'}])).ok).toBe(true);
  expect((await s.run([{op:'deleteTab',name:'Pipe'}])).applied).toBe(false);
  expect(s.doc.tabs).toHaveLength(1);
});

it('refuses missing and ambiguous selectors, and rolls a failed batch back', async () => {
  const s = await start();
  const before = s.doc;
  const r = await s.run([{op:'studio',name:'Second'}, {op:'deleteTab',id:before.activeTab}, {op:'deleteTab',name:'Missing'}]);
  expect(r.error).toMatch(/op #2 .*deleteTab/);
  expect(r.removed).toEqual([]);
  expect(r.removedTabs).toBeUndefined();
  expect(s.doc).toBe(before);
  const doc = {...before, tabs:[...before.tabs,{...before.tabs[0],id:'second'}]};
  for (const target of [{},{id:''},{name:' '},{id:'second',name:'Part Studio 1'},{name:'Part Studio 1'},{name:'part studio 1'}]) {
    expect(() => removeTab(doc,{op:'deleteTab',...target} as DeleteTabOp)).toThrow();
  }
  expect(removeTab(doc,{op:'deleteTab',id:'second'}).doc.tabs).toEqual(before.tabs);
});

it('protects live derived sources, assemblies, subassemblies, drawing views and bills of materials', async () => {
  const s = await start();
  const setup = await s.run([
    {op:'sketch',shapes:[{type:'circle',r:3}]}, {op:'extrude',depth:5},
    {op:'studio',name:'Linked'}, {op:'derived',studio:'Part Studio 1'},
    {op:'assembly',name:'Sub'}, {op:'insert',part:'Part 1',studio:'Part Studio 1'},
    {op:'assembly',name:'Main'}, {op:'insert',assembly:'Sub'},
    {op:'drawing',name:'Plan',of:'Part Studio 1'}, {op:'bom',assembly:'Main'},
  ]);
  expect(setup.ok,setup.error).toBe(true);
  const before = s.doc;
  expect(documentTabs(before)[0].usedBy).toEqual(['Linked','Sub','Plan']);
  for (const [name,user] of [['Part Studio 1','Linked'],['Sub','Main'],['Main','Plan']]) {
    const result = await s.run([{op:'deleteTab',name}]);
    expect(result.error).toContain(user);
    expect(result.applied).toBe(false);
    expect(s.doc).toBe(before);
  }
  expect((await s.run([{op:'deleteTab',name:'Plan'}, {op:'deleteTab',name:'Main'}, {op:'deleteTab',name:'Sub'}])).ok).toBe(true);
});

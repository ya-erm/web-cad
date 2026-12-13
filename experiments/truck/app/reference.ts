import type { AssemblyTab, CadDocument, PartStudioTab, ProjectVersion } from '../../../src/core/types';
import { configuredFeatures, sourceKey, variantStudio } from '../../../src/core/config';
import { buildDerivedSources, registerLinks, setVersionSnapshot } from '../../../src/core/derived';
import { KernelClient } from '../../../src/kernel/client';
import type { BuildResult, PartMesh } from '../../../src/kernel/protocol';
import { composeAssembly, type AssemblySources } from '../../../src/assembly/compose';
import { usedTabs, expandAssembly } from '../../../src/assembly/expand';
import { applySolve } from '../../../src/assembly/mates';

export type ModelTab = PartStudioTab | AssemblyTab;
export type ReferenceResult = {
  parts: PartMesh[]; prepMs: number; cached: boolean; failures: string[];
  wanted?: number; shown?: number; missing: string[]; failedMates: string[];
};
const palette = ['#a9bfd6','#d8c3a1','#a8c99e','#b3a8d6','#9fcfcc','#d9c27a'];

export function modelTabs(doc: CadDocument): ModelTab[] {
  return doc.tabs.filter((t): t is ModelTab => t.type === 'partStudio' || t.type === 'assembly');
}

/** The same feature builder and assembly solver as ordinary WebCAD, without ever saving the input or a copy. */
export class Reference {
  private readonly client = new KernelClient();
  private readonly cache = new Map<string, BuildResult>();
  private readonly derived = new Set<string>();

  private readonly doc: CadDocument;
  constructor(doc: CadDocument, versions: ProjectVersion[]) {
    this.doc=doc;
    registerLinks(doc.tabs);
    for (const v of versions) if (v?.id && Array.isArray(v.tabs) && v.units) setVersionSnapshot(v.id,v);
  }

  dispose() { this.client.dispose(); this.cache.clear(); this.derived.clear(); }

  private async studio(tab: PartStudioTab) {
    const cached = this.cache.get(tab.id);
    if (cached) return cached;
    const upTo = tab.rollback ?? tab.features.length;
    const prep = await buildDerivedSources(this.doc, tab.id, configuredFeatures(tab).slice(0,upTo),
      id => `ref:derived:${id}`, async (source, features, units) => {
        if (this.derived.has(source.id)) return;
        await this.client.build(`ref:derived:${source.id}`, {units,features,upTo:features.length,partMeta:source.parts,meshless:true});
        this.derived.add(source.id);
      });
    const out = await this.client.build(`ref:${tab.id}`, { units:this.doc.units,features:prep,upTo,partMeta:tab.parts });
    for (const p of out.parts)
      if (!tab.parts[p.id]?.color && !p.derived && !p.importedColor) p.color=palette[Math.max(0,out.partOrder.indexOf(p.id))%palette.length];
    this.cache.set(tab.id,out);
    return out;
  }

  async build(tab: ModelTab): Promise<ReferenceResult> {
    await this.client.ready();
    const t0=performance.now(), failures:string[]=[];
    const collect = (studio:PartStudioTab,res:BuildResult) => {
      for(const [id,st] of Object.entries(res.statuses)) if(!st.ok)
        failures.push(`${studio.name} / ${studio.features.find(f=>f.id===id)?.name??id}: ${st.error??'ошибка построения'}`);
    };
    if(tab.type==='partStudio'){
      const cached=this.cache.has(tab.id), r=await this.studio(tab);
      collect(tab,r);
      return {parts:r.parts.filter(p=>!p.hidden),prepMs:performance.now()-t0,cached,failures,missing:[],failedMates:[]};
    }
    const sources:AssemblySources=new Map();
    const {studios,subs,variants}=usedTabs(this.doc.tabs,tab);
    const failedMates:string[]=[];
    let cached=true;
    const add=async (studio:PartStudioTab,key=studio.id)=>{
      if(!this.cache.has(studio.id))cached=false;
      const r=await this.studio(studio);
      collect(studio,r);
      sources.set(key,{parts:new Map(r.parts.map(p=>[p.id,p])),mates:r.mates??[]});
    };
    for(const id of studios){
      const studio=this.doc.tabs.find((t):t is PartStudioTab=>t.id===id&&t.type==='partStudio');
      if(studio)await add(studio);
    }
    for(const v of variants){
      const studio=this.doc.tabs.find((t):t is PartStudioTab=>t.id===v.studioId&&t.type==='partStudio');
      if(studio)await add(variantStudio(studio,v.configuration),sourceKey(v));
    }
    // Solve the deepest subassemblies first, without changing the document.
    for(const sub of subs){
      const solved=structuredClone(sub);
      failedMates.push(...applySolve(solved,sources).map(id=>`${sub.name}: ${id}`));
      sources.set(sub.id,{parts:new Map(),mates:[],assembly:solved});
    }
    const solved=structuredClone(tab);
    failedMates.push(...applySolve(solved,sources));
    const expected=expandAssembly(solved,sources).instances.filter(i=>!i.hidden);
    const {build,missing}=composeAssembly(solved,sources);
    const parts=build.parts.filter(p=>!p.hidden);
    const visible=new Set(expected.map(i=>i.id));
    const byId=new Map(expected.map(i=>[i.id,i.name]));
    return {parts,prepMs:performance.now()-t0,cached,failures,missing:missing.filter(id=>visible.has(id)||!id.includes('/')).map(id=>byId.get(id)??id),
      wanted:expected.length,shown:parts.length,failedMates};
  }
}

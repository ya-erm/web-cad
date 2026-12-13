import type { Feature } from '../../../src/core/types';
import type { Command } from './model';

type ImportSource=Extract<Command,{kind:'import'|'composite'}>;

/** A broken STEP resource must not hide successfully rebuilt independent
 * resources. Keep every composite together with all its input bodies and
 * reject timelines that can change geometry elsewhere. */
export function independentImports(features: Feature[], commands: Command[]): ImportSource[][] | undefined {
  const active=features.filter(f=>!f.suppressed);
  if(active.some(f=>f.type!=='import' && f.type!=='mateConnector' && f.type!=='compositePart'))return;
  const geometry=active.filter(f=>f.type!=='mateConnector');
  const groups=new Map<string,Set<ImportSource>>();
  const sources=new Set<Set<ImportSource>>();
  if(commands.length!==geometry.length || commands.some((c,i)=>c.id!==geometry[i].id))return;
  for(const c of commands){
    if(c.kind==='import'){
      const group=new Set<ImportSource>([c]);
      groups.set(c.id,group);sources.add(group);
    }else if(c.kind==='composite'){
      const members=c.members.map(id=>groups.get(id.slice(0,id.lastIndexOf('.'))));
      if(!members.length || members.some(x=>x===undefined))return;
      const merge=new Set(members as Set<ImportSource>[]);
      const group=new Set<ImportSource>([...merge].flatMap(g=>[...g]));
      group.add(c);
      for(const old of merge)sources.delete(old);
      for(const command of group)groups.set(command.id,group);
      sources.add(group);
    }else return;
  }
  if(sources.size<2)return;
  return [...sources].map(g=>[...g].sort((a,b)=>a.index-b.index));
}

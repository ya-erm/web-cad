import { v3 } from '../../../src/core/math';
import type { Vec2, Vec3 } from '../../../src/core/types';
import { rectangle } from './axialCut';
import { arrangement, contains, curve, geomEps, rings } from './planarArrangement';
import type { Prism } from './model';
import type { SlabAttachment } from './slabAttachment';

export type SlabPlan={
  normal:Vec3; levels:number[]; points:Vec3[];
  edges:{nodes:[number,number];via?:Vec3}[];
  walls:{layer:number;edge:number}[];
  faces:{level:number;up:boolean;wires:number[][]}[];
  attachments?:SlabAttachment[];
};
export type SlabEdit={part:Prism; add:boolean};
const e=geomEps;

/** A plain box has an exact extrusion in any of its three axes. This
 * handles perpendicular tools without resampling or changing the box. */
export function reframeBox(box:Prism,direction:Vec3):Prism|undefined {
  const r=rectangle(box);
  if(!r||box.bevel||box.slab)return;
  const w=v3.norm(direction);
  if(!direction.every(Number.isFinite)||v3.len(w)<.999)return;
  const axes=[v3.norm(v3.sub(r[1].from,r[0].from)),v3.norm(v3.sub(r[2].from,r[1].from)),v3.norm(box.sweep)];
  if(!axes.some(a=>v3.len(v3.cross(w,a))<=e))return;
  const x=axes.find(a=>Math.abs(v3.dot(a,w))<=e);
  if(!x)return;
  const y=v3.cross(w,x), origin=r[0].from;
  const corners=r.flatMap(({from})=>[from,v3.add(from,box.sweep)]).map(p=>v3.sub(p,origin));
  const ext=(a:Vec3)=>{
    const xs=corners.map(p=>v3.dot(p,a));
    return [Math.min(...xs),Math.max(...xs)];
  };
  const [a,b]=ext(x),[c,d]=ext(y),[z,hi]=ext(w);
  const at=(u:number,v:number)=>v3.add(origin,v3.add(v3.scale(w,z),v3.add(v3.scale(x,u),v3.scale(y,v))));
  return {...box,loops:[[at(a,c),at(b,c),at(b,d),at(a,d)].map(from=>({from}))],sweep:v3.scale(w,hi-z)};
}

export function editParallelPrism(base:Prism, tools:Prism[], add:boolean) {
  const simple=(p:Prism)=>!p.revolve&&!p.bevel&&!p.pocket&&!p.pads&&!p.slots&&!p.slab&&!p.csg;
  if(base.slab?.plan.attachments?.length || !tools.length || (!base.slab&&!simple(base)) || tools.some(p=>!simple(p)))return;
  if(!base.slab && v3.len(v3.cross(v3.norm(base.sweep),v3.norm(tools[0].sweep)))>e){
    const reoriented=reframeBox(base,tools[0].sweep);
    if(reoriented)base=reoriented;
  }
  const edits=[...(base.slab?.edits??[{part:base,add:true}]),...tools.map(part=>({part,add}))];
  // Bounded support for via arrays on a single extruded section.
  if(edits.length>64 || edits.reduce((n,{part})=>n+part.loops.reduce((m,l)=>m+l.length,0),0)>512)return;
  const normal=v3.norm(base.sweep);
  if(!normal.every(Number.isFinite)||v3.len(normal)<.999)return;
  const origin=base.loops[0]?.[0]?.from;
  if(!origin || !base.loops[0][1])return;
  const u=v3.norm(v3.sub(base.loops[0][1].from,origin)),v=v3.cross(normal,u);
  if(!u.every(Number.isFinite)||v3.len(v)<.999||Math.abs(v3.dot(normal,u))>e)return;
  const axial=(p:Vec3)=>v3.dot(v3.sub(p,origin),normal);
  const flat=(p:Vec3):Vec2=>[v3.dot(v3.sub(p,origin),u),v3.dot(v3.sub(p,origin),v)];
  const lift=(p:Vec2)=>v3.add(origin,v3.add(v3.scale(u,p[0]),v3.scale(v,p[1])));
  const profiles=edits.map(({part:p,add})=>{
    if(!p.loops.length||p.loops.some(l=>l.length<2)||v3.len(v3.cross(normal,p.sweep))>e)
      throw Error('Incompatible slab profile');
    const z=axial(p.loops[0][0].from), b=z+v3.dot(normal,p.sweep);
    if(!Number.isFinite(z)||!Number.isFinite(b)||Math.abs(z-b)<=e)throw Error('Degenerate slab thickness');
    const curves=p.loops.flatMap(l=>l.map(({from,via},i)=>{
      if(Math.abs(axial(from)-z)>e || via&&Math.abs(axial(via)-z)>e)throw Error('Non-planar slab profile');
      return curve(flat(from),flat(l[(i+1)%l.length].from),via?flat(via):undefined);
    }));
    return {lo:Math.min(z,b),hi:Math.max(z,b),curves,add};
  });
  const sorted=profiles.flatMap(p=>[p.lo,p.hi]).sort((a,b)=>a-b);
  const levels=sorted.filter((z,i)=>!i|| z-sorted[i-1]>e);
  const {points,pieces}=arrangement(profiles.flatMap(p=>p.curves));
  const at=levels.slice(1).map((z,i)=>(z+levels[i])/2);
  const status=(inside:boolean[])=>at.map(z=>{
    let material=false;
    for(let i=0;i<profiles.length;i++){
      const p=profiles[i];
      if(z>p.lo&&z<p.hi&&inside[i])material=p.add;
    }
    return material;
  });
  const lr=pieces.map(p=>[status(profiles.map(s=>contains(s.curves,p.a))),status(profiles.map(s=>contains(s.curves,p.b)))]);
  const walls:SlabPlan['walls']=[];
  for(let j=0;j<at.length;j++)for(let i=0;i<lr.length;i++){
    const [l,r]=lr[i];
    if(l[j]!==r[j])walls.push({layer:j,edge:l[j]?i+1:-i-1});
  }
  const faces:SlabPlan['faces']=[];
  for(let j=0;j<levels.length;j++)for(const up of [true,false]){
    const selected:number[]=[];
    for(let i=0;i<lr.length;i++){
      const [l,r]=lr[i], exposed=(v:boolean[])=>!!v[up?j-1:j]&&!v[up?j:j-1];
      const a=exposed(l),b=exposed(r);
      if(a!==b)selected.push(a?i+1:-i-1);
    }
    for(const wires of rings(pieces,selected))faces.push({level:j,up,wires});
  }
  if(!walls.length||!faces.length||walls.length+faces.length>8000)throw Error('Invalid slab shell size');
  const plan:SlabPlan={normal,levels,points:points.map(lift),
    edges:pieces.map(p=>({nodes:p.nodes,via:p.via?lift(p.via):undefined})),walls,faces};
  return {...base,tolerance:Math.min(base.tolerance,...tools.map(t=>t.tolerance)),slab:{edits,plan}};
}

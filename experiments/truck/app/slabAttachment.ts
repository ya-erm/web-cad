import { v3 } from '../../../src/core/math';
import type { Vec2,Vec3 } from '../../../src/core/types';
import { rectangle } from './axialCut';
import { contains, curve, geomEps, meet } from './planarArrangement';
import { isolated, projection } from './stampedLead';
import type { Prism } from './model';

export type SlabAttachment={ cap:number; tool:Prism };
const e=geomEps;

/** A prism whose entire volume is on the empty side of a slab cap can
 * share one exactly coplanar, strictly interior rectangular contact. */
export function attachOnSlab(base:Prism, tools:Prism[]):Prism|undefined {
  const slab=base.slab;
  if(!slab||!tools.length||(slab.plan.attachments?.length??0)+tools.length>24)return;
  const {plan}=slab;
  const n=plan.normal,origin=plan.points[0];
  if(!origin||!plan.points[1])return;
  const frame=v3.sub(plan.points[1],origin), u=v3.norm(frame),v=v3.cross(n,u);
  if(v3.len(v)<.999 || Math.abs(v3.dot(n,u))>e)return;
  const xy=(p:Vec3):Vec2=>[v3.dot(v3.sub(p,origin),u),v3.dot(v3.sub(p,origin),v)];
  const plane=v3.dot(origin,n);
  const next=[...(plan.attachments??[])];
  for(const tool of tools){
    if(tool.slab||tool.csg||tool.pocket||tool.slots||tool.pads||tool.bevel||tool.revolve||tool.loops.length!==1)return;
    if(next.some(a=>!isolated(a.tool,tool)))return;
    const [lo,hi]=projection(tool,n);
    if(!Number.isFinite(lo)||!Number.isFinite(hi)||hi-lo<e)return;
    let foot:Vec3[]|undefined;
    if(Math.abs(v3.dot(tool.sweep,n))<=e){
      const profile=tool.loops[0];
      const boundary=profile.flatMap(({from,via},i)=>{
        const to=profile[(i+1)%profile.length].from;
        return !via&&Math.abs(v3.dot(from,n)-lo)<e&&Math.abs(v3.dot(to,n)-lo)<e?[[from,to]]:[];
      });
      if(boundary.length===1){
        const [a,b]=boundary[0], s=tool.sweep;
        if(Math.abs(v3.dot(v3.norm(v3.sub(b,a)),v3.norm(s)))<=e)
          foot=[a,b,v3.add(b,s),v3.add(a,s)];
      }
    }else{
      const rect=rectangle(tool);
      if(rect&&v3.len(v3.cross(v3.norm(tool.sweep),n))<=e){
        foot=rect.map(({from})=>v3.dot(tool.sweep,n)>0?from:v3.add(from,tool.sweep));
      }
    }
    if(!foot)return;
    const f=foot.map(xy), wall=f.map((p,i)=>curve(p,f[(i+1)%f.length]));
    const candidates=plan.faces.map((cap,i)=>({cap,i})).filter(({cap})=>
      cap.up&&Math.abs(plan.levels[cap.level]+plane-lo)<e);
    const certified=candidates.filter(({cap})=>{
      const edges=cap.wires.flatMap(w=>w.map(id=>{
        const q=plan.edges[Math.abs(id)-1];
        return curve(xy(plan.points[q.nodes[0]]),xy(plan.points[q.nodes[1]]),q.via?xy(q.via):undefined);
      }));
      return f.every(p=>contains(edges,p))&&!wall.some(a=>edges.some(b=>meet(a,b)))&&
        !edges.some(c=>contains(wall,c.a));
    });
    if(certified.length!==1)return;
    next.push({cap:certified[0].i,tool});
  }
  return {...base,tolerance:Math.min(base.tolerance,...tools.map(t=>t.tolerance)),
    slab:{...slab,plan:{...plan,attachments:next}}};
}

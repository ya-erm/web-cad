import { v3 } from '../../../src/core/math';
import type { Vec3 } from '../../../src/core/types';
import { circle } from './axialCut';
import { capContains, separate } from './capPads';
import type { Prism } from './model';

const eps=1e-7;

/** Cut sockets at the lower cap only where a straight tool tip enters
 * at right angles. A stamp or taper outside the body is not used as the
 * cutting footprint. Keep existing cap recesses and all source tools. */
export function leadSockets(base:Prism, tools:Prism[]):Prism|undefined {
  if (base.revolve || base.bevel || base.slots || base.slab || base.csg || base.loops.length!==1 ||
      base.pads && !base.pads.onEnd || !tools.length || tools.length>16) return;
  const d=v3.len(base.sweep);
  if (!Number.isFinite(d) || d<=eps) return;
  const n=v3.scale(base.sweep,1/d), p=base.loops[0][0].from;
  const at=(q:Vec3)=>v3.dot(v3.sub(q,p),n);
  const project=(q:Vec3)=>v3.sub(q,v3.scale(n,at(q)));
  const contains=capContains(base.loops[0],n);
  if(!contains)return;
  const opening=base.pocket&&!base.pocket.onEnd?circle(base.pocket.floor,n):undefined;
  if(base.pocket&&!base.pocket.onEnd&&!opening)return;
  const footprints:Vec3[][]=[];
  const slots:NonNullable<Prism['slots']>=[];
  for (const tool of tools) {
    if(tool.revolve || tool.bevel || tool.pocket || tool.pads || tool.slots || tool.slab || tool.csg || tool.loops.length!==1) return;
    const loop=tool.loops[0], s=tool.sweep;
    if(loop.length<4 || loop.some(e=>e.via || !e.from.every(Number.isFinite)) ||
       !s.every(Number.isFinite) || v3.len(s)<=eps || Math.abs(v3.dot(s,n))>eps)return;
    const heights=loop.map(e=>at(e.from)), h=Math.max(...heights);
    if(h<=eps || h>=d-eps || base.pocket?.onEnd && h>=at(base.pocket.floor[0].from)-eps)return;
    const i=heights.findIndex((z,i)=>Math.abs(z-h)<=eps&&Math.abs(heights[(i+1)%heights.length]-h)<=eps);
    if(i<0)return;
    const j=(i+1)%loop.length, k=(i+loop.length-1)%loop.length, l=(j+1)%loop.length;
    if(heights.some((z,a)=>a!==i&&a!==j&&z>=-eps))return;
    const a=loop[i].from,b=loop[j].from;const edge=v3.sub(b,a);
    if(v3.len(edge)<=eps || Math.abs(v3.dot(v3.norm(edge),v3.norm(s)))>eps ||
       v3.len(v3.sub(project(a),project(loop[k].from)))>eps ||
       v3.len(v3.sub(project(b),project(loop[l].from)))>eps)return;
    const floor=[a,b,v3.add(b,s),v3.add(a,s)],foot=floor.map(project);
    if(foot.some(q=>!contains(q)) || footprints.some(f=>!separate(f,foot,n)))return;
    if(opening){
      const center=project(opening.center);
      const w=v3.len(edge), thick=v3.len(s);
      const x=v3.scale(edge,1/w), y=v3.scale(s,1/thick), off=v3.sub(center,foot[0]);
      const xy=[v3.dot(off,x),v3.dot(off,y)];
      const nearest=[Math.max(0,Math.min(w,xy[0])),Math.max(0,Math.min(thick,xy[1]))];
      if(Math.hypot(xy[0]-nearest[0],xy[1]-nearest[1])<=opening.radius+eps)return;
    }
    footprints.push(foot);
    slots.push({floor:floor.map(from=>({from})),sweep:v3.scale(n,-h),onEnd:false});
  }
  return {...base,slots,tolerance:Math.min(base.tolerance,...tools.map(t=>t.tolerance))};
}

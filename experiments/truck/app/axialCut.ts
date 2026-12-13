import { v3 } from '../../../src/core/math';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

type Trim = Prism['loops'][number];
type Circle = { center: Vec3; radius: number };
const eps = 1e-7;
const finite = (p: Vec3) => p.every(Number.isFinite);

// The sketch planner emits a full circle as four exact quarter arcs.
function circle(loop: Trim, axis: Vec3): Circle | undefined {
  if (loop.length!==4 || loop.some(e=>!e.via || !finite(e.from) || !finite(e.via))) return;
  const center=v3.lerp(loop[0].from,loop[2].from,0.5);
  const vectors=loop.map(e=>v3.sub(e.from,center));
  const radius=v3.len(vectors[0]);
  if(radius<1e-6) return;
  const tol=eps*Math.max(1,radius);
  let sign=0;
  for(let i=0;i<4;i++){
    const a=vectors[i], b=vectors[(i+1)%4];
    if(Math.abs(v3.dot(a,axis))>tol || Math.abs(v3.len(a)-radius)>tol ||
        Math.abs(v3.dot(a,b))>tol*radius) return;
    const turn=Math.sign(v3.dot(v3.cross(a,b),axis));
    if(!turn || sign&&turn!==sign) return;
    sign=turn;
    const mid=v3.add(center,v3.scale(v3.norm(v3.add(a,b)),radius));
    if(v3.dist(loop[i].via!,mid)>tol)return;
  }
  return {center,radius};
}

export function coaxialThroughCut(base: Prism, cutters: Prism[]): Prism | undefined {
  if(base.revolve || base.pocket || !cutters.length || !base.loops.length || !finite(base.sweep)) return;
  const depth=v3.len(base.sweep);
  if(depth<eps) return;
  const axis=v3.scale(base.sweep,1/depth);
  const outline=base.loops[0];
  if(outline.length<3 || outline.some(s=>s.via || !finite(s.from)))return;
  const origin=outline[0].from;
  const x=v3.norm(v3.sub(outline[1].from,origin));
  if(!finite(x) || v3.len(x)<0.999 || Math.abs(v3.dot(x,axis))>eps)return;
  const y=v3.cross(axis,x);
  let sign=0;
  const walls: {point:Vec3; inward:Vec3}[]=[];
  for(let i=0;i<outline.length;i++){
    const point=outline[i].from,next=outline[(i+1)%outline.length].from;
    const d=v3.sub(next,point), len=v3.len(d);
    if(len<eps || Math.abs(v3.dot(v3.sub(point,origin),axis))>eps)return;
    const turn=Math.sign(v3.dot(v3.cross(d,v3.sub(outline[(i+2)%outline.length].from,next)),axis));
    if(!turn || sign&&turn!==sign)return;
    sign=turn;
    const inward=v3.scale(v3.cross(axis,d),sign/len);
    walls.push({point,inward});
  }
  // Reject even self-intersecting loops with consistently signed local turns.
  if(walls.some(w=>outline.some(p=>v3.dot(v3.sub(p.from,w.point),w.inward)<-eps)))return;
  const bores: Circle[]=[];
  for(const loop of base.loops.slice(1)){
    const c=circle(loop,axis);
    if(!c || Math.abs(v3.dot(v3.sub(c.center,origin),axis))>eps)return;
    bores.push(c);
  }
  const projects=(p:Vec3)=>v3.sub(p,v3.scale(axis,v3.dot(v3.sub(p,origin),axis)));
  for(const cut of cutters){
    if(cut.revolve||!finite(cut.sweep)||cut.loops.length<1||cut.loops.length>2)return;
    const g=circle(cut.loops[0],axis);
    if(!g || v3.len(v3.cross(cut.sweep,axis))>eps)return;
    const z=v3.dot(v3.sub(g.center,origin),axis), end=z+v3.dot(cut.sweep,axis);
    if(Math.min(z,end)>eps || Math.max(z,end)<depth-eps)return;
    const hole={center:projects(g.center),radius:g.radius};
    if(walls.some(w=>v3.dot(v3.sub(hole.center,w.point),w.inward)<=hole.radius+eps))return;
    if(cut.loops.length===2){
      // A through annulus can enlarge an existing identical coaxial bore
      // without creating an island. Other annular cuts are not supported.
      const inner=circle(cut.loops[1],axis);
      if(!inner||v3.dist(inner.center,g.center)>eps||inner.radius>=g.radius-eps)return;
      const i=bores.findIndex(b=>v3.dist(b.center,hole.center)<eps&&Math.abs(b.radius-inner.radius)<eps);
      if(i<0)return;
      bores.splice(i,1);
    }
    if(bores.some(b=>v3.dist(b.center,hole.center)<=b.radius+hole.radius+eps))return;
    bores.push(hole);
  }
  const loops:Prism['loops']= [outline];
  for(const bore of bores){
    const at=(t:number)=>v3.add(bore.center,v3.add(v3.scale(x,bore.radius*Math.cos(t)),v3.scale(y,bore.radius*Math.sin(t))));
    loops.push(Array.from({length:4},(_,i)=>({from:at(-sign*i*Math.PI/2),via:at(-sign*(i+0.5)*Math.PI/2)})));
  }
  return {...base,loops,tolerance:Math.min(base.tolerance,0.002)};
}


/** One round pocket open on a principal cap of a straight prism.
 * The through-cut predicate supplies the strict lateral-containment check. */
export function capPocket(base: Prism, tool: Prism): Prism | undefined {
  if(base.revolve || base.pocket || tool.revolve || tool.pocket || tool.loops.length!==1)return;
  const depth=v3.len(base.sweep);
  if(!Number.isFinite(depth) || depth<eps)return;
  const axis=v3.scale(base.sweep,1/depth);
  const c=circle(tool.loops[0],axis);
  if(!c||!finite(tool.sweep)||v3.len(v3.cross(tool.sweep,axis))>eps)return;
  const offset=v3.dot(v3.sub(c.center,base.loops[0][0].from),axis);
  const end=offset+v3.dot(tool.sweep,axis);
  const lo=Math.min(offset,end),hi=Math.max(offset,end);
  const onEnd=hi>=depth-eps && lo>eps && lo<depth-eps;
  const onStart=lo<=eps && hi>eps && hi<depth-eps;
  if(!onStart&&!onEnd)return;
  const translate=(z:number)=>tool.loops[0].map(s=>({
    from:v3.add(s.from,v3.scale(axis,z-offset)),
    ...(s.via?{via:v3.add(s.via,v3.scale(axis,z-offset))}:{}),
  }));
  const proof=coaxialThroughCut(base,[{...tool,loops:[translate(0)],sweep:base.sweep}]);
  if(!proof)return;
  const floor=onEnd?lo:hi;
  return {...base,tolerance:Math.min(base.tolerance,tool.tolerance,0.001),
    pocket:{floor:translate(floor),sweep:v3.scale(axis,(onEnd?depth:0)-floor),onEnd}};
}

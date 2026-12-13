import { v3 } from '../../../src/core/math';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

type Trim = Prism['loops'][number];
type Circle = { center: Vec3; radius: number };
const eps = 1e-7;
const finite = (p: Vec3) => p.every(Number.isFinite);

// The sketch planner emits a full circle as four exact quarter arcs.
export function circle(loop: Trim, axis: Vec3): Circle | undefined {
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
  if(base.revolve || base.pocket || base.slots || base.slab || base.csg || base.pads || base.bevel || !cutters.length || !base.loops.length || !finite(base.sweep)) return;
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
    if(cut.revolve||cut.bevel||cut.pocket||cut.slots||cut.slab||cut.csg||cut.pads||!finite(cut.sweep)||cut.loops.length<1||cut.loops.length>2)return;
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
/** Inner chord polygon for a convex outline with outward minor arcs.
 * The original circular edges are retained in the resulting B-Rep.
 * Only use the chords for proving clearance, not as cutting geometry. */
function pocketProofBase(base:Prism,axis:Vec3):Prism|undefined {
  const outline=base.loops[0];
  if(!outline?.some(s=>s.via))return base;
  if(base.loops.length!==1 || outline.length<3)return;
  const delta=(i:number)=>v3.sub(outline[(i+1)%outline.length].from,outline[i].from);
  const sign=Math.sign(v3.dot(v3.cross(delta(0),delta(1)),axis));
  if(!sign)return;
  for(let i=0;i<outline.length;i++){
    const {from,via}=outline[i];
    if(!via)continue;
    const chord=delta(i),half=v3.len(chord)/2;
    const mid=v3.add(from,v3.scale(chord,0.5));
    const bulge=v3.sub(via,mid),sag=v3.len(bulge);
    const outward=v3.scale(v3.norm(v3.cross(axis,chord)),-sign);
    if(!finite(from)||!finite(via)||!Number.isFinite(sag)||sag<=eps||sag>=half-eps||
       v3.dist(bulge,v3.scale(outward,sag))>eps)return;
    // The minor arc is inside the triangle formed by its chord and its
    // endpoint tangents. Keep the whole triangle inside all other supporting
    // halfplanes to avoid crossing the neighboring outline.
    const cos=(half*half-sag*sag)/(half*half+sag*sag);
    const apex=v3.add(mid,v3.scale(outward,sag*(1+cos)/cos));
    for(let j=0;j<outline.length;j++){
      if(j===i)continue;
      const inward=v3.scale(v3.norm(v3.cross(axis,delta(j))),sign);
      if(v3.dot(v3.sub(apex,outline[j].from),inward)<-eps)return;
    }
  }
  return {...base,loops:[outline.map(({from})=>({from}))]};
}

export function capPocket(base: Prism, tool: Prism): Prism | undefined {
  if(base.revolve || base.pocket || base.slots || base.slab || base.csg || base.pads || tool.revolve || tool.pocket || tool.slots || tool.slab || tool.csg || tool.pads || tool.loops.length!==1)return;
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
  const inner=pocketProofBase(base,axis);
  const proof=inner && coaxialThroughCut(inner,[{...tool,loops:[translate(0)],sweep:base.sweep}]);
  if(!proof)return;
  const floor=onEnd?lo:hi;
  return {...base,tolerance:Math.min(base.tolerance,tool.tolerance,0.001),
    pocket:{floor:translate(floor),sweep:v3.scale(axis,(onEnd?depth:0)-floor),onEnd}};
}

export function rectangle(p: Prism): Trim | undefined {
  if(p.revolve || p.pocket || p.slots || p.slab || p.csg || p.pads || p.loops.length!==1 || p.loops[0].length!==4 || !finite(p.sweep)) return;
  const r=p.loops[0], axis=v3.norm(p.sweep);
  if(!finite(axis) || v3.len(axis)<0.999 || r.some(s=>s.via||!finite(s.from)))return;
  const edges=r.map((s,i)=>v3.sub(r[(i+1)%4].from,s.from));
  if(edges.some(d=>v3.len(d)<eps||Math.abs(v3.dot(d,axis))>eps))return;
  const uv=edges.map(v3.norm);
  if(uv.some((d,i)=>Math.abs(v3.dot(d,uv[(i+1)%4]))>eps || v3.dot(d,uv[(i+2)%4])>-1+eps))return;
  return r;
}

/** Subtract separated straight rectangular shafts over the full target slab.
 * A bevel is permitted only wholly outside the target slab. */
export function rectThroughCut(base: Prism, tools:Prism[]): Prism | undefined {
  const box=rectangle(base);
  if(!box||base.bevel||!tools.length)return;
  const axis=v3.norm(base.sweep), origin=box[0].from;
  const x=v3.norm(v3.sub(box[1].from,origin)), y=v3.cross(axis,x);
  const orient=Math.sign(v3.dot(v3.cross(v3.sub(box[1].from,origin),v3.sub(box[2].from,box[1].from)),axis));
  const xy=(p:Vec3)=>[v3.dot(v3.sub(p,origin),x),v3.dot(v3.sub(p,origin),y)];
  const p2=box.map(v=>xy(v.from));
  const range=(ps:number[][], a:number[])=>{
    const d=ps.map(p=>p[0]*a[0]+p[1]*a[1]);
    return [Math.min(...d),Math.max(...d)];
  };
  const planes=(ps:number[][])=>ps.map((p,i)=>{
    const q=ps[(i+1)%ps.length],dx=q[0]-p[0],dy=q[1]-p[1],l=Math.hypot(dx,dy);
    return [-dy/l,dx/l];
  });
  const disjoint=(a:number[][],b:number[][])=>[...planes(a),...planes(b)].some(n=>{
    const [amin,amax]=range(a,n),[bmin,bmax]=range(b,n);
    return amax<bmin-eps || bmax<amin-eps;
  });
  const inside=(a:number[][])=>planes(p2).every((n,i)=>{
    const p=p2[i], d=p[0]*n[0]+p[1]*n[1];
    return a.every(v=>orient*(v[0]*n[0]+v[1]*n[1]-d)>eps);
  });
  const rings:Trim[]=[], shapes:number[][][]=[];
  for(const tool of tools){
    const r=rectangle(tool);
    if(!r||v3.len(v3.cross(axis,tool.sweep))>eps)return;
    const poly=r.map(s=>xy(s.from));
    if(disjoint(p2,poly))continue;
    if(!inside(poly)||shapes.some(h=>!disjoint(h,poly)))return;
    const z=v3.dot(v3.sub(r[0].from,origin),axis);
    const dz=v3.dot(tool.sweep,axis), end=z+dz;
    const lo=Math.min(z,end),hi=Math.max(z,end);
    const sign=Math.sign(dz);
    const first=z+sign*(tool.bevel?.start?tool.bevel.distance:0);
    const last=end-sign*(tool.bevel?.end?tool.bevel.distance:0);
    if(hi-lo<eps||Math.min(first,last)>eps || Math.max(first,last)<v3.len(base.sweep)-eps)return;
    let ring=r.map(s=>({from:v3.sub(s.from,v3.scale(axis,z))}));
    const signed=poly.reduce((sum,p,i)=>{
      const q=poly[(i+1)%poly.length];return sum+p[0]*q[1]-q[0]*p[1];
    },0);
    if(Math.sign(signed)===orient)ring=ring.reverse();
    rings.push(ring);shapes.push(poly);
  }
  return rings.length ? {...base,loops:[box,...rings]} : undefined;
}

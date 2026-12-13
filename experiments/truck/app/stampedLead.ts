import { v3 } from '../../../src/core/math';
import type { Vec3 } from '../../../src/core/types';
import { rectangle } from './axialCut';
import type { Prism } from './model';

const eps=1e-7;
const near=(a:number,b:number)=>Math.abs(a-b)<=eps;
type Range = [number,number];
function span(a:number[]):Range {
  return [Math.min(...a),Math.max(...a)];
}

/** Union a rectangular stem with a straight stamped profile of identical
 * sheet thickness. Splice only through a provably coincident neck: do not
 * approximate tapers, trim interference, or glue a gap. */
export function joinStampedStem(stem: Prism, stamp: Prism): Prism | undefined {
  const a=rectangle(stem), t=v3.len(stamp.sweep);
  if(!a || stem.bevel || !Number.isFinite(t) || t<=eps || stamp.revolve ||
     stamp.bevel || stamp.pocket || stamp.slots || stamp.slab || stamp.csg || stamp.pads || stamp.loops.length!==1) return;
  const loop=stamp.loops[0], n=v3.scale(stamp.sweep,1/t);
  if(loop.length<4 || loop.some(e=>e.via || !e.from.every(Number.isFinite))) return;
  const begin=loop[0].from, u=v3.norm(stem.sweep);
  if(!u.every(Number.isFinite) || Math.abs(v3.dot(u,n))>eps) return;
  const x=v3.cross(n,u);
  const axis=(q:Vec3,d:Vec3)=>v3.dot(v3.sub(q,begin),d);
  if(loop.some(e=>!near(axis(e.from,n),0))) return;
  const stemPoints=a.flatMap(e=>[e.from,v3.add(e.from,stem.sweep)]);
  const [left,right]=span(stemPoints.map(p=>axis(p,x)));
  if(stemPoints.some(p=>!(near(axis(p,n),0)||near(axis(p,n),t)) ||
                       !(near(axis(p,x),left)||near(axis(p,x),right)))) return;
  if(!near(Math.min(...stemPoints.map(p=>axis(p,n))),0) || !near(Math.max(...stemPoints.map(p=>axis(p,n))),t)) return;
  for(const dir of [u,v3.neg(u)]){
    const z=loop.map(p=>axis(p.from,dir)), h=Math.max(...z);
    const [from,tip]=span(stemPoints.map(p=>axis(p,dir)));
    if(!(from+eps < h && h < tip-eps)) continue;
    const at=z.findIndex((s,i)=>near(s,h)&&near(z[(i+1)%z.length],h));
    if(at<0) continue;
    const next=(at+1)%z.length, prev=(at+z.length-1)%z.length, after=(next+1)%z.length;
    if(z.some((s,i)=>i!==at&&i!==next&&s>=from-eps)) continue;
    const [a,b]=[axis(loop[at].from,x),axis(loop[next].from,x)];
    if(!near(Math.min(a,b),left)||!near(Math.max(a,b),right)||
       !near(axis(loop[prev].from,x),a)||!near(axis(loop[after].from,x),b)) continue;
    return {...stamp,loops:[loop.map((p,i)=>i===at||i===next?
      {from:v3.add(p.from,v3.scale(dir,tip-h))}:p)],tolerance:Math.min(stamp.tolerance,stem.tolerance)};
  }
}

/** Conservative interval for exact arcs, sweeps, and existing pads. Whole
 * supporting circles are safe for isolation; the revolve axis is handled
 * separately since arbitrary transverse faces cannot be bounded this way. */
export function projection(p:Prism, axis:Vec3):Range {
  if(p.slab||p.csg)return [-Infinity,Infinity];
  if(p.revolve && v3.len(v3.cross(p.revolve.direction,axis))>1e-12) return [-Infinity,Infinity];
  const rings=(loop:Prism['loops'][number],sweep:Vec3):Range=>{
    const vals=loop.flatMap(({from,via},i)=>{
      const v=v3.dot(from,axis);
      if(!via)return [v];
      const b=loop[(i+1)%loop.length].from, mid=v3.lerp(from,b,.5), delta=v3.sub(via,mid);
      const sag=v3.len(delta);
      if(sag<=1e-10)return [-Infinity,Infinity];
      const r=(v3.dist(from,b)**2/4+sag*sag)/(2*sag);
      const center=v3.sub(via,v3.scale(delta,r/sag));
      const plane=v3.norm(v3.cross(v3.sub(b,from),delta));
      const width=r*v3.len(v3.cross(axis,plane));
      const c=v3.dot(center,axis);
      return [c-width,c+width];
    });
    const [lo,hi]=span(vals), d=v3.dot(sweep,axis);
    return [lo+Math.min(d,0),hi+Math.max(d,0)];
  };
  const z=rings(p.loops[0],p.revolve?[0,0,0]:p.sweep);
  for(const pad of p.pads?.patches??[]){
    const b=rings(pad.loop,pad.sweep);
    z[0]=Math.min(z[0],b[0]);z[1]=Math.max(z[1],b[1]);
  }
  return z;
}

export function isolated(a:Prism,b:Prism):boolean {
  const tests:Vec3[]=[[1,0,0],[0,1,0],[0,0,1]];
  return tests.some(d=>{
    const p=projection(a,d),q=projection(b,d);
    return p[1]<q[0]-eps || q[1]<p[0]-eps;
  });
}

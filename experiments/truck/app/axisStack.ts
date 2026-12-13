import { v3 } from '../../../src/core/math';
import type { SelRef, Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

type Band = { low: number; high: number; radius: number };
export type AxisStack = { zero: Vec3; axis: Vec3; radial: Vec3; bands: Band[] };
const eps = 1e-5;

export function diskOf(p: Prism): AxisStack | undefined {
  const loop = p.loops[0];
  if (p.revolve || p.pocket || p.slots || p.slab || p.csg || p.pads || p.bevel || p.loops.length !== 1 || loop?.length !== 4 || loop.some(e => !e.via)) return;
  const h = v3.len(p.sweep);
  if (h < eps) return;
  const axis = v3.norm(p.sweep);
  const zero = v3.scale(loop.map(e=>e.from).reduce(v3.add), 0.25);
  const radial = v3.norm(v3.sub(loop[0].from,zero));
  const radius = v3.dist(loop[0].from,zero);
  if (radius < eps) return;
  if (loop.some(e => [e.from,e.via!].some(q =>
    Math.abs(v3.dot(v3.sub(q,zero),axis)) > eps || Math.abs(v3.dist(q,zero)-radius)>eps))) return;
  if (loop.some((e,i) => {
    const a=v3.norm(v3.sub(e.from,zero)), b=v3.norm(v3.sub(loop[(i+1)%4].from,zero));
    return Math.abs(v3.dot(a,b))>eps || v3.dist(v3.norm(v3.add(a,b)),v3.norm(v3.sub(e.via!,zero)))>eps;
  })) return;
  return { zero, axis, radial, bands: [{ low:0,high:h,radius }] };
}

/** Exact union of coaxial circular extrusions; a 2D radial outline is retained,
 * not a Boolean of their display triangles. Refuse disjoint or shifted parts. */
export function unionDisks(a: AxisStack, b: AxisStack): AxisStack | undefined {
  const shift = v3.sub(b.zero,a.zero), dz = v3.dot(shift,a.axis), sign = v3.dot(b.axis,a.axis);
  if (Math.abs(sign)<1-1e-8 || v3.len(v3.sub(shift,v3.scale(a.axis,dz)))>eps) return;
  const bands = [...a.bands,...b.bands.map(x => {
    const z0=dz+x.low*sign,z1=dz+x.high*sign;
    return { low:Math.min(z0,z1),high:Math.max(z0,z1),radius:x.radius };
  })];
  const cuts = bands.flatMap(x=>[x.low,x.high]).sort((a,b)=>a-b).filter((v,i,all)=>!i || v-all[i-1]>eps);
  const merged: Band[] = [];
  for(let i=1; i<cuts.length; i++){
    const low=cuts[i-1],high=cuts[i],mid=(low+high)/2;
    const radius=Math.max(0,...bands.filter(b=>b.low<=mid && b.high>=mid).map(b=>b.radius));
    if (!radius) return;
    if(merged.at(-1)?.radius===radius) merged.at(-1)!.high=high;
    else merged.push({low,high,radius});
  }
  return { ...a,bands:merged };
}

export function revolveStack(s: AxisStack, treatment?: { refs: SelRef[]; partId: string; amount: number; kind: 'round' | 'chamfer' }): Prism {
  type Segment = { from: Vec3; via?: Vec3 };
  const world=(r:number,z:number):Vec3=>v3.add(s.zero,v3.add(v3.scale(s.radial,r),v3.scale(s.axis,z)));
  const first=s.bands[0],top=s.bands.at(-1)!;
  const loop: Segment[]=[{from:world(0,first.low)}];
  for(let i=0;i<s.bands.length;i++){
    const band=s.bands[i];
    loop.push({from:world(band.radius,band.low)});
    if(i+1<s.bands.length || !treatment){loop.push({from:world(band.radius,band.high)});continue;}
    const {amount,kind,refs,partId}=treatment;
    if (!(amount>eps && amount<band.radius-eps && amount<band.high-band.low-eps) || refs.length!==1) throw Error('Недопустимый размер для верхней круговой кромки');
    const ref=refs[0];
    if(ref.kind!=='edge' || ref.partId!==partId || ref.sig.type!=='CIRCLE' || ref.sig.radius===undefined
      || Math.abs(ref.sig.radius-band.radius)>eps || Math.abs(ref.sig.size-2*Math.PI*band.radius)>eps)
      throw Error('Не найдена полная верхняя круговая кромка');
    const rel=v3.sub(ref.sig.center,s.zero);
    const along=v3.dot(rel,s.axis);
    const radius=v3.len(v3.sub(rel,v3.scale(s.axis,along)));
    if(Math.abs(along-band.high)>eps || Math.abs(radius-band.radius)>eps) throw Error('Выбранное ребро не является верхней кромкой');
    const k=1-Math.SQRT1_2;
    loop.push({from:world(band.radius,band.high-amount),...(kind==='round'?{via:world(band.radius-amount*k,band.high-amount*k)}:{})},
      {from:world(band.radius-amount,band.high)});
  }
  loop.push({from:world(0,top.high)});
  return { loops:[loop],sweep:s.axis,tolerance:Math.max(1e-4,Math.min(0.02,top.radius*0.001)),
    revolve:{origin:s.zero,direction:s.axis,radians:2*Math.PI,axisEdge:true} };
}

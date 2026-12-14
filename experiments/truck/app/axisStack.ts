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

/** Equal-distance chamfers on explicitly selected rims of a circular tube.
 * Build a radial section and use a full analytic revolution. */
export function tubeChamfers(p:Prism, refs:SelRef[], partId:string, amount:number):Prism|undefined {
  if(p.loops.length!==2||!refs.length||!Number.isFinite(amount)||amount<=eps)return;
  const outer=diskOf({...p,loops:[p.loops[0]]});
  const inner=diskOf({...p,loops:[p.loops[1]]});
  if(!outer||!inner||v3.dist(outer.zero,inner.zero)>eps)return;
  const R=outer.bands[0].radius,r=inner.bands[0].radius,h=outer.bands[0].high;
  if(r<=eps || R-r<=eps||h<=eps)return;
  const selected=new Set<number>();
  for(const ref of refs){
    if(ref.kind!=='edge'||ref.partId!==partId||ref.sig.type!=='CIRCLE'||!Number.isFinite(ref.sig.radius))return;
    const rel=v3.sub(ref.sig.center,outer.zero),z=v3.dot(rel,outer.axis);
    const seamDistance=v3.len(v3.sub(rel,v3.scale(outer.axis,z)));
    const rad=ref.sig.radius!;
    let side=Math.abs(z)<eps?0:Math.abs(z-h)<eps?1:-1;
    // A standard-axis extrusion may resize after selection. When the saved
    // relative axial coordinate denotes one end, its rim is still unique
    // by radius, circumference and the unchanged radial center/seam point.
    if(side<0&&ref.sig.rel){
      const a=outer.axis.findIndex(x=>Math.abs(x)>1-eps);
      if(a>=0){
        const u=(outer.axis[a]>0?ref.sig.rel[a]:1-ref.sig.rel[a]);
        side=Math.abs(u)<eps?0:Math.abs(u-1)<eps?1:-1;
      }
    }
    const rim=Math.abs(rad-R)<eps?0:Math.abs(rad-r)<eps?1:-1;
    if(side<0||rim<0||Math.abs(ref.sig.size-2*Math.PI*rad)>eps||
       !(seamDistance<eps||Math.abs(seamDistance-rad)<eps))return;
    selected.add(rim===0?side:3-side);
  }
  const limits=[[0,1,h],[2,3,h],[1,2,R-r],[3,0,R-r]];
  if(limits.some(([a,b,l])=>amount*(Number(selected.has(a))+Number(selected.has(b)))>=l-eps))return;
  const corners:[[number,number],[number,number],[number,number],[number,number]]=[[R,0],[R,h],[r,h],[r,0]];
  const world=(q:[number,number]):Vec3=>v3.add(outer.zero,v3.add(v3.scale(outer.radial,q[0]),v3.scale(outer.axis,q[1])));
  const loop=corners.flatMap((q,i)=>{
    const toward=(j:number):[number,number]=>{
      const to=corners[j];
      return [q[0]+Math.sign(to[0]-q[0])*amount,q[1]+Math.sign(to[1]-q[1])*amount];
    };
    return (selected.has(i)?[toward((i+3)%4),toward((i+1)%4)]:[q]).map(q=>({from:world(q)}));
  });
  return {loops:[loop],sweep:outer.axis,tolerance:Math.min(p.tolerance,0.002),
    revolve:{origin:outer.zero,direction:outer.axis,radians:2*Math.PI}};
}
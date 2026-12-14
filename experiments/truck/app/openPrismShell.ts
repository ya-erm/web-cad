import { v3 } from '../../../src/core/math';
import type { SelRef,Vec3 } from '../../../src/core/types';
import type { Prism } from './model';
import { editParallelPrism } from './slabBoolean';

const eps=1e-6;
/** Constant inward thickness on a statically matched end face of a convex,
 * tangential line-and-arc extrusion. Preserve true cylindrical corners. */
export function openPrismShell(p:Prism,ref:SelRef,t:number):Prism|undefined {
  const ring=p.loops[0],h=v3.len(p.sweep);
  if(p.loops.length!==1||!ring||ring.length<4||p.revolve||p.bevel||p.pocket||p.slots||p.pads||p.slab||p.csg||
      !Number.isFinite(t)||t<=eps||h<=t+eps||ref.kind!=='face'||ref.sig.type!=='PLANE'||!ref.sig.normal)return;
  const n=v3.norm(p.sweep),origin=ring[0].from;
  const q=(pt:Vec3)=>v3.sub(pt,origin);
  const orient=ring.reduce((sum,e,i)=>sum+v3.dot(v3.cross(q(e.from),q(ring[(i+1)%ring.length].from)),n),0);
  const sign=Math.sign(orient);
  if(!sign||!Number.isFinite(orient))return;
  const normalAlignment=v3.dot(ref.sig.normal,n),onTop=normalAlignment>0;
  if(Math.abs(Math.abs(normalAlignment)-1)>eps||
      Math.abs(v3.dot(q(ref.sig.center),n)-(onTop?h:0))>eps)return;
  const inward=(d:Vec3)=>v3.scale(v3.cross(n,d),sign);
  const joins:{start:Vec3;end:Vec3;a:Vec3;b:Vec3;via?:Vec3}[]=[];
  let area=Math.abs(orient)*.5;
  for(let i=0;i<ring.length;i++){
    const {from,via}=ring[i],to=ring[(i+1)%ring.length].from;
    const chord=v3.sub(to,from),len=v3.len(chord);
    if(len<=eps||[from,to,...(via?[via]:[])].some(a=>!a.every(Number.isFinite)||Math.abs(v3.dot(q(a),n))>eps))return;
    if(!via){
      const dir=v3.scale(chord,1/len),v=v3.scale(inward(dir),t);
      joins.push({start:v3.add(from,v),end:v3.add(to,v),a:dir,b:dir});
      continue;
    }
    const mid=v3.lerp(from,to,.5),bump=v3.sub(via,mid),sag=v3.len(bump);
    if(sag<=eps||sag>=len*.5-eps||v3.dist(bump,v3.scale(inward(v3.norm(chord)),-sag))>eps)return;
    const R=(len*len/4+sag*sag)/(2*sag);
    if(R<=t+eps)return;
    const center=v3.sub(via,v3.scale(bump,R/sag));
    const shrink=(x:Vec3)=>v3.lerp(center,x,(R-t)/R);
    const tangent=(x:Vec3)=>inward(v3.norm(v3.sub(x,center)));
    const theta=4*Math.atan(2*sag/len);
    area+=.5*R*R*(theta-Math.sin(theta));
    joins.push({start:shrink(from),end:shrink(to),a:tangent(from),b:tangent(to),via:shrink(via)});
  }
  // Geometry and normal already distinguish the two caps; stored area is
  // a sanity check, not a requirement for bit-identical CAD kernel values.
  if(!Number.isFinite(ref.sig.size)||Math.abs(ref.sig.size-area)>Math.max(eps,area*2e-4))return;
  if(joins.some((j,i)=>{
    const k=joins[(i+1)%joins.length];
    return v3.dist(j.end,k.start)>eps||v3.dist(j.b,k.a)>eps||
      // Entire outer profile must lie in the interior tangent half-space
      // at each join. Mixed turns and concave sections are refused.
      ring.some(e=>v3.dot(v3.sub(e.from,ring[(i+1)%ring.length].from),inward(j.b))<-eps);
  }))return;
  const shift=v3.scale(n,onTop?t:h-t);
  const cut={loops:[joins.map(j=>({from:v3.add(j.start,shift),...(j.via?{via:v3.add(j.via,shift)}:{})}))],
    sweep:v3.scale(n,onTop?h:-h),tolerance:Math.min(p.tolerance,.002)};
  return editParallelPrism(p,[cut],false);
}

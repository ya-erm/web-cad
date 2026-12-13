import type { Vec2 } from '../../../src/core/types';

const tau=2*Math.PI;
export const geomEps=1e-7;
const e=geomEps;
const add=(a:Vec2,b:Vec2):Vec2=>[a[0]+b[0],a[1]+b[1]];
const sub=(a:Vec2,b:Vec2):Vec2=>[a[0]-b[0],a[1]-b[1]];
const mul=(a:Vec2,k:number):Vec2=>[a[0]*k,a[1]*k];
const dot=(a:Vec2,b:Vec2)=>a[0]*b[0]+a[1]*b[1];
const cross=(a:Vec2,b:Vec2)=>a[0]*b[1]-a[1]*b[0];
const len=(p:Vec2)=>Math.hypot(...p);
const left=(p:Vec2):Vec2=>[-p[1],p[0]];
const angle=(p:Vec2)=>Math.atan2(p[1],p[0]);
const positive=(a:number)=>(a%tau+tau)%tau;
type Arc={c:Vec2;r:number;alpha:number;span:number};
export type Edg={a:Vec2;b:Vec2;arc?:Arc};

export function curve(a:Vec2,b:Vec2,via?:Vec2):Edg {
  if(len(sub(a,b))<=e || ![...a,...b,...(via??[])].every(Number.isFinite))throw Error('Degenerate planar edge');
  if(!via)return {a,b};
  const ab=sub(b,a), ac=sub(via,a), den=2*cross(ab,ac);
  if(Math.abs(den)<e*e)throw Error('Degenerate circular arc');
  const center=add(a,mul(sub(mul(left(ab),dot(ac,ac)),mul(left(ac),dot(ab,ab))),1/den));
  const r=len(sub(a,center)), alpha=angle(sub(a,center));
  const extent=positive(angle(sub(b,center))-alpha);
  const span=positive(angle(sub(via,center))-alpha)<extent?extent:extent-tau;
  if(!Number.isFinite(r)||r>1e6||Math.abs(span)*r<e)throw Error('Ambiguous circular arc');
  return {a,b,arc:{c:center,r,alpha,span}};
}
function at(c:Edg,t:number):Vec2 {
  if(!c.arc)return add(c.a,mul(sub(c.b,c.a),t));
  const u=c.arc.alpha+c.arc.span*t;
  return add(c.arc.c,[c.arc.r*Math.cos(u),c.arc.r*Math.sin(u)]);
}
function parameter(c:Edg,q:Vec2):number|undefined {
  if(len(sub(q,c.a))<=e)return 0;
  if(len(sub(q,c.b))<=e)return 1;
  if(c.arc){
    const p=sub(q,c.arc.c);
    if(Math.abs(len(p)-c.arc.r)>e)return;
    const sign=Math.sign(c.arc.span), t=positive(sign*(angle(p)-c.arc.alpha))/Math.abs(c.arc.span);
    if(t<=1+e/Math.abs(c.arc.span*c.arc.r))return Math.min(t,1);
  } else {
    const d=sub(c.b,c.a), p=sub(q,c.a), t=dot(p,d)/dot(d,d);
    if(Math.abs(cross(d,p))<=e*len(d)&& t>=-e/len(d)&&t<=1+e/len(d))return Math.max(0,Math.min(1,t));
  }
}
function lineCircle(p:Vec2,u:Vec2,c:Arc):Vec2[] {
  const shift=sub(c.c,p), along=dot(shift,u), normal=cross(u,shift);
  const disc=(c.r-Math.abs(normal))*(c.r+Math.abs(normal));
  if(disc<-e*c.r)return [];
  if(disc<=e*e)return [add(p,mul(u,along))];
  const s=Math.sqrt(disc);
  return [add(p,mul(u,along-s)),add(p,mul(u,along+s))];
}
function crossings(a:Edg,b:Edg):Vec2[] {
  const ca=a.arc, cb=b.arc;
  if(!ca&&!cb){
    const u=sub(a.b,a.a),v=sub(b.b,b.a), d=cross(u,v);
    if(Math.abs(d)<=e*len(u)*len(v))return [a.a,a.b,b.a,b.b];
    return [add(a.a,mul(u,cross(sub(b.a,a.a),v)/d))];
  }
  if(!ca&&cb)return lineCircle(a.a,mul(sub(a.b,a.a),1/len(sub(a.b,a.a))),cb);
  if(ca&&!cb)return crossings(b,a);
  if(!ca||!cb)return [];
  const delta=sub(cb.c,ca.c), d=len(delta);
  if(d<=e)return Math.abs(ca.r-cb.r)<=e?[a.a,a.b,b.a,b.b]:[];
  if(d>ca.r+cb.r+e || d<Math.abs(ca.r-cb.r)-e)return [];
  const h=(ca.r*ca.r-cb.r*cb.r+d*d)/(2*d);
  const mid=add(ca.c,mul(delta,h/d)), q=(ca.r-h)*(ca.r+h);
  if(q<=e*e)return [mid];
  const off=mul(left(delta),Math.sqrt(q)/d);
  return [add(mid,off),sub(mid,off)];
}
function distance(c:Edg,q:Vec2):number {
  if(c.arc){
    const d=sub(q,c.arc.c),r=len(d);
    if(r<e)return c.arc.r;
    const projected=add(c.arc.c,mul(d,c.arc.r/r));
    if(parameter(c,projected)!==undefined)return Math.abs(r-c.arc.r);
    return Math.min(len(sub(q,c.a)),len(sub(q,c.b)));
  }
  const d=sub(c.b,c.a),w=sub(q,c.a),t=dot(w,d)/dot(d,d);
  return len(sub(w,mul(d,Math.min(1,Math.max(t,0)))));
}
export function contains(edges:Edg[],p:Vec2):boolean {
  next: for(const phi of [.219,.691,1.371,2.012,2.917,3.579,4.625]){
    const u:Vec2=[Math.cos(phi),Math.sin(phi)];
    let count=0;
    for(const c of edges){
      if(Math.abs(cross(u,sub(c.a,p)))<e || Math.abs(cross(u,sub(c.b,p)))<e)continue next;
      if(!c.arc){
        const da=cross(u,sub(c.a,p)), db=cross(u,sub(c.b,p));
        if(da*db<0&&dot(u,sub(add(c.a,mul(sub(c.b,c.a),da/(da-db))),p))>0)count++;
      } else {
        if(Math.abs(Math.abs(cross(u,sub(c.arc.c,p)))-c.arc.r)<e)continue next;
        for(const q of lineCircle(p,u,c.arc)){
          if(dot(u,sub(q,p))>0&&parameter(c,q)!==undefined)count++;
        }
      }
    }
    return count%2===1;
  }
  throw Error('No nondegenerate planar classification ray');
}

type Piece={nodes:[number,number];via?:Vec2;shape:Edg;a:Vec2;b:Vec2};
export function arrangement(all:Edg[]) {
  if(all.length<3||all.length>256)throw Error('Planar arrangement size limit');
  const split=all.map(()=>[0,1]);
  for(let i=0;i<all.length;i++)for(let j=0;j<i;j++){
    for(const q of crossings(all[i],all[j])){
      const a=parameter(all[i],q),b=parameter(all[j],q);
      if(a!==undefined&&b!==undefined){split[i].push(a);split[j].push(b);}
    }
  }
  const points:Vec2[]=[],pieces:Piece[]=[];
  const node=(p:Vec2)=>{
    const i=points.findIndex(q=>len(sub(p,q))<=e);
    if(i>=0)return i;
    points.push(p);return points.length-1;
  };
  for(let i=0;i<all.length;i++){
    const A=all[i], seg=split[i].sort((a,b)=>a-b);
    const l=A.arc?A.arc.r*Math.abs(A.arc.span):len(sub(A.a,A.b));
    const ts=seg.filter((t,i)=>!i||(t-seg[i-1])*l>e/2);
    for(let j=1;j<ts.length;j++){
      const start=ts[j-1],end=ts[j],a=node(at(A,start)),b=node(at(A,end));
      if(a===b)continue;
      const via=A.arc?at(A,(start+end)/2):undefined;
      if(pieces.some(p=>((p.nodes[0]===a&&p.nodes[1]===b)||(p.nodes[0]===b&&p.nodes[1]===a))&&
         (via&&p.via?len(sub(via,p.via))<=e:!via&&!p.via)))continue;
      const shape=curve(points[a],points[b],via),mid=at(shape,.5);
      const tangent=shape.arc?mul(left(sub(mid,shape.arc.c)),Math.sign(shape.arc.span)):sub(shape.b,shape.a);
      const side=mul(left(tangent),1/len(tangent));
      pieces.push({nodes:[a,b],via,shape,a:add(mid,side),b:sub(mid,side)});
    }
  }
  if(pieces.length>800)throw Error('Too many planar intersections');
  // Offset samples strictly before the nearest other boundary. These
  // samples are for classification only; intersected arcs stay circular.
  for(const p of pieces){
    const mid=at(p.shape,.5);let gap=len(sub(p.shape.a,p.shape.b))*.2;
    for(const q of pieces)if(p!==q)gap=Math.min(gap,distance(q.shape,mid));
    const offset=Math.min(gap*.2,1e-4);
    if(offset<e*5)throw Error('Ambiguous planar boundary clearance');
    p.a=add(mid,mul(sub(p.a,mid),offset));p.b=add(mid,mul(sub(p.b,mid),offset));
  }
  return {points,pieces};
}

export function rings(pieces:Piece[], selected:number[]) {
  const or=(id:number)=>{const p=pieces[Math.abs(id)-1];return id>0?p.nodes:[p.nodes[1],p.nodes[0]];};
  const outgoing=new Map<number,number>(), incoming=new Set<number>();
  for(const i of selected){
    const [a,b]=or(i);
    if(outgoing.has(a)||incoming.has(b))throw Error('Pinched planar face');
    outgoing.set(a,i);incoming.add(b);
  }
  const loops:{ids:number[];area:number;curves:Edg[];inside:Vec2}[]=[];
  while(outgoing.size){
    const [seed]=outgoing.keys();
    let v=seed,area=0;
    const ids:number[]=[],curves:Edg[]=[];
    do {
      const id=outgoing.get(v);
      if(id===undefined)throw Error('Open planar face boundary');
      const p=pieces[Math.abs(id)-1],c=p.shape;
      const lr=c.arc?cross(c.arc.c,sub(c.b,c.a))+c.arc.r*c.arc.r*c.arc.span:cross(c.a,c.b);
      area+=(id>0?lr:-lr)/2;ids.push(id);curves.push(c);
      outgoing.delete(v);v=or(id)[1];
    }while(v!==seed);
    if(ids.length<2||Math.abs(area)<e*e)throw Error('Zero-area planar boundary');
    const p=pieces[Math.abs(ids[0])-1];
    loops.push({ids,area,curves,inside:(ids[0]>0)===(area>0)?p.a:p.b});
  }
  const outer=loops.filter(l=>l.area>0);
  const faces=outer.map(l=>[l.ids]);
  for(const h of loops.filter(l=>l.area<0)){
    const a=outer.map((o,i)=>({o,i})).filter(({o})=>contains(o.curves,h.inside)).sort((a,b)=>a.o.area-b.o.area);
    if(!a.length)throw Error('Unowned planar hole');
    faces[a[0].i].push(h.ids);
  }
  return faces;
}

export function meet(a:Edg,b:Edg):boolean {
  return crossings(a,b).some(p=>parameter(a,p)!==undefined&&parameter(b,p)!==undefined);
}

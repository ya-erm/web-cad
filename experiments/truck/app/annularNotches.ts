import { v3 } from '../../../src/core/math';
import type { Vec2, Vec3 } from '../../../src/core/types';
import { circle } from './axialCut';
import type { Prism } from './model';

const eps = 1e-7, tau = 2 * Math.PI;
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0]-b[0], a[1]-b[1]];
const dot = (a: Vec2, b: Vec2) => a[0]*b[0]+a[1]*b[1];
const cross = (a: Vec2, b: Vec2) => a[0]*b[1]-a[1]*b[0];
const along = (a: Vec2, d: Vec2, t: number): Vec2 => [a[0]+d[0]*t,a[1]+d[1]*t];
const normAngle = (a: number) => ((a % tau) + tau) % tau;
const rad = (a: Vec2) => normAngle(Math.atan2(a[1], a[0]));

/** A clockwise convex profile clips one connected notch in the outside
 * circle and never touches the center hole. No discrete polygonization. */
function notch(points: Vec2[], outer: number, inner: number) {
  if (cross(sub(points[1], points[0]), sub(points[2], points[1])) > 0) points.reverse();
  const edges = points.map((p,i) => sub(points[(i+1)%points.length],p));
  if (edges.some((d,i) => Math.hypot(...d) <= eps || points.some((p,j) =>
    j !== i && j !== (i+1)%points.length && cross(d,sub(p,points[i])) >= -eps))) return;
  const rr = outer*outer, inside = points.map(p => dot(p,p) < rr);
  if (inside.every(Boolean) || !inside.some(Boolean) || points.some(p => Math.abs(Math.hypot(...p)-outer) <= eps)) return;
  const pieces: {a:Vec2;b:Vec2;enter:boolean;exit:boolean}[] = [];
  for (let i=0; i<points.length; i++) {
    const a=points[i], d=edges[i], len2=dot(d,d), b=points[(i+1)%points.length];
    const t0=-dot(a,d)/len2;
    const closest=along(a,d,Math.max(0,Math.min(1,t0)));
    if (Math.hypot(...closest) <= inner+eps) return;
    const head=inside[i], tail=inside[(i+1)%points.length];
    if (head && tail) { pieces.push({a,b,enter:false,exit:false}); continue; }
    if (!head && !tail) {
      if (Math.hypot(...closest) <= outer+eps) return;
      continue;
    }
    const delta=Math.sqrt((rr-dot(along(a,d,t0),along(a,d,t0)))/len2);
    const u=head ? t0+delta : t0-delta;
    if (!Number.isFinite(u) || u <= eps || u >= 1-eps) return;
    const hit=along(a,d,u);
    pieces.push(head?{a,b:hit,enter:false,exit:true}:{a:hit,b,enter:true,exit:false});
  }
  // A convex tool enclosing the inner disk would not cut any of its
  // edges across that disk. Explicitly require the origin outside it.
  if (points.every((p,i) => cross(edges[i],[-p[0],-p[1]]) <= eps)) return;
  if (pieces.filter(p=>p.enter).length!==1 || pieces.filter(p=>p.exit).length!==1) return;
  const i=pieces.findIndex(p=>p.enter);
  const path=[...pieces.slice(i),...pieces.slice(0,i)];
  if (!path.at(-1)?.exit || path.slice(1).some((p,i)=>Math.hypot(...sub(p.a,path[i].b))>eps)) return;
  const start=rad(path[0].a), width=normAngle(rad(path.at(-1)!.b)-start);
  if (width <= eps || width >= Math.PI-eps) return;
  const m=start+width/2, sample: Vec2=[outer*Math.cos(m),outer*Math.sin(m)];
  if (points.some((p,i)=>cross(edges[i],sub(sample,p))>=-eps)) return;
  return {start,width,path};
}

/** Subtract disjoint straight pad tips fully spanning a coaxial annulus.
 * Keep the source pad body, the central hole, and every retained circle arc. */
export function cutAnnulusAtPadTips(target: Prism, tool: Prism): Prism | undefined {
  if (target.revolve || target.bevel || target.pocket || target.slots || target.slab || target.csg || target.pads || target.loops.length!==2 ||
      tool.revolve || tool.bevel || !tool.pads) return;
  const thickness = v3.len(target.sweep), depth = v3.len(tool.sweep);
  if (thickness <= eps || depth <= eps || !Number.isFinite(thickness) || !Number.isFinite(depth)) return;
  const normal = v3.scale(target.sweep,1/thickness);
  const outward = v3.scale(tool.sweep,(tool.pads.onEnd?1:-1)/depth);
  if (v3.len(v3.cross(outward,normal)) > eps) return;
  const outer=circle(target.loops[0],normal), inner=circle(target.loops[1],normal);
  if (!outer || !inner || inner.radius>=outer.radius-eps || v3.dist(outer.center,inner.center)>eps) return;
  const x=v3.norm(v3.sub(target.loops[0][0].from,outer.center));
  const y=v3.norm(v3.sub(target.loops[0][1].from,outer.center));
  const cap=v3.add(tool.loops[0][0].from,tool.pads.onEnd?tool.sweep:[0,0,0]);
  const offset=v3.dot(v3.sub(outer.center,cap),outward);
  const end=offset+v3.dot(target.sweep,outward);
  const lo=Math.min(offset,end), hi=Math.max(offset,end);
  // Exact cap adjacency, never skip a cut intersecting the base slab.
  if (lo < -eps || hi <= eps) return;
  const notches = tool.pads.patches.map(p => {
    if (hi > v3.dot(p.sweep,outward)+eps || p.loop.length!==4 || p.loop.some(e=>e.via)) return;
    return notch(p.loop.map(({from})=>{
      const d=v3.sub(from,outer.center);
      return [v3.dot(d,x),v3.dot(d,y)];
    }), outer.radius, inner.radius);
  });
  if (!notches.length || notches.some(n=>!n)) return;
  const sorted=notches.filter(n=>n!==undefined).sort((a,b)=>a.start-b.start);
  const toWorld=(p: Vec2): Vec3=>v3.add(outer.center,v3.add(v3.scale(x,p[0]),v3.scale(y,p[1])));
  const at=(a:number):Vec3=>toWorld([outer.radius*Math.cos(a),outer.radius*Math.sin(a)]);
  const outline: Prism['loops'][number]=[];
  for (let i=0; i<sorted.length; i++) {
    const n=sorted[i], next=sorted[(i+1)%sorted.length];
    const end=n.start+n.width, nextStart=next.start+(i+1===sorted.length?tau:0);
    const gap=nextStart-end;
    if (gap<=eps) return;
    for (const {a} of n.path) outline.push({from:toWorld(a)});
    const steps=Math.ceil(gap/(Math.PI/2)), step=gap/steps;
    for(let j=0;j<steps;j++) outline.push({
      from:j?at(end+j*step):toWorld(n.path.at(-1)!.b),
      via:at(end+(j+0.5)*step),
    });
  }
  return {...target,loops:[outline,target.loops[1]],tolerance:Math.min(target.tolerance,tool.tolerance)};
}

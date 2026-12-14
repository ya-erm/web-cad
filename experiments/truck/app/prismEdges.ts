import { v3 } from '../../../src/core/math';
import type { SelRef, Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

type Treatment = 'round' | 'chamfer';

/** Exact profile treatment corresponding to a uniform fillet or equal-distance
 * chamfer along a straight, full-height prismatic edge. Other edge kinds or
 * ambiguous references are refused; no mesh or OpenCascade lookup is used. */
export function treatPrismEdges(body: Prism, partId: string, refs: SelRef[], amount: number, kind: Treatment): Prism {
  if (body.pads || body.pocket || body.slots || body.slab || body.csg) throw Error("обработка кромок на призме с выемкой или выступами пока не поддерживается");
  if (body.revolve || !Number.isFinite(amount) || amount <= 1e-6 || !refs.length)
    throw Error('Нужна положительная величина и рёбра простого выдавливания');
  const length = v3.len(body.sweep), dir = v3.norm(body.sweep);
  const loop = body.loops[0];
  const selected = new Set<number>();
  const eps = Math.max(1e-5, length * 1e-7);
  const fullExtentPoints=loop.flatMap(({from})=>[from,v3.add(from,body.sweep)]);
  const low=[0,1,2].map(a=>Math.min(...fullExtentPoints.map(p=>p[a])));
  const high=[0,1,2].map(a=>Math.max(...fullExtentPoints.map(p=>p[a])));
  const middle=(p:Vec3)=>v3.add(p,v3.scale(body.sweep,.5));
  const relative=(p:Vec3)=>p.map((x,a)=>(x-low[a])/(high[a]-low[a]));
  const rectangularFootprint=loop.length===4 && !!dir.find(a=>Math.abs(a)>1-1e-7) &&
    loop.every(({from,via},i)=>{
      const along=v3.norm(v3.sub(loop[(i+1)%loop.length].from,from));
      return !via && along.filter(a=>Math.abs(a)>1-1e-7).length===1 &&
        Math.abs(v3.dot(dir,along))<1e-7;
    }) && high.every((x,a)=>x-low[a]>eps);
  for (const r of refs) {
    if (r.kind !== 'edge' || r.partId !== partId || r.sig.type !== 'LINE' || !r.sig.dir
      || Math.abs(v3.dot(v3.norm(r.sig.dir), dir)) < 1 - 1e-7)
      throw Error('Ребро должно быть прямым и проходить через всю высоту исходного выдавливания');
    let matches = Math.abs(r.sig.size-length)<=eps
      ? loop.flatMap((e,i)=>v3.dist(middle(e.from),r.sig.center)<=eps?[i]:[])
      : [];
    // A resized axis-aligned rectangular extrusion still has exactly one
    // full-height straight edge at each normalized corner in its old selection.
    if(!matches.length&&rectangularFootprint&&r.sig.rel?.every(Number.isFinite)){
      const anchor=r.sig.rel;
      matches=loop.flatMap((e,i)=>relative(middle(e.from)).every((x,a)=>Math.abs(x-anchor[a])<1e-5)?[i]:[]);
    }
    if (matches.length !== 1) throw Error('Ребро нельзя однозначно сопоставить с углом профиля');
    selected.add(matches[0]);
  }

  type Corner = { entry: Vec3; exit: Vec3; via?: Vec3; trim: number };
  const corner = new Map<number, Corner>();
  const n = loop.length;
  for (const i of selected) {
    const a = loop[(i + n - 1) % n], b = loop[i], c = loop[(i + 1) % n];
    if (a.via || b.via) throw Error('Поддержаны углы между двумя прямыми, не между дугами');
    const u = v3.norm(v3.sub(a.from, b.from)), v = v3.norm(v3.sub(c.from, b.from));
    const theta = Math.acos(Math.max(-1, Math.min(1, v3.dot(u, v))));
    if (theta < 1e-5 || theta > Math.PI - 1e-5) throw Error('Угол вырожден или уже гладкий');
    const trim = kind === 'round' ? amount / Math.tan(theta / 2) : amount;
    const entry = v3.add(b.from, v3.scale(u, trim)), exit = v3.add(b.from, v3.scale(v, trim));
    const center = v3.add(b.from, v3.scale(v3.norm(v3.add(u, v)), amount / Math.sin(theta / 2)));
    const via = kind === 'round' ? v3.add(center, v3.scale(v3.norm(v3.sub(b.from, center)), amount)) : undefined;
    corner.set(i, { entry, exit, via, trim });
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, trims = (corner.get(i)?.trim ?? 0) + (corner.get(j)?.trim ?? 0);
    if (trims && trims >= v3.dist(loop[i].from, loop[j].from) - eps)
      throw Error('Скругление или фаска слишком велики для соседнего участка');
  }
  const updated = loop.flatMap((segment, i) => {
    const c = corner.get(i);
    return c ? [{ from: c.entry, ...(c.via ? { via: c.via } : {}) }, { from: c.exit }] : [segment];
  });
  return { ...body, loops: [updated, ...body.loops.slice(1)] };
}

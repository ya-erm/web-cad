export type SectionMesh = { positions: Float32Array; indices?: Uint32Array };

/** Count closed contours on a section through a single solid mesh.
 * Return undefined for a degenerate/open cut instead of guessing. */
export function sectionContours(mesh: SectionMesh, axis: number, plane: number, weld = 0.0002): Contour[] | undefined {
  const { positions: p, indices } = mesh;
  const n = indices?.length ?? p.length / 3;
  if (n > 900_000) return undefined;
  const u = (axis + 1) % 3, v = (axis + 2) % 3;
  const eps = Math.max(weld * 0.01, 1e-9);
  const nodes: { x: number; y: number; next: Set<number> }[] = [];
  const buckets = new Map<string, number[]>();
  const key = (a: number, b: number) => `${a}:${b}`;
  const insert = (x: number, y: number) => {
    const a = Math.floor(x / weld), b = Math.floor(y / weld);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const idx of buckets.get(key(a+i,b+j)) ?? []) {
        if (Math.hypot(nodes[idx].x-x,nodes[idx].y-y) <= weld) return idx;
      }
    }
    const id = nodes.length, k = key(a,b);
    nodes.push({ x, y, next: new Set() });
    const from = buckets.get(k) ?? [];
    from.push(id);
    buckets.set(k, from);
    return id;
  };
  for (let i = 0; i + 2 < n; i += 3) {
    const xyz = [0, 1, 2].map(j => 3 * (indices?.[i+j] ?? (i+j)));
    const distance = xyz.map(idx => p[idx+axis] - plane);
    if (distance.every(d=>d>eps) || distance.every(d=>d<-eps)) continue;
    if (distance.some(d=>Math.abs(d)<=eps || !Number.isFinite(d))) return undefined;
    const ends: number[] = [];
    for (let k = 0; k < 3; k++) {
      const j = (k+1)%3;
      if ((distance[k] > 0) === (distance[j] > 0)) continue;
      const a = xyz[k], b = xyz[j], t = distance[k] / (distance[k]-distance[j]);
      ends.push(insert(p[a+u]+t*(p[b+u]-p[a+u]),p[a+v]+t*(p[b+v]-p[a+v])));
    }
    if (ends.length === 2 && ends[0] !== ends[1]) {
      nodes[ends[0]].next.add(ends[1]);
      nodes[ends[1]].next.add(ends[0]);
    }
  }
  if (!nodes.length || nodes.some(n => n.next.size !== 2)) return undefined;
  const seen = new Set<number>(), loops: Contour[] = [];
  for (let start = 0; start < nodes.length; start++) {
    if (seen.has(start)) continue;
    let prev = -1, curr = start, area = 0, sx = 0, sy = 0;
    const origin = nodes[start];
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    do {
      if (seen.has(curr)) return undefined;
      seen.add(curr);
      const { x, y, next } = nodes[curr];
      const following = [...next].find(n => n !== prev)!;
      const p = nodes[following];
      const ax = x-origin.x, ay = y-origin.y, bx = p.x-origin.x, by = p.y-origin.y;
      const cross = ax * by - ay * bx;
      area += cross; sx += (ax + bx) * cross; sy += (ay + by) * cross;
      bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
      prev = curr; curr = following;
    } while (curr !== start);
    if (Math.abs(area) < eps * eps) return undefined;
    loops.push({ center: [origin.x + sx / (3 * area), origin.y + sy / (3 * area)], bounds });
  }
  return loops;
}
export type Contour = { center: [number, number]; bounds: number[] };
export function sectionLoops(mesh: SectionMesh, axis: number, plane: number, weld?: number): number | undefined {
  return sectionContours(mesh, axis, plane, weld)?.length;
}
export function contourDifference(a: Contour[], b: Contour[], eps: number): boolean {
  if (a.length !== b.length) return true;
  // Find a one-to-one match even when two nearly touching loops are both
  // candidates. Geometry in model coordinates makes translated holes visible.
  const matches = a.map(p => b.flatMap((q,i) =>
    Math.hypot(p.center[0]-q.center[0],p.center[1]-q.center[1]) <= eps
    && p.bounds.every((v,j) => Math.abs(v-q.bounds[j]) <= eps) ? [i] : []));
  const owners = new Map<number,number>();
  const match = (i: number, visited: Set<number>): boolean => matches[i].some(j => {
    if (visited.has(j)) return false;
    visited.add(j);
    const owner = owners.get(j);
    if (owner !== undefined && !match(owner, visited)) return false;
    owners.set(j,i);
    return true;
  });
  return matches.some((_,i) => !match(i,new Set()));
}

/** Orientation witness in world coordinates. Bounds and volume alone can
 * hide rotated or mirrored internal details. A missing comparison is
 * unverified, never a pass; additional fractions avoid coplanar triangles. */
export function assemblySectionCheck(
  a: SectionMesh, b: SectionMesh, min: readonly number[], max: readonly number[], eps: number,
): 'match' | 'different' | 'unverified' {
  let unverified=false;
  for(let axis=0;axis<3;axis++){
    let paired=false;
    for(const fraction of [0.487,0.319,0.671]){
      const plane=min[axis]+(max[axis]-min[axis])*fraction;
      const first=sectionContours(a,axis,plane), second=sectionContours(b,axis,plane);
      if(!first||!second)continue;
      if(contourDifference(first,second,eps))return 'different';
      paired=true;
      break;
    }
    unverified ||= !paired;
  }
  return unverified ? 'unverified' : 'match';
}

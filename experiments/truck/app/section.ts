export type SectionMesh = { positions: Float32Array; indices?: Uint32Array };

/** Count closed contours on a section through a single solid mesh.
 * Return undefined for a degenerate/open cut instead of guessing. */
export function sectionLoops(mesh: SectionMesh, axis: number, plane: number, weld = 0.0002): number | undefined {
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
  const seen = new Set<number>();
  let loops = 0;
  for (let i = 0; i < nodes.length; i++) {
    if (seen.has(i)) continue;
    loops++;
    const stack = [i];
    while (stack.length) {
      const p = stack.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      stack.push(...nodes[p].next);
    }
  }
  return loops;
}

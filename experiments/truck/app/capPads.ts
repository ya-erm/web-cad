import { v3 } from '../../../src/core/math';
import type { Vec3 } from '../../../src/core/types';
import type { Prism } from './model';

const eps = 1e-7;
const finite = (p: Vec3) => p.every(Number.isFinite);

// Certify one convex cap described by supporting lines and optionally a
// shared disk. The wire itself, not the certificate, supplies the geometry.
export function capContains(loop: Prism['loops'][number], axis: Vec3) {
  if (loop.length < 3 || loop.some(({from, via}) => !finite(from) || via && !finite(via))) return;
  const edges = loop.map(({from}, i) => v3.sub(loop[(i + 1) % loop.length].from, from));
  if (edges.some(d => v3.len(d) <= eps || Math.abs(v3.dot(d, axis)) > eps)) return;
  const sign = Math.sign(v3.dot(v3.cross(edges[0], edges[1]), axis));
  if (!sign) return;
  const walls = edges.map(d => v3.scale(v3.norm(v3.cross(axis, d)), sign));
  if (walls.some((n, i) => loop.some(({from}, j) =>
    j !== i && j !== (i + 1) % loop.length && v3.dot(v3.sub(from, loop[i].from), n) <= eps))) return;
  let disk: {center: Vec3; radius: number} | undefined;
  const minorArcs: {direction: Vec3; cosHalf: number}[] = [];
  for (let i = 0; i < loop.length; i++) {
    const {from, via} = loop[i];
    if (!via) continue;
    const mid = v3.add(from, v3.scale(edges[i], 0.5));
    const bulge = v3.sub(via, mid);
    const h = v3.len(edges[i]) / 2, sag = v3.len(bulge);
    const out = v3.neg(walls[i]);
    if (sag <= eps || sag >= h - eps || v3.dist(bulge, v3.scale(out, sag)) > eps) return;
    const radius = (h * h + sag * sag) / (2 * sag);
    const center = v3.add(via, v3.scale(out, -radius));
    if (disk && (v3.dist(disk.center, center) > eps || Math.abs(disk.radius - radius) > eps)) return;
    disk = {center, radius};
    minorArcs.push({direction: out, cosHalf: (radius - sag) / radius});
  }
  const straight = walls.map((inward, i) => ({inward, p: loop[i].from, arc: loop[i].via})).filter(w => !w.arc);
  if (disk) {
    const {center, radius} = disk;
    if (loop.some(({from}) => v3.dist(from, center) > radius + eps)) return;
    // An arc's minimum over a wall lies at an endpoint or at the wall's
    // opposite radial direction, when that direction lies on the minor arc.
    if (straight.some(({inward, p}) => minorArcs.some(({direction, cosHalf}) =>
      -v3.dot(inward, direction) >= cosHalf - eps && v3.dot(v3.sub(center, p), inward) < radius - eps))) return;
  }
  return (p: Vec3) =>
    straight.every(({inward, p: wall}) => v3.dot(v3.sub(p, wall), inward) > eps) &&
    (!disk || v3.dist(p, disk.center) < disk.radius - eps);
}

export function separate(a: Vec3[], b: Vec3[], axis: Vec3) {
  // The separating axes of the two convex profiles certify that neither
  // the caps nor the original overlapping portions of the pads touch.
  return [a, b].some(v => v.some((p, i) => {
    const n = v3.norm(v3.cross(axis, v3.sub(v[(i + 1) % v.length], p)));
    const aa = a.map(q => v3.dot(v3.sub(q, p), n)), bb = b.map(q => v3.dot(v3.sub(q, p), n));
    return Math.max(...aa) < Math.min(...bb) - eps || Math.max(...bb) < Math.min(...aa) - eps;
  }));
}

function convexQuad(tool: Prism, axis: Vec3): Vec3[] | undefined {
  if (tool.revolve || tool.pocket || tool.slots || tool.slab || tool.csg || tool.bevel || tool.pads || tool.loops.length !== 1 ||
      !finite(tool.sweep) || v3.len(v3.cross(axis, tool.sweep)) > eps) return;
  const ring = tool.loops[0];
  if (ring.length !== 4 || ring.some(e => e.via || !finite(e.from))) return;
  const points = ring.map(e => e.from);
  if (points.some(p => Math.abs(v3.dot(v3.sub(p, points[0]), axis)) > eps)) return;
  return capContains(ring, axis) ? points : undefined;
}

/** Union straight separated pads that start inside a solid extrusion and
 * cross just one of its caps. Existing features on that cap are rejected. */
export function addCapPads(base: Prism, tools: Prism[]): Prism | undefined {
  if (base.revolve || base.bevel || base.slots || base.slab || base.csg || base.pads || base.loops.length !== 1 || !tools.length || tools.length > 64) return;
  const depth = v3.len(base.sweep);
  if (!Number.isFinite(depth) || depth <= eps) return;
  const axis = v3.scale(base.sweep, 1 / depth);
  const contains = capContains(base.loops[0], axis);
  if (!contains) return;
  const origin = base.loops[0][0].from;
  const at = (q: Vec3) => v3.dot(v3.sub(q, origin), axis);
  let side: boolean | undefined;
  const patches: NonNullable<Prism['pads']>['patches'] = [];
  const footprints: Vec3[][] = [];
  for (const tool of tools) {
    const ring = convexQuad(tool, axis);
    if (!ring) return;
    const z = at(ring[0]), end = z + v3.dot(tool.sweep, axis);
    const lo = Math.min(z, end), hi = Math.max(z, end);
    const onEnd = lo > eps && lo < depth - eps && hi > depth + eps;
    const onStart = lo < -eps && hi > eps && hi < depth - eps;
    if ((!onEnd && !onStart) || side !== undefined && side !== onEnd) return;
    if (base.pocket) {
      if (base.pocket.onEnd === onEnd) return;
      const floor = at(base.pocket.floor[0].from);
      if (onEnd ? lo <= floor + eps : hi >= floor - eps) return;
    }
    side = onEnd;
    const projected = ring.map(from => v3.add(from, v3.scale(axis, -z)));
    if (projected.some(q => !contains(q)) || footprints.some(p => !separate(p, projected, axis))) return;
    footprints.push(projected);
    const cap = onEnd ? depth : 0;
    patches.push({loop: projected.map(from => ({from: v3.add(from, v3.scale(axis, cap))})),
      sweep: v3.scale(axis, (onEnd ? hi : lo) - cap)});
  }
  return {...base, tolerance: Math.min(base.tolerance, ...tools.map(t => t.tolerance)), pads: {onEnd: side!, patches}};
}

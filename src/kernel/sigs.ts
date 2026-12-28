// Geometric signatures for persistent references (no OpenCascade dependency, used on both threads).

import type { GeomSig, Vec3 } from '../core/types';
import type { EdgeInfo, FaceInfo } from './protocol';
import { v3 } from '../core/math';

export const MIN_PART_SCALE = 1e-3;
export const HINT_SCORE_LIMIT = 1e-4;

function sizeScore(a: number, b: number) {
  return Math.abs(Math.log((Math.abs(a) + 1e-9) / (Math.abs(b) + 1e-9)));
}

function dirScore(a?: Vec3, b?: Vec3, unsigned = false) {
  if (!a || !b) return 0;
  const d = v3.dot(a, b);
  return 1 - (unsigned ? Math.abs(d) : d);
}

/** Geometric part of the score: best of absolute and bbox-relative position match. */
export function positionScore(sig: GeomSig, center: Vec3, scale: number, bbox?: [Vec3, Vec3]) {
  const abs = v3.dist(sig.center, center) / scale;
  if (!sig.rel || !bbox) return abs;
  const rel = relativeTo(bbox, center)!;
  return Math.min(abs, v3.dist(sig.rel, rel) * 8);
}

function faceScore(sig: GeomSig, f: FaceInfo, scale: number, bbox: [Vec3, Vec3]) {
  let s = positionScore(sig, f.center, scale, bbox);
  if (sig.type !== f.type) s += 5;
  s += dirScore(sig.normal, f.normal) * 2;
  if (sig.radius !== undefined && f.radius !== undefined) s += Math.min(Math.abs(sig.radius - f.radius) / scale, 1);
  s += Math.min(sizeScore(sig.size, f.area) * 0.3, 1);
  return s;
}

export function edgeScore(sig: GeomSig, e: EdgeInfo, scale: number, bbox?: [Vec3, Vec3]) {
  let s = positionScore(sig, e.center, scale, bbox);
  if (sig.type !== e.type) s += 5;
  s += dirScore(sig.dir, e.dir, true) * 2;
  if (sig.radius !== undefined && e.radius !== undefined) s += Math.min(Math.abs(sig.radius - e.radius) / scale, 1);
  s += Math.min(sizeScore(sig.size, e.length) * 0.3, 1);
  return s;
}

export function bestIndex<T>(length: number, at: (i: number) => T, score: (t: T) => number, hint: number): number {
  if (hint >= 0 && hint < length && score(at(hint)) < HINT_SCORE_LIMIT) return hint;
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < length; i++) {
    const s = score(at(i));
    if (s < bestScore) {
      bestScore = s;
      best = i;
    }
  }
  return bestScore < 4 ? best : -1;
}

/** Match the same persistent face reference in a viewport preview and an exact build. */
export function faceIndex(sig: GeomSig, hint: number, faces: FaceInfo[], bbox: [Vec3, Vec3]) {
  const scale = Math.max(v3.dist(...bbox) * 0.05, MIN_PART_SCALE);
  return bestIndex(faces.length, (i) => faces[i], (f) => faceScore(sig, f, scale, bbox), hint);
}

/** Position of p inside the box, 0..1 per axis (0.5 on degenerate axes). */
export function relativeTo(bbox: [Vec3, Vec3] | undefined, p: Vec3): Vec3 | undefined {
  if (!bbox) return undefined;
  const [lo, hi] = bbox;
  return [0, 1, 2].map((i) => {
    const d = hi[i] - lo[i];
    return d > 1e-9 ? (p[i] - lo[i]) / d : 0.5;
  }) as Vec3;
}

export function faceSig(f: FaceInfo, bbox?: [Vec3, Vec3]): GeomSig {
  return { type: f.type, center: f.center, normal: f.normal, size: f.area, radius: f.radius, rel: relativeTo(bbox, f.center) };
}

export function edgeSig(e: EdgeInfo, bbox?: [Vec3, Vec3]): GeomSig {
  return { type: e.type, center: e.center, dir: e.dir, size: e.length, radius: e.radius, rel: relativeTo(bbox, e.center) };
}

export function vertexSig(p: Vec3, bbox?: [Vec3, Vec3]): GeomSig {
  return { type: 'VERTEX', center: p, size: 0, rel: relativeTo(bbox, p) };
}

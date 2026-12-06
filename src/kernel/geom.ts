// Thin helpers over replicad / OpenCascade used by the feature builders.
// IMPORTANT: replicad's Shape.translate/rotate/mirror/scale delete their receiver.
// Shapes are shared between cached build states, so we only use the free functions here.

import * as R from 'replicad';
import type { PlaneFrame, Vec2, Vec3 } from '../core/types';
import { toWorld, v3 } from '../core/math';
import type { ProfileCurve, ProfileLoop, SketchRegion } from '../sketch/regions';
import { fatalKernelError } from './errors';

export type Shape3D = R.Shape3D;

export class FeatureError extends Error {}

export function fail(msg: string): never {
  throw new FeatureError(msg);
}

export function frameToPlane(f: PlaneFrame): R.Plane {
  return new R.Plane(f.origin, f.xDir, f.normal);
}

export function translated<T extends R.AnyShape>(s: T, v: Vec3): Shape3D {
  return R.cast(R.translate(s.wrapped, v)) as Shape3D;
}

/** angle in degrees */
export function rotated<T extends R.AnyShape>(s: T, angleDeg: number, origin: Vec3, axis: Vec3): Shape3D {
  return R.cast(R.rotate(s.wrapped, angleDeg, origin, axis)) as Shape3D;
}

export function mirrored<T extends R.AnyShape>(s: T, origin: Vec3, normal: Vec3): Shape3D {
  return R.cast(R.mirror(s.wrapped, normal, origin)) as Shape3D;
}

export function scaled<T extends R.AnyShape>(s: T, factor: number, center: Vec3): Shape3D {
  return R.cast(R.scale(s.wrapped, center, factor)) as Shape3D;
}

export function solidsOf(s: R.AnyShape): R.Solid[] {
  if (s instanceof R.Solid) return [s];
  return [...R.iterTopo(s.wrapped, 'solid')].map((x) => R.cast(x) as R.Solid);
}

type SubShape = { face: R.Face; edge: R.Edge; vertex: R.Vertex };

/**
 * The distinct faces / edges / vertices of a shape, in the order replicad's `faces` / `edges` (iterTopo) gives them
 * (references count on it), found in linear time: iterTopo compares each with every one before it — half a minute
 * for an imported mesh of thousands of faces.
 */
export function subShapes<K extends keyof SubShape>(s: R.AnyShape, kind: K): SubShape[K][] {
  const oc = R.getOC();
  const T = oc.TopAbs_ShapeEnum;
  const ex = new oc.TopExp_Explorer(s.wrapped, kind === 'face' ? T.TopAbs_FACE : kind === 'edge' ? T.TopAbs_EDGE : T.TopAbs_VERTEX, T.TopAbs_SHAPE);
  const seen = new Map<number, (typeof s.wrapped)[]>();
  const out: SubShape[K][] = [];
  try {
    for (; ex.More(); ex.Next()) {
      const item = ex.Current();
      const h = oc.ReplicadShapeHasher.HashCode(item, 2147483647);
      const same = seen.get(h);
      if (same?.some((x) => x.IsSame(item))) {
        item.delete();
        continue;
      }
      if (same) same.push(item);
      else seen.set(h, [item]);
      out.push(R.cast(item) as SubShape[K]);
    }
  } finally {
    ex.delete();
  }
  return out;
}

/** A surface body (Onshape surfaces): faces with no solid — open shells, sheets. */
export function isSurface(s: R.AnyShape): boolean {
  if (solidsOf(s).length) return false;
  const oc = R.getOC();
  const ex = new oc.TopExp_Explorer(s.wrapped, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const any = ex.More();
  ex.delete();
  return any;
}

/** Faces sewn together into one shell (or the face itself) — a surface body. */
export function sewFaces(faces: R.Face[]): Shape3D {
  if (faces.length === 1) return faces[0].clone() as unknown as Shape3D;
  const oc = R.getOC();
  const sew = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
  for (const f of faces) sew.Add(f.wrapped);
  sew.Perform(new oc.Message_ProgressRange());
  const out = R.cast(sew.SewedShape()) as Shape3D;
  sew.delete();
  return out;
}

/**
 * `target` split by `tool` (faces, OCCT Splitter) into pieces: a solid's solids, or a surface's faces grouped into
 * sheets — faces stay together across their shared edges except where the edge lies on the tool (the cut).
 */
export function splitPieces(target: Shape3D, tool: R.AnyShape): Shape3D[] {
  const oc = R.getOC();
  const sp = new oc.BRepAlgoAPI_Splitter();
  const args = new oc.NCollection_List_TopoDS_Shape();
  args.Append(target.wrapped);
  const tools = new oc.NCollection_List_TopoDS_Shape();
  tools.Append(tool.wrapped);
  sp.SetArguments(args);
  sp.SetTools(tools);
  sp.Build(new oc.Message_ProgressRange());
  const done = sp.IsDone();
  const res = done ? R.cast(sp.Shape()) : null;
  sp.delete();
  args.delete();
  tools.delete();
  if (!res) fail('Split failed');
  if (!isSurface(target)) return solidsOf(res);
  const faces = [...R.iterTopo(res.wrapped, 'face')].map((x) => R.cast(x) as R.Face);
  // union-find of faces over the edges they share off the tool
  const root = faces.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const seen = new Map<number, { e: R.Edge; face: number }[]>();
  const onTool = (e: R.Edge) => {
    const v = R.makeVertex(e.pointAt(0.5));
    const d = R.measureDistanceBetween(v, tool);
    v.delete();
    return d < 1e-5;
  };
  faces.forEach((f, fi) => {
    for (const e of f.edges) {
      const bucket = seen.get(e.hashCode) ?? [];
      const other = bucket.find((b) => b.e.isSame(e) && b.face !== fi);
      if (!other) {
        bucket.push({ e, face: fi });
        seen.set(e.hashCode, bucket);
      } else if (find(other.face) !== find(fi) && !onTool(e)) root[find(fi)] = find(other.face);
    }
  });
  const groups = new Map<number, R.Face[]>();
  faces.forEach((f, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), f]));
  return [...groups.values()].map((g) => sewFaces(g));
}

/**
 * The bodies a shape is made of (a composite's): its solids, then its surfaces — shells outside the solids, faces
 * outside the shells; a shape that is one body — itself.
 */
export function bodiesOf(shape: Shape3D): Shape3D[] {
  if (!(shape instanceof R.Compound || shape instanceof R.CompSolid)) return [shape];
  const oc = R.getOC();
  const ta = oc.TopAbs_ShapeEnum;
  const out: Shape3D[] = [];
  for (const [find, avoid] of [
    [ta.TopAbs_SOLID, ta.TopAbs_SHAPE],
    [ta.TopAbs_SHELL, ta.TopAbs_SOLID],
    [ta.TopAbs_FACE, ta.TopAbs_SHELL],
  ]) {
    const ex = new oc.TopExp_Explorer(shape.wrapped, find, avoid);
    for (; ex.More(); ex.Next()) out.push(R.cast(ex.Current()) as Shape3D);
    ex.delete();
  }
  return out.length ? out : [shape];
}

export function compoundOf(shapes: R.AnyShape[]): Shape3D {
  if (shapes.length === 1) return shapes[0] as Shape3D;
  // makeCompound deletes its inputs' wrappers, so pass clones.
  return R.makeCompound(shapes.map((s) => s.clone())) as Shape3D;
}

function isValidSolidResult(shape: Shape3D): boolean {
  if (!solidsOf(shape).length) return false;
  const oc = R.getOC();
  const check = new oc.BRepCheck_Analyzer(shape.wrapped);
  try {
    return check.IsValid();
  } finally {
    check.delete();
  }
}

/** Use the usual simplified topology when it is valid. OCCT can fail to unify faces on an otherwise valid fuse. */
export function fuseWithFallback(a: Shape3D, b: Shape3D): Shape3D {
  try {
    const shape = a.fuse(b);
    if (isValidSolidResult(shape)) return shape;
    shape.delete();
  } catch (e) {
    if (fatalKernelError(e)) throw e;
  }

  const oc = R.getOC();
  const fuse = new oc.BRepAlgoAPI_Fuse();
  const args = new oc.NCollection_List_TopoDS_Shape();
  const tools = new oc.NCollection_List_TopoDS_Shape();
  try {
    args.Append(a.wrapped);
    tools.Append(b.wrapped);
    fuse.SetArguments(args);
    fuse.SetTools(tools);
    fuse.SetNonDestructive(true);
    fuse.Build();
    if (!fuse.IsDone() || fuse.HasErrors()) fail('Geometry operation failed');
    const shape = R.cast(fuse.Shape());
    if (R.isShape3D(shape) && isValidSolidResult(shape)) return shape;
    shape.delete();
    fail('Geometry operation failed');
  } finally {
    fuse.delete();
    args.delete();
    tools.delete();
  }
}

/**
 * The shapes as one: fused where their boxes meet, the groups apart put together as they are (a Boolean of each with
 * all before it would take minutes for a sketch's text — each letter a solid of its own).
 */
export function fuseAll(shapes: Shape3D[], fusePair: (a: Shape3D, b: Shape3D) => Shape3D = (a, b) => a.fuse(b)): Shape3D {
  if (shapes.length === 0) fail('Nothing to fuse');
  if (shapes.length === 1) return shapes[0];
  const boxes = shapes.map((s) => bboxOf(s));
  const size = Math.max(...boxes.map(([lo, hi]) => v3.dist(lo, hi)));
  const gap = Math.max(size * 1e-6, 1e-7);
  const boxesMeet = (a: [Vec3, Vec3], b: [Vec3, Vec3]) => [0, 1, 2].every((k) => a[0][k] <= b[1][k] + gap && b[0][k] <= a[1][k] + gap);
  // (boxes of letters side by side meet; the letters do not)
  const oc = R.getOC();
  const meet = (i: number, j: number) => {
    if (!boxesMeet(boxes[i], boxes[j])) return false;
    const d = new oc.BRepExtrema_DistShapeShape(shapes[i].wrapped, shapes[j].wrapped);
    const apart = d.IsDone() && d.Value() > gap;
    d.delete();
    return !apart;
  };
  const parent = shapes.map((_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) if (root(i) !== root(j) && meet(i, j)) parent[root(j)] = root(i);
  const groups = new Map<number, Shape3D[]>();
  shapes.forEach((s, i) => {
    const g = groups.get(root(i));
    if (g) g.push(s);
    else groups.set(root(i), [s]);
  });
  const fused = [...groups.values()].map((group) => {
    let acc = group[0];
    for (let i = 1; i < group.length; i++) acc = fusePair(acc, group[i]);
    return acc;
  });
  return compoundOf(fused);
}

/** Merge coplanar / co-surface faces (keep the shape on failure). Replicad Booleans already do this themselves. */
export function simplified(s: Shape3D): Shape3D {
  try {
    return s.simplify();
  } catch {
    return s;
  }
}

export function isEmptyShape(s: R.AnyShape | null | undefined): boolean {
  if (!s) return true;
  try {
    return solidsOf(s).length === 0;
  } catch {
    return true;
  }
}

/** Shapes' exact boxes — once per shape (shapes are not changed in place). */
const boxCache = new WeakMap<object, [Vec3, Vec3]>();
const broadBoxCache = new WeakMap<object, [Vec3, Vec3]>();

type OcBox = { CornerMin(): OcXYZ; CornerMax(): OcXYZ; IsVoid(): boolean; delete(): void };
type OcXYZ = { X(): number; Y(): number; Z(): number };

/**
 * A shape's exact box (as replicad's AddOptimal has it) without its cost on big parts: face by face, the larger
 * first; a face whose quick box (BRepBndLib::Add — never smaller than the face) lies within what the others make
 * cannot widen it and is skipped (the tori of a hundred hole rims inside a plate); the others count exactly.
 */
function exactBox(s: R.AnyShape): [Vec3, Vec3] | null {
  const oc = R.getOC() as unknown as {
    Bnd_Box: new () => OcBox;
    BRepBndLib: { Add(s: unknown, b: OcBox, tri: boolean): void; AddOptimal(s: unknown, b: OcBox, tri: boolean, tol: boolean): void };
  };
  const corners = (b: OcBox): [Vec3, Vec3] => {
    const lo = b.CornerMin();
    const hi = b.CornerMax();
    return [
      [lo.X(), lo.Y(), lo.Z()],
      [hi.X(), hi.Y(), hi.Z()],
    ];
  };
  const faces = subShapes(s, 'face').map(({ wrapped: f }) => {
    const b = new oc.Bnd_Box();
    oc.BRepBndLib.Add(f, b, false);
    const quick = b.IsVoid() ? null : corners(b);
    b.delete();
    return { f, quick };
  });
  if (!faces.length || faces.some((x) => !x.quick)) return null;
  const size = (q: [Vec3, Vec3]) => v3.dist(q[0], q[1]);
  faces.sort((a, b) => size(b.quick!) - size(a.quick!));
  let lo: Vec3 = [Infinity, Infinity, Infinity];
  let hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const { f, quick } of faces) {
    const [qa, qb] = quick!;
    if ([0, 1, 2].every((i) => qa[i] >= lo[i] && qb[i] <= hi[i])) continue;
    const b = new oc.Bnd_Box();
    oc.BRepBndLib.AddOptimal(f, b, false, false);
    if (!b.IsVoid()) {
      const [a, c] = corners(b);
      lo = [Math.min(lo[0], a[0]), Math.min(lo[1], a[1]), Math.min(lo[2], a[2])];
      hi = [Math.max(hi[0], c[0]), Math.max(hi[1], c[1]), Math.max(hi[2], c[2])];
    }
    b.delete();
  }
  return Number.isFinite(lo[0]) ? [lo, hi] : null;
}

export function bboxOf(s: R.AnyShape): [Vec3, Vec3] {
  let box = boxCache.get(s);
  if (!box) {
    box = exactBox(s) ?? undefined;
    if (!box) {
      // no faces (a wire, a point): as replicad has it
      const bb = s.boundingBox;
      const [a, b] = bb.bounds;
      box = [a as Vec3, b as Vec3];
      bb.delete();
    }
    boxCache.set(s, box);
  }
  return [[...box[0]], [...box[1]]];
}

/**
 * A conservative box for rejection tests and oversized tools. Add encloses the whole shape without the expensive
 * surface extrema of AddOptimal. Measurements and persistent references keep using the exact bboxOf instead.
 */
export function broadBoxOf(s: R.AnyShape): [Vec3, Vec3] {
  const cached = boxCache.get(s) ?? broadBoxCache.get(s);
  if (cached) return [[...cached[0]], [...cached[1]]];
  const b = new R.BoundingBox();
  try {
    R.getOC().BRepBndLib.Add(s.wrapped, b.wrapped, false);
    if (b.wrapped.IsVoid()) return bboxOf(s);
    const [lo, hi] = b.bounds as [Vec3, Vec3];
    if (![...lo, ...hi].every(Number.isFinite)) return bboxOf(s);
    const box: [Vec3, Vec3] = [[...lo], [...hi]];
    broadBoxCache.set(s, box);
    return [[...box[0]], [...box[1]]];
  } finally {
    b.delete();
  }
}

export function bboxDiag(b: [Vec3, Vec3]) {
  return v3.dist(b[0], b[1]);
}

/** Distance between shapes (0 when touching/intersecting). */
export function shapesTouch(a: R.AnyShape, b: R.AnyShape, tol = 1e-6): boolean {
  const [a0, a1] = broadBoxOf(a);
  const [b0, b1] = broadBoxOf(b);
  for (let i = 0; i < 3; i++) {
    if (a1[i] < b0[i] - tol * 10 || b1[i] < a0[i] - tol * 10) return false;
  }
  const d = new R.DistanceTool();
  try {
    return d.distanceBetween(a, b) <= tol * 10;
  } finally {
    d.delete();
  }
}

// ---------------------------------------------------------------------------
// Profiles from sketch regions
// ---------------------------------------------------------------------------

function arcMid(c: Vec2, r: number, start: Vec2, end: Vec2, ccw: boolean): Vec2 {
  const a0 = Math.atan2(start[1] - c[1], start[0] - c[0]);
  let a1 = Math.atan2(end[1] - c[1], end[0] - c[0]);
  if (ccw) {
    while (a1 <= a0 + 1e-12) a1 += Math.PI * 2;
  } else {
    while (a1 >= a0 - 1e-12) a1 -= Math.PI * 2;
  }
  const am = (a0 + a1) / 2;
  return [c[0] + r * Math.cos(am), c[1] + r * Math.sin(am)];
}

function ellipseEdge(
  f: PlaneFrame,
  c: Vec2,
  rx: number,
  ry: number,
  rot: number,
  reversed: boolean,
  t0?: number,
  t1?: number,
): R.Edge {
  // makeEllipse requires major >= minor: swap axes if needed (rotate by 90°).
  let major = rx;
  let minor = ry;
  let ang = rot;
  let shift = 0;
  if (ry > rx) {
    major = ry;
    minor = rx;
    ang = rot + Math.PI / 2;
    shift = -Math.PI / 2;
  }
  const xd: Vec3 = v3.add(v3.scale(f.xDir, Math.cos(ang)), v3.scale(f.yDir, Math.sin(ang)));
  const n = reversed ? v3.neg(f.normal) : f.normal;
  const center = toWorld(f, c);
  if (t0 === undefined || t1 === undefined) return R.makeEllipse(major, minor, center, n, xd);
  // Parameters measured CCW around +normal; with reversed normal the sense flips.
  let s0 = t0 + shift;
  let s1 = t1 + shift;
  if (reversed) {
    s0 = -s0;
    s1 = -s1;
  }
  return R.makeEllipseArc(major, minor, s0, s1, center, n, xd);
}

function curveEdge(f: PlaneFrame, c: ProfileCurve, reverseClosed: boolean): R.Edge {
  const W = (p: Vec2) => toWorld(f, p);
  switch (c.kind) {
    case 'line':
      return R.makeLine(W(c.a), W(c.b));
    case 'arc': {
      const mid = arcMid(c.c, c.r, c.start, c.end, c.ccw);
      return R.makeThreePointArc(W(c.start), W(mid), W(c.end));
    }
    case 'circle':
      return R.makeCircle(c.r, W(c.c), reverseClosed ? v3.neg(f.normal) : f.normal);
    case 'ellipse':
      return ellipseEdge(f, c.c, c.rx, c.ry, c.rot, reverseClosed);
    case 'ellipseArc': {
      // Build via three points for robustness (ellipse arcs are rare).
      const pts = sampleEllipseArc(c.c, c.rx, c.ry, c.rot, c.t0, c.t1, c.ccw, 24);
      return R.makeBSplineApproximation(pts.map(W), { tolerance: 1e-5 });
    }
    case 'spline':
      if (c.pts.length === 2) return R.makeLine(W(c.pts[0]), W(c.pts[1]));
      return R.makeBSplineApproximation(c.pts.map(W), { tolerance: 1e-5, degMax: 5 });
  }
}

function sampleEllipseArc(c: Vec2, rx: number, ry: number, rot: number, t0: number, t1: number, ccw: boolean, n: number): Vec2[] {
  let a = t0;
  let b = t1;
  if (ccw) while (b <= a) b += Math.PI * 2;
  else while (b >= a) b -= Math.PI * 2;
  const cr = Math.cos(rot);
  const sr = Math.sin(rot);
  const out: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const t = a + ((b - a) * i) / n;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    out.push([c[0] + x * cr - y * sr, c[1] + x * sr + y * cr]);
  }
  return out;
}

/** Wire following the loop orientation (outer CCW, holes CW in the sketch frame). */
export function loopToWire(f: PlaneFrame, loop: ProfileLoop): R.Wire {
  const cw = loop.area < 0;
  const edges = loop.curves.map((c) => curveEdge(f, c, cw));
  return R.assembleWire(edges);
}

export function regionToFace(f: PlaneFrame, region: SketchRegion): R.Face {
  const outer = loopToWire(f, region.outer);
  const holes = region.holes.map((h) => loopToWire(f, h));
  return R.makeFace(outer, holes);
}

/** Extrude a planar face along vector `dir * dist` starting at offset `start` along dir. */
export function prism(face: R.Face, dir: Vec3, start: number, end: number): Shape3D {
  if (Math.abs(end - start) < 1e-9) fail('Depth must be non-zero');
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  let base: R.Face = face;
  if (Math.abs(lo) > 1e-12) base = R.cast(R.translate(face.wrapped, v3.scale(dir, lo))) as R.Face;
  return R.basicFaceExtrusion(base, new R.Vector(v3.scale(dir, hi - lo)));
}

export function sweepFace(face: R.Face, spine: R.Wire, keepOrientation: boolean): Shape3D {
  const outer = R.cast(R.getOC().BRepTools.OuterWire(face.wrapped)) as R.Wire;
  const cfg = { frenet: !keepOrientation, transitionMode: 'round' as const };
  let solid = R.genericSweep(outer, spine, cfg);
  const holes = face.wires.filter((w) => !w.isSame(outer));
  for (const h of holes) {
    const hs = R.genericSweep(h, spine, cfg);
    solid = solid.cut(hs);
  }
  return solid;
}

export function sketchFrameBasis(f: PlaneFrame) {
  return { o: f.origin, x: f.xDir, y: f.yDir, n: f.normal };
}

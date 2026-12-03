import type * as R from 'replicad';
import type { VariableTable } from '../core/expr';
import type { BoolOp, PlaneFrame, SkEntity, Vec3 } from '../core/types';
import type { SketchRegion } from '../sketch/regions';
import { compoundOf, type Shape3D } from './geom';
import type { PartFaceOrigins } from './faceOrigins';
import type { HoleCallout } from './protocol';

export interface PartState {
  id: string;
  shape: Shape3D;
}

export interface SketchState {
  featureId: string;
  frame: PlaneFrame;
  entities: SkEntity[];
  regions: SketchRegion[];
  ok: boolean;
  /** Its feature's name (a sketch brought by a Derived feature: its name in the source). */
  name?: string;
}

export interface PlaneState {
  featureId: string;
  name: string;
  frame: PlaneFrame;
  size: number;
}

/** Mate connector: a local coordinate system (frame.normal = Z axis). */
export interface MateState {
  featureId: string;
  name: string;
  frame: PlaneFrame;
  /** Owner part id: the connector follows this part when a later Transform moves it. */
  owner?: string;
}

export interface CurveState {
  featureId: string;
  name: string;
  wire: R.Wire;
  points: Vec3[];
}

/** A cosmetic thread (of a tapped hole, Onshape): shown and listed, not modelled — the hole is the tap drill. */
export interface ThreadState {
  /** The feature that made it (a hole, or a pattern of it). */
  featureId: string;
  /** Where it starts on the hole's axis, and its direction into the material. */
  origin: Vec3;
  dir: Vec3;
  /** Major (nominal) and minor (the hole's) diameters, and its length. */
  major: number;
  minor: number;
  length: number;
  /** "M6", "M8×1". */
  designation: string;
  /** The part it is in: it follows that part's moves and copies. */
  owner?: string;
}

/** A hole of the Hole feature (or a copy of one): what a drawing's hole callout says about it. */
export interface HoleState {
  /** The feature that made it (a hole, or a pattern / copy of it). */
  featureId: string;
  /** The Hole feature it comes from: the holes of one are counted together in a callout ("4×"). */
  source: string;
  /** Its mouth on the surface and its direction into the material. */
  origin: Vec3;
  dir: Vec3;
  callout: HoleCallout;
  /** The part it is in: it follows that part's moves and copies. */
  owner?: string;
}

export interface ToolRecord {
  tool: Shape3D;
  op: BoolOp;
}

/**
 * A composite part (Onshape): bodies acting as one part. Closed — they are consumed: the composite is a part of its
 * own, the compound of them (the members, in order, are what it was made of); open — they stay parts of their own, and
 * the composite is the compound of those of them still there (made when asked for: `compositeShape`).
 */
export interface CompositeState {
  featureId: string;
  members: string[];
  closed: boolean;
}

/** Immutable-by-convention snapshot of the part studio after N features. */
export interface BuildState {
  parts: Map<string, PartState>;
  sketches: Map<string, SketchState>;
  planes: Map<string, PlaneState>;
  mates: Map<string, MateState>;
  curves: Map<string, CurveState>;
  tools: Map<string, ToolRecord[]>;
  vars: VariableTable;
  /** Every part id ever created, in creation order (default "Part N" names). */
  partOrder: string[];
  /** The ids of those made as surfaces, in creation order (default "Surface N" names; not counted as parts). */
  surfaceOrder: string[];
  /** Parts brought from another Part Studio (Derived): their names and colours there. */
  derived: Map<string, { name: string; color?: string }>;
  /** Names and body colors from STEP, including the members of closed composites. */
  imported: Map<string, { name?: string; color?: string }>;
  /** Cosmetic threads of tapped holes (and their copies). */
  threads: Map<string, ThreadState>;
  /** The Hole features' holes (and their copies). */
  holes: Map<string, HoleState>;
  /** The features that made each part's faces (replaced as a whole after each feature, see faceOrigins.ts). */
  faceOrigins: Map<string, PartFaceOrigins>;
  /** Composite parts by their part id. */
  composites: Map<string, CompositeState>;
  /** The ids of the composites ever made, in creation order (default "Composite part N" names; not counted as parts). */
  compositeOrder: string[];
}

export function emptyState(): BuildState {
  return {
    faceOrigins: new Map(),
    parts: new Map(),
    sketches: new Map(),
    planes: new Map(),
    mates: new Map(),
    curves: new Map(),
    tools: new Map(),
    vars: {},
    partOrder: [],
    surfaceOrder: [],
    derived: new Map(),
    imported: new Map(),
    threads: new Map(),
    holes: new Map(),
    composites: new Map(),
    compositeOrder: [],
  };
}

export function cloneState(s: BuildState): BuildState {
  return {
    faceOrigins: s.faceOrigins,
    parts: new Map(s.parts),
    sketches: new Map(s.sketches),
    planes: new Map(s.planes),
    mates: new Map(s.mates),
    curves: new Map(s.curves),
    tools: new Map(s.tools),
    vars: { ...s.vars },
    partOrder: s.partOrder,
    surfaceOrder: s.surfaceOrder,
    derived: new Map(s.derived),
    imported: new Map(s.imported),
    threads: new Map(s.threads),
    holes: new Map(s.holes),
    composites: new Map(s.composites),
    compositeOrder: s.compositeOrder,
  };
}

export function setPart(st: BuildState, id: string, shape: Shape3D) {
  if (!st.partOrder.includes(id)) st.partOrder = [...st.partOrder, id];
  st.parts.set(id, { id, shape });
}

/** A new surface body (named "Surface N"). */
export function setSurface(st: BuildState, id: string, shape: Shape3D) {
  if (!st.surfaceOrder.includes(id)) st.surfaceOrder = [...st.surfaceOrder, id];
  setPart(st, id, shape);
}

export function removePart(st: BuildState, id: string) {
  st.parts.delete(id);
  // its cosmetic threads go with it
  for (const [k, t] of st.threads) if (t.owner === id) st.threads.delete(k);
  // a closed composite removed (consumed, deleted): it is no composite any more
  if (st.composites.get(id)?.closed) st.composites.delete(id);
}

/** An open composite: bodies that stay parts of their own, grouped (none — not one, or none of them left). */
export function openComposite(st: BuildState, id: string): CompositeState | null {
  const c = st.composites.get(id);
  return c && !c.closed && c.members.some((m) => st.parts.has(m)) ? c : null;
}

/**
 * A part's shape, an open composite's too (the compound of its members still there, made once per state for the
 * same members' shapes); undefined — there is no such part.
 */
export function partShape(st: BuildState, id: string): Shape3D | undefined {
  const p = st.parts.get(id);
  if (p) return p.shape;
  const c = openComposite(st, id);
  if (!c) return undefined;
  const shapes = c.members.flatMap((m) => {
    const s = st.parts.get(m)?.shape;
    return s ? [s] : [];
  });
  let byState = openShapes.get(st);
  if (!byState) openShapes.set(st, (byState = new Map()));
  const known = byState.get(id);
  if (known && known.of.length === shapes.length && known.of.every((s, i) => s === shapes[i])) return known.shape;
  const shape = compoundOf(shapes);
  byState.set(id, { of: shapes, shape });
  return shape;
}

const openShapes = new WeakMap<BuildState, Map<string, { of: Shape3D[]; shape: Shape3D }>>();

/** Part `from` merged into part `to` (before `from` is removed): its cosmetic threads are `to`'s now. */
export function adoptThreads(st: BuildState, from: string, to: string) {
  for (const [k, t] of st.threads) if (t.owner === from) st.threads.set(k, { ...t, owner: to });
  // the holes too
  for (const [k, h] of st.holes) if (h.owner === from) st.holes.set(k, { ...h, owner: to });
}

import * as THREE from 'three';
import { rotationAngles } from '../assembly/compose';
import { configuredOf } from '../core/config';
import { collectVariables, makeEvalContext } from '../core/features';
import { evaluate } from '../core/expr';
import { frameFromNormal, v3 } from '../core/math';
import { boxCenter, contactFrame, freeMotion } from '../core/partMotion';
import type { SelRef, TransformParams, Vec3 } from '../core/types';
import type { PartMesh } from '../kernel/protocol';
import { faceIndex } from '../kernel/sigs';
import { activeStudio, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { frameMatrix } from './sketchRender';

function faceFrame(parts: PartMesh[], ref?: SelRef) {
  if (ref?.kind !== 'face') return;
  const part = parts.find((p) => p.id === ref.partId);
  if (!part) return;
  const face = part.faces[faceIndex(ref.sig, ref.index, part.faces, part.bbox)];
  if (face?.type === 'PLANE' && face.normal) return frameFromNormal(face.center, face.normal);
}

export function studioMotion() {
  const { editing, build } = useEditor.getState();
  const doc = useDoc.getState().doc;
  const studio = activeStudio(doc);
  const f = editing?.draft;
  if (!doc || !studio || !build || !editing || f?.type !== 'transform' || (f.params.mode !== 'free' && f.params.mode !== 'align')) return;
  const params = f.params;
  const ids = new Set(params.parts.flatMap((r) => r.kind === 'part' ? [r.partId] : []));
  const parts = build.parts.filter((p) => ids.has(p.id));
  if (!parts.length) return;
  for (const part of parts) if (part.composite && !part.composite.closed)
    for (const member of part.composite.members) ids.add(member.id);
  const center = boxCenter(parts.map((p) => p.bbox));
  const ec = makeEvalContext(doc, collectVariables(configuredOf(studio), editing.index, doc.units));
  try {
    const common = { ids, center, params, id: f.id };
    if (params.mode === 'align') {
      const from = faceFrame(parts, params.fromFace?.[0]);
      const dest = params.toFace?.[0];
      if (!from || dest?.kind !== 'face' || (!params.copy && ids.has(dest.partId))) return;
      const target = faceFrame(build.parts, dest);
      if (!target) return;
      const delta = [params.faceX ?? '0 mm', params.faceY ?? '0 mm', params.distance].map((v) => evaluate(v, 'length', ec)) as Vec3;
      const twist = evaluate(params.angle, 'angle', ec);
      const to = contactFrame(target, delta[2], twist, params.flip, delta[0], delta[1]);
      const matrix = frameMatrix(to).multiply(frameMatrix(from).invert());
      return { ...common, from, to, matrix, delta, target, twist };
    }
    const motion = freeMotion(params, center, ec);
    const matrix = frameMatrix(motion.to).multiply(frameMatrix(motion.from).invert());
    return { ...common, ...motion, matrix, target: undefined, twist: undefined };
  } catch {
    // An incomplete or invalid expression has no usable preview.
    return;
  }
}

export type StudioMotion = NonNullable<ReturnType<typeof studioMotion>>;

function moveParams(start: StudioMotion, change: (p: TransformParams) => void) {
  const ed = useEditor.getState();
  if (ed.editing?.featureId !== start.id) return;
  ed.updateDraft((f) => {
    if (f.type === 'transform' && f.params.mode === start.params.mode) change(f.params);
  });
}

const mm = (v: number) => `${Number(v.toFixed(9))} mm`;
const deg = (v: number) => `${Number((v * 180 / Math.PI).toFixed(9))} deg`;

/** A world rotation can update one XYZ field directly if no later rotation tilts that axis. */
export function ringStart(start: StudioMotion, i: number) {
  if (start.target) return start.twist;
  return start.angles.slice(i + 1).every((a) => a === 0) ? start.angles[i] : undefined;
}

function setOffset(p: TransformParams, start: StudioMotion, delta: Vec3) {
  (['dx', 'dy', 'dz'] as const).forEach((k, i) => {
    p[k] = Math.abs(delta[i]) < 1e-10 ? start.params[k] : mm(start.delta[i] + delta[i]);
  });
}

/** Rebase the motion about another point without changing where the part is. */
export function setStudioPivot(start: StudioMotion, pivot?: Vec3) {
  if (start.target) return;
  const shift = v3.sub(pivot ?? start.center, start.from.origin);
  moveParams(start, (p) => {
    p.pivot = pivot;
    setOffset(p, start, v3.sub(start.rotate(shift), shift));
  });
}

export function applyStudioStep(start: StudioMotion, delta: Vec3, angle: number, axis: Vec3, copy = false) {
  moveParams(start, (p) => {
    if (copy) p.copy = true;
    if (start.target) {
      const { xDir, yDir, normal } = start.target;
      const local = [xDir, yDir, normal].map((dir) => v3.dot(delta, dir));
      (['faceX', 'faceY', 'distance'] as const).forEach((k, i) => {
        p[k] = Math.abs(local[i]) < 1e-10 ? start.params[k] ?? '0 mm' : mm(start.delta[i] + local[i]);
      });
      p.angle = angle ? deg(start.twist + angle) : start.params.angle;
      return;
    }
    setOffset(p, start, delta);
    if (!angle) {
      p.rx = start.params.rx;
      p.ry = start.params.ry;
      p.rz = start.params.rz;
      return;
    }
    const index = axis.indexOf(1);
    const base = index >= 0 ? ringStart(start, index) : undefined;
    if (base !== undefined) {
      p[(['rx', 'ry', 'rz'] as const)[index]] = deg(base + angle);
      return;
    }
    const mat = new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(...axis), angle).multiply(start.matrix);
    const m = mat.elements;
    const angles = rotationAngles([m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]);
    (['rx', 'ry', 'rz'] as const).forEach((k, i) => {
      p[k] = Math.abs(angles[i] - start.angles[i] * 180 / Math.PI) < 1e-8 ? start.params[k] : `${angles[i]} deg`;
    });
  });
}

/** Only analytic landmarks, never a tessellation vertex on a curved surface. */
export function snapPoints(part: PartMesh): Vec3[] {
  const pts: Vec3[] = [];
  for (let i = 0; i < part.vertices.length; i += 3)
    pts.push([part.vertices[i], part.vertices[i + 1], part.vertices[i + 2]]);
  for (const edge of part.edges) {
    if (edge.seam) continue;
    if (edge.circleCenter) pts.push(edge.circleCenter);
    if (!edge.closed) pts.push(edge.center);
  }
  for (const face of part.faces) if (face.type === 'PLANE') pts.push(face.center);
  return pts;
}

/** Screen-space lookup built once per drag. Prefer the front landmark in a tie. */
export class SnapGrid {
  private cells = new Map<number, { x: number; y: number; z: number; point: Vec3 }[]>();
  constructor(parts: PartMesh[], camera: THREE.Camera, width: number, height: number) {
    const projected = new THREE.Vector3();
    for (const part of parts) for (const point of snapPoints(part)) {
      projected.set(...point).project(camera);
      if (Math.abs(projected.z) > 1) continue;
      const x = (projected.x + 1) * width / 2;
      const y = (1 - projected.y) * height / 2;
      if (x < 0 || x > width || y < 0 || y > height) continue;
      const key = Math.floor(x / 16) + 65536 * Math.floor(y / 16);
      const cell = this.cells.get(key) ?? [];
      cell.push({ x, y, z: projected.z, point });
      this.cells.set(key, cell);
    }
  }

  nearest(x: number, y: number) {
    let point: Vec3 | undefined;
    let best = 12, depth = Infinity;
    const key = Math.floor(x / 16) + 65536 * Math.floor(y / 16);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const p of this.cells.get(key + i + 65536 * j) ?? []) {
        const d = Math.hypot(p.x - x, p.y - y);
        if (d < best - 1e-5 || (Math.abs(d - best) < 1e-5 && p.z < depth)) {
          best = d;
          depth = p.z;
          point = p.point;
        }
      }
    }
    return point;
  }
}

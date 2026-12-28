import { Euler, Matrix4, Vector3 } from 'three';
import { perpendicular, v3 } from '../core/math';
import type { SelRef, Vec3 } from '../core/types';
import type { PartMesh } from '../kernel/protocol';
import type { DocumentOp } from '../agent/document';

const tolerance = 1e-5;
const close = (a: number, b: number) => Math.abs(a - b) < tolerance;

// Ring centres, not the nearest points on their rims, determine the pipe axes.
export function ports(part: PartMesh) {
  return part.faces.flatMap(({ edges, normal }, index) => {
    if (!normal || edges?.length !== 2) return [];
    const [a,b] = edges.map(i => part.edges[i]);
    if (!a?.circleCenter || !b?.circleCenter || !a.radius || !b.radius ||
        !close(v3.dist(a.circleCenter, b.circleCenter), 0) || close(a.radius, b.radius)) return [];
    return [{ index, center: a.circleCenter, normal,
      outer: Math.max(a.radius, b.radius), inner: Math.min(a.radius, b.radius) }];
  });
}

type Port = ReturnType<typeof ports>[number];
function frame(normal: Vec3, side: Vec3) {
  return new Matrix4().makeBasis(new Vector3(...normal), new Vector3(...side), new Vector3(...v3.cross(normal, side)));
}

// Compile the common U connection to editable Agent API features. Each fitting
// is a rigid copy. Only the far face of a copied straight may change length.
export function pipePlan(parts: PartMesh[], refs: SelRef[], unit: number) {
  const selected = refs.flatMap(r => {
    if (r.kind !== 'face') return [];
    const source = parts.find(p => p.id === r.partId);
    return source ? ports(source).filter(p => p.index === r.index) : [];
  });
  if (selected.length !== 2) return;
  const [a,b] = selected;
  const fits = (p: Port) => close(a.inner, p.inner) && close(a.outer, p.outer);
  if (!fits(b) || v3.dist(a.normal, b.normal) > tolerance) return;
  const templates = parts.map(part => ({ part, ends: ports(part) })).filter(({ends}) => ends.length === 2 && ends.every(fits));
  const bend = templates.find(({ends:[p,q]}) => close(v3.dot(p.normal, q.normal), 0));
  const straight = templates.find(({part, ends:[p,q]}) => part.faces.length === 4 && close(v3.dot(p.normal,q.normal), -1)
    && close(v3.dot(v3.norm(v3.sub(q.center,p.center)), q.normal), 1));
  if (!bend || !straight) return;
  const [start, end] = bend.ends;
  const span = v3.sub(end.center, start.center);
  const reach = -v3.dot(span, start.normal), turn = v3.dot(span, end.normal);
  if (reach <= 0 || turn <= 0 || Math.abs(v3.dot(span, v3.cross(start.normal, end.normal))) > tolerance) return;
  const delta = v3.sub(b.center, a.center);
  const rise = v3.dot(delta, a.normal);
  const across = v3.sub(delta, v3.scale(a.normal, rise));
  const direction = v3.norm(across);
  const length = v3.len(across) - 2 * turn;
  if (length < -tolerance) return;

  const ops: DocumentOp[] = [];
  let index = parts.length;
  const convert = (point: Vec3) => v3.scale(point, 1 / unit);
  function copy(template: typeof templates[number], center: Vec3, normal: Vec3, side?: Vec3) {
    const [p,q] = template.ends;
    const from = frame(p.normal, side ? q.normal : perpendicular(p.normal));
    const to = frame(normal, side ?? perpendicular(normal));
    const angles = new Euler().setFromRotationMatrix(to.multiply(from.transpose()), 'ZYX');
    const rotation = [angles.x, angles.y, angles.z].map(v => v * 180 / Math.PI) as Vec3;
    ops.push({ op: 'transform', mode: 'free', copy: true, parts: template.part.id,
      pivot: convert(p.center), rotation, offset: convert(v3.sub(center, p.center)) });
    return index++;
  }
  function segment(center: Vec3, axis: Vec3, size: number) {
    if (size <= tolerance) return;
    const part = copy(straight!, center, v3.neg(axis));
    const [p,q] = straight!.ends;
    const change = size - v3.dist(p.center, q.center);
    if (Math.abs(change) > tolerance)
      ops.push({ op: 'moveFace', faces: { part, type: 'plane', normal: axis }, offset: change / unit });
  }
  const left = v3.add(a.center, v3.scale(a.normal, Math.max(0, rise)));
  const right = v3.add(b.center, v3.scale(a.normal, Math.max(0, -rise)));
  segment(a.center, a.normal, rise);
  segment(b.center, b.normal, -rise);
  copy(bend, left, v3.neg(a.normal), direction);
  copy(bend, right, v3.neg(a.normal), v3.neg(direction));
  segment(v3.add(v3.add(left, v3.scale(a.normal, reach)), v3.scale(direction, turn)), direction, length);
  return { ops, bend: bend.part.name, straight: straight.part.name,
    lengthsMm: [Math.abs(rise), length].filter(n => n > tolerance) };
}

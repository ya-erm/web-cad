import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import type { BoolOp } from '../../../src/core/types';

export function fromTriangleSoup(m: ManifoldToplevel, positions: Float32Array) {
  if (positions.length < 36 || positions.length % 9) throw Error('Не замкнутая треугольная сетка');
  // Weld coincident positions only. Work in translated coordinates for the signed-volume
  // test so a far-off origin does not reverse real solids by cancellation.
  const vertices: number[] = [];
  const tri: number[] = [];
  const seen = new Map<string, number>();
  const eps = 1e-5;
  const key = (i: number) => [positions[i], positions[i+1], positions[i+2]].map(v => Math.round(v / eps)).join(',');
  const vertex = (i: number) => {
    const k = key(i);
    const old = seen.get(k);
    if (old !== undefined) return old;
    const index = vertices.length / 3;
    vertices.push(positions[i], positions[i+1], positions[i+2]);
    seen.set(k, index);
    return index;
  };
  const [ox, oy, oz] = positions;
  let v = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const a = vertex(i), b = vertex(i+3), c = vertex(i+6);
    if (a === b || b === c || c === a) continue;
    tri.push(a,b,c);
    const [ax, ay, az] = [positions[i]-ox, positions[i+1]-oy, positions[i+2]-oz];
    const [bx, by, bz] = [positions[i+3]-ox, positions[i+4]-oy, positions[i+5]-oz];
    const [cx, cy, cz] = [positions[i+6]-ox, positions[i+7]-oy, positions[i+8]-oz];
    v += ax*(by*cz-bz*cy) + ay*(bz*cx-bx*cz) + az*(bx*cy-by*cx);
  }
  if (!Number.isFinite(v) || Math.abs(v) < 1e-9) throw Error('Сетка не ограничивает объём');
  if (v < 0) for (let i = 0; i < tri.length; i += 3) [tri[i+1],tri[i+2]] = [tri[i+2],tri[i+1]];
  const mesh = new m.Mesh({ numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(tri) });
  mesh.merge();
  let solid: Manifold;
  try { solid = new m.Manifold(mesh); }
  catch (e) { throw Error(`Сетка Truck не замкнута (${String(e)})`); }
  const status = solid.status();
  if (status !== 'NoError' || solid.isEmpty()) {
    solid.delete();
    throw Error(`Сетка Truck не замкнута (${status})`);
  }
  return solid;
}

export function toTriangleSoup(solid: Manifold) {
  const mesh = solid.getMesh();
  const result = new Float32Array(mesh.triVerts.length * 3);
  for (let i = 0; i < mesh.triVerts.length; i++) {
    const at = mesh.triVerts[i] * mesh.numProp;
    result.set(mesh.vertProperties.subarray(at, at+3), i*3);
  }
  return result;
}

export function combine(m: ManifoldToplevel, target: Manifold, tool: Manifold, op: Exclude<BoolOp, 'new'>) {
  const out = op === 'add' ? m.Manifold.union(target, tool)
    : op === 'remove' ? m.Manifold.difference(target, tool) : m.Manifold.intersection(target, tool);
  if (out.status() !== 'NoError' || out.isEmpty()) {
    out.delete();
    throw Error('Сеточная операция не дала замкнутого непустого тела');
  }
  return out;
}

import type { RevolvedMesh } from './model';

export function revolveMesh(m: ManifoldToplevel, v: RevolvedMesh) {
  const r = Math.max(...v.contours.flatMap(loop => loop.map(p => p[0])));
  // Full-circle resolution approximates the outer radius to about 0.004 mm,
  // subject to the cap. The sketch contours are independently polygonized.
  const divisions = Math.max(64, Math.min(512, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - 0.004 / Math.max(r, 0.004))))));
  const section = new m.CrossSection(v.contours, 'EvenOdd');
  let raw: Manifold;
  try { raw = section.revolve(divisions, v.degrees); } finally { section.delete(); }
  try {
    const a = v.radial, b = v.tangent, c = v.axis, o = v.origin;
    const result = raw.transform([a[0],a[1],a[2],0,b[0],b[1],b[2],0,c[0],c[1],c[2],0,o[0],o[1],o[2],1]);
    if (result.status() !== 'NoError' || result.isEmpty()) { result.delete(); throw Error('Сеточное вращение не построило тело'); }
    return result;
  } finally { raw.delete(); }
}

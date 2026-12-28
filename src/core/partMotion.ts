import type { PlaneFrame, TransformParams, Vec3 } from './types';
import { evaluate, type EvalContext } from './expr';
import { rotateVec, STD_PLANES, v3 } from './math';

export function initMotion(p: TransformParams, mode: 'free' | 'align') {
  p.mode = mode;
  if (mode === 'free') {
    p.dx = p.dy = p.dz = '0 mm';
    p.rx = p.ry = p.rz = '0 deg';
    delete p.pivot;
  } else {
    p.faceX = p.faceY = '0 mm';
    p.angle = '0 deg';
    p.distance = '0 mm';
    p.flip = false;
    p.fromFace = [];
    p.toFace = [];
  }
}

export function boxCenter(boxes: [Vec3, Vec3][]): Vec3 {
  const lo: Vec3 = [Infinity, Infinity, Infinity];
  const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [a, b] of boxes) for (let i = 0; i < 3; i++) {
    lo[i] = Math.min(lo[i], a[i]);
    hi[i] = Math.max(hi[i], b[i]);
  }
  return boxes.length ? v3.lerp(lo, hi, 0.5) : [0, 0, 0];
}

/** Identical coordinate frames in the viewport and in the exact solid builder. */
export function freeMotion(p: TransformParams, center: Vec3, ec: EvalContext) {
  const pivot = p.pivot ?? center;
  const delta = [p.dx, p.dy, p.dz].map((x) => evaluate(x, 'length', ec)) as Vec3;
  const angles = [p.rx, p.ry, p.rz].map((x) => evaluate(x ?? '0', 'angle', ec)) as Vec3;
  const { xDir, yDir, normal } = STD_PLANES.top;
  const rotate = (v: Vec3) => rotateVec(rotateVec(rotateVec(v, xDir, angles[0]), yDir, angles[1]), normal, angles[2]);
  const from: PlaneFrame = { ...STD_PLANES.top, origin: pivot };
  const to: PlaneFrame = { origin: v3.add(pivot, delta), xDir: rotate(xDir), yDir: rotate(yDir), normal: rotate(normal) };
  return { from, to, delta, angles, rotate };
}

export function contactFrame(target: PlaneFrame, gap: number, twist: number, flip: boolean, x = 0, y = 0): PlaneFrame {
  const normal = flip ? target.normal : v3.neg(target.normal);
  const xDir = rotateVec(target.xDir, target.normal, twist);
  const center = v3.add(target.origin, v3.add(v3.scale(target.xDir, x), v3.scale(target.yDir, y)));
  return { normal, xDir, yDir: v3.cross(normal, xDir), origin: v3.add(center, v3.scale(target.normal, gap)) };
}

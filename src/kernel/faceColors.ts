import type { Face } from 'replicad';
import type { Shape3D } from './geom';
import { topologyOf } from './meshing';

export type FaceColors = (string | undefined)[];
const colors = new WeakMap<Shape3D, FaceColors>();

export const faceColorsOf = (shape: Shape3D) => colors.get(shape);

export function setFaceColors(shape: Shape3D, faceColors: FaceColors | undefined) {
  if (faceColors?.some(Boolean)) colors.set(shape, faceColors);
}

/** Rigid and uniform-scale transformations retain the order of the faces. */
export function copyFaceColors(from: Shape3D, to: Shape3D) {
  setFaceColors(to, faceColorsOf(from));
}

/** Copy colors of unchanged faces between compounds and their member bodies. */
export function mapFaceColors(targets: Shape3D[], sources: { shape: Shape3D; color?: string }[]) {
  if (!sources.some(({ shape, color }) => color || faceColorsOf(shape))) return;
  const faces = new Map<number, { face: Face; color: string }[]>();
  for (const { shape, color } of sources) {
    const paint = faceColorsOf(shape);
    if (!paint && !color) continue;
    topologyOf(shape).faces.forEach((face, i) => {
      const shade = paint?.[i] ?? color;
      if (!shade) return;
      const key = face.hashCode;
      const bucket = faces.get(key);
      if (bucket) bucket.push({ face, color: shade });
      else faces.set(key, [{ face, color: shade }]);
    });
  }
  for (const target of targets)
    setFaceColors(target, topologyOf(target).faces.map((face) => faces.get(face.hashCode)?.find((item) => item.face.isSame(face))?.color));
}

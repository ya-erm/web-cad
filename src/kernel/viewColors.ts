import type { Vec2, Vec3 } from '../core/types';
import { v3 } from '../core/math';
import type { ViewAxes } from '../core/drawingViews';

type Mesh = { positions: Float32Array; indices: Uint32Array };

/** Remove subpixel stair steps before passing outlines to the sheet and PDF. */
function simplify(path: Vec2[], tolerance: number): Vec2[] {
  if (path.length <= 4) return path;
  const keep = new Set([0]);
  const pending = [[0, path.length]];
  while (pending.length) {
    const [first, last] = pending.pop()!;
    const [x, y] = path[first], end = path[last % path.length];
    const dx = end[0] - x, dy = end[1] - y, length2 = dx * dx + dy * dy;
    let max = tolerance * tolerance, split = -1;
    for (let i = first + 1; i < last; i++) {
      const u = path[i][0] - x, v = path[i][1] - y;
      const t = length2 ? Math.max(0, Math.min(1, (u * dx + v * dy) / length2)) : 0;
      const d = (u - t * dx) ** 2 + (v - t * dy) ** 2;
      if (d > max) { max = d; split = i; }
    }
    if (split >= 0) {
      keep.add(split);
      pending.push([first, split], [split, last]);
    }
  }
  return keep.size < 3 ? path : path.filter((_, i) => keep.has(i));
}

/** Depth-test the cut, placed parts in view coordinates. Only the colour underlay
 * is sampled. Dimensions and linework still use the exact HLR projection. */
export function viewColors(parts: { color: string; mesh: () => Mesh }[], { n, x }: ViewAxes, lo: Vec2, hi: Vec2) {
  const y = v3.cross(n, x);
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1]);
  if (!(span > 0 && Number.isFinite(span))) return [];
  const step = span / 2400;
  const w = Math.ceil((hi[0] - lo[0]) / step), h = Math.ceil((hi[1] - lo[1]) / step);
  const depth = new Float32Array(w * h).fill(-Infinity);
  const pixels = new Uint32Array(w * h);
  const palette = new Map<string, number>();
  for (const part of parts) {
    const id = palette.get(part.color) ?? palette.size + 1;
    palette.set(part.color, id);
    const { positions, indices } = part.mesh();
    const vertices: Vec3[] = [];
    for (let i = 0; i < positions.length; i += 3) {
      const p: Vec3 = [positions[i], positions[i + 1], positions[i + 2]];
      vertices.push([(v3.dot(x, p) - lo[0]) / step - .5, (v3.dot(y, p) - lo[1]) / step - .5, v3.dot(n, p)]);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = vertices[indices[i]], b = vertices[indices[i + 1]], c = vertices[indices[i + 2]];
      const u = v3.sub(b, a), v = v3.sub(c, a);
      const det = u[0] * v[1] - u[1] * v[0];
      if (Math.abs(det) < 1e-10) continue;
      const left = Math.max(0, Math.ceil(Math.min(a[0], b[0], c[0])));
      const right = Math.min(w - 1, Math.floor(Math.max(a[0], b[0], c[0])));
      const bottom = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1])));
      const top = Math.min(h - 1, Math.floor(Math.max(a[1], b[1], c[1])));
      for (let row = bottom; row <= top; row++) {
        for (let col = left; col <= right; col++) {
          const dx = col - a[0], dy = row - a[1];
          const s = (dx * v[1] - dy * v[0]) / det, t = (dy * u[0] - dx * u[1]) / det;
          if (s < -1e-8 || t < -1e-8 || s + t > 1.00000001) continue;
          const z = a[2] + s * u[2] + t * v[2], k = row * w + col;
          if (z > depth[k]) {
            depth[k] = z;
            pixels[k] = id;
          }
        }
      }
    }
  }
  // Trace each colour's directed boundary, including holes and disconnected
  // islands, as a compound vector path shared by the editor, PDF and SVG.
  const stride = w + 1;
  const edges = Array.from({ length: palette.size + 1 }, () => new Map<number, number[]>());
  function edge(id: number, from: number, to: number) {
    const list = edges[id].get(from);
    if (list) list.push(to);
    else edges[id].set(from, [to]);
  }
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const k = j * w + i, id = pixels[k], p = j * stride + i;
    if (!id) continue;
    if (!j || pixels[k - w] !== id) edge(id, p, p + 1);
    if (i === w - 1 || pixels[k + 1] !== id) edge(id, p + 1, p + 1 + stride);
    if (j === h - 1 || pixels[k + w] !== id) edge(id, p + 1 + stride, p + stride);
    if (!i || pixels[k - 1] !== id) edge(id, p + stride, p);
  }
  return [...palette].map(([color, id]) => {
    const paths: Vec2[][] = [];
    const graph = edges[id];
    for (const start of graph.keys()) {
      while (graph.has(start)) {
        const path: Vec2[] = [];
        let k = start, direction = 0;
        do {
          const list = graph.get(k)!;
          const next = list.pop()!;
          if (!list.length) graph.delete(k);
          if (next - k !== direction) path.push([lo[0] + k % stride * step, lo[1] + Math.floor(k / stride) * step]);
          direction = next - k;
          k = next;
        } while (k !== start);
        paths.push(simplify(path, step * 0.95));
      }
    }
    return { color, paths };
  }).filter(group => group.paths.length);
}

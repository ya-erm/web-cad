import type { PartMesh } from '../kernel/protocol';
import type { SelRef } from '../core/types';

/** Only the referenced boundaries, even when neighbouring parts share an edge in space. */
export function dimensionContours(parts: PartMesh[], refs: SelRef[]) {
  const segments: number[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (ref.kind !== 'edge' && ref.kind !== 'face') continue;
    const part = parts.find(p => p.id === ref.partId);
    if (!part || part.hidden) continue;
    const indices = ref.kind === 'edge' ? [ref.index] : part.faces[ref.index]?.edges ?? [];
    for (const i of indices) {
      const key = part.id + ':' + i;
      if (seen.has(key) || part.edges[i]?.seam) continue;
      seen.add(key);
      const start = part.edgeRanges[i * 2], count = part.edgeRanges[i * 2 + 1];
      for (let k = start; k + 1 < start + count; k++)
        segments.push(...part.edgePositions.subarray(k * 3, k * 3 + 6));
    }
  }
  return segments;
}

// Each range is a polyline. Never join adjacent ranges or draw a periodic surface's seam.
export function partEdges(p: PartMesh) {
  let nSeg = 0;
  for (let i = 0; i < p.edgeRanges.length / 2; i++) if (!p.edges[i]?.seam) nSeg += Math.max(0, p.edgeRanges[i * 2 + 1] - 1);
  const segs = new Float32Array(nSeg * 6);
  const edgeOf = new Int32Array(nSeg * 2);
  let at = 0;
  for (let i = 0; i < p.edgeRanges.length / 2; i++) {
    if (p.edges[i]?.seam) continue;
    const s = p.edgeRanges[i * 2];
    const c2 = p.edgeRanges[i * 2 + 1];
    for (let k = s; k + 1 < s + c2; k++, at++) {
      segs.set(p.edgePositions.subarray(k * 3, k * 3 + 6), at * 6);
      edgeOf[at * 2] = edgeOf[at * 2 + 1] = i;
    }
  }
  return { segs, edgeOf };
}

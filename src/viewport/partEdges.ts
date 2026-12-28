import type { PartMesh } from '../kernel/protocol';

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

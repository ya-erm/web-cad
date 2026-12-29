import type { PinnedDimension, Vec2 } from '../core/types';

// Old documents only stored pixels. Use the first visible view as their baseline
// across tab switches without dirtying the document or changing read-only files.
const legacyScales = new WeakMap<Vec2, number>();

export function dimensionOffset({ offset, offsetPixelSize }: Pick<PinnedDimension, 'offset' | 'offsetPixelSize'>, pixelSize: number): Vec2 {
  let baseline = offsetPixelSize ?? legacyScales.get(offset);
  if (baseline === undefined) {
    baseline = pixelSize;
    legacyScales.set(offset, baseline);
  }
  const scale = baseline / pixelSize;
  return [offset[0] * scale, offset[1] * scale];
}

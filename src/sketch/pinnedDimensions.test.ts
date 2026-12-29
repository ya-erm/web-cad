import { expect, it } from 'vitest';
import { clipOutside, linear } from './dimensions';

it('keeps the projected span while extending to the actual second vertex', () => {
  const g = linear([0, 0], [100, 0], [1, 0], [50, -30], 1, [120, 20]);
  expect(g.arrows.map(a => a.tip)).toEqual([[0, -30], [100, -30]]);
  expect(Math.hypot(g.segs[4] - 120, g.segs[5] - 20)).toBeCloseTo(3);
  expect(clipOutside([0, -30], [100, -30], [[30, -40], [70, -40], [70, -20], [30, -20]]))
    .toEqual([[[0, -30], [30, -30]], [[70, -30], [100, -30]]]);
});

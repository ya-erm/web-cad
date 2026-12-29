import { expect, it } from 'vitest';
import { pngSize } from './pngSize';

it('keeps native size until a width is entered and rounds the height', () => {
  expect(pngSize(1560, 1216, null, 8192)).toMatchObject({ width: 1560, height: 1216 });
  expect(pngSize(1560, 1216, '2400', 8192)).toMatchObject({ width: 2400, height: 1871 });
  expect(pngSize(900, 1600, '720', 8192).height).toBe(1280);
  expect(pngSize(1600, 200, '1', 8192).height).toBe(1);
});

it('checks both device dimensions and the pixel budget before rendering', () => {
  expect(pngSize(500, 1000, '2049', 4096)).toEqual({ width: null, height: null, maxInput: 2048 });
  expect(pngSize(1000, 500, '4097', 4096).height).toBeNull();
  expect(pngSize(500, 500, '4096', 8192).height).toBe(4096);
  for (const input of ['4097', '', '0', '-5', '13.5', '1e3', 'abc']) {
    expect(pngSize(500, 500, input, 8192).height).toBeNull();
  }
});

it('preserves the last edited dimension and uses the original aspect ratio after resizing', () => {
  expect(pngSize(1920, 1080, '1000', 8192, 'height')).toMatchObject({ width: 1778, height: 1000 });
  expect(pngSize(1080, 1920, '1000', 8192, 'height')).toMatchObject({ width: 563, height: 1000 });
  expect(pngSize(1080, 1920, '563', 8192)).toMatchObject({ width: 563, height: 1001 });
  expect(pngSize(2000, 1000, '2049', 4096, 'height')).toEqual({ width: null, height: null, maxInput: 2048 });
  expect(pngSize(2000, 1000, '', 4096, 'height').width).toBeNull();
});

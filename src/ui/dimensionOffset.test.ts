import { expect, it } from 'vitest';
import { dimensionOffset } from './dimensionOffset';

it('scales both axes from placement and adopts the first view for legacy pins', () => {
  const pin = { offset: [48, -40] as [number, number] };
  expect(dimensionOffset(pin, 2)).toEqual([48, -40]);
  expect(dimensionOffset(pin, 8)).toEqual([12, -10]);
  expect(dimensionOffset({ ...pin, offsetPixelSize: 4 }, 2)).toEqual([96, -80]);
  expect(pin).toEqual({ offset: [48, -40] });
});

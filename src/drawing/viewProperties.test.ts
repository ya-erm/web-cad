import { expect, it } from 'vitest';
import { VIEW_AXES } from '../core/drawingViews';
import { viewColors } from '../kernel/viewColors';
import { writeSVG } from '../export/svg';
import { writePDF } from '../export/pdf';
import { parseViewScale, scaleLabel, viewPrims } from './sheet';

it('reads custom view scales and rejects invalid ratios', () => {
  expect(parseViewScale('1:8')).toBe(.125);
  expect(parseViewScale(' 2 : 15 ')).toBe(1 / 7.5);
  expect(scaleLabel(parseViewScale('1:7,5')!, true)).toBe('1:7,5');
  for (const s of ['1:0', '0', '-1:8', '1:', '1:2:3', 'Infinity']) expect(parseViewScale(s)).toBeUndefined();
});

it('keeps only the nearest colour and tints the selected view in both vector exports', () => {
  const part = (color: string, z: number) => ({ color, mesh: () => ({
    positions: new Float32Array([0,0,z, 10,0,z, 10,1,z, 0,1,z]),
    indices: new Uint32Array([0,1,2, 0,2,3]),
  }) });
  const fills = viewColors([part('#0000ff', 2), part('#ff0000', 1)], VIEW_AXES.top, [0,0], [10,1]);
  expect(fills.map(f => f.color)).toEqual(['#0000ff']);
  const view = { id: 'a', studioId: 's', x: 10, y: 10, partIds: [], orientation: 'top' as const, scale: 1, showHidden: false };
  const proj = { key: 'v', type: 'projection' as const, reqId: 0, bounds: null, edges: [], fills };
  expect(viewPrims(view, proj)).toEqual([]);
  const prims = viewPrims({ ...view, partColors: 50 }, proj);
  expect(writeSVG(prims)).toContain('fill="#8080ff"');
  expect(new TextDecoder().decode(writePDF([{ width: 30, height: 30, prims }]))).toContain('f*');
});

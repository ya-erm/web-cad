import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { emptyDocument, openHeadless } from '../agent/headless';
import type { PartStudioTab, SketchData } from '../core/types';
import { changeDimensions, validateOps } from './operations';

const tab = emptyDocument('test').tabs[0] as PartStudioTab;
describe('assistant operation boundary', () => {
  it.each([
    { op: 'fillet', edges: 'selected', radius: 1 },
    { op: 'set', feature: 'Extrude 1', params: JSON.parse('{"__proto__":{}}') },
    { op: 'feature', params: { x: Infinity } },
    { op: '' }, null,
  ])('rejects invalid input %j', (op) => {
    expect(() => validateOps(tab, [op], [])).toThrow();
  });
  it('accepts multi-tab plans and delegates the vocabulary to Agent API', () => {
    const plan = [{ op: 'studio', name: 'second' }, ...Array.from({length: 21}, (_, i) =>
      ({ op: 'variable', name: 'v' + i, value: i })), { op: 'assembly' }, { op: 'drawing' }];
    expect(validateOps(tab, plan, [])).toEqual(plan);
  });
  it('updates driving values without mutating the draft', () => {
    const sk: SketchData = { entities: [], plane: { kind:'std', name:'top' },
      constraints: [{ type: 'radius', refs: ['a'], value: '1 mm', id:'c' }] };
    const input = [{ op:'sketchDimension', feature:'f', id:'c', value:'8 mm' }];
    expect(changeDimensions(sk,input).constraints[0].value).toBe('8 mm');
    expect(sk.constraints[0].value).toBe('1 mm');
    sk.constraints[0].driven = true;
    expect(() => changeDimensions(sk,input)).toThrow();
  });
  it('applies a validated plan and the selected edge in OpenCascade', async () => {
    const s = await openHeadless(emptyDocument('chat'), fileURLToPath(new URL('../../node_modules/replicad-opencascadejs/dist/replicad_single.wasm', import.meta.url)));
    const ops = validateOps(tab, [
      { op:'sketch', shapes:[{type:'rect', w:'40 mm', h:'20 mm', center:true}] },
      { op:'extrude', depth:'5 mm', boolean:'new' },
    ], []);
    const r = await s.run(ops);
    expect(r.model?.parts[0].size).toEqual([40,20,5]);
    const rounded = await s.run(validateOps(tab, [{op:'fillet', edges:'selected', radius:1}], [
      { kind:'edge', partId:r.model!.parts[0].id, index:0, sig:{type:'LINE',center:[0,0,0],size:5} },
    ]));
    expect(rounded.ok).toBe(true);
    expect(rounded.model?.parts[0].volume).toBeLessThan(4000);
  });
});

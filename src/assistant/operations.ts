import { z } from 'zod';
import type { DocumentOp } from '../agent/document';
import type { DocTab, SelRef, SketchData } from '../core/types';

// Model output is untrusted. Only expose bounded, current-tab edits. No generic feature,
// derived, import, version, deletion, cloud, arbitrary property paths or script operations.
const text = z.string().trim().min(1).max(160);
const number = z.number().finite().min(-1e6).max(1e6);
const num = z.union([number, text]);
const xy = z.tuple([num, num]);
const xyz = z.tuple([number, number, number]);
const at = z.tuple([number, number]);
const shape = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('rect'), x: num.optional(), y: num.optional(), w: num, h: num, center: z.boolean().optional() }),
  z.strictObject({ type: z.literal('circle'), c: xy.optional(), d: num.optional(), r: num.optional() }),
  z.strictObject({ type: z.literal('line'), from: xy, to: xy }),
  z.strictObject({ type: z.literal('polyline'), points: z.array(xy).min(2).max(100), closed: z.boolean().optional() }),
]);
const axis = z.enum(['x','y','z','-x','-y','-z']);
const query = z.strictObject({
  part: text.optional(), index: z.number().int().nonnegative().optional(), near: xyz.optional(),
  type: text.optional(), radius: number.optional(), x: number.optional(), y: number.optional(), z: number.optional(),
  pick: z.enum(['largest','smallest','+x','-x','+y','-y','+z','-z']).optional(),
});
const face = query.extend({ normal: axis.optional() });
const edge = query.extend({ dir: axis.optional(), onFace: face.optional() });
const faces = z.union([face, z.array(face).min(1).max(64), z.literal('all')]);
const edges = z.union([edge, z.array(edge).min(1).max(64), z.literal('all')]);
const name = text.optional();
const feature = text;
const view = z.union([text, z.number().int().nonnegative()]);
const dimension = z.strictObject({ op: z.literal('sketchDimension'), feature, id: text, value: text });
const fields = ['depth','depth2','radius','diameter','distance','distance2','thickness','angle','offset','draftAngle',
  'cboreDiameter','cboreDepth','csinkDiameter','csinkAngle','tipAngle','thinThickness'] as const;
const allowed = {
  partStudio: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('set'), feature, params: z.partialRecord(z.enum(fields), num.transform(String)) }),
    z.strictObject({ op: z.literal('setVariable'), name: text, value: num }),
    z.strictObject({ op: z.literal('variable'), name: text, value: num, type: z.enum(['length','angle','number','any']).optional() }),
    z.strictObject({ op: z.literal('rename'), feature, to: text }),
    z.strictObject({ op: z.literal('suppress'), feature, value: z.boolean() }),
    z.strictObject({ op: z.literal('part'), part: text, name, color: z.string().regex(/^#[\da-f]{6}$/i).optional() }),
    z.strictObject({ op: z.literal('sketch'), name, plane: z.union([z.enum(['top','front','right']),z.strictObject({face})]).optional(),
      shapes: z.array(shape).min(1).max(40) }),
    z.strictObject({ op: z.literal('extrude'), name, sketch: text.optional(), depth: num.optional(), flip: z.boolean().optional(),
      end: z.enum(['blind','symmetric','throughAll']).optional(), boolean: z.enum(['new','add','remove','intersect']).optional() }),
    z.strictObject({ op: z.literal('fillet'), name, edges, radius: num, tangentPropagation: z.boolean().optional() }),
    z.strictObject({ op: z.literal('chamfer'), name, edges, distance: num }),
    z.strictObject({ op: z.literal('shell'), name, faces, thickness: num, outward: z.boolean().optional() }),
    z.strictObject({ op: z.literal('moveFace'), name, faces, offset: num }),
    z.strictObject({ op: z.literal('transform'), name, mode: z.literal('free'), parts: z.union([text,z.array(text).max(50)]),
      offset: z.tuple([num,num,num]).optional(), rotation: xyz.optional(), copy: z.boolean().optional() }),
    dimension,
  ]),
  assembly: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('place'), instance: text, name, position: xyz.optional(), rotation: xyz.optional(),
      fixed: z.boolean().optional(), hidden: z.boolean().optional() }),
    z.strictObject({ op: z.literal('insert'), name, studio: text, part: text, position: xyz.optional(), rotation: xyz.optional(), fixed: z.boolean().optional() }),
    z.strictObject({ op: z.literal('group'), name, instances: z.array(text).min(2).max(50) }),
  ]),
  drawing: z.discriminatedUnion('op', [
    z.strictObject({ op: z.literal('note'), text: z.string().min(1).max(1000), at, height: number.optional() }),
    z.strictObject({ op: z.literal('moveView'), view, at }),
    z.strictObject({ op: z.literal('view'), of: name, orientation: z.enum(['front','back','top','bottom','left','right','iso']), at }),
    z.strictObject({ op: z.literal('dimension'), view, type: z.enum(['horizontal','vertical','aligned']), from: xyz, to: xyz, offset: number.optional() }),
  ]),
};

export function changeDimensions(sketch: SketchData, ops: unknown[]) {
  const constraints = structuredClone(sketch.constraints);
  for (const op of z.array(dimension).min(1).max(20).parse(ops)) {
    const c = constraints.find(c => c.id === op.id);
    if (!c?.value || c.driven) throw Error('Unknown or driven dimension');
    c.value = op.value;
  }
  return { ...sketch, constraints };
}

export function validateOps(tab: DocTab, input: unknown[], refs: SelRef[]): DocumentOp[] {
  if (!input.length || input.length > 20) throw Error('Invalid operation count');
  const updated = new Map<string, SketchData>();
  return input.map((raw, i) => {
    const op = { ...z.record(z.string(), z.unknown()).parse(raw) };
    for (const key of ['faces','edges']) {
      if (op[key] !== 'selected') continue;
      // Index queries are only valid against the original geometry.
      if (i !== 0) throw Error('Use selection first');
      op[key] = refs.flatMap(r => (r.kind === 'face' || r.kind === 'edge') && key === r.kind + 's'
        ? [{ part: r.partId, index: r.index }] : []);
    }
    const item = allowed[tab.type].parse(op);
    if (item.op === 'set' || item.op === 'sketchDimension') {
      const f = tab.type === 'partStudio' && tab.features.find(f => f.name === item.feature || f.id === item.feature);
      if (!f) throw Error('Unknown feature');
      if (item.op === 'set') {
        if (!Object.keys(item.params).length || Object.keys(item.params).some(k => typeof Reflect.get(f.params, k) !== 'string'))
          throw Error('Unknown parameter');
      } else {
        if (f.type !== 'sketch') throw Error('Expected sketch');
        const sketch = changeDimensions(updated.get(f.id) ?? f.params, [item]);
        updated.set(f.id, sketch);
        return { op: 'set', feature: f.id, params: { constraints: sketch.constraints } };
      }
    }
    return item as DocumentOp;
  });
}

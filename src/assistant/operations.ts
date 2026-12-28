import { z } from 'zod';
import type { DocumentOp } from '../agent/document';
import type { DocTab, SelRef, SketchData } from '../core/types';

const text = z.string().trim().min(1);
const dimension = z.strictObject({ op: z.literal('sketchDimension'), feature: text, id: text, value: text });

// Delegate the operation vocabulary to the Agent API. Check the transport boundary
// before any data reaches raw feature dictionaries, including nested params.
export function instructions(input: unknown[]) {
  function check(value: unknown) {
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Expected a finite number');
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw Error('Unsafe property');
      check(child);
    }
  }
  check(input);
  return z.array(z.object({ op: text }).passthrough()).min(1).parse(input);
}

export function changeDimensions(sketch: SketchData, ops: unknown[]) {
  const constraints = structuredClone(sketch.constraints);
  for (const op of z.array(dimension).min(1).parse(ops)) {
    const c = constraints.find(c => c.id === op.id);
    if (!c?.value || c.driven) throw Error('Unknown or driven dimension');
    c.value = op.value;
  }
  return { ...sketch, constraints };
}

export function validateOps(tab: DocTab, input: unknown[], refs: SelRef[]): DocumentOp[] {
  const updated = new Map<string, SketchData>();
  return instructions(input).map((op, i) => {
    for (const key of ['faces','edges']) {
      if (op[key] !== 'selected') continue;
      // Index queries are only valid against the original geometry.
      if (i !== 0) throw Error('Use selection first');
      op[key] = refs.flatMap(r => (r.kind === 'face' || r.kind === 'edge') && key === r.kind + 's'
        ? [{ part: r.partId, index: r.index }] : []);
      if (!(op[key] as unknown[]).length) throw Error('No selected ' + key);
    }
    if (op.op === 'sketchDimension') {
      const item = dimension.parse(op);
      const f = tab.type === 'partStudio' && tab.features.find(f => f.name === item.feature || f.id === item.feature);
      if (!f || f.type !== 'sketch') throw Error('Expected sketch');
      const sketch = changeDimensions(updated.get(f.id) ?? f.params, [item]);
      updated.set(f.id, sketch);
      return { op: 'set', feature: f.id, params: { constraints: sketch.constraints } };
    }
    return op as DocumentOp;
  });
}

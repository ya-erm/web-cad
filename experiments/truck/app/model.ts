import { configuredFeatures } from '../../../src/core/config';
import { evaluate, evaluateTypedVariable } from '../../../src/core/expr';
import { defaultParams, makeEvalContext, sketchDims } from '../../../src/core/features';
import { STD_PLANES, toWorld, v3 } from '../../../src/core/math';
import type { CadDocument, Feature, FeatureOf, PartStudioTab, PlaneFrame, SkEntity, Vec2, Vec3 } from '../../../src/core/types';
import { computeRegions, findRegion, type ProfileLoop } from '../../../src/sketch/regions';
import { solveSketch } from '../../../src/sketch/solver';

export type Prism = { loops: { from: Vec3; via?: Vec3 }[][]; sweep: Vec3; tolerance: number };
export type Issue = { feature: string; reason: string };

function wire(loop: ProfileLoop, frame: PlaneFrame, offset: number) {
  const world = (p: Vec2) => v3.add(toWorld(frame, p), v3.scale(frame.normal, offset));
  return loop.curves.flatMap((c): Prism['loops'][number] => {
    if (c.kind === 'line') return [{ from: world(c.a) }];
    if (c.kind === 'circle') {
      const sign = Math.sign(loop.area);
      const point = (t: number): Vec3 => world([c.c[0] + c.r * Math.cos(t), c.c[1] + c.r * Math.sin(t)]);
      return [0, 1, 2, 3].map((i) => ({ from: point(sign * i * Math.PI / 2), via: point(sign * (i + 0.5) * Math.PI / 2) }));
    }
    if (c.kind !== 'arc') throw Error('поддерживаются только прямые и круговые дуги');
    const start = Math.atan2(c.start[1] - c.c[1], c.start[0] - c.c[0]);
    const end = Math.atan2(c.end[1] - c.c[1], c.end[0] - c.c[0]);
    const tau = 2 * Math.PI;
    const delta = ((end - start) % tau + tau) % tau;
    const mid = start + (c.ccw ? delta : delta - tau) / 2;
    return [{ from: world(c.start), via: world([c.c[0] + c.r * Math.cos(mid), c.c[1] + c.r * Math.sin(mid)]) }];
  });
}

export function timeline(studio: PartStudioTab) {
  return configuredFeatures(studio).slice(0, studio.rollback ?? studio.features.length);
}

export function prepare(features: Feature[], units: CadDocument['units']) {
  const ec = makeEvalContext({ units }, {});
  const sketches = new Map<string, { frame: PlaneFrame; regions: ReturnType<typeof computeRegions> }>();
  const prisms: Prism[] = [];
  const issues: Issue[] = [];
  let prefix = features.length;
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (f.suppressed) continue;
    try {
      if (f.type === 'variable') {
        ec.vars[f.params.name] = evaluateTypedVariable(f.params.value, f.params.varType, ec);
      } else if (f.type === 'sketch') {
        const p = f.params;
        if (p.plane.kind !== 'std' || !STD_PLANES[p.plane.name]) throw Error('эскиз не на базовой плоскости');
        if (p.patterns?.length || p.entities.some((e) => e.use || !['point', 'line', 'circle', 'arc'].includes(e.type)))
          throw Error('проекции, массивы, сплайны, текст и другие сложные кривые не поддерживаются');
        const { dims, errors } = sketchDims(p, ec);
        if (errors.length) throw Error('не удалось вычислить размер эскиза');
        const solved = p.constraints.length ? solveSketch(p.entities, p.constraints, dims, { analyze: false }) : { entities: p.entities, ok: true };
        if (!solved.ok) throw Error('ограничения эскиза не сошлись');
        sketches.set(f.id, { frame: STD_PLANES[p.plane.name], regions: computeRegions(solved.entities) });
      } else if (f.type === 'extrude') {
        const p = f.params;
        if (p.op !== 'new' || p.bodyType === 'surface' || p.thin || p.draft || p.secondEnd ||
            (p.endType !== 'blind' && p.endType !== 'symmetric'))
          throw Error('поддерживается только новое сплошное тело с заданной глубиной, без булевых операций и дополнительных параметров');
        if (!p.profiles.length) throw Error('не выбран профиль');
        const depth = evaluate(p.depth, 'length', ec);
        if (!Number.isFinite(depth) || depth <= 1e-7 || depth > 1e6) throw Error('недопустимая глубина');
        if (p.startOffset && p.startType === 'entity') throw Error('начало выдавливания от выбранной грани или точки не поддерживается');
        const start = p.startOffset ? evaluate(p.startDistance || '0 mm', 'length', ec) * (p.startFlip ? -1 : 1) : 0;
        if (!Number.isFinite(start) || Math.abs(start) > 1e6) throw Error('недопустимое начальное смещение');
        const step = p.profiles.map((r): Prism => {
          if (r.kind !== 'region') throw Error('выдавливание из грани тела не поддерживается');
          const sk = sketches.get(r.sketchId);
          const reg = sk && findRegion(sk.regions, r.key);
          if (!sk || !reg) throw Error('не удалось найти профиль эскиза');
          const signed = p.flip ? -depth : depth;
          const shift = start * (p.flip ? -1 : 1) - (p.endType === 'symmetric' ? signed / 2 : 0);
          const loops = [reg.outer, ...reg.holes].map((l) => wire(l, sk.frame, shift));
          const xs = reg.polygon.map((q) => q[0]), ys = reg.polygon.map((q) => q[1]);
          const diagonal = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), depth);
          if (!Number.isFinite(diagonal) || diagonal > 1e6) throw Error('размер профиля вне диапазона эксперимента');
          return { loops, sweep: v3.scale(sk.frame.normal, signed), tolerance: Math.max(diagonal * 6e-4, 1e-4) };
        });
        // A blocked feature must not leave a subset of its bodies in the comparison.
        if (!issues.length) prisms.push(...step);
      } else {
        throw Error(`операция «${f.type}» не поддерживается`);
      }
    } catch (error) {
      prefix = Math.min(prefix, i);
      issues.push({ feature: `${i + 1}. ${f.name}`, reason: String(error instanceof Error ? error.message : error) });
    }
  }
  return { prefix, prisms, issues };
}

export function demo(depth = '12 mm', hole = false): CadDocument {
  const points: Vec2[] = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const entities: SkEntity[] = points.map(([x, y], i) => ({ type: 'point', id: `p${i}`, x, y }));
  const ents = points.map((_, i) => `l${i}`);
  entities.push(...ents.map((id, i): SkEntity => ({ type: 'line', id, p1: `p${i}`, p2: `p${(i + 1) % points.length}` })));
  if (hole) {
    entities.push({ type: 'point', id: 'center', x: 20, y: 15 }, { type: 'circle', id: 'hole', c: 'center', r: 5 });
    ents.push('hole');
  }
  const sketch: FeatureOf<'sketch'> = { id: 'sketch', type: 'sketch', name: 'Эскиз 40 × 30 мм', params: { ...defaultParams('sketch'), entities } };
  const extrusion: FeatureOf<'extrude'> = { id: 'extrude', type: 'extrude', name: 'Выдавливание', params: { ...defaultParams('extrude'), depth, profiles: [{ kind: 'region', sketchId: sketch.id, key: { ents: ents.sort(), pt: [5, 5] } }] } };
  const studio: PartStudioTab = { id: 'demo', type: 'partStudio', name: hole ? 'Пластина с отверстием' : 'Прямоугольный блок', parts: {}, rollback: null, features: [sketch, extrusion] };
  return { id: 'demo', name: 'Тестовый проект', created: 0, modified: 0, units: { length: 'mm', angle: 'deg' }, tabs: [studio], activeTab: studio.id, version: 1 };
}

import { FEATURE_LABELS } from '../core/features';
import type { LengthUnit, PartStudioTab } from '../core/types';
import { formatLength } from '../core/expr';
import { v3 } from '../core/math';
import type { PartMesh } from '../kernel/protocol';
import { tName } from '../i18n';
import { tr } from './locale';
import { quantity } from './changes';
import { ports } from './pipes';

function unique(used: Set<string>, base: string) {
  let name = base;
  for (let n = 2; used.has(name); n++) name = base + ' ' + n;
  used.add(name);
  return name;
}

function straightLength(p: PartMesh, unit: LengthUnit) {
  if (p.faces.length !== 4) return;
  const ends = ports(p);
  if (ends.length !== 2) return;
  const [a,b] = ends;
  if (Math.abs(a.inner-b.inner) > 1e-5 || Math.abs(a.outer-b.outer) > 1e-5 ||
      v3.dot(a.normal,b.normal) > -.99999 || v3.dot(v3.norm(v3.sub(b.center,a.center)),b.normal) < .99999) return;
  return quantity(formatLength(v3.dist(a.center,b.center),unit));
}

// Only edit the runner's private candidate, after all references in the plan
// have resolved. A later move-face operation can determine the final length.
export function nameCopies(before: PartStudioTab | undefined, studio: PartStudioTab, meshes: PartMesh[], unit: LengthUnit) {
  const original = new Set(before?.features.map(f => f.id));
  const parts = new Map(meshes.map(p => [p.id,p]));
  const names = new Set(meshes.map(p => studio.parts[p.id]?.name || p.name));
  const features = new Set(studio.features.map(f => f.name));
  const copies = new Map<string,string>();
  for (const f of studio.features) {
    if (original.has(f.id)) continue;
    const auto = new RegExp('^' + FEATURE_LABELS[f.type] + ' \\d+$').test(f.name);
    if (f.type === 'transform' && f.params.copy) {
      const targets: string[] = [];
      for (const ref of f.params.parts) {
        if (ref.kind !== 'part') continue;
        // The kernel keys a transform copy by its source part and feature.
        const copy = parts.get(ref.partId + '@' + f.id);
        if (!copy) continue;
        let name = studio.parts[copy.id]?.name;
        if (!name) {
          const source = studio.parts[ref.partId]?.name || parts.get(ref.partId)?.name;
          const length = straightLength(copy,unit);
          const generic = !source || /^Part \d+$/.test(source);
          const root = source?.replace(/ \d+$/, '');
          const ends = ports(copy);
          const bend = ends.length === 2 && Math.abs(v3.dot(ends[0].normal,ends[1].normal)) < 1e-5 &&
            copy.faces.some(face => face.type.toLowerCase() === 'torus');
          const base = generic && length ? tr('Прямая труба ','Straight pipe ') + length :
            generic && bend ? tr('Отвод 90°','90° elbow') :
            generic ? tName(source || copy.name) + tr(' (копия)',' (copy)') :
            root && names.has(root) ? root : source;
          name = unique(names,base);
          studio.parts[copy.id] = { ...studio.parts[copy.id], name };
        }
        copies.set(copy.id,name);
        targets.push(name);
      }
      if (auto && targets.length) f.name = unique(features,tr('Копия','Copy') + ' · ' + targets.join(', '));
    } else if (auto && f.type === 'moveFace') {
      const ref = f.params.faces[0];
      if (ref?.kind !== 'face') continue;
      const part = parts.get(ref.partId);
      const name = copies.get(ref.partId) || studio.parts[ref.partId]?.name || part?.name;
      if (!name) continue;
      // The face index belongs to the pre-edit shape and may change on rebuild.
      const length = part && ref.sig.type.toUpperCase() === 'PLANE' && straightLength(part,unit);
      f.name = unique(features,length ? tr('Длина трубы','Pipe length') + ' · ' + length :
        tr('Переместить грань','Move face') + ' · ' + tName(name));
    }
  }
}

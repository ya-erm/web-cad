import { uid } from '../core/ids';
import { Box3, Matrix4, Vector3, type Camera } from 'three';
import type { PartMesh } from '../kernel/protocol';
import { getEngine } from '../viewport/engineRef';
import { v3 } from '../core/math';
import type { AssemblyTab, SelRef, Vec3 } from '../core/types';
import { activeAssembly, useDoc, withAssembly } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { instanceName } from './compose';
import { owningInstance } from './expand';

/** Picked leaves belong to their containing subassembly. Preserve flattened IDs containing slashes. */
export function copyIds(tab: AssemblyTab, selection: SelRef[], clicked?: string) {
  const selected = new Set(selection.flatMap((r) => 'partId' in r ? [owningInstance(tab, r.partId)?.id] : []));
  const owner = clicked && owningInstance(tab, clicked);
  if (owner && !selected.has(owner.id)) return [owner.id];
  return tab.instances.filter((i) => selected.has(i.id)).map((i) => i.id);
}

/** Standalone instances of the same sources. Never inherit a fix or external mate from an original. */
export function duplicateInstances(tab: AssemblyTab, ids: string[], delta: Vec3) {
  const instances = [...tab.instances];
  const copies = [];
  for (const original of tab.instances) {
    if (!ids.includes(original.id)) continue;
    const copy = structuredClone(original);
    copy.id = uid('in');
    copy.name = instanceName({ ...tab, instances }, original.name.replace(/ <\d+>$/, ''));
    copy.position = v3.add(original.position, delta);
    delete copy.fixed;
    delete copy.hidden;
    copies.push(copy);
    instances.push(copy);
  }
  return copies;
}

/** Look for open space next to the selection, keeping the copy in view without moving the camera. */
export function pasteOffset(parts: PartMesh[], ids: string[], camera?: Camera): Vec3 {
  const selected = new Box3();
  const occupied = parts.filter((p) => !p.hidden).map((p) => {
    const box = new Box3(new Vector3(...p.bbox[0]), new Vector3(...p.bbox[1]));
    if (ids.some((id) => p.id === id || p.id.startsWith(id + '/'))) selected.union(box);
    return box;
  });
  if (selected.isEmpty()) return [5, 0, 0];
  const projection = camera && new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const project = (box: Box3) => projection ? box.clone().applyMatrix4(projection) : box;
  const source = project(selected);
  let best = Infinity;
  let shift = new Vector3();
  const axes = ['x', 'y', 'z'] as const;
  for (const axis of axes) for (const sign of [1, -1]) {
    const delta = new Vector3();
    delta[axis] = sign * (selected.max[axis] - selected.min[axis] + 5);
    const box = selected.clone().translate(delta);
    // Advance beyond all obstacles along this axis, without disturbing the other two.
    const side = sign > 0 ? 'min' : 'max';
    const far = sign > 0 ? 'max' : 'min';
    const sorted = [...occupied].sort((a, b) => sign * (a[side][axis] - b[side][axis]));
    for (const other of sorted) {
      if (!box.intersectsBox(other)) continue;
      // Touching faces are allowed, including parts already flush in a row.
      if (axes.some((i) => other.max[i] <= box.min[i] + 1e-7 || other.min[i] >= box.max[i] - 1e-7)) continue;
      delta[axis] = other[far][axis] - selected[side][axis] + sign * 5;
      box.copy(selected).translate(delta);
    }
    const screen = project(box);
    const overlap = screen.min.x < source.max.x && screen.max.x > source.min.x &&
      screen.min.y < source.max.y && screen.max.y > source.min.y;
    const score = projection ? Math.max(0, -screen.min.x - 0.9, -screen.min.y - 0.9, screen.max.x - 0.9, screen.max.y - 0.9) + (overlap ? 1 : 0) : 0;
    if (score < best) {
      shift = delta;
      best = score;
    }
    if (!score) return shift.toArray();
  }
  return shift.toArray();
}

export function pasteInstances(ids: string[]) {
  const { doc, readOnly, update } = useDoc.getState();
  const asm = activeAssembly(doc);
  if (!asm || readOnly || !ids.length) return;
  const { build, showToast, setSelection } = useEditor.getState();
  if (!ids.every((id) => asm.instances.some((i) => i.id === id))) {
    showToast('Copied instances are no longer available', 'error');
    return;
  }
  const copies = duplicateInstances(asm, ids, pasteOffset(build?.parts ?? [], ids, getEngine()?.cam.camera));
  update((d) => withAssembly(d, (a) => { a.instances.push(...copies); }));
  setSelection(copies.map((i) => ({ kind: 'part', partId: i.id })));
}

let clipboard: { doc: string; tab: string; ids: string[] } | undefined;

export function instanceClipboardKey(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.defaultPrevented || !['KeyC', 'KeyV'].includes(e.code)) return;
  const { doc, readOnly } = useDoc.getState();
  const asm = activeAssembly(doc);
  const ed = useEditor.getState();
  if (!doc || !asm || readOnly || ed.editing || ed.contextMenu || ed.building ||
    document.querySelector('.modal-backdrop') || window.getSelection()?.toString()) return;
  if (e.code === 'KeyC') {
    const ids = copyIds(asm, ed.selection);
    if (!ids.length) return;
    clipboard = { doc: doc.id, tab: asm.id, ids };
    ed.showToast('Instances copied. Paste in this assembly.');
  } else {
    if (clipboard?.doc !== doc.id || clipboard.tab !== asm.id) return;
    pasteInstances(clipboard.ids);
  }
  e.preventDefault();
  return true;
}

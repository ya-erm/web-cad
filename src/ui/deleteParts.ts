import { nextFeatureName } from '../core/features';
import { uid } from '../core/ids';
import { activeStudio, useDoc, withStudio } from '../store/docStore';
import { useEditor } from '../store/editorStore';

/** The keyboard and the parts menu insert the same single, undoable feature. */
export function deleteParts(ids: string[], dissolve = false) {
  const { doc, update } = useDoc.getState();
  const studio = activeStudio(doc);
  if (!studio || !ids.length) return;
  const parts = ids.map((partId) => ({ kind: 'part' as const, partId }));
  const name = nextFeatureName(studio.features, 'deletePart');
  update((d) => withStudio(d, (s) => {
    s.features.splice(s.rollback ?? s.features.length, 0, {
      id: uid('f'), type: 'deletePart', name, params: dissolve ? { parts, dissolve } : { parts },
    });
    if (s.rollback !== null) s.rollback++;
  }));
  if (useDoc.getState().doc !== doc) useEditor.getState().clearSelection();
}

export function deleteSelectedParts() {
  const { selection, build } = useEditor.getState();
  // Faces, edges and vertices also carry a partId. Only explicit part picks count.
  const ids = selection.flatMap((r) => r.kind === 'part' && build?.parts.some((p) => p.id === r.partId) ? [r.partId] : []);
  deleteParts(ids);
  return ids.length > 0;
}

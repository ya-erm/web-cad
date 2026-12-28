import { initMotion } from '../core/partMotion';
import type { SelRef } from '../core/types';
import { activeStudio, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';

export function partIds(selection: SelRef[]) {
  return [...new Set(selection.flatMap((r) => r.kind === 'part' ? [r.partId] : []))];
}

export function startMotion(mode: 'free' | 'align', ids: string[], copy = false) {
  const ed = useEditor.getState();
  const { doc, readOnly } = useDoc.getState();
  if (readOnly || !activeStudio(doc) || ed.editing) return;
  const faces = ed.selection.filter((r) => r.kind === 'face' && r.sig.type === 'PLANE');
  const source = faces.find((r) => 'partId' in r && (!ids.length || ids.includes(r.partId)));
  if (!ids.length && source && 'partId' in source) ids = [source.partId];
  const target = faces.find((r) => 'partId' in r && !ids.includes(r.partId));
  const parts = ids.map((partId) => ({ kind: 'part' as const, partId }));
  ed.startFeature('transform');
  ed.updateDraft((f) => {
    if (f.type !== 'transform') return;
    const p = f.params;
    initMotion(p, mode);
    p.parts = parts;
    p.copy = copy;
    if (mode === 'align') {
      if (source) p.fromFace = [source];
      if (target) p.toFace = [target];
    } else if (copy) {
      const boxes = ed.build?.parts.filter((part) => ids.includes(part.id)).map((part) => part.bbox) ?? [];
      if (boxes.length) {
        const width = Math.max(...boxes.map((b) => b[1][0])) - Math.min(...boxes.map((b) => b[0][0]));
        p.dx = `${Number((width + 5).toFixed(6))} mm`;
      }
    }
  });
  ed.setActiveField(mode === 'align' ? (source ? 'toFace' : 'fromFace') : 'parts');
}

/** The clipboard holds source references within one feature history, never another document's IDs. */
let clipboard: { doc: string; studio: string; ids: string[] } | undefined;

export function placementKey(e: KeyboardEvent) {
  const { doc, readOnly } = useDoc.getState();
  const studio = activeStudio(doc);
  const ed = useEditor.getState();
  if (!doc || !studio || readOnly || ed.editing || ed.contextMenu || e.altKey || e.shiftKey || e.defaultPrevented) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (!(ctrl ? ['KeyC', 'KeyV'] : ['KeyM', 'KeyJ']).includes(e.code)) return;
  if (document.querySelector('.modal-backdrop') || window.getSelection()?.toString()) return;
  const ids = partIds(ed.selection);
  if (!ctrl) {
    startMotion(e.code === 'KeyJ' ? 'align' : 'free', ids);
  } else if (e.code === 'KeyC') {
    if (!ids.length) return;
    clipboard = { doc: doc.id, studio: studio.id, ids };
    ed.showToast('Parts copied. Paste in this Part Studio.');
  } else {
    if (!clipboard || clipboard.doc !== doc.id || clipboard.studio !== studio.id) return;
    if (!clipboard.ids.every((id) => ed.build?.parts.some((p) => p.id === id))) {
      ed.showToast('Copied parts are no longer available', 'error');
      return;
    }
    startMotion('free', clipboard.ids, true);
  }
  e.preventDefault();
  return true;
}

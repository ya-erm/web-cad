import { useEffect, useRef, useState } from 'react';
import { CloudFailure, getCloudDocument, openCloudCopy } from '../cloud/client';
import type { DocumentSummary } from '../core/types';
import { t } from '../i18n';
import { useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { loadDocumentSummary } from '../store/persistence';
import { Icon } from './icons';

export function CloudUpdateBanner({ docId, onOpen }: { docId: string; onOpen: (id: string, activeTab: string) => void }) {
  const modified = useDoc((s) => s.doc?.modified);
  const readOnly = useDoc((s) => s.readOnly);
  const editing = useEditor((s) => !!s.editing);
  const [available, setAvailable] = useState<DocumentSummary | null>(null);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  const scope = useRef(0);

  useEffect(() => {
    let epoch = ++scope.current;
    let pending = false;
    const check = async () => {
      if (pending || document.hidden || navigator.onLine === false) return;
      const request = epoch;
      pending = true;
      try {
        const local = await loadDocumentSummary(docId);
        const source = local?.cloudSource;
        if (!local || !source?.revision || local.trashed) {
          if (request === scope.current) setAvailable(null);
          return;
        }
        const { document: remote } = await getCloudDocument(source.documentId, source.userId);
        if (request === scope.current) setAvailable(remote.revision === source.revision ? null : local);
      } catch (e) {
        if (request === scope.current && e instanceof CloudFailure && [401, 403, 404].includes(e.status)) setAvailable(null);
      } finally {
        pending = false;
        if (request !== epoch && epoch === scope.current) void check();
      }
    };
    const accountChanged = () => {
      epoch = ++scope.current;
      setAvailable(null);
      setError('');
      void check();
    };
    void check();
    const timer = window.setInterval(() => void check(), 20000);
    window.addEventListener('focus', check);
    window.addEventListener('online', check);
    window.addEventListener('webcad:account-changed', accountChanged);
    document.addEventListener('visibilitychange', check);
    return () => {
      scope.current++;
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      window.removeEventListener('online', check);
      window.removeEventListener('webcad:account-changed', accountChanged);
      document.removeEventListener('visibilitychange', check);
    };
  }, [docId]);

  if (!available || readOnly) return null;

  const update = async () => {
    const start = useDoc.getState().doc;
    if (updating || !start || start.id !== docId || useEditor.getState().editing) return;
    const request = scope.current;
    setUpdating(true);
    setError('');
    try {
      await useDoc.getState().flushSave();
      if (useDoc.getState().saveError) throw new Error('Save your changes before updating.');
      const id = await openCloudCopy(available);
      if (request !== scope.current) return;
      const current = useDoc.getState();
      if (current.doc?.id !== docId || current.readOnly) return;
      if (current.doc.modified !== start.modified || useEditor.getState().editing) {
        setError(t('The model changed while loading. Click Update again when ready.'));
        return;
      }
      setAvailable(null);
      if (id !== docId) onOpen(id, current.doc.activeTab);
    } catch (e) {
      if (request === scope.current)
        setError(t(e instanceof CloudFailure || !(e instanceof Error) || e instanceof TypeError ? 'Cloud is unavailable. Local documents are safe.' : e.message));
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="version-banner cloud-update-banner">
      <Icon name="cloud" size={16} />
      <div className="cloud-update-message" aria-live="polite">
        <strong>{t('A new cloud version is available')}</strong>
        {error ? <span role="alert">{error}</span> : editing ? (
          <span>{t('Finish editing before updating from the cloud')}</span>
        ) : available.cloudSource?.savedModified !== modified ? (
          <span>{t('Your local changes will stay in this browser')}</span>
        ) : null}
      </div>
      <button type="button" className="btn small primary" disabled={updating || editing} onClick={() => void update()}>
        {t(updating ? 'Updating from the cloud…' : 'Update')}
      </button>
    </div>
  );
}

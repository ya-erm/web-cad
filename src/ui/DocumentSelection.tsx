import { useEffect, useId, useRef, type ReactNode } from 'react';
import { t } from '../i18n';
import type { useDocumentSelection } from './useDocumentSelection';

export function DocumentSelectionToolbar({
  selection, busy = false, children,
}: {
  selection: Pick<ReturnType<typeof useDocumentSelection>, 'selected' | 'count' | 'selectAll' | 'clear'>;
  busy?: boolean;
  children: ReactNode;
}) {
  if (!selection.count) return null;
  const count = selection.selected.length;
  return (
    <div className="docs-selection">
      <button className="btn small" disabled={busy || count === selection.count} onClick={selection.selectAll}>
        {t('Select all')}
      </button>
      {count > 0 && (
        <>
          <span role="status">{t('Selected: {count}').replace('{count}', String(count))}</span>
          <button className="btn small" disabled={busy} onClick={selection.clear}>{t('Clear selection')}</button>
          {children}
        </>
      )}
    </div>
  );
}

export function DocumentSelect({
  name, checked, onChange, disabled,
}: {
  name: string;
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
}) {
  const label = `${t('Select item')} — ${name}`;
  return (
    <label className="doc-select" title={label} onClick={(event) => event.stopPropagation()}>
      <input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </label>
  );
}

export function ConfirmDocumentDeletion({
  title, details, busy, onClose, onDelete, label = t('Delete permanently'), children,
}: {
  title: string;
  details: string;
  busy: boolean;
  onClose: () => void;
  onDelete: () => void;
  label?: string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const detailsId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="modal folder-delete-dialog"
      aria-labelledby={titleId}
      aria-describedby={detailsId}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="modal-header" id={titleId}>{title}</div>
      <div className="modal-body" id={detailsId}>
        {children}
        <span>{details}</span>
      </div>
      <div className="modal-footer">
        <button className="btn" disabled={busy} autoFocus onClick={onClose}>{t('Cancel')}</button>
        <button className="btn danger" disabled={busy} onClick={onDelete}>{label}</button>
      </div>
    </dialog>
  );
}

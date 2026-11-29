import { useEffect, useState } from 'react';
import { cloudUsageDetails, type CloudUsageDetails } from '../cloud/client';
import { getLang, t } from '../i18n';
import { formatCloudSize } from './CloudSnapshotsPanel';
import { documentTime } from './documentTime';
import { documentsHash } from './documentsLocation';
import { Icon } from './icons';

const COLUMNS = [
  { key: 'name', label: 'Document', descending: false },
  { key: 'modified', label: 'Updated', descending: true },
  { key: 'bytes', label: 'Used space', descending: true },
] as const;
type SortColumn = (typeof COLUMNS)[number]['key'];

export function CloudUsageDialog({ owner, onClose }: { owner: string; onClose: () => void }) {
  const [usage, setUsage] = useState<CloudUsageDetails | false | null>(null);
  const [sort, setSort] = useState<{ key: SortColumn; descending: boolean }>({ key: 'bytes', descending: true });

  useEffect(() => {
    const controller = new AbortController();
    void cloudUsageDetails(owner, controller.signal).then(
      (data) => { if (!controller.signal.aborted) setUsage(data); },
      () => { if (!controller.signal.aborted) setUsage(false); },
    );
    return () => controller.abort();
  }, [owner]);

  const collator = new Intl.Collator(getLang(), { numeric: true, sensitivity: 'base' });
  const rows = usage ? Object.entries(usage.documents).sort(([leftId, left], [rightId, right]) => {
    const byName = collator.compare(left.name ?? '', right.name ?? '');
    const primary = sort.key === 'name' ? byName : left[sort.key] - right[sort.key];
    return (sort.descending ? -primary : primary) || byName || leftId.localeCompare(rightId);
  }) : [];

  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <section className="modal cloud-usage-dialog" role="dialog" aria-modal="true" aria-labelledby="cloud-usage-title"
        onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}>
        <div className="modal-header" id="cloud-usage-title">{t('Cloud storage usage')}</div>
        <div className="modal-body">
          {usage ? (
            <>
              <strong>{t('Used in cloud')} · {formatCloudSize(usage.bytes)}</strong>
              {rows.length ? (
                <table className="cloud-usage-table" aria-label={t('Cloud storage usage')}>
                  <thead>
                    <tr>
                      {COLUMNS.map(({ key, label, descending }) => (
                        <th key={key} scope="col" aria-sort={sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined}>
                          <button type="button" onClick={() => setSort((current) => ({ key, descending: current.key === key ? !current.descending : descending }))}>
                            {t(label)}
                            {sort.key === key && <Icon name={sort.descending ? 'chevronDown' : 'chevronUp'} size={13} />}
                          </button>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(([id, doc]) => (
                      <tr key={id}>
                        <td>
                          <div className="cloud-usage-document">
                            <span className="cloud-usage-preview" aria-hidden="true">
                              <Icon name="partStudio" size={17} />
                              {doc.thumbnailUrl && <img key={doc.thumbnailUrl} src={doc.thumbnailUrl} alt="" loading="lazy" decoding="async"
                                referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />}
                            </span>
                            <div>
                              {doc.name ? (
                                <a href={documentsHash({ view: doc.trashed ? 'trash' : 'library', path: '', documentId: id })}
                                  onClick={(event) => {
                                    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onClose();
                                  }}>{doc.name}</a>
                              ) : <>{t('Unregistered document')}<small>{id}</small></>}
                              {doc.trashed && <small>{t('In trash')}</small>}
                            </div>
                          </div>
                        </td>
                        <td>{doc.modified ? documentTime(doc.modified) : '—'}</td>
                        <td>{formatCloudSize(doc.bytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p>{t('No documents are using cloud storage.')}</p>}
            </>
          ) : (
            <div role={usage === false ? 'alert' : 'status'}>{t(usage === false ? 'Cloud storage usage is unavailable' : 'Loading…')}</div>
          )}
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" autoFocus onClick={onClose}>{t('Close')}</button>
        </div>
      </section>
    </div>
  );
}

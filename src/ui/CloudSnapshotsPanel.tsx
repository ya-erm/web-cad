import { useEffect, useState } from 'react';
import { CloudFailure, cloudSnapshots, deleteCloudSnapshot, type CloudDocument, type CloudSnapshots } from '../cloud/client';
import { getLang, t } from '../i18n';
import { Icon } from './icons';

export function formatCloudSize(bytes: number): string {
  const unit = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : bytes >= 1024 ? 1 : 0;
  const amount = new Intl.NumberFormat(getLang(), { maximumFractionDigits: 1 }).format(bytes / 1024 ** unit);
  return `${amount} ${t(['B', 'KB', 'MB', 'GB'][unit])}`;
}

export function CloudSnapshotsPanel({ doc, busy, onBusy, onChanged }: {
  doc: CloudDocument;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onChanged: () => void;
}) {
  const [data, setData] = useState<CloudSnapshots | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState('');
  const date = new Intl.DateTimeFormat(getLang(), { dateStyle: 'medium', timeStyle: 'short' });

  useEffect(() => {
    let active = true;
    void cloudSnapshots(doc.id).then(
      (result) => { if (active) setData(result); },
      () => { if (active) setError(t('Cloud storage usage is unavailable')); },
    );
    return () => { active = false; };
  }, [doc.id]);

  const remove = async (revision: string) => {
    if (!data || busy) return;
    onBusy(true);
    setError('');
    try {
      await deleteCloudSnapshot(doc.id, revision, data.revision);
      setData({ ...data, snapshots: data.snapshots.filter((snapshot) => snapshot.revision !== revision) });
    } catch (e) {
      setError(t(e instanceof CloudFailure && e.code === 'revision_conflict'
        ? 'The cloud version changed. Check the refreshed list and try again.'
        : 'Could not delete the cloud snapshot. Try again.'));
      // A concurrent update or a partial removal can change which objects remain.
      await cloudSnapshots(doc.id).then(setData).catch(() => {});
    } finally {
      onChanged();
      setConfirm(null);
      onBusy(false);
    }
  };

  return (
    <>
      {!data && !error && <div role="status">{t('Loading…')}</div>}
      {data && <strong>{t('Used in cloud')} · {formatCloudSize(data.snapshots.reduce((sum, snapshot) => sum + snapshot.bytes, 0))}</strong>}
      {data?.snapshots.map((snapshot) => {
        const reason = snapshot.current ? null : snapshot.deletableAfter === null ? t('Snapshot date is unavailable') :
          snapshot.deletableAfter > Date.now() ? `${t('Can be deleted after')} ${date.format(snapshot.deletableAfter)}` : null;
        return (
          <div className="cloud-snapshot" key={snapshot.revision}>
            <div className="cloud-snapshot-row">
              <div className="cloud-snapshot-info">
                <strong>{snapshot.current ? t('Current cloud version') : date.format(snapshot.modified)}</strong>
                <span>{snapshot.current ? `${date.format(snapshot.modified)} · ` : ''}{formatCloudSize(snapshot.bytes)}</span>
                {reason && <span>{reason}</span>}
              </div>
              {!snapshot.current && <button type="button" className="icon-btn library-version-trash" disabled={busy || !!reason}
                title={reason ?? t('Delete cloud snapshot…')}
                aria-label={t('Delete cloud snapshot…')}
                onClick={() => setConfirm(snapshot.revision)}><Icon name="trash" size={16} /></button>}
            </div>
            {confirm === snapshot.revision && (
              <div className="cloud-snapshot-confirm">
                <span>{t('Permanently delete this cloud snapshot?')}</span>
                <div>
                  <button type="button" className="btn small" disabled={busy} onClick={() => setConfirm(null)}>{t('Cancel')}</button>
                  <button type="button" className="btn small danger" disabled={busy} onClick={() => void remove(snapshot.revision)}>{t('Delete permanently')}</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      {error && <div role="alert" className="library-version-error">{error}</div>}
    </>
  );
}

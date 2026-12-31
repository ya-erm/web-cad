import { useEffect, useSyncExternalStore } from 'react';
import { chooseStatistics, collectActivity, preference } from '../cloud/activity';
import { t } from '../i18n';
import './statistics.css';

function subscribe(update: () => void) {
  window.addEventListener('storage', update);
  window.addEventListener(preference, update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener(preference, update);
  };
}
function choice() {
  try { return localStorage.getItem(preference); } catch { return 'no'; }
}
export const useStatistics = () => useSyncExternalStore(subscribe, choice);

export function useVisit(ready: boolean, account: string | null, editor: boolean) {
  const enabled = useStatistics() === 'yes';
  useEffect(() => {
    if (enabled && ready && window.top === window && location.origin === 'https://cad.ya-erm.ru')
      return collectActivity(account, editor);
  }, [enabled, ready, account, editor]);
}

export function StatisticsNotice() {
  const decision = useStatistics();
  if (decision !== null || window.top !== window || location.origin !== 'https://cad.ya-erm.ru') return null;
  return <aside className="statistics-notice" aria-label={t('Usage statistics')}>
    <strong>{t('Share usage statistics?')}</strong>
    <p>{t('The service owner can see your visits and active editor time for 30 days. We use your account or a random browser ID for guests. No document contents. You can change this in Settings.')}</p>
    <div>
      <button className="btn small" onClick={() => chooseStatistics(false)}>{t('Decline')}</button>
      <button className="btn small" onClick={() => chooseStatistics(true)}>{t('Allow')}</button>
    </div>
  </aside>;
}

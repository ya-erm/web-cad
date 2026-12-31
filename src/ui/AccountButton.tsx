import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { useDoc } from '../store/docStore';
import { Icon } from './icons';
import { useCloudSync } from '../cloud/syncState';
import { ApiTokensDialog } from './ApiTokensDialog';
import { CloudSyncIndicator } from './CloudSyncIndicator';
import { useVisit } from './Statistics';

const API = 'https://api.cad.ya-erm.ru';
let ssoChecked = false;
type User = { id: string; displayName: string; email: string | null; avatarUrl: string | null };
const accountSignal = 'webcad.account.changed';
let profile: { user: User | null; methods: string[]; pocketId: boolean; expires: number } | undefined;
function invalidateProfile() {
  profile = undefined;
  try {
    localStorage.setItem(accountSignal, crypto.randomUUID());
  } catch { /* Storage may be disabled. */ }
}

export function AccountButton() {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const accountId = useCloudSync((state) => state.accountId);
  const [tokensFor, setTokensFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pocketId, setPocketId] = useState(false);
  const [methods, setMethods] = useState<string[]>([]);
  const [authResult, setAuthResult] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [loadedAvatar, setLoadedAvatar] = useState<string | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const requestEpoch = useRef(0);
  const currentUser = useRef<User | null>(null);
  const signingOut = useRef(false);
  const inEditor = useDoc(s => !!s.doc);
  const [checkingSSO, setCheckingSSO] = useState(false);
  useVisit(status === 'ready' && !busy && !checkingSSO && (user?.id ?? null) === accountId, accountId, inEditor);

  useEffect(() => {
    const url = new URL(location.href);
    const result = url.searchParams.get('auth');
    if (result) {
      ssoChecked = true;
      invalidateProfile();
    }
    if (result) setAuthResult(result);
    if (result === 'denied') setError('Sign-in was cancelled.');
    if (result === 'expired') setError('Sign-in expired. Try again.');
    if (result === 'failed') setError('Could not sign in. Try again.');
    if (result === 'conflict') setError('This sign-in method is already linked to an account.');
    if (url.searchParams.has('auth')) {
      url.searchParams.delete('auth');
      history.replaceState(history.state, '', url);
    }
    const controller = new AbortController();
    let pending = false;
    let frame: HTMLIFrameElement | undefined;
    let timeout: number | undefined;
    const stopCheck = () => {
      window.clearTimeout(timeout);
      frame?.remove();
      frame = undefined;
    };
    const refresh = async (force = false) => {
      if (pending || document.hidden || signingOut.current) return;
      if (!force && profile && profile.expires > Date.now() && (profile.user?.id ?? null) === useCloudSync.getState().accountId) {
        currentUser.current = profile.user;
        setUser(profile.user);
        setMethods(profile.methods);
        setPocketId(profile.pocketId);
        setStatus('ready');
        return;
      }
      pending = true;
      const epoch = requestEpoch.current;
      try {
        const response = await fetch(`${API}/auth/session`, {
          credentials: 'include',
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (!response.ok) throw new Error('Account unavailable');
        const result = await response.json();
        if (
          result.user !== null &&
          (typeof result.user?.id !== 'string' ||
            typeof result.user?.displayName !== 'string' ||
            (result.user.email !== null && typeof result.user.email !== 'string') ||
            (result.user.avatarUrl !== null && typeof result.user.avatarUrl !== 'string'))
        ) {
          throw new Error('Invalid account response');
        }
        if (controller.signal.aborted || epoch !== requestEpoch.current) return;
        const previousId = currentUser.current?.id;
        profile = {
          user: result.user, methods: Array.isArray(result.methods) ? result.methods : [],
          pocketId: result.pocketId === true, expires: Date.now() + 300000,
        };
        currentUser.current = result.user;
        setUser(result.user);
        setPocketId(result.pocketId === true);
        setMethods(Array.isArray(result.methods) ? result.methods : []);
        useCloudSync.getState().setAccount(result.user?.id ?? null);
        if (previousId && previousId !== result.user?.id) window.dispatchEvent(new Event('webcad:account-changed'));
        setStatus('ready');
        if (!ssoChecked && result.user === null && !previousId && result.pocketId === true &&
          window.self === window.top && location.origin === 'https://cad.ya-erm.ru') {
          ssoChecked = true;
          setCheckingSSO(true);
          frame = document.createElement('iframe');
          frame.hidden = true;
          frame.referrerPolicy = 'no-referrer';
          frame.src = API + '/auth/pocket-id/start?sso=1';
          frame.onload = () => {
            stopCheck();
            if (!controller.signal.aborted && requestEpoch.current === epoch) {
              invalidateProfile();
              void refresh(true).finally(() => setCheckingSSO(false));
            }
          };
          timeout = window.setTimeout(() => {
            stopCheck();
            setCheckingSSO(false);
          }, 15000);
          document.body.append(frame);
        }
      } catch {
        if (!controller.signal.aborted && epoch === requestEpoch.current) setStatus('unavailable');
      } finally {
        pending = false;
      }
    };
    void refresh(retry > 0);
    const expired = () => {
      profile = undefined;
      void refresh(true);
    };
    const accountStorage = (event: StorageEvent) => {
      if (event.key === accountSignal) expired();
    };
    const onRefresh = () => {
      void refresh();
    };
    window.addEventListener('focus', onRefresh);
    window.addEventListener('online', onRefresh);
    window.addEventListener('webcad:sync-auth-expired', expired);
    window.addEventListener('storage', accountStorage);
    document.addEventListener('visibilitychange', onRefresh);
    const timer = window.setInterval(onRefresh, 60 * 60 * 1000);
    return () => {
      controller.abort();
      stopCheck();
      setCheckingSSO(false);
      window.clearInterval(timer);
      window.removeEventListener('focus', onRefresh);
      window.removeEventListener('online', onRefresh);
      window.removeEventListener('webcad:sync-auth-expired', expired);
      window.removeEventListener('storage', accountStorage);
      document.removeEventListener('visibilitychange', onRefresh);
    };
  }, [retry]);

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && menu.current) menu.current.open = false;
    };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  useEffect(() => {
    if (status === 'ready' && menu.current && ['linked', 'unlinked', 'conflict'].includes(authResult)) {
      menu.current.open = true;
    }
  }, [authResult, status]);

  const signIn = async (provider: 'pocket-id' | 'yandex', action: 'start' | 'link' | 'create' = 'start') => {
    setBusy(true);
    setError('');
    try {
      await useDoc.getState().flushSave();
      if (useDoc.getState().saveError) throw new Error('Save failed');
    } catch {
      setError('Save your changes before signing in.');
      setBusy(false);
      return;
    }
    const endpoint = `${API}/auth/${provider}/${action}`;
    if (action === 'start') return location.assign(endpoint);
    try {
      const response = await fetch(endpoint, {
        credentials: 'include', method: 'POST', cache: 'no-store', redirect: 'error',
        headers: user ? { 'X-WebCAD-User': user.id } : {}, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error();
      const target = new URL((await response.json()).url);
      if (target.origin !== (provider === 'yandex' ? 'https://oauth.yandex.ru' : 'https://id.ya-erm.ru')) throw new Error();
      location.assign(target.href);
    } catch {
      setError('Could not sign in. Try again.');
      if (menu.current) menu.current.open = false;
      setBusy(false);
      setRetry(n => n + 1);
    }
  };
  const signOut = async () => {
    ssoChecked = true;
    const previous = currentUser.current;
    signingOut.current = true;
    setTokensFor(null);
    useCloudSync.getState().setAccount(null);
    requestEpoch.current += 1;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`${API}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error('Sign-out failed');
      invalidateProfile();
      currentUser.current = null;
      setUser(null);
      setMethods([]);
      setAuthResult('');
      window.dispatchEvent(new Event('webcad:account-changed'));
      setStatus('ready');
      if (menu.current) menu.current.open = false;
    } catch {
      setError('Could not sign out. Try again when online.');
      if (currentUser.current?.id === previous?.id) useCloudSync.getState().setAccount(previous?.id ?? null);
    } finally {
      signingOut.current = false;
      requestEpoch.current += 1;
      setBusy(false);
    }
  };
  const avatar =
    typeof user?.avatarUrl === 'string' && user.avatarUrl.startsWith('https://avatars.yandex.net/get-yapic/') ? user.avatarUrl : null;
  return (
    <div className="account-control">
      <CloudSyncIndicator />
      {user && tokensFor === user.id && accountId === user.id && <ApiTokensDialog key={user.id} userId={user.id} onClose={() => {
        setTokensFor(null);
        menu.current?.querySelector('summary')?.focus();
      }} />}
      {error && (
        <span className="account-error" role="status" title={t(error)}>
          {t(error)}
        </span>
      )}
      {user ? (
        <details className="account-menu" ref={menu}>
          <summary title={user.displayName} aria-label={user.displayName}>
            <span className="account-avatar account-initials" aria-hidden="true">
              {user.displayName.slice(0, 1).toUpperCase()}
              {avatar && (
                <img
                  src={avatar}
                  alt=""
                  className={loadedAvatar === avatar ? 'account-portrait loaded' : 'account-portrait'}
                  referrerPolicy="no-referrer"
                  onLoad={() => setLoadedAvatar(avatar)}
                  onError={() => setLoadedAvatar(null)}
                />
              )}
            </span>
          </summary>
          <div className="dropdown account-dropdown">
            <div className="account-name">{user.displayName}</div>
            {user.email && <div className="dropdown-label account-email">{user.email}</div>}
            <div className="dropdown-note">{t('Autosave on this device.')}</div>
            {pocketId && methods.length > 0 && (
              <>
                <div className="dropdown-sep" />
                <div className="dropdown-label">{t('Sign-in methods')}</div>
                {(['yandex', 'pocket-id'] as const).map(id => methods.includes(id) ? (
                  <div key={id} className="dropdown-note">✓ {id === 'yandex' ? t('Yandex ID') : 'id.ya-erm.ru'}</div>
                ) : (
                  <button key={id} className="dropdown-item" disabled={busy || status !== 'ready'} onClick={() => void signIn(id, 'link')}>
                    <Icon name="lock" size={14} />{t(id === 'yandex' ? 'Link Yandex ID' : 'Link id.ya-erm.ru')}
                  </button>
                ))}
                <div className="dropdown-sep" />
              </>
            )}
            {status === 'unavailable' && <div className="dropdown-note">{t('Account unavailable. You can keep working offline.')}</div>}
            <button className="dropdown-item" disabled={busy || accountId !== user.id} onClick={() => {
              if (menu.current) menu.current.open = false;
              setTokensFor(user.id);
            }}><Icon name="lock" size={14} />{t('API tokens…')}</button>
            <button className="dropdown-item" disabled={busy} onClick={() => void signOut()}>
              {t('Sign out')}
            </button>
          </div>
        </details>
      ) : status === 'loading' ? (
        <span className="account-placeholder" role="status" aria-label={t('Checking account…')}>
          <span className="account-avatar account-initials" aria-hidden="true">
            <Icon name="account" size={16} />
          </span>
        </span>
      ) : status === 'unavailable' ? (
        <button
          className="btn small"
          title={t('Account unavailable. You can keep working offline.')}
          onClick={() => setRetry((n) => n + 1)}
        >
          {t('Retry sign-in')}
        </button>
      ) : pocketId ? (
        <details className="account-menu" ref={menu}>
          <summary className="btn small"><Icon name="account" size={16} />{t('Sign in')}</summary>
          <div className="dropdown account-dropdown">
            {authResult === 'unlinked' && (
              <div className="dropdown-note" role="status">{t('id.ya-erm.ru is not linked. To keep your documents, sign in with Yandex and link id.ya-erm.ru in your profile.')}</div>
            )}
            <button className="dropdown-item" disabled={busy} onClick={() => void signIn('yandex')}>{t('Sign in with Yandex')}</button>
            {authResult === 'unlinked' ? (
              <button className="dropdown-item" disabled={busy} onClick={() => void signIn('pocket-id', 'create')}>{t('Create an account with id.ya-erm.ru')}</button>
            ) : (
              <button className="dropdown-item" disabled={busy} onClick={() => void signIn('pocket-id')}>{t('Sign in with id.ya-erm.ru')}</button>
            )}
          </div>
        </details>
      ) : (
        <button className="btn small" disabled={busy} onClick={() => void signIn('yandex')}>
          <Icon name="account" size={16} />
          {t('Sign in with Yandex')}
        </button>
      )}
    </div>
  );
}

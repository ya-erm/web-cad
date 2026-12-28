// Settings that are not a document's: how the view rotates and the interface language (both kept in this
// browser), installing the app. The editor's Settings menu shows them under the document's units; the documents page
// has them alone.

import { useEffect, useState } from 'react';
import { access } from '../assistant/client';
import { tr } from '../assistant/locale';
import { setRotationMode, setTouchNavigation, useEditor } from '../store/editorStore';
import { getLang, setLang, t } from '../i18n';
import { openHelp } from '../help/context';
import { installApp, useInstallState } from '../pwa';
import { Icon } from './icons';
import { isIPad } from './inputDevice';
import { useCloudSync } from '../cloud/syncState';

/** Rotation, Language and App items of a settings dropdown. */
export function AppSettingsItems({admin}: {admin:boolean}) {
  const rotationMode = useEditor((s) => s.rotationMode);
  const touchNavigation = useEditor((s) => s.touchNavigation);
  const install = useInstallState();
  const sync = useCloudSync();
  return (
    <>
      <div className="dropdown-label">{t('Rotation')}</div>
      {(
        [
          ['free', 'Free rotation'],
          ['turntable', 'Turntable (Z up)'],
        ] as const
      ).map(([mode, label]) => (
        <div key={mode} className="dropdown-item" onClick={() => setRotationMode(mode)}>
          <span className="menu-icon">{rotationMode === mode ? '✓' : ''}</span>
          {t(label)}
        </div>
      ))}
      <div className="dropdown-sep" />
      {isIPad() && (
        <>
          <div className="dropdown-label">{t('Touch and Apple Pencil')}</div>
          <button
            type="button"
            className="dropdown-item"
            role="menuitemcheckbox"
            aria-checked={touchNavigation}
            onClick={() => setTouchNavigation(!touchNavigation)}
          >
            <span className="menu-icon">{touchNavigation ? '✓' : ''}</span>
            {t('Navigate with fingers')}
          </button>
          <div className="dropdown-note">
            {t('One finger rotates; two pan and zoom. In sketches, one finger pans. Apple Pencil selects and draws.')}
          </div>
          <div className="dropdown-sep" />
        </>
      )}
      <div className="dropdown-label">{t('Cloud sync')}</div>
      <label className="dropdown-item cloud-sync-setting">
        <input type="checkbox" checked={sync.enabled} onChange={(event) => sync.setEnabled(event.target.checked)} />
        {t('Automatic cloud sync')}
      </label>
      <div className="dropdown-note">{t('Browser documents; computer folders stay separate.')}</div>
      {!sync.accountId && <div className="dropdown-note">{t('Sign in to sync documents.')}</div>}
      <div className="dropdown-sep" />
      <div className="dropdown-label">{t('Language')}</div>
      {(['ru', 'en'] as const).map((l) => (
        <div
          key={l}
          className="dropdown-item"
          onClick={() => {
            setLang(l);
            location.reload();
          }}
        >
          <span className="menu-icon">{getLang() === l ? '✓' : ''}</span>
          {l === 'ru' ? 'Русский' : 'English'}
        </div>
      ))}
      <div className="dropdown-sep" />
      <div className="dropdown-label">{t('App')}</div>
      {admin && <a className="dropdown-item" href="#/assistant-admin" target="_blank" rel="noopener">
        <span className="menu-icon"><Icon name="openInNewTab" size={14}/></span>
        {tr('Управление ИИ-Ассистентом','Manage AI Assistant')}
      </a>}
      {install === 'installed' ? (
        <div className="dropdown-item disabled">
          <span className="menu-icon">✓</span>
          {t('Installed as an app')}
        </div>
      ) : install === 'available' ? (
        <div className="dropdown-item" title={t('Opens in its own window and works offline')} onClick={() => void installApp()}>
          <span className="menu-icon">
            <Icon name="download" size={14} />
          </span>
          {t('Install app…')}
        </div>
      ) : (
        <div className="dropdown-item" onClick={() => openHelp('offline#install')}>
          <span className="menu-icon">?</span>
          {t('How to install the app')}
        </div>
      )}
    </>
  );
}

/** RU | EN in a header (as in the help); the choice is kept and the page reloads in it. */
export function LangSwitch() {
  const cur = getLang();
  return (
    <div className="help-langs" role="group" aria-label={t('Language')} title={t('Language')}>
      {(['ru', 'en'] as const).map((l) => (
        <button
          key={l}
          className={l === cur ? 'on' : ''}
          lang={l}
          title={l === 'ru' ? 'Русский' : 'English'}
          onClick={() => {
            if (l === cur) return;
            setLang(l);
            location.reload();
          }}
        >
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

/** The Settings button of the documents page. */
export function AppSettingsButton() {
  const [open, setOpen] = useState(false);
  const user = useCloudSync(s=>s.accountId);
  const [admin, setAdmin] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !user) return;
    const controller = new AbortController();
    access(user,controller.signal).then(result=>{
      if (!controller.signal.aborted) setAdmin(result.admin ? user : null);
    }).catch(()=>{ if (!controller.signal.aborted) setAdmin(null); });
    return ()=>controller.abort();
  },[user,open]);
  return (
    <div className="menu-wrap">
      <button className={'btn small' + (open ? ' active' : '')} onClick={() => setOpen(!open)}>
        <Icon name="gear" size={14} /> {t('Settings')}
      </button>
      {open && (
        <div className="dropdown app-settings" onMouseLeave={() => setOpen(false)}>
          <AppSettingsItems admin={!!user && admin===user} />
        </div>
      )}
    </div>
  );
}

import { useEffect } from 'react';
import { t } from '../i18n';
import { useEditor } from '../store/editorStore';
import { useDoc } from '../store/docStore';
import { Icon } from '../ui/icons';
import { activeContext, finishContext, useContextEdit } from './context';

export function ContextTools() {
  const doc = useDoc((s) => s.doc);
  const session = activeContext(doc, useContextEdit((s) => s.session));
  const build = useEditor((s) => s.build);
  const busy = useEditor((s) => s.building);
  const editing = useEditor((s) => !!s.editing);
  useEffect(() => {
    if (!session?.pendingSketch || !build || busy || editing) return;
    useContextEdit.setState({ session: { ...session, pendingSketch: false } });
    useEditor.getState().startSketch({ kind: 'std', name: 'top' });
  }, [session, build, busy, editing]);
  if (!session) return null;
  const solid = build?.parts.some((p) => !p.surface && (!p.composite || p.composite.closed));
  return (
    <div className="context-tools">
      <Icon name="assembly" size={16} />
      <span>{t('In context')} · {doc?.tabs.find((tab) => tab.id === session.assemblyId)?.name}</span>
      <button className={'icon-btn' + (session.visible ? ' active' : '')} title={t('Show surrounding parts')}
        aria-pressed={session.visible} onClick={() => useContextEdit.setState({ session: { ...session, visible: !session.visible } })}>
        <Icon name={session.visible ? 'eye' : 'eyeOff'} size={16} />
      </button>
      {!editing && <>
        {session.create && <button className="btn small primary" disabled={busy || !solid}
          title={!solid ? t('Create a solid first') : undefined} onClick={() => finishContext(true)}>{t('Insert and return')}</button>}
        <button className="btn small" onClick={() => finishContext(false)}>{t('Back to assembly')}</button>
      </>}
    </div>
  );
}

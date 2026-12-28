import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CadDocument } from '../core/types';
import { activeTab, useDoc } from '../store/docStore';
import { useEditor, refKey } from '../store/editorStore';
import { t, tName } from '../i18n';
import { useRefLabel } from '../ui/FeatureDialog';
import { ComposerMenus } from './ComposerMenus';
import { useHistory } from './history';
import { Icon } from '../ui/icons';
import { dragPanelWidth } from '../ui/panelDrag';
import { clampChatWidth, DEFAULT_CHAT_WIDTH, loadChatWidth, saveChatWidth } from '../ui/panelSize';
import { getEngine } from '../viewport/engineRef';
import { Admin } from './Admin';
import { access, chat, type Access } from './client';
import { contextOf, currentFocus, type Focus } from './context';
import { useFocus } from './focus';
import { downsample } from './image';
import { failure, tr } from './locale';
import { prepare, type Proposal } from './proposal';
import { inspect } from './api';
import { PreviewCard } from './PreviewCard';
import { statusText, type SavedPreview } from './changes';
import { activityOf, keep, session, updateSession, type Session } from './sessions';
import './assistant.css';

type Props = { user: string; doc: CadDocument; access: Access };
type PanelProps = Props & {
  open: boolean;
  close(): void;
  onActivity(state: ReturnType<typeof activityOf>): void;
};

export default function Assistant({ user, doc, access: rights, open, close, onActivity }: PanelProps) {
  const [screen, page] = useState<'chat' | 'admin' | 'history'>('chat');
  const [width, resize] = useState(loadChatWidth);
  // Keep drafts, proposals and active requests mounted when switching chats.
  // The first session is the foreground chat. Inactive, idle chats reload from history.
  const [sessions, setSessions] = useState(() => [session()]);
  const announce = useCallback((state: Session, visible: boolean) => {
    setSessions(all => updateSession(all,state,visible));
  }, []);
  const { working, unread, retain } = activityOf(sessions);
  useLayoutEffect(() => onActivity({ working,unread,retain }), [onActivity,working,unread,retain]);
  useLayoutEffect(() => () => onActivity({ working:false,unread:0,retain:false }), [onActivity]);
  function switchTo(id?: string) {
    const target = (id && sessions.find(s => s.thread === id)) || session(id ?? crypto.randomUUID());
    setSessions(all => [target, ...all.filter(s => s.key !== target.key && keep(s))]);
    page('chat');
  }
  function removed(id: string) {
    setSessions(all => {
      const next = all.filter(s => s.thread !== id);
      return next.length ? next : [session()];
    });
  }
  return <aside className="ai" hidden={!open} style={{ width }} aria-label={t('AI Assistant')} onKeyDown={e => e.stopPropagation()}>
    <div className="panel-resizer" role="separator" aria-orientation="vertical" aria-label={tr('Ширина панели ассистента', 'Assistant panel width')}
      onPointerDown={e => dragPanelWidth(e, 'right', clampChatWidth, resize, saveChatWidth)}
      onDoubleClick={() => { resize(DEFAULT_CHAT_WIDTH); saveChatWidth(null); }} />
    <header>
      <strong>{t('AI Assistant')}</strong>
      {screen === 'chat' && <>
        <button className="icon-btn" title={tr('Новый диалог','New chat')} onClick={() => switchTo()}><Icon name="plus" size={16}/></button>
        <button className="icon-btn ai-chats" title={tr('Диалоги', 'Chats')} onClick={() => page('history')}>
          <Icon name="history" size={17}/>
          {unread > 0 && <b className="ai-unread">{unread}</b>}
        </button>
        {rights.admin && <button className="icon-btn" title={tr('Управление доступом','Manage access')} onClick={() => page('admin')}><Icon name="gear" size={17}/></button>}
      </>}
      <button className="icon-btn" title={screen === 'chat' ? tr('Закрыть ассистента','Close assistant') : tr('Вернуться в чат','Back to chat')}
        onClick={() => screen === 'chat' ? close() : page('chat')}><Icon name="close" size={17}/></button>
    </header>
    {open && screen === 'admin' && rights.admin && <Admin user={user}/>}
    {open && screen === 'history' && <Dialogs user={user} doc={doc} sessions={sessions} select={switchTo} removed={removed}/>}
    {sessions.map((s,i) => <Chat key={s.key} sessionKey={s.key} initial={s.initial} visible={open && screen === 'chat' && !i}
      user={user} doc={doc} access={rights} announce={announce}/>)}
  </aside>;
}

type Owner = Pick<Props,'user'|'doc'>;
function Dialogs({ user,doc,sessions,select,removed }: Owner & {
  sessions: Session[]; select(id?: string):void; removed(id:string):void;
}) {
  const history = useHistory(user,doc.id,doc.workspace?.id,true,undefined,true);
  const dialogs = [...history.dialogs];
  for (const s of sessions) {
    if (s.thread && (s.title || s.draft) && !dialogs.some(d => d.id === s.thread))
      dialogs.unshift({ id:s.thread, title:s.title || tr('Черновик','Draft') });
  }
  return <section className="ai-history">
    <h3>{tr('Диалоги документа','Document chats')}</h3>
    {history.loading ? '…' : !dialogs.length && tr('Пока нет диалогов', 'No chats yet')}
    {history.warning && <div role="alert">{history.warning}</div>}
    {dialogs.map(d => {
      const session = sessions.find(s => s.thread === d.id);
      const state = session?.status || [session?.unread && tr('Новый ответ','New reply'),
        session?.pending ? tr('Ждёт решения','Awaiting review') : session?.draft && tr('Черновик','Draft')].filter(Boolean).join(' · ');
      return <div key={d.id}>
        <button onClick={() => select(d.id)}>{d.title}{state && <small>{state}</small>}</button>
        <button disabled={history.loading || !!session?.status} className="icon-btn danger" title={tr('Удалить диалог','Delete chat')} onClick={async () => {
          if (!confirm(tr('Удалить диалог на всех устройствах?', 'Delete this chat on all devices?'))) return;
          if (await history.remove(d.id)) removed(d.id);
        }}><Icon name="trash" size={18}/></button>
      </div>;
    })}
  </section>;
}

function Chat({user,doc,access: rights,sessionKey,initial,visible,announce}: Props & {
  sessionKey: string; initial?: string; visible: boolean; announce(state:Session, visible:boolean):void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('edit');
  const [image, attach] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [proposal, propose] = useState<(Proposal & { ops: unknown[] }) | null>(null);
  const [pinned, pin] = useState<{ doc: CadDocument; draft?: string; focus: Focus } | null>(null);
  const [manual, setManual] = useState('');
  const current = useRef<AbortController | null>(null);
  const navigating = useRef(false);
  const file = useRef<HTMLInputElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const tab = activeTab(doc)!;
  const editing = useEditor(s => s.editing);
  const building = useEditor(s => s.building);
  const refs = useEditor(s => s.selection);
  const sketch = useEditor(s => s.sketch?.selection);
  const { features, drawing } = useFocus();
  const readOnly = useDoc(s => s.readOnly);
  const canEdit = rights.role === 'edit' && !readOnly && (!editing || editing.draft.type === 'sketch');
  const activeMode = canEdit ? mode : 'ask';
  const locked = canEdit ? '' : readOnly ? tr('Открыта версия только для просмотра.', 'Viewing a read-only version.')
    : rights.role !== 'edit' ? tr('Для этого аккаунта разрешены только ответы.', 'This account can only ask questions.')
    : tr('Для правок завершите текущую операцию.', 'Finish the current feature to edit.');
  const history = useHistory(user, doc.id, doc.workspace?.id, !visible || !!status || !!proposal,initial);
  const { messages, add, thread } = history;
  const title = messages[0]?.text.slice(0,100);
  const draft = !!text || !!image;
  const pending = !!proposal;
  // Read visibility at delivery, not from the closure that started the request.
  const [replies, setReplies] = useState(0);
  useLayoutEffect(() => {
    announce({ key:sessionKey,thread,title,status,draft,pending,replies },visible);
  },[announce,sessionKey,thread,title,status,draft,pending,replies,visible]);
  const refLabel = useRefLabel();
  const busy = !!status;
  const count = refs.length + (sketch?.length ?? 0) + features.length + Number(!!drawing);
  const context = pinned?.doc === doc && pinned.draft === editing?.featureId ? pinned.focus : null;
  const picked = tab.type === 'partStudio' && tab.features.find(f => f.id === manual);
  const focus = (): Focus => {
    const base = currentFocus(useEditor.getState());
    const prev = context ?? { ...base, refs: [], features: [], sketch: [] };
    return {
      features: [...new Set([...base.features, ...prev.features, ...(picked ? [picked.id] : [])])],
      refs: [...new Map([...prev.refs, ...base.refs].map(ref => [refKey(ref), ref])).values()],
      sketch: [...new Set([...base.sketch, ...prev.sketch])], drawing: base.drawing ?? prev.drawing,
    };
  };
  const selected = focus();
  const labels = [...new Set([
    tab.name, editing?.draft.name,
    ...(tab.type === 'partStudio' ? tab.features.filter(f => selected.features.includes(f.id)).map(f => tName(f.name)) : []),
    ...selected.refs.slice(0, 3).map(r => refLabel(r) + ('index' in r ? ' · ' + (r.index + 1) : '')),
    selected.refs.length > 3 && '+' + (selected.refs.length - 3),
    selected.sketch.length > 0 && tr('Эскиз × ', 'Sketch × ') + selected.sketch.length,
    selected.drawing?.kind,
  ].filter(Boolean))].join(' · ');

  useEffect(() => () => {
    // Opening a document remounts this panel in the middle of an approved plan.
    if (!navigating.current) current.current?.abort();
  }, []);
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight - (anchor.current ?? 0);
    anchor.current = null;
  }, [messages, proposal, status, error, visible]);
  function archive(candidate: Proposal, status: SavedPreview['status'], caption?: string) {
    const card = { ...candidate.preview, status, caption };
    const description = [...card.operations,...card.parts].map(e => [e.name,e.value].filter(Boolean).join(' · '));
    const summary = [statusText(status),caption, ...description].filter(Boolean).join('\n').slice(0,6000);
    propose(null);
    return history.note(summary,card);
  }
  async function apply(candidate: Proposal) {
    const controller = current.current = new AbortController();
    setStatus(tr('Проверяю доступ…','Checking access…'));
    try {
      if ((await access(user, controller.signal)).role !== 'edit') throw Error('403');
      controller.signal.throwIfAborted();
      setStatus(tr('Применяю…','Applying…'));
      navigating.current = !!candidate.navigates;
      const output = await candidate.apply(controller.signal);
      await archive(candidate,'applied',output || (candidate.review ? undefined : tr('Ctrl+Z для отмены','Ctrl+Z to undo')));
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(failure(e));
        await archive(candidate,'failed');
      }
    }
    finally { navigating.current = false; propose(null); setStatus(''); current.current = null; }
  }
  async function send() {
    const message = text.trim();
    if (!message || busy || current.current || building || history.loading || !history.conversation) return;
    const controller = current.current = new AbortController();
    const signal = controller.signal;
    setError('');
    setStatus(tr('Собираю контекст…','Reading context…'));
    const label = (labels + (image ? tr(' · снимок', ' · image') : '')).slice(0, 4096);
    setText(''); attach('');
    try {
      if (proposal) await archive(proposal,'revised');
      signal.throwIfAborted();
      add({ who: 'user', text: message, label });
      const context = await contextOf(doc, useEditor.getState(), selected);
      signal.throwIfAborted();
      const messageId = crypto.randomUUID();
      const feedback = proposal ? [JSON.stringify({ uncommittedProposal:proposal.ops }).slice(0,24000)] : [];
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        if (useDoc.getState().doc !== doc || useEditor.getState().editing !== editing) throw Error('stale');
        setStatus(attempt ? tr('Уточняю построение…', 'Refining the plan…') : tr('Подключаюсь…', 'Connecting…'));
        const result = await chat(user, { context, mode: activeMode === 'ask' ? 'ask' : 'edit', message, messageId,
          conversation: history.conversation, label, image, feedback, finalAttempt: attempt === 3 },
          signal, phase => setStatus(phase === 'queued' ? tr('Ожидаю завершения другого запроса…','Waiting for another request…')
            : tr('Ассистент работает…','Assistant is working…')));
        signal.throwIfAborted();
        const query = (result.ops[0] as {op?: string} | undefined)?.op === 'inspect';
        if (!query) add({ who: 'assistant', text: result.answer });
        if (!result.ops.length || (!query && activeMode === 'ask')) break;
        try {
          if (query) {
            if (attempt === 3) throw Error(tr('Уточните выбор объектов.', 'Please refine your selection.'));
            if (useDoc.getState().doc !== doc || useEditor.getState().editing !== editing) throw Error('stale');
            setStatus(tr('Запрашиваю данные модели…', 'Inspecting the model…'));
            const data = await inspect(result.ops, signal);
            feedback.push(JSON.stringify(data).slice(0, 24000));
            continue;
          }
          setStatus(tr('Проверяю построение…', 'Checking geometry…'));
          const candidate = await prepare(doc, editing, result.ops, selected.refs);
          signal.throwIfAborted();
          if (activeMode === 'auto' && !candidate.review && !proposal) await apply(candidate);
          else propose({ ...candidate, ops:result.ops });
          break;
        } catch (err) {
          signal.throwIfAborted();
          if (err instanceof Error && ['stale','draft'].includes(err.message)) throw err;
          if (!query) await history.note(tr('Не применено · ', 'Not applied · ') + failure(err));
          if (attempt === 3) throw err;
          feedback.push(JSON.stringify({ failed: result.ops, error: String(err).slice(0, 600) }).slice(0, 16000));
        }
      }
      setReplies(n => n + 1);
    } catch (err) {
      const reason = signal.aborted ? tr('Остановлено', 'Stopped') : failure(err);
      add({ who: 'system', text: reason });
      setText(draft => draft || message); attach(draft => draft || image);
    } finally { setStatus(''); current.current = null; }
  }
  async function picture(url: string) {
    try { attach(await downsample(url)); setError(''); }
    catch (e) { setError(failure(e)); }
    finally { if (url.startsWith('blob:')) URL.revokeObjectURL(url); }
  }

  if (!visible) return null;
  return <>
      <div className="ai-log" ref={log} role="log">
        {history.loading && <div role="status">{tr('Загружаю историю…', 'Loading history…')}</div>}
        {history.more && <button className="btn small" disabled={busy || history.loading} onClick={() => {
          if (log.current) anchor.current = log.current.scrollHeight - log.current.scrollTop;
          void history.older();
        }}>{tr('Более ранние сообщения', 'Earlier messages')}</button>}
        {!history.loading && !messages.length && <div className="ai-welcome">
          <h3>{tr('Что сделать в модели?', 'What would you like to do?')}</h3>
          <p>{tab.type === 'partStudio' && tab.features.length ? tr('Выделите объект в редакторе или нажмите @, чтобы найти операцию.', 'Select geometry in the editor or use @ to find a feature.')
            : tr('Опишите задачу или выделите объект в редакторе.', 'Describe a task or select an object in the editor.')}</p>
          {[tr('Объясни, что сейчас выделено', 'Explain the current selection'),
            tab.type === 'partStudio' ? tr('Создай пластину 60 × 40 × 3 мм', 'Create a 60 × 40 × 3 mm plate')
              : tr('Проверь текущую вкладку', 'Review this tab')].map(s =>
            <button key={s} onClick={() => { setText(s); input.current?.focus(); }}>{s}</button>)}
        </div>}
        {messages.map((m,i) => <article key={i} className={'ai-' + m.who}>
          {m.label && <small>{m.label}</small>}
          {m.preview ? <PreviewCard preview={m.preview} caption={m.preview.caption}/> : m.text}
        </article>)}
        {proposal && <PreviewCard preview={proposal.preview} highlight={proposal.highlight}>
          <button className="btn primary" disabled={busy} onClick={() => void apply(proposal)}>{tr('Применить','Apply')}</button>
          <button className="btn" disabled={busy} onClick={async () => {
            setStatus(tr('Сохраняю…','Saving…'));
            await archive(proposal,'discarded');
            setStatus('');
          }}>{tr('Отклонить','Discard')}</button>
        </PreviewCard>}
        {busy && <div role="status">{status}</div>}
        {error && <div role="alert">{error}</div>}
      </div>
      <footer>
        <div className="ai-context"><span title={labels}>{labels}</span>
          {(count > 0 || context) && <button disabled={busy} onClick={() => pin(context ? null : { doc, draft: editing?.featureId, focus: selected })}>
            {context ? tr('Открепить','Unpin') : tr('Закрепить','Pin')}</button>}
        </div>
        {image && <button className="ai-image" onClick={() => attach('')}><img src={image} alt=""/> ×</button>}
        <textarea ref={input} value={text} maxLength={6000} rows={3}
          onChange={e => setText(e.target.value)} placeholder={proposal
            ? tr('Что изменить в этом варианте?', 'What should change in this proposal?') : tr('Напишите сообщение…','Write a message…')}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}/>
        <div className="ai-tools">
          <input type="file" ref={file} hidden accept="image/jpeg,image/png,image/webp" onChange={e => {
            const f = e.target.files?.[0];
            if (f && /^image\/(jpeg|png|webp)$/.test(f.type)) void picture(URL.createObjectURL(f));
            e.target.value = '';
          }}/>
          <button className="icon-btn" disabled={busy} title={tr('Прикрепить изображение','Attach image')} onClick={() => file.current?.click()}><Icon name="plus" size={16}/></button>
          {tab.type !== 'drawing' && <button className="icon-btn" disabled={busy || building} title={tr('Снимок текущего вида','Capture viewport')}
            onClick={() => void picture(getEngine()?.snapshot() ?? '')}><Icon name="isoView" size={17}/></button>}
          <ComposerMenus features={tab.type === 'partStudio' ? tab.features : []} manual={picked ? manual : ''} choose={setManual}
            mode={activeMode} setMode={setMode} locked={locked} disabled={busy || !!proposal} focusInput={() => input.current?.focus()} />
          {busy ? <button className="btn" onClick={() => current.current?.abort()}>{tr('Стоп','Stop')}</button> :
            proposal ? <button className="btn primary ai-revise" disabled={!text.trim() || building || history.loading || !history.conversation}
              data-tip={tr('Отправить уточнение без применения этого варианта','Request a revision without applying this proposal')}
              onClick={() => void send()}>{tr('Уточнить','Revise')}</button> :
            <button className="btn primary ai-send" title={tr('Отправить','Send')} aria-label={tr('Отправить','Send')}
              disabled={!text.trim() || building || history.loading || !history.conversation} onClick={() => void send()}>
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10 17V3M4 9l6-6 6 6"/>
              </svg>
            </button>}
        </div>
      </footer>
    {history.warning && <div className="ai-warning" role="alert">{history.warning}
      <button className="btn small" disabled={busy || history.loading} onClick={() => void history.refresh(history.conversation?.thread)}>{tr('Повторить','Retry')}</button>
    </div>}
  </>;
}

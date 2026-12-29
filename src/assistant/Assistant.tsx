import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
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
import { jobRequest, type Job, type Access } from './client';
import { awaitResult, inProgress, jobLabel, modelDigest, receipt, type Conversation } from './tasks';
import { contextOf, currentFocus, type Focus } from './context';
import { useFocus } from './focus';
import { downsample } from './image';
import { failure, tr } from './locale';
import { prepare, type Proposal } from './proposal';
import { PreviewCard } from './PreviewCard';
import { Answer } from './Answer';
import { statusText, type SavedPreview } from './changes';
import { activityOf, openSession, sameSession, updateSession, type Session } from './sessions';
import { groupDialogs, sameScope, type Scope } from './chatScope';
import { MAIN_WORKSPACE } from '../core/versions';
import './assistant.css';

type Props = { user: string; doc: CadDocument; access: Access };
type Pending = {job: Job; conversation: Conversation; preview: Proposal['preview']; highlight?: Proposal['highlight']};
type PanelProps = Props & {
  open: boolean;
  selected?: string;
  navigate(key?: string): void;
  close(): void;
  onActivity(state: ReturnType<typeof activityOf>): void;
};

export default function Assistant({ user, doc, access: rights, open, selected, navigate, close, onActivity }: PanelProps) {
  const [width, resize] = useState(loadChatWidth);
  // Keep drafts, proposals and active requests mounted when switching chats.
  // The document list never implicitly opens (or acknowledges) a thread.
  const [sessions, setSessions] = useState<Session[]>([]);
  const active = sessions.find(s => s.key === selected);
  const heading = active ? active.title || tr('Новый чат','New chat') : t('AI Assistant');
  const announce = useCallback((state: Session, visible: boolean) => {
    setSessions(all => updateSession(all,state,visible));
  }, []);
  const { working, unread, retain } = activityOf(sessions);
  useLayoutEffect(() => onActivity({ working,unread,retain }), [onActivity,working,unread,retain]);
  useLayoutEffect(() => () => onActivity({ working:false,unread:0,retain:false }), [onActivity]);
  function switchTo(id?: string, title?: string, origin?: Scope) {
    const next = openSession(sessions,id,origin);
    if (title) next[0] = {...next[0], title};
    setSessions(next);
    navigate(next[0].key);
  }
  function removed(id: string, origin?:Scope) {
    setSessions(all => all.filter(s => !sameSession(s,id,origin)));
  }
  return <aside className="ai" hidden={!open} style={{ width }} aria-label={t('AI Assistant')} onKeyDown={e => e.stopPropagation()}>
    <div className="panel-resizer" role="separator" aria-orientation="vertical" aria-label={tr('Ширина панели ассистента', 'Assistant panel width')}
      onPointerDown={e => dragPanelWidth(e, 'right', clampChatWidth, resize, saveChatWidth)}
      onDoubleClick={() => { resize(DEFAULT_CHAT_WIDTH); saveChatWidth(null); }} />
    <header>
      {active && <button className="ai-back" onClick={() => navigate()}>
        <Icon name="chevronLeft" size={14}/>{tr('Чаты','Chats')}
        {unread > 0 && <b className="ai-unread">{unread}</b>}
      </button>}
      <strong data-tip={active?.title}>{heading}</strong>
      <button className="icon-btn" title={tr('Закрыть ассистента','Close assistant')} onClick={close}><Icon name="close" size={17}/></button>
    </header>
    {open && !active && <Dialogs user={user} doc={doc} sessions={sessions} select={switchTo} removed={removed}/>}
    {sessions.map(s => <Chat key={s.key} sessionKey={s.key} initial={s.thread} initialTitle={s.title} visible={open && s===active}
      user={user} doc={doc} access={rights} announce={announce} origin={s.origin}/>)}
  </aside>;
}

type Owner = Pick<Props,'user'|'doc'>;
function Status({text}:{text:string}) {
  return <div className="ai-status" role="status">
    {text.replace(/…$/, '')}
    <span aria-hidden="true"><i/><i/><i/></span>
  </div>;
}

function Dialogs({ user,doc,sessions,select,removed }: Owner & {
  sessions: Session[]; select(id?: string, title?: string, origin?:Scope):void; removed(id:string, origin?:Scope):void;
}) {
  const history = useHistory(user,doc.id,doc.workspace?.id,false,undefined);
  const dateFormat = new Intl.DateTimeFormat(tr('ru-RU','en-US'), {dateStyle:'short', timeStyle:'short'});
  const dialogs = [...history.dialogs];
  const current = history.scope ?? {document:doc.id,workspace:doc.workspace?.id ?? MAIN_WORKSPACE.id};
  for (const s of sessions) {
    if (!s.thread || (!s.title && !s.draft)) continue;
    const address = s.origin ?? current;
    const i = dialogs.findIndex(d => d.id===s.thread && sameScope(d,address));
    // A background reply can arrive while this list is already open.
    if (i>=0 && (!s.lastMessageAt || s.lastMessageAt <= (dialogs[i].lastMessageAt ?? 0))) continue;
    if (i>=0) dialogs.splice(i,1);
    dialogs.unshift({ ...address, id:s.thread, title:s.title || tr('Черновик','Draft'),
      target:s.target, documentName:s.documentName, lastMessageAt:s.lastMessageAt });
  }
  const {here,branches,others} = groupDialogs(dialogs,current);
  return <section className="ai-history">
    <h3>{tr('Чаты','Chats')}</h3>
    <button className="btn primary ai-new" onClick={() => select()}>
      <Icon name="plus" size={16}/>{tr('Новый чат','New chat')}
    </button>
    {history.loading && !dialogs.length ? <Status text={tr('Загружаю чаты','Loading chats')}/> :
      !dialogs.length && !history.warning && <p>{tr('Пока нет чатов', 'No chats yet')}</p>}
    {history.warning && <div role="alert">{history.warning} <button className="btn small" onClick={()=>void history.refresh()}>{tr('Повторить','Retry')}</button></div>}
    {[...here,...branches,...others].map(d => {
      const origin = sameScope(d,current) ? undefined : {document:d.document,workspace:d.workspace};
      const session = sessions.find(s => sameSession(s,d.id,origin));
      const name = (d.target ?? d).document===current.document ? doc.name :
        d.documentName || tr('Название неизвестно','Unknown document');
      const time = d.lastMessageAt;
      const remote = session?.unread ? undefined : d.status;
      const state = session?.status || [session?.unread && tr('Новый ответ','New reply'),
        jobLabel(session?.pending?'pending':remote),session?.draft && session.title && tr('Черновик','Draft')].filter(Boolean).join(' · ');
      return <Fragment key={JSON.stringify([d.document,d.workspace,d.id])}>
        {d===others[0] && <h4>{tr('Другие документы','Other documents')}</h4>}
        <div className="ai-dialog">
          <button onClick={() => select(d.id,d.title,origin)}>
            <small className="ai-dialog-meta">
              <span data-tip={name}>{name}</span>
              {time != null && <time dateTime={new Date(time).toISOString()}>{dateFormat.format(time)}</time>}
            </small>
            <span className="ai-dialog-title">{d.title}</span>
            {state && <small>{state}</small>}
          </button>
          <button disabled={history.loading || !!session?.status || inProgress(remote) || remote==='applying'} className="icon-btn danger"
            aria-label={tr('Удалить чат','Delete chat')} data-tip={tr('Удалить чат','Delete chat')} onClick={async () => {
            if (!confirm(tr('Удалить чат на всех устройствах?', 'Delete this chat on all devices?'))) return;
            if (await history.remove(d)) removed(d.id,origin);
          }}><Icon name="trash" size={18}/></button>
        </div>
      </Fragment>;
    })}
  </section>;
}

function Chat({user,doc,access: rights,sessionKey,initial,initialTitle,visible,announce,origin}: Props & {
  origin?: Scope;
  sessionKey: string; initial: string; initialTitle?: string; visible: boolean; announce(state:Session, visible:boolean):void;
}) {
  const [text, setText] = useState('');
  const [mode, setMode] = useState('edit');
  const [image, attach] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [proposal, propose] = useState<Pending | null>(null);
  const seen = useRef('');
  const [retry, setRetry] = useState<(() => void) | null>(null);
  const [stoppable, setStoppable] = useState<{id:string; conversation:Conversation} | null>(null);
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
  const history = useHistory(user, doc.id, doc.workspace?.id, !visible || !!status || !!proposal,initial,origin);
  const { messages, add, thread } = history;
  const dialog = history.dialogs.find(d => d.id === thread);
  const {lastMessageAt, documentName, target} = dialog ?? {};
  const wrongTarget = !!proposal && (!history.scope || !sameScope(proposal.job.target ?? proposal.conversation,history.scope));
  const title = dialog?.title || (history.loading || history.warning ? initialTitle : (messages[0]?.text || text.trim()).slice(0,100));
  const draft = !!text || !!image || !!retry;
  const pending = !!proposal;
  // Read visibility at delivery, not from the closure that started the request.
  const [replies, setReplies] = useState(0);
  useLayoutEffect(() => {
    announce({ key:sessionKey,thread,title,lastMessageAt,documentName,target,status,draft,pending,replies },visible);
  },[announce,sessionKey,thread,title,lastMessageAt,documentName,target,status,draft,pending,replies,visible]);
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
    doc.name, doc.workspace?.name, tab.name, editing?.draft.name,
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
  async function run(task:(signal:AbortSignal)=>Promise<void>) {
    if (current.current) return;
    const controller = current.current = new AbortController();
    setError('');
    setRetry(null);
    setStatus(tr('Подключаюсь…','Connecting…'));
    try { await task(controller.signal); }
    catch (e) {
      if (!controller.signal.aborted) {
        setError(failure(e));
        if (e instanceof Error && e.message==='409') {
          seen.current='';
          propose(null);
          await history.refresh(thread);
        }
        if (e instanceof TypeError || e instanceof DOMException || e instanceof SyntaxError ||
            (e instanceof Error && /^(408|5\d\d)$/.test(e.message))) setRetry(() => () => void run(task));
      }
    } finally {
      navigating.current = false;
      current.current = null;
      setStoppable(null);
      setStatus('');
    }
  }

  async function archive(candidate: Pending, status: SavedPreview['status'], caption?: string) {
    const {job,conversation} = candidate;
    const saved = receipt(user,job.id);
    const card = { ...candidate.preview, status, caption };
    const description = [...card.operations,...card.parts].map(e => [e.name,e.value].filter(Boolean).join(' · '));
    const summary = [statusText(status),caption, ...description].filter(Boolean).join('\n').slice(0,6000);
    setStatus(tr('Сохраняю…','Saving…'));
    // Older pending drawing jobs have no server thumbnail. Keep the sheet just rebuilt in the editor.
    const sheet = card.drawing && !job.preview?.image ? {image:card.image,drawing:true} : {};
    await jobRequest(user,{action:'resolve',id:job.id,conversation,claim:saved.claim,decision:status,text:summary,preview:{status,caption,...sheet}});
    saved.clear();
    history.clearJob();
    propose(null);
    add({who:'system',text:summary,preview:card});
  }

  async function rebuild(job:Job) {
    const model = useDoc.getState().doc;
    const edit = useEditor.getState().editing;
    if (!model || model.id!==doc.id || model.workspace?.id!==doc.workspace?.id || !job.ops ||
        !history.scope || !history.conversation || !sameScope(job.target ?? history.conversation,history.scope) ||
        await modelDigest(model,edit)!==job.digest) throw Error('stale');
    if (model.activeTab!==job.tab) throw Error('tab');
    return prepare(model,edit,job.ops,job.refs ?? []);
  }

  async function apply(candidate:Pending,signal:AbortSignal,auto=false) {
    // Two tabs of the same browser can see the same local receipt. Serialize
    // them as well as taking the server claim shared across devices.
    if (navigator.locks) return navigator.locks.request('webcad.apply.'+candidate.job.id,{signal},
      ()=>applyOnce(candidate,signal,auto));
    return applyOnce(candidate,signal,auto);
  }

  async function applyOnce(candidate:Pending,signal:AbortSignal,auto:boolean) {
    const {id,digest} = candidate.job;
    const conversation = candidate.conversation;
    const saved = receipt(user,id);
    if (saved.applied) return archive(candidate,'applied');
    setStatus(tr('Проверяю построение…','Checking geometry…'));
    const plan = await rebuild(candidate.job);
    signal.throwIfAborted();
    if (auto && plan.review) return;
    const claim = saved.claim ?? crypto.randomUUID();
    saved.save(claim);
    setStatus(jobLabel('applying'));
    await jobRequest(user,{action:'claim',conversation,target:history.scope,id,digest,claim},signal);
    signal.throwIfAborted();
    navigating.current = !!plan.navigates;
    let output;
    try {
      output = await plan.apply(signal);
    } catch (e) {
      await jobRequest(user,{action:'release',conversation,id,claim});
      saved.clear();
      throw e;
    }
    saved.save(claim,true);
    await useDoc.getState().flushSave();
    await archive(candidate,'applied',output || (plan.review ? undefined : tr('Ctrl+Z для отмены','Ctrl+Z to undo')));
  }

  async function receive(first:Job,conversation:Conversation,signal:AbortSignal,auto=false,restoring=false) {
    seen.current = first.id;
    if (inProgress(first.status)) setStoppable({id:first.id,conversation});
    const job = await awaitResult(user,conversation,first,signal,setStatus);
    setStoppable(null);
    signal.throwIfAborted();
    if (!restoring || inProgress(first.status)) {
      await history.refresh(conversation.thread);
      setReplies(n=>n+1);
    }
    if (!job.preview || !['pending','applying'].includes(job.status)) return;
    const candidate = {job,conversation,preview:job.preview};
    propose(candidate);
    const saved = receipt(user,job.id);
    if (saved.applied) return archive(candidate,'applied');
    if (!history.scope || !sameScope(job.target ?? conversation,history.scope)) return;
    if (job.status==='applying' && !saved.claim) throw Error('claimed');
    if (auto) return apply(candidate,signal,true);
    setStatus(tr('Проверяю построение…','Checking geometry…'));
    const plan = await rebuild(job);
    signal.throwIfAborted();
    propose({...candidate,preview:{...plan.preview,image:plan.preview.image ?? job.preview.image},highlight:plan.highlight});
  }

  useEffect(() => {
    const {job,conversation} = history;
    if (!job || !conversation || current.current || seen.current===job.id || history.loading) return;
    const timer = setTimeout(()=>void run(signal=>receive(job,conversation,signal,false,true)),0);
    return () => clearTimeout(timer);
  });

  function send() {
    const message = text.trim();
    const {conversation} = history;
    if (!message || retry || busy || current.current || building || history.loading || !conversation) return;
    const id = crypto.randomUUID();
    const label = (labels + (image ? tr(' · снимок', ' · image') : '')).slice(0, 4096);
    const editor = useEditor.getState();
    let request:object | undefined;
    let accepted:Job | undefined;
    void run(async signal=>{
      if (!request) {
        setStatus(tr('Собираю контекст…','Reading context…'));
        const context = await contextOf(doc,editor,selected);
        const digest = await modelDigest(doc,editing);
        signal.throwIfAborted();
        if (proposal) await archive(proposal,'revised');
        const feedback = proposal ? [JSON.stringify({uncommittedProposal:proposal.job.ops}).slice(0,24000)] : [];
        request = {action:'submit',id,conversation,target:history.scope,doc,digest,message,
          context:{...context,previousDocument:documentName},refs:selected.refs,
          mode:activeMode==='ask'?'ask':'edit',label,image,feedback,draft:editing ? {editing,sketch:editor.sketch ? {} : null} : undefined};
        seen.current=id;
        add({who:'user',text:message,label});
        setText(''); attach('');
      }
      if (!accepted) {
        try { accepted = await jobRequest(user,request,signal); }
        catch (e) {
          if (e instanceof Error && /^4(?!08)\d\d$/.test(e.message)) {
            setText(t=>t||message); attach(i=>i||image);
            if (e.message!=='409') await history.refresh(conversation.thread);
          }
          throw e;
        }
      }
      await receive(accepted,conversation,signal,activeMode==='auto' && !proposal);
    });
  }
  async function picture(url: string) {
    try { attach(await downsample(url)); setError(''); }
    catch (e) { setError(failure(e)); }
    finally { if (url.startsWith('blob:')) URL.revokeObjectURL(url); }
  }

  if (!visible) return null;
  return <>
      <div className="ai-log" ref={log} role="log">
        {history.loading && !busy && <Status text={tr('Загружаю историю', 'Loading history')}/>}
        {history.more && <button className="btn small" disabled={busy || history.loading} onClick={() => {
          if (log.current) anchor.current = log.current.scrollHeight - log.current.scrollTop;
          void history.older();
        }}>{tr('Более ранние сообщения', 'Earlier messages')}</button>}
        {!history.loading && !history.warning && !messages.length && <div className="ai-welcome">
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
          {m.preview ? <PreviewCard preview={m.preview} caption={m.preview.caption}/> :
            m.who==='assistant' ? <Answer text={m.text}/> : m.text}
        </article>)}
        {proposal && <PreviewCard preview={proposal.preview} highlight={proposal.highlight}>
          <button className="btn primary" disabled={wrongTarget || busy || !!retry || !canEdit || building || tab.id!==proposal.job.tab}
            onClick={() => void run(signal=>apply(proposal,signal))}>{tr('Применить','Apply')}</button>
          <button className="btn" disabled={busy || !!retry} onClick={() => void run(()=>archive(proposal,'discarded'))}>{tr('Отклонить','Discard')}</button>
        </PreviewCard>}
        {wrongTarget && <p>{tr(
          `Чтобы применить вариант, откройте исходную рабочую область документа «${proposal.job.documentName || documentName || 'Без названия'}». Уточнение будет рассчитано для «${doc.name}».`,
          `To apply, open the original workspace in “${proposal.job.documentName || documentName || 'Untitled'}”. A revision will use “${doc.name}”.`)}</p>}
        {busy && <Status text={status}/>}
        {error && <div role="alert">{error} {retry && <button className="btn small" onClick={retry}>{tr('Повторить','Retry')}</button>}</div>}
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
          {busy ? stoppable && <button className="btn" onClick={()=>void jobRequest(user,{action:'cancel',...stoppable}).catch(e=>setError(failure(e)))}>{tr('Стоп','Stop')}</button> :
            proposal ? <button className="btn primary ai-revise" disabled={!!retry || !text.trim() || building || history.loading || !history.conversation}
              data-tip={tr('Отправить уточнение без применения этого варианта','Request a revision without applying this proposal')}
              onClick={() => void send()}>{tr('Уточнить','Revise')}</button> :
            <button className="btn primary ai-send" title={tr('Отправить','Send')} aria-label={tr('Отправить','Send')}
              disabled={!!retry || !text.trim() || building || history.loading || !history.conversation} onClick={() => void send()}>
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

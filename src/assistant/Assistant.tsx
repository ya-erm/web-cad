import { useEffect, useRef, useState } from 'react';
import type { CadDocument } from '../core/types';
import { activeTab, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { Icon } from '../ui/icons';
import { getEngine } from '../viewport/engineRef';
import { Admin } from './Admin';
import { access, chat, type Access } from './client';
import { contextOf, currentFocus, type Focus } from './context';
import { useFocus } from './focus';
import { downsample } from './image';
import { failure, tr } from './locale';
import { prepare, type Proposal } from './proposal';
import './assistant.css';

interface Message { who: 'user' | 'assistant' | 'system'; text: string; label?: string }
type Dialogs = Message[][];
type Props = { user: string; doc: CadDocument; access: Access; close(): void };

function load(key: string): Dialogs {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Array.isArray(data) && data.length && data.every(d => Array.isArray(d) && d.every(m => typeof m?.text === 'string'))) return data;
  } catch { /* optional history */ }
  return [[]];
}

export default function Assistant({ user, doc, access: rights, close }: Props) {
  const storage = 'webcad.ai.' + JSON.stringify([user, doc.id, doc.workspace?.id]);
  const [dialogs, setDialogs] = useState(() => load(storage));
  const [index, setIndex] = useState(0);
  const messages = dialogs[index];
  const [screen, page] = useState<'chat' | 'admin' | 'history'>('chat');
  const [width, resize] = useState(364);
  const [text, setText] = useState('');
  const [mode, setMode] = useState('edit');
  const [image, attach] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [proposal, propose] = useState<(Proposal & { ops: unknown[] }) | null>(null);
  const [pinned, pin] = useState<{ doc: CadDocument; draft?: string; focus: Focus } | null>(null);
  const [manual, setManual] = useState('');
  const current = useRef<AbortController | null>(null);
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
  const busy = !!status;
  const count = refs.length + (sketch?.length ?? 0) + features.length + Number(!!drawing);
  const context = pinned?.doc === doc && pinned.draft === editing?.featureId ? pinned.focus : null;
  const picked = tab.type === 'partStudio' && tab.features.find(f => f.id === manual);
  const focus = (): Focus => {
    const base = currentFocus(useEditor.getState());
    const prev = context ?? { ...base, refs: [], features: [], sketch: [] };
    return {
      features: [...new Set([...base.features, ...prev.features, ...(picked ? [picked.id] : [])])],
      refs: [...new Set([...prev.refs, ...base.refs])],
      sketch: [...new Set([...base.sketch, ...prev.sketch])], drawing: base.drawing ?? prev.drawing,
    };
  };
  const selected = focus();
  const labels = [...new Set([
    tab.name, editing?.draft.name,
    ...(tab.type === 'partStudio' ? tab.features.filter(f => selected.features.includes(f.id)).map(f => f.name) : []),
    ...selected.refs.slice(0, 3).map(r => r.kind + ('index' in r ? ' ' + (r.index + 1) : '')),
    selected.refs.length > 3 && '+' + (selected.refs.length - 3),
    selected.sketch.length > 0 && tr('Эскиз × ', 'Sketch × ') + selected.sketch.length,
    selected.drawing?.kind,
  ].filter(Boolean))].join(' · ');

  useEffect(() => () => current.current?.abort(), []);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, proposal, status, error, screen]);
  useEffect(() => {
    try { localStorage.setItem(storage, JSON.stringify(dialogs)); } catch { /* still available in memory */ }
  }, [dialogs, storage]);
  function add(message: Message) {
    setDialogs(ds => ds.map((d,i) => i === index ? [...d, message].slice(-60) : d));
  }
  function switchTo(i: number) {
    setIndex(i); page('chat'); setText(''); attach(''); setError(''); pin(null); setManual(''); setMode('edit');
  }
  function start() {
    setDialogs(ds => [[], ...ds.filter(d => d.length)].slice(0,12));
    switchTo(0);
  }
  async function apply(candidate: Proposal) {
    const controller = current.current = new AbortController();
    setStatus(tr('Проверяю доступ…','Checking access…'));
    try {
      if ((await access(user, controller.signal)).role !== 'edit') throw Error('403');
      controller.signal.throwIfAborted();
      candidate.apply();
      add({ who: 'system', text: tr('Применено · Ctrl+Z для отмены','Applied · Ctrl+Z to undo') + '\n' + candidate.summary.join('\n') });
    } catch (e) { if (!controller.signal.aborted) setError(failure(e)); }
    finally { propose(null); setStatus(''); current.current = null; }
  }
  async function send() {
    const message = text.trim();
    if (!message || current.current || proposal || building) return;
    const controller = current.current = new AbortController();
    const signal = controller.signal;
    setError('');
    setStatus(tr('Собираю контекст…','Reading context…'));
    add({ who: 'user', text: message, label: labels + (image ? tr(' · снимок', ' · image') : '') });
    setText(''); attach('');
    try {
      const context = await contextOf(doc, useEditor.getState(), selected);
      signal.throwIfAborted();
      const history = messages.slice(-10).map(m => ({ who: m.who, text: m.text.slice(0, 1800), label: m.label }));
      setStatus(tr('Подключаюсь к Codex…', 'Connecting to Codex…'));
      const result = await chat(user, { context, mode: activeMode === 'ask' ? 'ask' : 'edit', message, history, image },
        signal, () => setStatus(tr('Codex работает…', 'Codex is working…')));
      signal.throwIfAborted();
      add({ who: 'assistant', text: result.answer });
      if (activeMode !== 'ask' && result.ops.length) {
        setStatus(tr('Проверяю построение…', 'Checking geometry…'));
        const candidate = await prepare(doc, editing, result.ops, selected.refs);
        signal.throwIfAborted();
        if (activeMode === 'auto') await apply(candidate);
        else propose({ ...candidate, ops: result.ops });
      }
    } catch (err) {
      const reason = signal.aborted ? tr('Остановлено', 'Stopped') : failure(err);
      add({ who: 'system', text: reason });
      setText(message); attach(image);
    } finally { setStatus(''); current.current = null; }
  }
  async function picture(url: string) {
    try { attach(await downsample(url)); setError(''); }
    catch (e) { setError(failure(e)); }
    finally { if (url.startsWith('blob:')) URL.revokeObjectURL(url); }
  }

  return <aside className="ai" style={{ width }} aria-label={tr('Ассистент','Assistant')} onKeyDown={e => e.stopPropagation()}>
    <div className="ai-resize" onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(Math.max(310, Math.min(680, window.innerWidth - e.clientX))); }} />
    <header>
      <strong>{screen === 'chat' ? 'Codex' : tr('Ассистент','Assistant')}</strong>
      {screen === 'chat' ? <>
        <button className="icon-btn" disabled={busy || !!proposal} title={tr('Новый диалог','New chat')} onClick={start}><Icon name="plus" size={16}/></button>
        <button className="icon-btn" disabled={busy || !!proposal} title={tr('Диалоги', 'Chats')} onClick={() => page('history')}><Icon name="history" size={17}/></button>
        {rights.admin && <button className="icon-btn" disabled={busy || !!proposal} title={tr('Управление доступом','Manage access')} onClick={() => page('admin')}><Icon name="gear" size={17}/></button>}
      </> : <button className="btn small" onClick={() => page('chat')}>{tr('В чат','Back to chat')}</button>}
      <button className="icon-btn" title={tr('Закрыть','Close')} onClick={close}><Icon name="close" size={17}/></button>
    </header>
    {screen === 'admin' && rights.admin ? <Admin user={user}/> : screen === 'history' ? <section className="ai-history">
      <h3>{tr('Диалоги документа','Document chats')}</h3>
      {dialogs.map((d,i) => <div key={i}>
        <button onClick={() => switchTo(i)}>{d[0]?.text || tr('Новый диалог','New chat')}</button>
        <button className="icon-btn" title={tr('Удалить диалог','Delete chat')} onClick={() => {
          if (!confirm(tr('Удалить диалог из браузера?', 'Delete chat from this browser?'))) return;
          setDialogs(dialogs.length === 1 ? [[]] : dialogs.filter((_,j) => j !== i));
          setIndex(0);
        }}><Icon name="trash" size={15}/></button>
      </div>)}
    </section> : <>
      <div className="ai-log" ref={log} role="log">
        {!messages.length && <div className="ai-welcome">
          <h3>{tr('Что сделать в модели?', 'What would you like to do?')}</h3>
          <p>{tr('Выделите объект в редакторе или укажите операцию ниже.', 'Select geometry in the editor or choose a feature below.')}</p>
          {[tr('Объясни, что сейчас выделено', 'Explain the current selection'),
            tab.type === 'partStudio' ? tr('Создай пластину 60 × 40 × 3 мм', 'Create a 60 × 40 × 3 mm plate')
              : tr('Проверь текущую вкладку', 'Review this tab')].map(s =>
            <button key={s} onClick={() => { setText(s); input.current?.focus(); }}>{s}</button>)}
        </div>}
        {messages.map((m,i) => <article key={i} className={'ai-' + m.who}>
          {m.label && <small>{m.label}</small>}{m.text}
        </article>)}
        {proposal && <section className="ai-proposal">
          <strong>{tr('Предпросмотр', 'Preview')}</strong>
          {proposal.image && <img src={proposal.image} alt={tr('После построения','Proposed geometry')} />}
          {proposal.summary.map((s,i) => <div key={i}>{s}</div>)}
          <details><summary>{tr('Операции', 'Operations')} · {proposal.ops.length}</summary>
            <pre>{JSON.stringify(proposal.ops, null, 2)}</pre></details>
          <button className="btn primary" disabled={busy} onClick={() => void apply(proposal)}>{tr('Применить','Apply')}</button>
          <button className="btn" disabled={busy} onClick={() => { propose(null); add({ who: 'system', text: tr('Отклонено','Discarded') }); }}>{tr('Отклонить','Discard')}</button>
        </section>}
        {busy && <div role="status">{status}</div>}
        {error && <div role="alert">{error}</div>}
      </div>
      <footer>
        <div className="ai-context"><span title={labels}>{labels}</span>
          {(count > 0 || context) && <button disabled={busy} onClick={() => pin(context ? null : { doc, draft: editing?.featureId, focus: selected })}>
            {context ? tr('Открепить','Unpin') : tr('Закрепить','Pin')}</button>}
        </div>
        {tab.type === 'partStudio' && !!tab.features.length && <select value={picked ? manual : ''} onChange={e => setManual(e.target.value)} aria-label={tr('Операция','Feature')}>
          <option value="">{tr('Указать операцию…','Choose a feature…')}</option>
          {tab.features.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>}
        {image && <button className="ai-image" onClick={() => attach('')}><img src={image} alt=""/> ×</button>}
        <textarea ref={input} value={text} maxLength={6000} rows={3} disabled={busy || !!proposal}
          onChange={e => setText(e.target.value)} placeholder={tr('Напишите сообщение…','Write a message…')}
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
          <select value={activeMode} disabled={!canEdit || busy || !!proposal} onChange={e => {
            if (e.target.value !== 'auto' || confirm(tr('Применять проверенные операции без подтверждения в этом чате?', 'Apply validated edits without asking in this chat?'))) setMode(e.target.value);
          }} aria-label={tr('Режим', 'Mode')}>
            <option value="ask">{tr('Обсуждение','Discuss')}</option>
            <option value="edit">{tr('С проверкой','Review')}</option>
            <option value="auto">{tr('Авто','Auto')}</option>
          </select>
          {busy ? <button className="btn" onClick={() => current.current?.abort()}>{tr('Стоп','Stop')}</button> :
            <button className="btn primary" disabled={!text.trim() || !!proposal || building} onClick={() => void send()}>{tr('Отправить','Send')}</button>}
        </div>
        <small>{tr('При отправке Codex получит контекст вкладки, выделение и вложение. История хранится в браузере.',
          'Codex receives tab context, selection and attachment when you send. History stays in this browser.')}</small>
      </footer>
    </>}
  </aside>;
}

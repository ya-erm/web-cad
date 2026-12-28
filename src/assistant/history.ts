import { useCallback, useEffect, useRef, useState } from 'react';
import { MAIN_WORKSPACE } from '../core/versions';
import { loadDocumentSummary } from '../store/persistence';
import { historyRequest, type Job } from './client';
import { tr } from './locale';
import type { SavedPreview } from './changes';

export interface Message { seq?: number; who: 'user' | 'assistant' | 'system'; text: string; label?: string; preview?: SavedPreview }
interface Scope { document: string; workspace: string }
interface Page {
  dialogs: { id: string; title: string; status?:string; documentName?:string; lastMessageAt?:number|null }[];
  job?: Job;
  thread: string;
  messages: Message[];
  more: boolean;
}

// The old browser key is local. On download a conflict can give a cloud document a new local ID.
export async function migrateHistory(user: string, key: string, scope: Scope, signal: AbortSignal) {
  let raw;
  try { raw = localStorage.getItem(key); } catch { return; }
  if (!raw) return;
  const dialogs = JSON.parse(raw) as Message[][];
  if (!Array.isArray(dialogs) || !dialogs.every(Array.isArray)) throw Error('Invalid local history');
  // Stable IDs make a retry after an interrupted upload or a second tab idempotent.
  for (const messages of dialogs.reverse()) {
    if (!messages.length) continue;
    const bytes = new TextEncoder().encode(JSON.stringify(messages));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const thread = 'legacy-' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    const batch = [];
    let size = 0;
    for (const [index, message] of messages.entries()) {
      const item = { ...message, id: String(index) };
      const length = new TextEncoder().encode(JSON.stringify(item)).length + 1;
      if ((size + length > 145000 || batch.length === 60) && batch.length) {
        await historyRequest(user, { ...scope, thread, action: 'import', messages: batch }, signal);
        batch.length = 0;
        size = 0;
      }
      batch.push(item);
      size += length;
    }
    await historyRequest(user, { ...scope, thread, action: 'import', messages: batch }, signal);
  }
  signal.throwIfAborted();
  if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
}

export function useHistory(user: string, localId: string, workspace: string | undefined, busy: boolean,
  initialThread: string | undefined) {
  const listOnly = initialThread === undefined;
  const [page, setPage] = useState<Page>({ dialogs: [], thread: initialThread ?? '', messages: [], more: false });
  const [scope, setScope] = useState<Scope>();
  const [loading, setLoading] = useState(true);
  const [warning, warn] = useState('');
  const active = useRef<AbortController | null>(null);
  const storage = 'webcad.ai.' + JSON.stringify([user, localId, workspace]);

  const load = useCallback(async (thread = initialThread, before?: number, remove?: string) => {
    active.current?.abort();
    const controller = active.current = new AbortController();
    const { signal } = controller;
    try {
      const source = (await loadDocumentSummary(localId))?.cloudSource;
      const target = { document: source?.userId === user ? source.documentId : localId, workspace: workspace ?? MAIN_WORKSPACE.id };
      await migrateHistory(user, storage, target, signal);
      if (remove) await historyRequest(user, { ...target, thread: remove, action: 'delete' }, signal);
      const data: Page = await historyRequest(user, { ...target, thread, before, action: listOnly ? 'list' : 'read' }, signal);
      signal.throwIfAborted();
      if (!Array.isArray(data.dialogs) || !Array.isArray(data.messages)) throw Error('History unavailable');
      if (!listOnly && data.thread !== thread) throw Error('Chat unavailable');
      setScope(target);
      warn('');
      setPage(last => ({
        ...data, thread: data.thread ?? '', job:before ? last.job : data.job,
        messages: before && data.thread === last.thread ? [...data.messages, ...last.messages] : data.messages,
      }));
      return true;
    } catch {
      if (!signal.aborted) warn(tr('Не удалось синхронизировать чаты.', 'Could not sync chats.'));
      return false;
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [localId, user, workspace, storage, listOnly, initialThread]);
  useEffect(() => {
    // All state updates in load follow async storage or network I/O.
    // oxlint-disable-next-line react/set-state-in-effect
    void load(initialThread);
    return () => active.current?.abort();
  }, [load, initialThread]);
  function refresh(thread?: string, before?: number, remove?: string) {
    setLoading(true);
    return load(thread, before, remove);
  }
  useEffect(() => {
    const onFocus = () => {
      if (!busy && !loading && page.messages.length <= 60 && (listOnly || page.messages.length || warning))
        void refresh();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onFocus);
    };
  });
  function add(message: Message) {
    setPage(p => ({ ...p, messages: [...p.messages, message] }));
  }
  const conversation = scope && { ...scope, thread: page.thread };
  return {
    ...page, loading, warning, conversation, refresh, add,
    clearJob:()=>setPage(p=>({...p,job:undefined})),
    remove: (id: string) => refresh(undefined, undefined, id),
    older: () => refresh(page.thread, page.messages[0]?.seq),
  };
}

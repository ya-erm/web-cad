import { sameScope, type Scope } from './chatScope';

export interface Session {
  origin?: Scope;
  target?: Scope;
  key: string;
  thread: string;
  title?: string;
  lastMessageAt?: number | null;
  documentName?: string;
  status?: string;
  draft?: boolean;
  pending?: boolean;
  replies?: number;
  unread?: boolean;
}

export const keep = (s: Session) => s.status || s.pending || s.draft || s.unread;

export function sameSession(s: Session, thread: string, origin?: Scope) {
  return s.thread === thread && (s.origin && origin ? sameScope(s.origin,origin) : s.origin===origin);
}

// A new chat has an explicit ID even before its first read. Reuse only live
// sessions so that reopening a finished chat fetches its latest history.
export function openSession(all: Session[], thread: string = crypto.randomUUID(), origin?:Scope): Session[] {
  const target = all.find(s => sameSession(s,thread,origin) && keep(s)) ?? {key:crypto.randomUUID(), thread,origin};
  return [target, ...all.filter(s => !sameSession(s,thread,origin) && keep(s))];
}

// A finished request belongs to its original chat even if the panel has been
// hidden or another session is now in the foreground. Opening it acknowledges it.
export function updateSession(all: Session[], state: Session, visible: boolean) {
  return all.map(item => {
    if (item.key !== state.key) return item;
    const received = (state.replies ?? 0) > (item.replies ?? 0);
    return { ...item, ...state, unread: !visible && (received || !!item.unread) };
  });
}

export function activityOf(sessions: Session[]) {
  return {
    working: sessions.some(s => !!s.status),
    unread: sessions.filter(s => s.unread).length,
    retain: sessions.some(keep),
  };
}

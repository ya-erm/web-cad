export interface Session {
  key: string;
  initial?: string;
  thread?: string;
  title?: string;
  status?: string;
  draft?: boolean;
  pending?: boolean;
  replies?: number;
  unread?: boolean;
}

export const session = (initial?: string): Session => ({ key: crypto.randomUUID(), initial, thread:initial });

export const keep = (s: Session) => s.status || s.pending || s.draft || s.unread;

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

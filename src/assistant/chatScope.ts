import type { DocumentSummary } from '../core/types';

export interface Scope { document: string; workspace: string }
export interface Dialog extends Scope {
  target?: Scope;
  id: string;
  title: string;
  documentName?: string;
  lastMessageAt?: number | null;
  status?: string;
}

export function chatDocumentId(user: string, doc?: DocumentSummary) {
  return doc?.cloudSource?.userId === user ? doc.cloudSource.documentId : doc?.id;
}

export function sameScope(a: Scope, b: Scope) {
  return a.document === b.document && a.workspace === b.workspace;
}

export function groupDialogs(dialogs: Dialog[], current: Scope) {
  const here: Dialog[] = [], branches: Dialog[] = [], others: Dialog[] = [];
  // Preserve server message order, including older chats without timestamps.
  for (const d of dialogs) {
    const target=d.target ?? d;
    if (sameScope(target,current)) here.push(d);
    else if (target.document === current.document) branches.push(d);
    else others.push(d);
  }
  return { here, branches, others };
}

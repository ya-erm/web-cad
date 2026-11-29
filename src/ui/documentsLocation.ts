export interface DocumentsLocation {
  view: string;
  path: string;
  documentId?: string;
}
export function documentsHash(location: DocumentsLocation): string {
  const target = location.documentId ? '?document=' + encodeURIComponent(location.documentId) : '';
  if (location.view === 'library') return '#/library' + (location.path ? '/' + encodeURIComponent(location.path) : '') + target;
  if (location.view === 'trash') return '#/trash' + target;
  if (location.view === 'folders') return '#/folders';
  if (location.view.startsWith('folder:'))
    return '#/files/' + encodeURIComponent(location.view.slice(7)) + (location.path ? '/' + encodeURIComponent(location.path) : '');
  return '#/documents';
}
export function documentsLocation(hash: string): DocumentsLocation | null {
  try {
    if (hash === '#/documents' || hash === '' || hash === '#/') return { view: 'docs', path: '' };
    if (hash === '#/folders') return { view: 'folders', path: '' };
    const [address, query] = hash.split('?', 2);
    const documentId = new URLSearchParams(query).get('document');
    const target = documentId && /^[\w-]{1,100}$/.test(documentId) ? { documentId } : {};
    if (address === '#/trash') return { view: 'trash', path: '', ...target };
    const library = /^#\/library(?:\/(.*))?$/.exec(address);
    if (library) return { view: 'library', path: decodeURIComponent(library[1] ?? ''), ...target };
    const disk = /^#\/files\/([^/]+)(?:\/(.*))?$/.exec(hash);
    if (disk) return { view: 'folder:' + decodeURIComponent(disk[1]), path: decodeURIComponent(disk[2] ?? '') };
  } catch {
    /* Malformed addresses do not replace the saved location. */
  }
  return null;
}

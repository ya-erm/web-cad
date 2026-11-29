import type { DocumentSummary } from '../core/types';
import { folderTrail, type LibraryFolder } from '../store/library';
import type { CloudDocument, CloudList } from './client';
import { dirtyDocument } from './syncCore';
export interface UnifiedFolder extends LibraryFolder {
  cloudId?: string;
}
export interface LibraryDocument {
  id: string;
  name: string;
  folderId: string;
  modified: number;
  thumbnail?: string;
  locals: DocumentSummary[];
  cloud?: CloudDocument;
  cloudDeleted?: boolean;
}
const pathKey = (folders: LibraryFolder[], id: string) =>
  folderTrail(folders, id)
    .map((f) => f.name.toLocaleLowerCase())
    .join('/');

/** One visible entry per logical document. Old local variants remain stored and selectable. */
export function unifiedLibrary(localFolders: LibraryFolder[], localDocuments: DocumentSummary[], remote: CloudList | null, trash = false) {
  const folders: UnifiedFolder[] = localFolders.map((f) => ({ ...f }));
  const remoteToLocal = new Map<string, string>();
  if (remote) {
    const sorted = [...remote.folders].sort((a, b) => folderTrail(remote.folders, a.id).length - folderTrail(remote.folders, b.id).length);
    for (const f of sorted) {
      const path = pathKey(remote.folders, f.id);
      const match =
        localFolders.find((l) => l.cloudSource?.userId === remote.userId && l.cloudSource.folderId === f.id) ??
        localFolders.find((l) => l.id === f.id) ??
        localFolders.find((l) => pathKey(localFolders, l.id) === path);
      const id = match?.id ?? f.id,
        parentId = remoteToLocal.get(f.parentId) ?? '';
      remoteToLocal.set(f.id, id);
      const combined = { ...f, id, parentId, cloudId: f.id };
      const index = folders.findIndex((l) => l.id === id);
      if (index < 0) folders.push(combined);
      else folders[index] = combined;
    }
  }
  const groups = new Map<string, LibraryDocument>();
  for (const cloud of remote?.documents ?? []) {
    groups.set(cloud.id, {
      id: cloud.id,
      name: cloud.name,
      folderId: remoteToLocal.get(cloud.folderId) ?? '',
      modified: cloud.modified,
      thumbnail: cloud.thumbnailUrl ?? undefined,
      cloud,
      locals: [],
    });
  }
  const primaryIds = new Set(localDocuments.map((d) => d.id));
  const deleted = new Set(remote?.deletedDocuments);
  const owners = new Map<string, Set<string>>();
  for (const doc of localDocuments)
    if (doc.cloudSource) {
      const source = doc.cloudSource;
      const set = owners.get(source.documentId) ?? new Set<string>();
      set.add(source.userId);
      owners.set(source.documentId, set);
    }
  for (const local of localDocuments) {
    const source = local.cloudSource;
    const identity = local.localTrash ? local.id : source?.documentId ?? local.id;
    // A previous account's cache is a local document here; never attach it to another account's remote object.
    const key =
      local.localTrash ? `local-trash:${local.id}`
      : source && remote && source.userId !== remote.userId
        ? `${source.userId}:${local.id}`
        : !remote && (owners.get(identity)?.size ?? 0) > 1
          ? `${source?.userId ?? 'local'}:${identity}`
          : identity;
    let group = groups.get(key);
    if (!group) {
      group = {
        id: key,
        name: local.name,
        folderId: local.folderId ?? '',
        modified: local.modified,
        thumbnail: local.thumbnail,
        locals: [],
      };
      groups.set(key, group);
    }
    group.locals.push(local);
    if (source && source.userId === remote?.userId && deleted.has(source.documentId)) group.cloudDeleted = true;
    if (group.cloud?.trashed && !local.trashed && dirtyDocument(local)) group.folderId = local.folderId ?? '';
    group.modified = Math.max(group.modified, local.modified);
    group.thumbnail ??= local.thumbnail;
    if (!group.cloud && (local.id === identity || !primaryIds.has(identity))) group.name = local.name;
  }
  for (const group of groups.values())
    group.locals.sort((a, b) => Number(b.id === group.id) - Number(a.id === group.id) || b.modified - a.modified);
  return {
    folders,
    documents: [...groups.values()]
      .filter((group) => {
        const trashed = Boolean(group.cloud ? group.cloud.trashed : group.locals.length && group.locals.every((local) => local.trashed));
        const dirtySurvivor = Boolean(group.cloud?.trashed) && group.locals.some((local) => !local.trashed && dirtyDocument(local));
        return trashed === trash || (!trash && dirtySurvivor);
      })
      .sort((a, b) => b.modified - a.modified),
  };
}

export function recentDocuments(documents: DocumentSummary[], diskIds = new Set<string>()): DocumentSummary[] {
  const visible = documents.filter((d) => !d.trashed);
  const grouped = unifiedLibrary(
    [],
    visible.filter((d) => !diskIds.has(d.id)),
    null,
  ).documents;
  return [...grouped.map((g) => preferredLocalCopy(g.locals)!), ...visible.filter((d) => diskIds.has(d.id))].sort((a, b) => b.modified - a.modified);
}

export function localCloudState(local: DocumentSummary, cloud?: CloudDocument) {
  const source = local.cloudSource;
  const cloudChanged = cloud && source?.revision && source.documentId === cloud.id ? source.revision !== cloud.revision ||
    (source.cloudModified !== undefined && source.cloudModified !== cloud.modified) : undefined;
  return {
    cloudChanged,
    localChanged: source?.savedModified !== undefined ? dirtyDocument(local) : undefined,
    matchesCloud: cloudChanged === false && !dirtyDocument(local) && local.name === cloud?.name,
  };
}

export function isUnchangedCloudCopy(local: DocumentSummary): boolean {
  return !!local.cloudSource?.revision && !dirtyDocument(local);
}

export function libraryOpenTarget(doc: LibraryDocument, hasDraft: (id: string) => boolean): 'cloud' | 'local' | 'choose' {
  const local = doc.locals[0];
  if (!local || doc.locals.every((copy) => isUnchangedCloudCopy(copy) && !hasDraft(copy.id))) return 'cloud';
  if (doc.locals.length > 1 || localCloudState(local, doc.cloud).cloudChanged) return 'choose';
  return 'local';
}

export function localVersionDate(local: DocumentSummary): number {
  return isUnchangedCloudCopy(local) ? (local.cloudSource?.cloudModified ?? local.modified) : local.modified;
}

export function preferredLocalCopy(locals: DocumentSummary[]): DocumentSummary | undefined {
  return locals.reduce<DocumentSummary | undefined>((preferred, candidate) => {
    if (!preferred) return candidate;
    const candidateIsClean = isUnchangedCloudCopy(candidate);
    const preferredIsClean = isUnchangedCloudCopy(preferred);
    if (candidateIsClean !== preferredIsClean) return candidateIsClean ? preferred : candidate;
    return localVersionDate(candidate) > localVersionDate(preferred) ? candidate : preferred;
  }, undefined);
}

/** The cloud entry wins a tie. A cached copy's download time does not make it a new revision. */
export function newestLocalVersion(doc: LibraryDocument): DocumentSummary | undefined {
  let time = doc.cloud?.modified ?? -Infinity;
  let newest: DocumentSummary | undefined;
  for (const local of doc.locals) {
    if (doc.cloud && isUnchangedCloudCopy(local)) continue;
    const modified = localVersionDate(local);
    if (modified <= time) continue;
    time = modified;
    newest = local;
  }
  return newest;
}

export function libraryDocumentStatus(doc: LibraryDocument): string {
  if (doc.cloud?.deleting) return 'Cloud deletion started';
  if (!doc.cloud && doc.cloudDeleted) return 'Only on this device';
  if (!doc.cloud) return doc.locals.some((local) => local.cloudSource) ? 'Local copy; cloud unavailable' : 'Only on this device';
  if (!doc.locals.length) return 'In cloud';
  const states = doc.locals.map((local) => localCloudState(local, doc.cloud));
  const hasLocalChanges = states.some((state) => state.localChanged);
  const hasCloudUpdate = !states.some((state) => state.cloudChanged === false) && states.some((state) => state.cloudChanged);
  if (hasLocalChanges && hasCloudUpdate) return 'Cloud and local versions changed';
  if (hasLocalChanges) return 'Unsaved cloud changes';
  if (hasCloudUpdate) return 'Cloud version changed';
  if (states.some((state) => state.matchesCloud)) return 'Saved in cloud';
  return 'On this device and in cloud';
}

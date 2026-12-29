import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const memory = vi.hoisted(() => ({
  documents: new Map<string, unknown>(),
  uploads: new Map<string, unknown>(),
  seals: new Map<string, { payload: unknown; expires_at: unknown }>(),
  folders: new Map<string, unknown>(),
}));
vi.mock('./vendor.mjs', () => {
  const read = (strings: TemplateStringsArray, values: unknown[]) => {
    const command = strings.join('?');
    if (command.includes('SELECT payload FROM cloud_folders'))
      return [
        [...memory.folders.entries()]
          .filter(([key]) => key.startsWith(String(values[0]) + ':'))
          .map(([, value]) => ({ payload: JSON.stringify(value) })),
      ];
    if (command.includes('SELECT payload FROM cloud_documents')) {
      if (values.length === 1) return [[...memory.documents.entries()]
        .filter(([key]) => key.startsWith(`${values[0]}:`)).map(([, doc]) => ({ payload: JSON.stringify(doc) }))];
      const doc = memory.documents.get(`${values[0]}:${values[1]}`);
      return [doc ? [{ payload: JSON.stringify(doc) }] : []];
    }
    if (command.includes('SELECT payload, expires_at FROM cloud_uploads')) {
      const seal = memory.seals.get(`${values[0]}:${values[1]}`);
      return [seal ? [seal] : []];
    }
    if (command.includes('UPSERT INTO cloud_folders')) memory.folders.set(`${values[0]}:${values[1]}`, JSON.parse(String(values[2])));
    else if (command.includes('DELETE FROM cloud_folders')) memory.folders.delete(`${values[0]}:${values[1]}`);
    else if (command.includes('UPSERT INTO cloud_documents'))
      memory.documents.set(`${values[0]}:${values[1]}`, JSON.parse(String(values[2])));
    else if (command.includes('UPDATE cloud_documents')) memory.documents.set(`${values[1]}:${values[2]}`, JSON.parse(String(values[0])));
    else if (command.includes('INSERT INTO cloud_uploads')) memory.uploads.set(`${values[0]}:${values[1]}`, JSON.parse(String(values[2])));
    else if (command.includes('UPSERT INTO cloud_uploads')) memory.seals.set(`${values[0]}:${values[1]}`, { payload: values[2], expires_at: values[3] });
    else if (command.includes('DELETE FROM cloud_uploads')) memory.seals.delete(`${values[0]}:${values[1]}`);
    else throw new Error('Unexpected store query');
    return [[]];
  };
  const tx = async (strings: TemplateStringsArray, ...values: unknown[]) => read(strings, values);
  const sql = Object.assign((strings: TemplateStringsArray, ...values: unknown[]) => ({ signal: async () => read(strings, values) }), {
    begin: async (_options: unknown, callback: (tx: unknown) => unknown) => callback(tx),
    [Symbol.asyncDispose]: async () => {},
  });
  return {
    Driver: class {
      ready = async () => {};
      close() {}
    },
    AccessTokenCredentialsProvider: class {},
    query: () => sql,
  };
});
import { createCloudStore } from './cloud-store.mjs';
const pending = (id: string, expectedRevision = '', expectedModified?: number) => ({
  id,
  documentId: 'doc',
  name: 'Document',
  folderId: '',
  expectedRevision,
  expectedModified,
  size: 10,
  thumbnailSize: 0,
  hash: 'hash',
  thumbnailHash: '',
});
beforeEach(() => {
  memory.documents.clear();
  memory.uploads.clear();
  memory.seals.clear();
  memory.folders.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('snapshot metadata transactions', () => {
  it('locks a trash purge against restore, stale clients and first-upload copies in Object Storage', async () => {
    const db = await createCloudStore('unused', 'unused', AbortSignal.timeout(3000));
    const upload = pending('r1');
    await db.beginSeal('owner', upload, 'claim');
    const doc = await db.commit('owner', upload);
    const uploadedVersion = await db.version('owner');
    expect(uploadedVersion).not.toBe('initial');
    await db.commit('owner', upload);
    expect(await db.version('owner')).toBe(uploadedVersion);
    await expect(db.beginPurge('owner', doc)).rejects.toMatchObject({ message: 'document_not_in_trash' });
    const trashed = await db.move('owner', { ...doc, trashed: true });
    const trashVersion = await db.version('owner');
    expect(trashVersion).not.toBe(uploadedVersion);
    await expect(db.beginPurge('foreign', trashed)).rejects.toMatchObject({ status: 404 });
    await expect(db.beginPurge('owner', doc)).rejects.toMatchObject({ message: 'revision_conflict' });
    await expect(db.beginPurge('owner', trashed)).rejects.toMatchObject({ message: 'upload_in_progress' });
    await db.finishSeal('owner', upload.documentId, 'claim');
    expect(await db.beginPurge('owner', trashed)).toBe(true);
    expect(await db.beginPurge('owner', trashed)).toBe(true);
    await expect(db.move('owner', { ...trashed, trashed: false })).rejects.toMatchObject({ message: 'document_deleting' });
    await expect(db.beginSeal('owner', pending('other', doc.revision, doc.modified), 'late')).rejects.toMatchObject({ message: 'document_trashed' });
    await db.finishPurge('owner', trashed.id, trashed.revision);
    expect(await db.version('owner')).not.toBe(trashVersion);
    expect(await db.list('owner')).toEqual({ version: await db.version('owner'), documents: [], deletedDocuments: ['doc'], folders: [] });
    expect(memory.documents.get('owner:doc')).toEqual({ id: 'doc', deleted: true });
    expect(await db.beginPurge('owner', trashed)).toBe(false);
    await expect(db.prepare('owner', upload)).rejects.toMatchObject({ message: 'document_deleted' });
    await expect(db.beginSeal('owner', upload, 'late')).rejects.toMatchObject({ message: 'document_deleted' });
    await db.close();
  });
  it('returns canonical folder timestamps for following metadata CAS changes', async () => {
    const db = await createCloudStore('unused', 'unused', AbortSignal.timeout(3000));
    try {
      const initial = await db.version('owner');
      const created = await db.folder('owner', { id: 'folder', name: 'Parts', parentId: '', modified: 0 });
      const version = (await db.list('owner')).version;
      expect(version).not.toBe(initial);
      expect(await db.version('foreign')).toBe(initial);
      expect(created?.modified).toBeGreaterThan(0);
      expect(memory.folders.get('owner:folder')).toEqual(created);
      const renamed = await db.folder('owner', { id: 'folder', name: 'Renamed', parentId: '', expectedModified: created!.modified });
      expect(renamed?.name).toBe('Renamed');
      expect(await db.version('owner')).not.toBe(version);
      expect(renamed?.modified).toBeGreaterThan(created!.modified);
    } finally {
      await db.close();
    }
  });
  it('retains each displaced revision once while idempotent commit retries do not grow history', async () => {
    const db = await createCloudStore('unused', 'unused', AbortSignal.timeout(3000));
    try {
      const first = await db.commit('owner', pending('r1'));
      expect(first.retired).toEqual([]);
      const second = await db.commit('owner', pending('r2', 'r1', first.modified));
      const third = await db.commit('owner', pending('r3', 'r2', second.modified));
      expect(third.retired.map((r: { revision: string }) => r.revision)).toEqual(['r2', 'r1']);
      expect((await db.commit('owner', pending('r3', 'r2', second.modified))).retired).toEqual(third.retired);
      expect(third.uploadedAt).toBeGreaterThan(0);
    } finally {
      await db.close();
    }
  });
  it('pauses automatic uploads at the bounded cleanup backlog while allowing explicit manual saves', async () => {
    const doc = {
      id: 'doc',
      revision: 'r1',
      modified: 1,
      retired: Array.from({ length: 32 }, (_, n) => ({ revision: 'old-' + n, retiredAt: 0, thumbnailSize: 0 })),
    };
    memory.documents.set('owner:doc', doc);
    const db = await createCloudStore('unused', 'unused', AbortSignal.timeout(3000));
    try {
      await expect(db.prepare('owner', { ...pending('r2', 'r1', 1), auto: true })).rejects.toMatchObject({
        status: 429,
        message: 'storage_cleanup_pending',
      });
      expect(memory.uploads.size).toBe(0);
      await db.prepare('owner', pending('r2', 'r1', 1));
      expect(memory.uploads.size).toBe(1);
    } finally {
      await db.close();
    }
  });
  it('rereads the latest owner row before removing only acknowledged retired entries', async () => {
    const latest = {
      id: 'doc',
      revision: 'new-current',
      name: 'Renamed concurrently',
      folderId: 'moved',
      modified: 99,
      retired: [
        { revision: 'previous', retiredAt: 5 },
        { revision: 'obsolete', retiredAt: 0 },
      ],
    };
    memory.documents.set('owner:doc', latest);
    memory.documents.set('foreign:doc', { private: true });
    const db = await createCloudStore('unused', 'unused', AbortSignal.timeout(3000));
    try {
      await db.cleaned('owner', 'doc', ['obsolete', 'previous', 'new-current']);
      expect(memory.documents.get('owner:doc')).toEqual({ ...latest, retired: [latest.retired[0]] });
      expect(memory.documents.get('foreign:doc')).toEqual({ private: true });
    } finally {
      await db.close();
    }
  });
});

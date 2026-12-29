import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  list: vi.fn(),
  folders: vi.fn(),
  remember: vi.fn(),
  compare: vi.fn(),
  replace: vi.fn(),
  request: vi.fn(),
  upload: vi.fn(),
  download: vi.fn(),
  preview: vi.fn(),
  recover: vi.fn(),
  hasPending: vi.fn(),
  active: null as { id: string } | null,
  documentListeners: new Set<() => void>(),
}));
vi.mock('../store/persistence', () => ({
  listDocuments: f.list,
  listLibraryFolders: f.folders,
  rememberLibraryFolders: f.remember,
  compareCloudSummary: f.compare,
  replaceCleanCloudDocument: f.replace,
}));
vi.mock('../store/docStore', () => ({
  useDoc: {
    getState: () => ({ doc: f.active, saving: false, docs: [] }),
    subscribe: (listener: () => void) => {
      f.documentListeners.add(listener);
      return () => f.documentListeners.delete(listener);
    },
  },
}));
vi.mock('../store/folderStore', () => ({ useFolder: { getState: () => ({ links: {} }), subscribe: () => () => {} } }));
vi.mock('../store/versions', () => ({
  useVersions: { subscribe: () => () => {} },
  copiedVersionIds: () => new Map(),
  withCopiedVersions: (doc: unknown) => doc,
}));
vi.mock('./client', () => ({
  CloudFailure: class extends Error {},
  cloudRequest: f.request,
  uploadCloudDocument: f.upload,
  downloadCloudSnapshot: f.download,
  downloadCloudThumbnail: f.preview,
  recoverCloudAcknowledgement: f.recover,
  hasPendingCloudUpload: f.hasPending,
  pendingCloudUploads: () => [],
}));
vi.mock('./uploadLock', () => ({ withCloudUploadLock: async (fn: () => Promise<unknown>) => fn(), cloudUploadSlotAvailable: () => true }));
import { startCloudSync } from './sync';
import { recordCloudSync, useCloudSync } from './syncState';
import type { DocumentSummary } from '../core/types';
let stop: (() => void) | undefined, locals: DocumentSummary[];
const remote = {
  id: 'a',
  name: 'Model',
  folderId: '',
  revision: 'r2',
  modified: 100,
  created: 1,
  size: 1,
  thumbnailSize: 0,
  hash: 'hash',
  thumbnailHash: '',
};
beforeEach(() => {
  vi.clearAllMocks();
  f.active = null;
  f.download.mockReset();
  f.preview.mockReset();
  f.documentListeners.clear();
  vi.useFakeTimers();
  vi.setSystemTime(200000);
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal(
    'CustomEvent',
    class extends Event {
      detail: unknown;
      constructor(type: string, init: { detail: unknown }) {
        super(type);
        this.detail = init.detail;
      }
    },
  );
  locals = [
    {
      id: 'a',
      name: 'Model',
      created: 1,
      modified: 100,
      cloudSource: {
        userId: 'u',
        documentId: 'a',
        revision: 'r1',
        savedModified: 1,
        cloudModified: 1,
        savedName: 'Model',
        savedFolderId: '',
      },
    },
  ];
  f.list.mockImplementation(async () => structuredClone(locals));
  f.folders.mockResolvedValue([]);
  f.remember.mockResolvedValue(undefined);
  f.request.mockResolvedValue({ userId: 'u', folders: [], documents: [{ ...remote }] });
  f.hasPending.mockReturnValue(false);
  useCloudSync.setState({ enabled: true, accountId: 'u', phase: 'waiting', conflicts: [], remoteChanges: [], pending: 0, error: null, lastSyncedAt: null });
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
describe('runtime reconciliation', () => {
  it('uses a conditional GET and shares new revisions with the open editor', async () => {
    f.active = { id: 'a' };
    locals[0].modified = 1;
    f.request.mockResolvedValueOnce({ userId: 'u', version: 'v1', folders: [], documents: [remote] })
      .mockResolvedValueOnce({ userId: 'u', version: 'v1', unchanged: true });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(30500);
    expect(f.request.mock.calls.map(([path]) => path)).toEqual(['/cloud/list', '/cloud/list?since=v1']);
    expect(useCloudSync.getState().updateAvailable?.id).toBe('a');
    expect(f.download).not.toHaveBeenCalled();
    useCloudSync.getState().setAccount('other');
    expect(useCloudSync.getState().updateAvailable).toBeNull();
  });
  it('slows idle checks, skips hidden tabs and checks once on return', async () => {
    locals = [];
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(360500);
    expect(f.request).toHaveBeenCalledTimes(10);
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(601000);
    expect(f.request).toHaveBeenCalledTimes(10);
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.request).toHaveBeenCalledTimes(11);
  });
  it('refreshes signed links with a full list and rejects another account’s marker', async () => {
    locals = [];
    f.request.mockImplementation(async (path: string) => path.includes('?since=')
      ? { userId: 'u', version: 'initial', unchanged: true }
      : { userId: 'u', version: 'initial', folders: [], documents: [] });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(640000);
    expect(f.request.mock.calls.at(-2)?.[0]).toBe('/cloud/list?since=initial');
    expect(f.request.mock.calls.at(-1)?.[0]).toBe('/cloud/list');
    f.request.mockResolvedValueOnce({ userId: 'other', version: 'initial', unchanged: true });
    useCloudSync.getState().retry();
    await vi.advanceTimersByTimeAsync(2000);
    expect(useCloudSync.getState().accountId).toBeNull();
  });
  it('refreshes the preview for every local copy updated to a new cloud revision', async () => {
    locals[0].modified = 1;
    locals[0].thumbnail = 'old preview';
    locals.push({ ...locals[0], id: 'b', thumbnail: 'another old preview' });
    const current = { ...remote, thumbnailSize: 20, thumbnailHash: 'image hash' };
    f.request.mockResolvedValue({ userId: 'u', folders: [], documents: [current] });
    f.download.mockResolvedValue({ document: current, doc: { id: 'a', tabs: [] }, versions: [], thumbnailUrl: 'cloud preview URL' });
    f.preview.mockResolvedValue('data:image/webp;base64,test');
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.preview).toHaveBeenCalledExactlyOnceWith('cloud preview URL', 'image hash', expect.any(AbortSignal));
    expect(f.replace.mock.calls.map(([local, , , source, , , thumbnail]) => [local.id, source.revision, thumbnail])).toEqual([
      ['a', 'r2', 'data:image/webp;base64,test'],
      ['b', 'r2', 'data:image/webp;base64,test'],
    ]);
  });
  it('keeps the last successful sync across account changes without sharing timestamps between accounts', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { setItem: (key: string, value: string) => stored.set(key, value), getItem: (key: string) => stored.get(key) ?? null });
    recordCloudSync('u');
    expect(useCloudSync.getState().lastSyncedAt).toBe(200000);
    useCloudSync.getState().setAccount('other');
    expect(useCloudSync.getState().lastSyncedAt).toBeNull();
    recordCloudSync('u');
    expect(useCloudSync.getState().lastSyncedAt).toBeNull();
    useCloudSync.getState().setAccount('u');
    expect(useCloudSync.getState().lastSyncedAt).toBe(200000);
  });
  it('recovers a linked lost ACK before the fresh revision can become a permanent conflict', async () => {
    f.hasPending.mockReturnValue(true);
    f.recover.mockImplementation(async () => {
      locals[0].cloudSource = { ...locals[0].cloudSource!, revision: 'r2', savedModified: 100, cloudModified: 100 };
      return true;
    });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.recover).toHaveBeenCalledWith('a', expect.objectContaining({ revision: 'r2' }), 'u');
    expect(useCloudSync.getState()).toMatchObject({ phase: 'synced', conflicts: [], pending: 0, lastSyncedAt: expect.any(Number) });
    expect(f.upload).not.toHaveBeenCalled();
  });
  it('runs pending first-upload recovery even after that local document was trashed', async () => {
    locals = [{ id: 'a', name: 'Model', created: 1, modified: 100, trashed: 101 }];
    f.hasPending.mockReturnValue(true);
    f.recover.mockResolvedValue(true);
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.recover).toHaveBeenCalledTimes(1);
    expect(f.upload).not.toHaveBeenCalled();
  });
  it('invalidates a pending summary CAS when the account changes during reconciliation', async () => {
    locals[0].modified = 1;
    f.request.mockResolvedValue({ userId: 'u', folders: [], documents: [{ ...remote, revision: 'r1', trashed: 150 }] });
    let allowed = true;
    f.compare.mockImplementation(async (_expected: unknown, _patch: unknown, guard: () => boolean) => {
      useCloudSync.getState().setAccount('other');
      allowed = guard();
      return false;
    });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.compare).toHaveBeenCalledWith(expect.objectContaining({ modified: 1 }), { trashed: 150 }, expect.any(Function));
    expect(allowed).toBe(false);
    expect(locals[0].trashed).toBeUndefined();
  });
  it('backs off failed metadata polling and survives StrictMode stop/restart', async () => {
    f.request.mockRejectedValue(new TypeError('offline'));
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.request).toHaveBeenCalledTimes(1);
    stop();
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.request).toHaveBeenCalledTimes(2);
  });
  it('never hides an active clean snapshot when another device trashes its cloud copy', async () => {
    locals[0].modified = 1;
    f.active = { id: 'a' };
    f.request.mockResolvedValue({ userId: 'u', folders: [], documents: [{ ...remote, revision: 'r1', trashed: 150 }] });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.compare).not.toHaveBeenCalled();
    expect(useCloudSync.getState().remoteChanges).toEqual([]);
  });
  it('rechecks the active document at the trash CAS boundary', async () => {
    locals[0].modified = 1;
    f.request.mockResolvedValue({ userId: 'u', folders: [], documents: [{ ...remote, revision: 'r1', trashed: 150 }] });
    let allowed = true;
    f.compare.mockImplementation(async (_expected: unknown, _patch: unknown, guard: () => boolean) => {
      f.active = { id: 'a' };
      allowed = guard();
      return false;
    });
    stop = startCloudSync();
    await vi.advanceTimersByTimeAsync(101);
    expect(f.compare).toHaveBeenCalledTimes(1);
    expect(allowed).toBe(false);
  });
  it('does not postpone scheduled work while editing emits events faster than the wake delay', async () => {
    stop = startCloudSync();
    // Pointer movements and live edits can update Zustand many times per second.
    for (let elapsed = 0; elapsed < 500; elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50);
      for (const listener of f.documentListeners) listener();
    }
    expect(f.request).toHaveBeenCalledTimes(1);
    expect(f.list).toHaveBeenCalled();
  });
});

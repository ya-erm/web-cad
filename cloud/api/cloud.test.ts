import { describe, it, expect, vi } from 'vitest';
import { createCloudHandler } from './cloud.mjs';
import { CloudError } from './cloud-store.mjs';
import { createCloudStorage } from './cloud-storage.mjs';
import { ListObjectsV2Command, S3Client } from './vendor.mjs';
import { APP_ORIGIN, SESSION_COOKIE } from './auth.mjs';
const ctx = { token: { access_token: 'private-iam-token' } };
function setup() {
  const db = {
    authenticate: vi.fn(async () => 'owner'),
    version: vi.fn(async () => 'v2'),
    list: vi.fn(async () => ({ folders: [], documents: [] })),
    document: vi.fn(async () => null),
    folder: vi.fn(async () => {}),
    prepare: vi.fn(async () => {}),
    pending: vi.fn(async () => ({ id: 'upload', documentId: 'doc', expectedRevision: '' })),
    beginSeal: vi.fn(async () => null),
    finishSeal: vi.fn(async () => {}),
    commit: vi.fn(async () => ({ id: 'doc', revision: 'upload' })),
    move: vi.fn(async () => {}),
    beginPurge: vi.fn(async () => true),
    finishPurge: vi.fn(async () => {}),
    cleaned: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const objects = {
    prepare: vi.fn(async () => ({ projectUrl: 'signed-upload', thumbnailUrl: null })),
    seal: vi.fn(async () => {}),
    removeRetired: vi.fn(async () => {}),
    download: vi.fn(async () => 'signed-download'),
    snapshots: vi.fn(async () => [] as { documentId: string; revision: string; bytes: number; modified: number }[]),
    deleteSnapshot: vi.fn(async () => {}),
    deleteDocument: vi.fn(async () => {}),
    close: vi.fn(),
  };
  const store = vi.fn(async () => db);
  const tokens = { authenticate: vi.fn(async () => ({ userId: 'owner', scopes: ['read', 'write'] })), close: vi.fn(async () => {}) };
  const tokenStore = vi.fn(async () => tokens);
  // The mock models only the fields used by each test.
  const handle = createCloudHandler({ store: store as never, storage: (() => objects) as never, tokenStore: tokenStore as never });
  const request = (path: string, body?: object, origin = APP_ORIGIN) =>
    handle(
      {
        path,
        httpMethod: body ? 'POST' : 'GET',
        headers: { Origin: origin, Cookie: `${SESSION_COOKIE}=${'a'.repeat(43)}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      },
      ctx,
    );
  return { db, objects, store, tokens, tokenStore, handle, request };
}
describe('cloud API ownership and publication', () => {
  it('rejects anonymous requests before touching data', async () => {
    const s = setup();
    expect((await s.handle({ path: '/cloud/list', httpMethod: 'GET' }, ctx)).statusCode).toBe(401);
    expect(s.store).not.toHaveBeenCalled();
  });
  it.each(['https://evil.test', ''])('requires the application Origin for mutations (%s)', async (origin) => {
    const s = setup();
    expect((await s.request('/cloud/folder', { id: 'folder', name: 'Parts', parentId: '' }, origin)).statusCode).toBe(403);
    expect(s.store).not.toHaveBeenCalled();
  });
  it('uses the session owner, ignoring any user ID supplied by a client', async () => {
    const s = setup();
    expect((await s.request('/cloud/folder', { id: 'folder', name: 'Parts', parentId: '', userId: 'victim' })).statusCode).toBe(200);
    expect(s.db.folder.mock.calls[0][0]).toBe('owner');
  });
  it('returns 404 for a document outside the owner partition', async () => {
    const s = setup();
    expect((await s.request('/cloud/open', { id: 'foreign' })).statusCode).toBe(404);
    expect(s.objects.download).not.toHaveBeenCalled();
  });
  it('validates file limits before granting an upload URL', async () => {
    const s = setup();
    const body = {
      documentId: 'doc',
      name: 'Doc',
      folderId: '',
      expectedRevision: '',
      size: 20 * 1024 * 1024 + 1,
      thumbnailSize: 0,
      hash: 'a'.repeat(64),
    };
    expect((await s.request('/cloud/prepare', body)).statusCode).toBe(400);
    expect(s.objects.prepare).not.toHaveBeenCalled();
  });
  it('does not publish incomplete uploads', async () => {
    const s = setup();
    s.objects.seal.mockRejectedValue(new CloudError(409, 'upload_incomplete'));
    expect((await s.request('/cloud/commit', { uploadId: 'upload' })).statusCode).toBe(409);
    expect(s.db.commit).not.toHaveBeenCalled();
  });
  it('publishes only after sealing objects out of the writable upload prefix', async () => {
    const s = setup();
    expect((await s.request('/cloud/commit', { uploadId: 'upload' })).statusCode).toBe(200);
    expect(s.objects.seal.mock.invocationCallOrder[0]).toBeLessThan(s.db.commit.mock.invocationCallOrder[0]);
  });
  it('rejects expired sessions and redacts storage errors', async () => {
    const s = setup();
    s.db.authenticate.mockResolvedValueOnce(null as never);
    expect((await s.request('/cloud/list')).statusCode).toBe(401);
    s.db.list.mockRejectedValueOnce(new Error('SECRET-SIGNED-URL'));
    const r = await s.request('/cloud/list');
    expect(r.statusCode).toBe(503);
    expect(r.body).not.toContain('SECRET');
    expect(s.db.close).toHaveBeenCalled();
  });
  it('requires a metadata baseline when updating an existing snapshot', async () => {
    const s = setup();
    const r = await s.request('/cloud/prepare', {
      documentId: 'doc',
      name: 'Doc',
      folderId: '',
      expectedRevision: 'r1',
      size: 10,
      thumbnailSize: 0,
      hash: 'a'.repeat(64),
      thumbnailHash: '',
    });
    expect(r.statusCode).toBe(400);
    expect(s.objects.prepare).not.toHaveBeenCalled();
  });
  it('does not publish a snapshot over a concurrent rename or move', async () => {
    const s = setup();
    s.db.beginSeal.mockRejectedValue(new CloudError(409, 'revision_conflict'));
    expect((await s.request('/cloud/commit', { uploadId: 'upload' })).statusCode).toBe(409);
    expect(s.objects.seal).not.toHaveBeenCalled();
  });
  it('rejects invalid document names before changing metadata', async () => {
    const s = setup();
    expect((await s.request('/cloud/document', { id: 'doc', revision: 'r1', modified: 1, folderId: '', name: '../name' })).statusCode).toBe(
      400,
    );
    expect(s.db.move).not.toHaveBeenCalled();
  });
  it('adds all stored snapshot bytes to the owner’s usage', async () => {
    const s = setup();
    s.objects.snapshots.mockResolvedValue([
      { documentId: 'doc', revision: 'new', bytes: 120, modified: 2 },
      { documentId: 'doc', revision: 'old', bytes: 40, modified: 1 },
      { documentId: 'second', revision: 'v1', bytes: 75, modified: 2 },
    ]);
    const result = await s.request('/cloud/storage', { action: 'usage', userId: 'other' });
    expect(s.objects.snapshots).toHaveBeenCalledWith('owner');
    expect(JSON.parse(result.body)).toEqual({ bytes: 235, documents: { doc: { bytes: 160, snapshots: 2 }, second: { bytes: 75, snapshots: 1 } } });
    expect(s.db.list).not.toHaveBeenCalled();
    expect(s.objects.download).not.toHaveBeenCalled();
  });
  it('returns sortable metadata for stored documents without collecting retired snapshots', async () => {
    const s = setup();
    const model = { id: 'doc', name: 'Model', modified: 9, trashed: 10, thumbnailSize: 3 };
    s.db.list.mockResolvedValue({ folders: [], documents: [model] } as never);
    s.objects.snapshots.mockResolvedValue([
      { documentId: 'doc', revision: 'r2', bytes: 60, modified: 8 },
      { documentId: 'doc', revision: 'r1', bytes: 40, modified: 3 },
      { documentId: 'orphan', revision: 'r1', bytes: 20, modified: 2 },
    ]);
    const result = await s.request('/cloud/storage', { action: 'usage', includeMetadata: true });
    expect(s.db.list).toHaveBeenCalledWith('owner');
    expect(s.objects.removeRetired).not.toHaveBeenCalled();
    expect(s.objects.download).toHaveBeenCalledExactlyOnceWith('owner', model, true);
    expect(JSON.parse(result.body)).toEqual({ bytes: 120, documents: {
      doc: { bytes: 100, snapshots: 2, name: 'Model', modified: 9, trashed: true, thumbnailUrl: 'signed-download' },
      orphan: { bytes: 20, snapshots: 1, name: null, modified: 2, trashed: false, thumbnailUrl: null },
    } });
    s.objects.download.mockRejectedValueOnce(new Error('signing failed'));
    const fallback = await s.request('/cloud/storage', { action: 'usage', includeMetadata: true });
    expect(fallback.statusCode).toBe(200);
    expect(JSON.parse(fallback.body).documents.doc.thumbnailUrl).toBeNull();
  });
  it('checks ownership and the expected revision, and allows immediate deletion of a replaced snapshot', async () => {
    const s = setup();
    const remove = (revision: string, expectedRevision = 'head') => s.request('/cloud/storage', { action: 'delete', id: 'doc', revision, expectedRevision });
    expect((await remove('old')).statusCode).toBe(404);
    s.db.document.mockResolvedValue({ revision: 'head', retired: [{ revision: 'old' }] } as never);
    expect((await remove('head')).statusCode).toBe(409);
    expect((await remove('old', 'stale')).statusCode).toBe(409);
    const now = Date.now();
    s.objects.snapshots.mockResolvedValue([
      { documentId: 'doc', revision: 'head', bytes: 20, modified: now },
      { documentId: 'doc', revision: 'pending', bytes: 5, modified: now },
      { documentId: 'doc', revision: 'old', bytes: 10, modified: now },
      { documentId: 'doc', revision: 'legacy', bytes: 8, modified: 1 },
    ]);
    const snapshots = await s.request('/cloud/storage', { action: 'snapshots', id: 'doc' });
    const byRevision = Object.fromEntries(JSON.parse(snapshots.body).snapshots.map((snapshot: {
      revision: string; deletableAfter: number | null;
    }) => [snapshot.revision, snapshot.deletableAfter]));
    expect(byRevision.head).toBeNull();
    expect(byRevision.pending).toBeGreaterThan(now);
    expect(byRevision.legacy).toBeLessThan(now);
    expect(byRevision.old).toBe(0);
    expect((await remove('pending')).statusCode).toBe(409);
    expect(s.objects.deleteSnapshot).not.toHaveBeenCalled();
    expect((await remove('old')).statusCode).toBe(200);
    expect(s.objects.deleteSnapshot).toHaveBeenCalledExactlyOnceWith('owner', 'doc', 'old');
    expect(s.db.cleaned).toHaveBeenCalledExactlyOnceWith('owner', 'doc', ['old'], expect.any(AbortSignal), { includePrevious: true });
  });
});

it('counts only exact snapshot object keys under the owner prefix across storage pages', async () => {
  const send = vi.spyOn(S3Client.prototype, 'send')
    .mockResolvedValueOnce({ IsTruncated: true, NextContinuationToken: 'next', Contents: [
      { Key: 'documents/owner/doc/rev/project.gz', Size: 73, LastModified: new Date(10) },
      { Key: 'documents/other/doc/rev/project.gz', Size: 10000 },
      { Key: 'documents/owner/doc/rev/other', Size: 10000 },
    ] })
    .mockResolvedValueOnce({ Contents: [
      { Key: 'documents/owner/doc/rev/thumbnail', Size: 7, LastModified: new Date(20) },
    ] });
  const storage = createCloudStorage('test-bucket', 'unused', AbortSignal.timeout(2000));
  try {
    expect(await storage.snapshots('owner', 'doc')).toEqual([{ documentId: 'doc', revision: 'rev', bytes: 80, modified: 20 }]);
    const commands = send.mock.calls.map(([command]) => (command as ListObjectsV2Command).input);
    expect(commands).toEqual([
      { Bucket: 'test-bucket', Prefix: 'documents/owner/doc/', ContinuationToken: undefined },
      { Bucket: 'test-bucket', Prefix: 'documents/owner/doc/', ContinuationToken: 'next' },
    ]);
  } finally {
    storage.close();
    send.mockRestore();
  }
});

it('purges every archive and preview under exactly one document prefix, accepting already absent files', async () => {
  const send = vi.spyOn(S3Client.prototype, 'send').mockResolvedValueOnce({ Contents: [
    { Key: 'documents/owner/doc/current/project.gz', Size: 70 },
    { Key: 'documents/owner/doc/old/thumbnail', Size: 10 },
    { Key: 'documents/owner/doc-other/current/project.gz', Size: 50 },
    { Key: 'documents/other/doc/current/project.gz', Size: 30 },
  ] });
  const remove = vi.fn(async (_url: string, _request: RequestInit) => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', remove);
  const storage = createCloudStorage('test-bucket', 'unused', AbortSignal.timeout(2000));
  try {
    await storage.deleteDocument('owner', 'doc');
    expect(remove.mock.calls.map(([url, request]) => [url, request.method]).sort()).toEqual([
      ['https://storage.yandexcloud.net/test-bucket/documents/owner/doc/current/project.gz', 'DELETE'],
      ['https://storage.yandexcloud.net/test-bucket/documents/owner/doc/current/thumbnail', 'DELETE'],
      ['https://storage.yandexcloud.net/test-bucket/documents/owner/doc/old/project.gz', 'DELETE'],
      ['https://storage.yandexcloud.net/test-bucket/documents/owner/doc/old/thumbnail', 'DELETE'],
    ]);
  } finally {
    storage.close();
    vi.unstubAllGlobals();
    send.mockRestore();
  }
});

describe('cloud trash contract', () => {
  const purge = { action: 'purge', id: 'doc', revision: 'r1', modified: 10, expectedUserId: 'owner' };
  it('pins the owner’s trashed revision and clears storage before acknowledging deletion', async () => {
    const s = setup();
    expect((await s.request('/cloud/document', purge)).statusCode).toBe(200);
    expect(s.db.beginPurge).toHaveBeenCalledExactlyOnceWith('owner', purge);
    expect(s.objects.deleteDocument).toHaveBeenCalledExactlyOnceWith('owner', 'doc');
    expect(s.db.beginPurge.mock.invocationCallOrder[0]).toBeLessThan(s.objects.deleteDocument.mock.invocationCallOrder[0]);
    expect(s.objects.deleteDocument.mock.invocationCallOrder[0]).toBeLessThan(s.db.finishPurge.mock.invocationCallOrder[0]);
    expect(s.db.finishPurge).toHaveBeenCalledExactlyOnceWith('owner', 'doc', 'r1');
  });
  it('leaves a failed purge resumable and does not touch another account or accept a bearer token', async () => {
    const s = setup();
    expect((await s.request('/cloud/document', { ...purge, expectedUserId: 'other' })).statusCode).toBe(409);
    expect((await s.handle(bearerEvent('/cloud/document', purge), ctx)).statusCode).toBe(403);
    expect(s.db.beginPurge).not.toHaveBeenCalled();
    s.objects.deleteDocument.mockRejectedValueOnce(new Error('storage failure'));
    expect((await s.request('/cloud/document', purge)).statusCode).toBe(503);
    expect(s.db.finishPurge).not.toHaveBeenCalled();
    expect((await s.request('/cloud/document', purge)).statusCode).toBe(200);
    s.db.beginPurge.mockResolvedValueOnce(false);
    expect((await s.request('/cloud/document', purge)).statusCode).toBe(200);
    expect(s.objects.deleteDocument).toHaveBeenCalledTimes(2);
  });
  it('does not issue a download URL for a trashed snapshot', async () => {
    const s = setup();
    s.db.document.mockResolvedValue({ id: 'doc', trashed: 1 } as never);
    expect((await s.request('/cloud/open', { id: 'doc' })).statusCode).toBe(410);
    expect(s.objects.download).not.toHaveBeenCalled();
  });
  it('requires a boolean trash flag and keeps CAS and owner scoping for restore', async () => {
    const s = setup();
    const body = { id: 'doc', folderId: '', revision: 'revision', modified: 1 };
    expect((await s.request('/cloud/document', { ...body, trashed: 'yes' })).statusCode).toBe(400);
    expect(s.db.move).not.toHaveBeenCalled();
    expect((await s.request('/cloud/document', { ...body, trashed: false })).statusCode).toBe(200);
    expect(s.db.move.mock.calls[0]).toEqual(['owner', { ...body, trashed: false }]);
  });
});

describe('automatic upload ownership and cleanup budget', () => {
  const body = {
    documentId: 'doc',
    name: 'Doc',
    folderId: '',
    expectedRevision: '',
    size: 10,
    thumbnailSize: 0,
    hash: 'a'.repeat(64),
    thumbnailHash: '',
  };
  it('rejects a changed account before granting direct upload links', async () => {
    const s = setup();
    expect((await s.request('/cloud/prepare', { ...body, auto: true, expectedUserId: 'other-owner' })).statusCode).toBe(409);
    expect(s.db.prepare).not.toHaveBeenCalled();
    expect(s.objects.prepare).not.toHaveBeenCalled();
  });
  it.each(['/cloud/folder', '/cloud/document'])('also guards session changes before %s mutations', async (path) => {
    const s = setup();
    const response = await s.request(path, {
      id: 'folder',
      name: 'Name',
      parentId: '',
      folderId: '',
      revision: 'r',
      modified: 1,
      expectedUserId: 'other-owner',
    });
    expect(response.statusCode).toBe(409);
    expect(s.db.folder).not.toHaveBeenCalled();
    expect(s.db.move).not.toHaveBeenCalled();
  });
  it.each([{ auto: 'yes' }, { expectedUserId: 12 }])('rejects invalid automatic upload fields (%j)', async (extra) => {
    const s = setup();
    expect((await s.request('/cloud/prepare', { ...body, ...extra })).statusCode).toBe(400);
    expect(s.objects.prepare).not.toHaveBeenCalled();
  });
  it('returns the canonical folder record without changing delete responses', async () => {
    const s = setup();
    const canonical = { id: 'folder', name: 'Parts', parentId: '', created: 1, modified: 2 };
    s.db.folder.mockResolvedValueOnce(canonical as never);
    const saved = await s.request('/cloud/folder', { id: 'folder', name: 'Parts', parentId: '', expectedUserId: 'owner' });
    expect(JSON.parse(saved.body)).toEqual({ ok: true, folder: canonical });
    const removed = await s.request('/cloud/folder', { id: 'folder', remove: true, expectedUserId: 'owner' });
    expect(JSON.parse(removed.body)).toEqual({ ok: true });
  });
  it('gives a finite retry hint when cleanup backlog blocks automatic upload', async () => {
    const s = setup();
    s.db.prepare.mockRejectedValue(new CloudError(429, 'storage_cleanup_pending'));
    const response = await s.request('/cloud/prepare', { ...body, auto: true, expectedUserId: 'owner' });
    expect(response.statusCode).toBe(429);
    expect(response.headers['Retry-After']).toBe('60');
    expect(JSON.parse(response.body).retryAfter).toBe(60);
  });
  it('returns successful lists even when cleanup fails and keeps internal history private', async () => {
    const s = setup();
    const doc = {
      id: 'doc',
      revision: 'current',
      thumbnailSize: 0,
      retired: [
        { revision: 'previous', retiredAt: 0 },
        { revision: 'old', retiredAt: 0 },
      ],
    };
    s.db.list.mockResolvedValue({ folders: [], documents: [doc] } as never);
    s.db.document.mockResolvedValue(doc as never);
    s.objects.removeRetired.mockRejectedValue(new Error('secret object URL'));
    const response = await s.request('/cloud/list');
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body).documents[0].retired).toBeUndefined();
    expect(s.db.cleaned).not.toHaveBeenCalled();
    expect(response.body).not.toContain('secret');
  });
});

const bearerToken = 'wcad_pat_v1.aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.' + 'a'.repeat(43);
function bearerEvent(path: string, body?: object, authorization = 'Bearer ' + bearerToken) {
  return {
    path,
    httpMethod: body ? 'POST' : 'GET',
    headers: { Authorization: authorization, 'Content-Type': 'application/json', Cookie: `${SESSION_COOKIE}=${'a'.repeat(43)}` },
    body: body ? JSON.stringify(body) : undefined,
  };
}
describe('headless scoped bearer cloud access', () => {
  it('checks the authenticated library marker before listing or signing downloads', async () => {
    const s = setup();
    const check = (since: string) => s.handle({ ...bearerEvent('/cloud/list'), queryStringParameters: { since } }, ctx);
    expect(JSON.parse((await check('v2')).body)).toEqual({ userId: 'owner', version: 'v2', unchanged: true });
    expect(s.db.version).toHaveBeenCalledWith('owner');
    expect(s.db.list).not.toHaveBeenCalled();
    expect(JSON.parse((await check('v1')).body).documents).toEqual([]);
    expect(s.db.list).toHaveBeenCalledOnce();
  });
  it('uses only the token owner without requiring Origin or trusting cookies/body owner', async () => {
    const s = setup();
    const result = await s.handle(bearerEvent('/cloud/list'), ctx);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body).userId).toBe('owner');
    expect(s.db.list).toHaveBeenCalledWith('owner');
    expect(s.db.authenticate).not.toHaveBeenCalled();
    expect(s.tokens.authenticate).toHaveBeenCalledWith(bearerToken, expect.any(Number));
    expect(s.tokens.close).toHaveBeenCalledOnce();
    expect((await s.handle(bearerEvent('/cloud/folder', { id: 'f', name: 'Parts', parentId: '', userId: 'victim' }), ctx)).statusCode).toBe(
      200,
    );
    expect(s.db.folder.mock.calls[0][0]).toBe('owner');
  });
  it.each(['/cloud/prepare', '/cloud/commit', '/cloud/folder', '/cloud/document'])(
    'blocks read-only token on %s before cloud data/storage access',
    async (path) => {
      const s = setup();
      s.tokens.authenticate.mockResolvedValue({ userId: 'owner', scopes: ['read'] });
      const result = await s.handle(bearerEvent(path, {}), ctx);
      expect(result.statusCode).toBe(403);
      expect(JSON.parse(result.body).error).toBe('insufficient_scope');
      expect(s.store).not.toHaveBeenCalled();
      expect(s.objects.prepare).not.toHaveBeenCalled();
      expect(s.objects.seal).not.toHaveBeenCalled();
      expect(s.db.folder).not.toHaveBeenCalled();
    },
  );
  it('allows read-only list and POST open but keeps cross-account reads hidden', async () => {
    const s = setup();
    s.tokens.authenticate.mockResolvedValue({ userId: 'owner', scopes: ['read'] });
    expect((await s.handle(bearerEvent('/cloud/list'), ctx)).statusCode).toBe(200);
    expect((await s.handle(bearerEvent('/cloud/open', { id: 'foreign' }), ctx)).statusCode).toBe(404);
    expect(s.db.document).toHaveBeenCalledWith('owner', 'foreign');
    expect(s.objects.download).not.toHaveBeenCalled();
    s.db.document.mockResolvedValue({ id: 'owned', thumbnailSize: 0 } as never);
    expect((await s.handle(bearerEvent('/cloud/open', { id: 'owned' }), ctx)).statusCode).toBe(200);
    expect(s.objects.download).toHaveBeenCalledWith('owner', expect.objectContaining({ id: 'owned' }));
  });
  it.each(['', 'Basic anything', 'Bearer malformed'])('never falls back to valid cookies for invalid Authorization %s', async (value) => {
    const s = setup();
    expect((await s.handle(bearerEvent('/cloud/list', undefined, value), ctx)).statusCode).toBe(401);
    expect(s.store).not.toHaveBeenCalled();
    expect(s.tokenStore).not.toHaveBeenCalled();
  });
  it('rejects expired/revoked/wrong-secret tokens without session fallback', async () => {
    const s = setup();
    s.tokens.authenticate.mockResolvedValue(null as never);
    expect((await s.handle(bearerEvent('/cloud/list'), ctx)).statusCode).toBe(401);
    expect(s.store).not.toHaveBeenCalled();
    expect(s.db.authenticate).not.toHaveBeenCalled();
    expect(s.tokens.close).toHaveBeenCalledOnce();
  });
  it('applies expected account guard to bearer mutations before writing', async () => {
    const s = setup();
    expect(
      (await s.handle(bearerEvent('/cloud/folder', { id: 'f', name: 'Parts', parentId: '', expectedUserId: 'different' }), ctx)).statusCode,
    ).toBe(409);
    expect(s.db.folder).not.toHaveBeenCalled();
  });
  it('retains Origin protections for browser bearer calls and cookie writes', async () => {
    const s = setup(),
      event = bearerEvent('/cloud/list');
    event.headers = { ...event.headers, Origin: 'https://evil.test' } as typeof event.headers;
    expect((await s.handle(event, ctx)).statusCode).toBe(403);
    expect(s.tokenStore).not.toHaveBeenCalled();
    expect((await s.request('/cloud/folder', { id: 'f', name: 'Parts', parentId: '' }, '')).statusCode).toBe(403);
  });
});

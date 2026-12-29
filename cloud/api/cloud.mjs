import { apiAuthorization } from './newapi-token.mjs';
import { createApiTokenStore } from './newapi-token-store.mjs';
import { randomUUID } from 'node:crypto';
import { createCloudStore, CloudError, retiredCandidates, CLOUD_UPLOAD_TTL_MS } from './cloud-store.mjs';
import { createCloudStorage } from './cloud-storage.mjs';
import { APP_ORIGIN, SESSION_COOKIE, header, cookie } from './auth.mjs';
import { hashSecret } from './yandex.mjs';
export const CLOUD_ROUTES = new Map([
  ['/cloud/list', 'GET'],
  ['/cloud/folder', 'POST'],
  ['/cloud/prepare', 'POST'],
  ['/cloud/commit', 'POST'],
  ['/cloud/open', 'POST'],
  ['/cloud/document', 'POST'],
  ['/cloud/storage', 'POST'],
]);
// An object without publication history could still belong to a pending upload.
const UNCONFIRMED_SNAPSHOT_GRACE_MS = CLOUD_UPLOAD_TTL_MS + 60000;
const ID = /^[A-Za-z0-9_-]{1,100}$/;
/** @param {any} value */
const id = (value) => typeof value === 'string' && ID.test(value);
/** @param {any} value */
const folder = (value) => value === '' || id(value);
/** @param {any} value */
const name = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !/[\\/\u0000-\u001f]/.test(value);
/** Internal object references are never part of the browser protocol. @param {any} document */
function publicDocument(document) {
  if (!document) return document;
  const { retired, purgeRequestedModified, ...result } = document;
  return result;
}
/** Cleanup is bounded and optional: it cannot turn a successful read/save into an error.
 * @param {Awaited<ReturnType<typeof createCloudStore>>} db @param {ReturnType<typeof createCloudStorage>} objects
 * @param {string} user @param {any[]} documents @param {AbortSignal} signal */
export async function collectRetired(db, objects, user, documents, signal) {
  const cleanupSignal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  const candidates = documents
    .flatMap((document) => retiredCandidates(document).map((snapshot) => ({ id: document.id, revision: snapshot.revision })))
    .slice(0, 2);
  for (const candidate of candidates) {
    if (cleanupSignal.aborted) return;
    try {
      // Recheck after listing: a concurrent rename/upload must not be overwritten by the acknowledgement.
      const latest = await db.document(user, candidate.id, cleanupSignal);
      const snapshot = retiredCandidates(latest).find((entry) => entry.revision === candidate.revision);
      if (!snapshot || latest.deleting) continue;
      await objects.removeRetired(user, latest, snapshot, cleanupSignal);
      await db.cleaned(user, latest.id, [snapshot.revision], cleanupSignal);
    } catch {
      /* Keep metadata for a later retry. Do not log SDK errors or private object names. */
    }
  }
}

/** @param {{store?: typeof createCloudStore, storage?: typeof createCloudStorage, tokenStore?: typeof createApiTokenStore}} dependencies */
export function createCloudHandler({ store = createCloudStore, storage = createCloudStorage, tokenStore = createApiTokenStore } = {}) {
  /** @param {import('./auth.mjs').AuthEvent & {body?: string, isBase64Encoded?: boolean}} event @param {{token?:{access_token?: string}}} context */
  return async (event, context) => {
    const origin = header(event, 'origin'),
      method = event.httpMethod;
    /** @type {Record<string,string>} */
    const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Origin' };
    if (origin === APP_ORIGIN) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
    }
    /** @param {number} statusCode @param {any} body */
    const respond = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body), isBase64Encoded: false });
    const expected = CLOUD_ROUTES.get(event.path ?? '');
    if (!expected) return respond(404, { error: 'not_found' });
    if (method === 'OPTIONS') {
      if (origin !== APP_ORIGIN || header(event, 'access-control-request-method') !== expected)
        return respond(403, { error: 'origin_not_allowed' });
      Object.assign(headers, {
        'Access-Control-Allow-Methods': expected,
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Max-Age': '600',
      });
      return { ...respond(204, {}), body: '' };
    }
    if (method !== expected) return respond(405, { error: 'method_not_allowed' });
    const authorization = apiAuthorization(event);
    if (authorization.present && !authorization.token) return respond(401, { error: 'invalid_api_token' });
    if ((origin && origin !== APP_ORIGIN) || (!authorization.present && method === 'POST' && origin !== APP_ORIGIN))
      return respond(403, { error: 'origin_not_allowed' });
    const secret = cookie(event, SESSION_COOKIE);
    if (!authorization.present && !secret) return respond(401, { error: 'sign_in_required' });
    if (!context.token?.access_token) return respond(503, { error: 'service_credentials_unavailable' });
    /** @type {Awaited<ReturnType<typeof createCloudStore>>|undefined} */ let db;
    /** @type {ReturnType<typeof createCloudStorage>|undefined} */ let objects;
    try {
      /** @type {any} */ let input = {};
      if (method === 'POST') {
        if (header(event, 'content-type').split(';')[0] !== 'application/json') return respond(415, { error: 'json_required' });
        const body = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString('utf8') : (event.body ?? '');
        if (Buffer.byteLength(body) > 8192) return respond(413, { error: 'request_too_large' });
        try {
          input = JSON.parse(body);
        } catch {
          return respond(400, { error: 'invalid_request' });
        }
        if (
          !input ||
          typeof input !== 'object' ||
          Array.isArray(input) ||
          (input.expectedUserId !== undefined && !id(input.expectedUserId))
        )
          return respond(400, { error: 'invalid_request' });
      }
      const signal = AbortSignal.timeout(12000);
      let user;
      if (authorization.token) {
        const tokens = await tokenStore(process.env.YDB_CONNECTION_STRING ?? '', context.token.access_token, signal);
        try {
          const identity = await tokens.authenticate(authorization.token, Date.now());
          if (!identity) return respond(401, { error: 'invalid_api_token' });
          if ((event.path === '/cloud/storage' && input.action === 'delete') || (event.path === '/cloud/document' && input.action === 'purge'))
            return respond(403, { error: 'session_required' });
          const scope = event.path === '/cloud/list' || event.path === '/cloud/open' || event.path === '/cloud/storage' ? 'read' : 'write';
          if (!identity.scopes.includes(scope)) return respond(403, { error: 'insufficient_scope' });
          user = identity.userId;
        } finally {
          await tokens.close();
        }
        db = await store(process.env.YDB_CONNECTION_STRING ?? '', context.token.access_token, signal);
      } else {
        db = await store(process.env.YDB_CONNECTION_STRING ?? '', context.token.access_token, signal);
        user = await db.authenticate(hashSecret(/** @type {string} */ (secret)));
      }
      if (!user) return respond(401, { error: 'sign_in_required' });
      if (input.expectedUserId !== undefined && input.expectedUserId !== user) return respond(409, { error: 'account_changed' });
      const objectStorage = storage(process.env.S3_BUCKET ?? '', context.token.access_token, signal);
      objects = objectStorage;
      switch (event.path) {
        case '/cloud/list': {
          const since = event.queryStringParameters?.since;
          if (since && id(since) && since === await db.version(user))
            return respond(200, { userId: user, version: since, unchanged: true });
          const result = await db.list(user);
          await collectRetired(db, objects, user, result.documents, signal);
          const documents = await Promise.all(
            result.documents.map(async (d) => ({
              ...publicDocument(d),
              thumbnailUrl: d.thumbnailSize ? await objectStorage.download(user, d, true) : null,
            })),
          );
          return respond(200, { userId: user, version: result.version, folders: result.folders, documents, deletedDocuments: result.deletedDocuments });
        }
        case '/cloud/folder': {
          if (!id(input.id) || (!input.remove && (!name(input.name) || !folder(input.parentId))))
            return respond(400, { error: 'invalid_request' });
          const savedFolder = await db.folder(user, { ...input, name: input.name?.trim() });
          return respond(200, { ok: true, ...(savedFolder ? { folder: savedFolder } : {}) });
        }
        case '/cloud/document':
          if (input.action === 'purge') {
            if (!id(input.id) || !id(input.revision) || !Number.isSafeInteger(input.modified) || !id(input.expectedUserId))
              return respond(400, { error: 'invalid_request' });
            if (await db.beginPurge(user, input)) {
              await objectStorage.deleteDocument(user, input.id);
              await db.finishPurge(user, input.id, input.revision);
            }
            return respond(200, { ok: true });
          }
          if (
            !id(input.id) ||
            !folder(input.folderId) ||
            !id(input.revision) ||
            !Number.isSafeInteger(input.modified) ||
            (input.name !== undefined && !name(input.name)) ||
            (input.trashed !== undefined && typeof input.trashed !== 'boolean')
          )
            return respond(400, { error: 'invalid_request' });
          return respond(200, { document: publicDocument(await db.move(user, input)) });
        case '/cloud/prepare': {
          if (
            !id(input.documentId) ||
            (input.auto !== undefined && typeof input.auto !== 'boolean') ||
            !name(input.name) ||
            !folder(input.folderId) ||
            !(input.expectedRevision === '' || id(input.expectedRevision)) ||
            (input.expectedRevision !== '' && !Number.isSafeInteger(input.expectedModified)) ||
            !Number.isSafeInteger(input.size) ||
            input.size < 1 ||
            input.size > 20 * 1024 * 1024 ||
            !Number.isSafeInteger(input.thumbnailSize) ||
            input.thumbnailSize < 0 ||
            input.thumbnailSize > 1024 * 1024 ||
            !/^[a-f0-9]{64}$/.test(input.hash) ||
            (input.thumbnailSize && !/^[a-f0-9]{64}$/.test(input.thumbnailHash))
          )
            return respond(400, { error: 'invalid_request' });
          const upload = { ...input, id: randomUUID(), name: input.name.trim() };
          try {
            await db.prepare(user, upload);
          } catch (error) {
            if (!(error instanceof CloudError) || error.message !== 'storage_cleanup_pending' || input.auto !== true) throw error;
            // The first transaction rejected before inserting upload metadata. A bounded cleanup can unblock this retry.
            const current = await db.document(user, input.documentId);
            if (current) await collectRetired(db, objects, user, [current], signal);
            await db.prepare(user, upload);
          }
          return respond(200, { userId: user, uploadId: upload.id, ...(await objects.prepare(user, upload)) });
        }
        case '/cloud/commit': {
          if (!id(input.uploadId)) return respond(400, { error: 'invalid_request' });
          const pending = await db.pending(user, input.uploadId);
          const lease = randomUUID();
          const current = await db.beginSeal(user, pending, lease);
          if (current) {
            await collectRetired(db, objects, user, [current], signal);
            return respond(200, { document: publicDocument(current) });
          }
          let document;
          try {
            await objects.seal(user, pending);
            document = await db.commit(user, pending);
          } finally {
            if (!signal.aborted) await db.finishSeal(user, pending.documentId, lease).catch(() => {});
          }
          await collectRetired(db, objects, user, [document], signal);
          return respond(200, { document: publicDocument(document) });
        }
        case '/cloud/open': {
          if (!id(input.id)) return respond(400, { error: 'invalid_request' });
          const document = await db.document(user, input.id);
          if (!document || document.deleted) return respond(404, { error: 'document_not_found' });
          if (document.trashed) return respond(410, { error: 'document_trashed' });
          return respond(200, {
            userId: user,
            document: publicDocument(document),
            url: await objects.download(user, document),
            thumbnailUrl: document.thumbnailSize ? await objects.download(user, document, true) : null,
          });
        }
        case '/cloud/storage': {
          if (input.action === 'usage') {
            if (input.includeMetadata !== undefined && typeof input.includeMetadata !== 'boolean')
              return respond(400, { error: 'invalid_request' });
            const [snapshots, library] = await Promise.all([
              objectStorage.snapshots(user),
              input.includeMetadata ? db.list(user) : null,
            ]);
            const metadata = new Map(library?.documents.map((doc) => [doc.id, doc]));
            /** @type {Map<string, { bytes: number, snapshots: number, modified: number }>} */
            const documents = new Map();
            let bytes = 0;
            for (const snapshot of snapshots) {
              bytes += snapshot.bytes;
              const entry = documents.get(snapshot.documentId) ?? { bytes: 0, snapshots: 0, modified: 0 };
              entry.bytes += snapshot.bytes;
              entry.snapshots++;
              entry.modified = Math.max(entry.modified, snapshot.modified);
              documents.set(snapshot.documentId, entry);
            }
            const entries = await Promise.all(Array.from(documents, async ([id, { bytes, snapshots, modified }]) => {
              const doc = metadata.get(id);
              const thumbnailUrl = doc?.thumbnailSize ? await objectStorage.download(user, doc, true).catch(() => null) : null;
              return [id, {
                bytes, snapshots,
                ...(input.includeMetadata ? { name: doc?.name ?? null, modified: doc?.modified ?? modified, trashed: !!doc?.trashed, thumbnailUrl } : {}),
              }];
            }));
            return respond(200, { bytes, documents: Object.fromEntries(entries) });
          }
          const deleting = input.action === 'delete';
          if (!id(input.id) || (!deleting && input.action !== 'snapshots') ||
            (deleting && (!id(input.revision) || !id(input.expectedRevision)))) return respond(400, { error: 'invalid_request' });
          const document = await db.document(user, input.id);
          if (!document || document.deleted) return respond(404, { error: 'document_not_found' });
          if (document.deleting) return respond(409, { error: 'document_deleting' });
          if (deleting && (document.revision !== input.expectedRevision || document.revision === input.revision))
            return respond(409, { error: 'revision_conflict' });

          const history = Array.isArray(document.retired) ? document.retired : [];
          const retired = new Set(history.map((/** @type {{revision: string} | null} */ entry) => entry?.revision));
          const snapshots = (await objectStorage.snapshots(user, input.id)).map(({ revision, bytes, modified }) => {
            const current = revision === document.revision;
            let deletableAfter = null;
            if (!current && retired.has(revision)) deletableAfter = 0;
            else if (!current && modified > 0) deletableAfter = modified + UNCONFIRMED_SNAPSHOT_GRACE_MS;
            return { revision, bytes, modified, current, deletableAfter };
          });
          if (!deleting) {
            snapshots.sort((a, b) => Number(b.current) - Number(a.current) || b.modified - a.modified);
            return respond(200, { revision: document.revision, snapshots });
          }
          const target = snapshots.find((snapshot) => snapshot.revision === input.revision);
          if (target) {
            if (target.deletableAfter === null || target.deletableAfter > Date.now())
              return respond(409, { error: 'snapshot_recent' });
            await objectStorage.deleteSnapshot(user, input.id, input.revision);
          }
          if (retired.has(input.revision))
            await db.cleaned(user, input.id, [input.revision], signal, { includePrevious: true });
          return respond(200, { ok: true });
        }
      }
      return respond(404, { error: 'not_found' });
    } catch (e) {
      if (e instanceof CloudError) {
        if (e.status === 429) headers['Retry-After'] = '60';
        return respond(e.status, { error: e.message, ...(e.status === 429 ? { retryAfter: 60 } : {}) });
      }
      return respond(503, { error: 'cloud_unavailable' });
    } finally {
      objects?.close();
      try {
        await db?.close();
      } catch {
        /* Never expose SDK errors or signed URLs. */
      }
    }
  };
}
export const cloudHandler = createCloudHandler();

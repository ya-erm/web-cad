import { S3Client, PutObjectCommand, GetObjectCommand, CopyObjectCommand, ListObjectsV2Command, getSignedUrl } from './vendor.mjs';
import { CloudError, retiredCandidates } from './cloud-store.mjs';

const snapshotObject = /^([a-zA-Z0-9_-]{1,100})\/([a-zA-Z0-9_-]{1,100})\/(project\.gz|thumbnail)$/;
/** @typedef {{ documentId: string, revision: string, bytes: number, modified: number }} StoredSnapshot */

/** @param {string} bucket @param {string} token @param {AbortSignal} signal */
export function createCloudStorage(bucket, token, signal) {
  const client = new S3Client({
    endpoint: 'https://storage.yandexcloud.net',
    region: 'ru-central1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: process.env.STORAGE_ACCESS_KEY_ID ?? '', secretAccessKey: process.env.STORAGE_SECRET_ACCESS_KEY ?? '' },
  });
  /** @param {string} user @param {any} upload @param {string} part @param {boolean} pending */
  const key = (user, upload, part, pending = false) =>
    `${pending ? 'uploads' : 'documents'}/${user}/${upload.documentId}/${upload.id}/${part}`;
  /** @param {string} object @param {string} method */
  const iam = async (object, method = 'HEAD') => {
    const response = await fetch(`https://storage.yandexcloud.net/${bucket}/${object}`, {
      method,
      headers: { Authorization: `Bearer ${token}` },
      signal,
      redirect: 'error',
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new CloudError(409, 'upload_incomplete');
    }
    return response;
  };
  const storage = {
    /** @param {string} user @param {any} upload */
    async prepare(user, upload) {
      const projectUrl = await getSignedUrl(
        client,
        new PutObjectCommand({ Bucket: bucket, Key: key(user, upload, 'project.gz', true), ContentLength: upload.size }),
        { expiresIn: 600 },
      );
      const thumbnailUrl = upload.thumbnailSize
        ? await getSignedUrl(
            client,
            new PutObjectCommand({ Bucket: bucket, Key: key(user, upload, 'thumbnail', true), ContentLength: upload.thumbnailSize }),
            { expiresIn: 600 },
          )
        : null;
      return { projectUrl, thumbnailUrl };
    },
    /** @param {string} user @param {any} upload */
    async seal(user, upload) {
      for (const [part, size] of [
        ['project.gz', upload.size],
        ['thumbnail', upload.thumbnailSize],
      ]) {
        if (!size) continue;
        const source = key(user, upload, /** @type {string} */ (part), true);
        const head = await iam(source);
        if (Number(head.headers.get('content-length')) !== size) throw new CloudError(409, 'upload_size_mismatch');
        // Copy out of the URL's writable prefix before publishing. Reusing the upload URL cannot alter the document.
        await client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: key(user, upload, /** @type {string} */ (part)),
            CopySource: `${bucket}/${source}`,
            CopySourceIfMatch: head.headers.get('etag') ?? undefined,
          }),
          { abortSignal: signal },
        );
      }
    },
    /** @param {string} user @param {any} doc @param {boolean} thumbnail */
    async download(user, doc, thumbnail = false) {
      return getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: key(user, { documentId: doc.id, id: doc.revision }, thumbnail ? 'thumbnail' : 'project.gz'),
        }),
        { expiresIn: 600 },
      );
    },
    /** Delete only an explicitly retired immutable revision; never list a prefix.
     * @param {string} user @param {any} doc @param {any} snapshot @param {AbortSignal} cleanupSignal */
    async removeRetired(user, doc, snapshot, cleanupSignal) {
      const valid = /^[A-Za-z0-9_-]{1,100}$/;
      if (!valid.test(user) || !valid.test(doc.id) || !retiredCandidates(doc).some((entry) => entry.revision === snapshot.revision))
        throw new CloudError(409, 'invalid_cleanup_snapshot');
      const parts = ['project.gz', ...(snapshot.thumbnailSize ? ['thumbnail'] : [])];
      await Promise.all(
        parts.map(async (part) => {
          const object = key(user, { documentId: doc.id, id: snapshot.revision }, part);
          const response = await fetch(`https://storage.yandexcloud.net/${bucket}/${object}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.any([signal, cleanupSignal]),
            redirect: 'error',
          });
          await response.body?.cancel();
          if (!response.ok && response.status !== 404) throw new CloudError(503, 'storage_cleanup_failed');
        }),
      );
    },
    /** @param {string} user @param {string} [documentId] @returns {Promise<StoredSnapshot[]>} */
    async snapshots(user, documentId) {
      const ownerPrefix = `documents/${user}/`;
      const prefix = documentId ? `${ownerPrefix}${documentId}/` : ownerPrefix;
      const snapshots = new Map();
      /** @type {string|undefined} */
      let cursor;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: cursor }), { abortSignal: signal });
        for (const object of page.Contents ?? []) {
          if (!object.Key?.startsWith(prefix) || object.Size === undefined) continue;
          const match = snapshotObject.exec(object.Key.slice(ownerPrefix.length));
          if (!match) continue;
          const [, documentId, revision] = match;
          const id = `${documentId}/${revision}`;
          const snapshot = snapshots.get(id) ?? { documentId, revision, bytes: 0, modified: 0 };
          snapshot.bytes += object.Size;
          snapshot.modified = Math.max(snapshot.modified, object.LastModified?.getTime() ?? 0);
          snapshots.set(id, snapshot);
        }
        cursor = page.IsTruncated ? page.NextContinuationToken : undefined;
        if (page.IsTruncated && !cursor) throw new Error('Object Storage did not return a continuation token');
      } while (cursor);
      return [...snapshots.values()];
    },
    /** @param {string} user @param {string} documentId @param {string} revision */
    async deleteSnapshot(user, documentId, revision) {
      // Delete the thumbnail first so a partial failure leaves the archive available for retry.
      for (const part of ['thumbnail', 'project.gz']) {
        const object = key(user, { documentId, id: revision }, part);
        const response = await fetch(`https://storage.yandexcloud.net/${bucket}/${object}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal, redirect: 'error',
        });
        await response.body?.cancel();
        if (!response.ok && response.status !== 404) throw new Error('Cloud snapshot deletion failed');
      }
    },
    /** @param {string} user @param {string} documentId */
    async deleteDocument(user, documentId) {
      const snapshots = await storage.snapshots(user, documentId);
      for (let index = 0; index < snapshots.length; index += 8) {
        await Promise.all(snapshots.slice(index, index + 8).map(({ revision }) => storage.deleteSnapshot(user, documentId, revision)));
      }
    },
    close() {
      client.destroy();
    },
  };
  return storage;
}

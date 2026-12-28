// Only the committed manifest is authoritative. The SQLite file is a disposable
// local materialization. An old VM cannot overwrite a newer generation.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const block = 256 * 1024;
const bucket = 'webcad-assistant';

export async function storage(credentials) {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = await import('./storage-sdk.mjs');
  const client = new S3Client({
    endpoint:'https://storage.yandexcloud.net', region:'ru-central1', forcePathStyle:true,
    requestChecksumCalculation:'WHEN_REQUIRED', responseChecksumValidation:'WHEN_REQUIRED',
    credentials:{accessKeyId:credentials.access_key.key_id,secretAccessKey:credentials.secret},
  });
  const send = (command) => client.send(command,{abortSignal:AbortSignal.timeout(30000)});
  const item = Key => ({Bucket:bucket,Key});
  return {
    async get(key) {
      const result = await send(new GetObjectCommand(item(key)));
      return {bytes:Buffer.from(await result.Body.transformToByteArray()),etag:result.ETag};
    },
    async put(key,Body,etag) {
      const result = await send(new PutObjectCommand({...item(key), Body,...(etag ? {IfMatch:etag} : {IfNoneMatch:'*'})}));
      if (!result.ETag) throw Error('Missing storage revision');
      return result.ETag;
    },
    async remove(key) { await send(new DeleteObjectCommand(item(key))); },
  };
}

function verify(bytes) {
  if (!bytes.length || bytes.subarray(0,15).toString() !== 'SQLite format 3') throw Error('Invalid database');
}
export function checkpoint(store,file,prefix='live') {
  const head = prefix + '/head.json';
  const activity = join(dirname(file),'codex-activity.jsonl');
  let previous = [], revision, log;
  async function restore() {
    const {bytes,etag} = await store.get(head);
    const manifest = JSON.parse(bytes);
    if (!etag || manifest.version !== 1 || !manifest.pages?.length || !manifest.state?.grants) throw Error('Invalid manifest');
    const chunks = [];
    for (const page of manifest.pages) {
      const chunk = gunzipSync((await store.get(page.key)).bytes,{maxOutputLength:block});
      if (hash(chunk) !== page.hash) throw Error('Invalid database page');
      chunks.push(chunk);
    }
    const db = Buffer.concat(chunks);
    verify(db);
    if (hash(db) !== manifest.digest) throw Error('Corrupt checkpoint');
    writeFileSync(file+'.restore',db,{mode:0o600});
    const test = new DatabaseSync(file+'.restore',{readOnly:true});
    try {
      if (test.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw Error('Invalid SQLite snapshot');
    } finally { test.close(); }
    if (manifest.activity) {
      const data=gunzipSync((await store.get(manifest.activity.key)).bytes);
      if (hash(data)!==manifest.activity.hash) throw Error('Corrupt activity log');
      writeFileSync(activity,data,{mode:0o600});
    } else rmSync(activity,{force:true});
    log=manifest.activity;
    // A hot journal from a killed VM process belongs to the discarded cache.
    for (const suffix of ['-journal','-wal','-shm']) rmSync(file+'.sqlite'+suffix,{force:true});
    renameSync(file+'.restore',file+'.sqlite');
    writeFileSync(file,JSON.stringify(manifest.state),{mode:0o600});
    revision = etag;
    previous = manifest.pages;
    return manifest;
  }
  async function save(state) {
    // All SQLite updates are synchronous, in DELETE journal mode. Capture only
    // committed pages before the first await. Unchanged pages need no upload.
    const db = readFileSync(file+'.sqlite');
    verify(db);
    const generation = randomUUID();
    const pages = [];
    const pending = [];
    for (let i=0; i<db.length; i+=block) {
      const bytes = db.subarray(i,i+block), digest = hash(bytes);
      const old = previous[pages.length];
      if (old?.hash === digest) { pages.push(old); continue; }
      const key = prefix+'/pages/'+generation+'-'+pages.length;
      pages.push({key,hash:digest});
      pending.push([key,bytes]);
    }
    const data=existsSync(activity) ? readFileSync(activity) : undefined;
    let nextLog=log;
    if (data && hash(data)!==log?.hash) {
      nextLog={key:prefix+'/activity/'+generation,hash:hash(data)};
      pending.push([nextLog.key,data]);
    }
    const manifest = Buffer.from(JSON.stringify({version:1,generation,at:Date.now(),state,pages,activity:nextLog,digest:hash(db)}));
    for (const [key,bytes] of pending) await store.put(key,gzipSync(bytes));
    revision = await store.put(head,manifest,revision);
    const stale = previous.filter((p,i)=>p.key !== pages[i]?.key);
    if (log && nextLog!==log) stale.push(log);
    log=nextLog;
    previous = pages;
    for (const p of stale) await store.remove(p.key).catch(()=>console.warn('Obsolete page cleanup deferred'));
  }
  return {restore,save};
}

async function main() {
  const store = await storage(JSON.parse(readFileSync('/run/storage.json','utf8')));
  const mode = process.argv[2], file='/data/state.json';
  if (mode === 'probe') {
    const key = 'test/'+randomUUID();
    const tag = await store.put(key,Buffer.from('first'));
    const current = await store.put(key,Buffer.from('second'),tag);
    for (const stale of [tag,undefined]) {
      try { await store.put(key,Buffer.from('conflict'),stale); throw Error('Conditional write not enforced'); }
      catch(e) { if (e.$metadata?.httpStatusCode !== 412) throw e; }
    }
    if ((await store.get(key)).etag !== current) throw Error('ETag mismatch');
    await store.remove(key);
    console.log('Storage CAS and cleanup OK');
    return;
  }
  if (mode === 'migrate') {
    if (existsSync(file+'.sqlite-wal') || existsSync(file+'.sqlite-journal')) throw Error('Stop and checkpoint SQLite first');
    const old = readFileSync(file+'.sqlite');
    const state = JSON.parse(readFileSync(file,'utf8'));
    const target = checkpoint(store,file);
    await target.save(state);
    const saved = await checkpoint(store,'/tmp/verification').restore();
    if (hash(old)!==saved.digest || JSON.stringify(state)!==JSON.stringify(saved.state)) throw Error('Migration mismatch');
  } else if (mode !== 'verify') throw Error('Expected probe, migrate or verify');
  const restored = await checkpoint(store,'/tmp/recovered').restore();
  const db = new DatabaseSync('/tmp/recovered.sqlite',{readOnly:true});
  const counts = {};
  for (const name of ['messages','previews','deleted','jobs']) {
    if (db.prepare('SELECT name FROM sqlite_master WHERE type=? AND name=?').get('table',name))
      counts[name] = db.prepare('SELECT COUNT(*) AS n FROM '+name).get().n;
  }
  db.close();
  console.log(JSON.stringify({digest:restored.digest,counts,grants:Object.keys(restored.state.grants).length,usage:Object.keys(restored.state.usage).length}));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.name,e.$metadata?.httpStatusCode,e.message?.slice(0,100));process.exitCode=1;});

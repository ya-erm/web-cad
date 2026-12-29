import { createHash } from 'node:crypto';

export async function geometry(input, signal) {
  const response = await fetch(process.env.GEOMETRY_URL || 'http://geometry:4181/', {
    method:'POST', body:JSON.stringify(input), redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(90000)]),
  });
  if (!response.ok) throw Error('geometry_unavailable');
  return response.json();
}

const active = ['queued','running','checking'];
const scopeOf = (user,c) => JSON.stringify([user,c.document,c.workspace]);
const idPattern = /^[0-9a-f-]{36}$/;
const fail = status => { throw Object.assign(Error('job'),{status}); };
const key = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const summary = 'id,owner,coalesce(targetScope,scope) scope,thread,documentName,created,updated,status,iterations,calls,tokens,duration,error,mode';
function targetOf(scope) {
  const [,document,workspace]=JSON.parse(scope);
  return {document,workspace};
}
const publicJob = row => ({ id:row.id, status:row.status, error:row.error,
  target:targetOf(row.targetScope ?? row.scope),documentName:row.documentName, ...JSON.parse(row.result || '{}') });

export function jobs({history,save,role,charge,generate,render=geometry,legacyBusy}) {
  const { db,transaction } = history;
  db.exec(`
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT NOT NULL, owner TEXT NOT NULL, scope TEXT NOT NULL, thread TEXT NOT NULL,
      documentName TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      status TEXT NOT NULL, mode TEXT NOT NULL, iterations INTEGER DEFAULT 0, calls INTEGER DEFAULT 0,
      tokens INTEGER DEFAULT 0, duration INTEGER DEFAULT 0, error TEXT, fingerprint TEXT,
      input TEXT, result TEXT, claim TEXT, targetScope TEXT, PRIMARY KEY(owner,id)
    );
    CREATE INDEX IF NOT EXISTS job_scope ON jobs(scope,thread,status);
    CREATE INDEX IF NOT EXISTS job_queue ON jobs(status,created);
    CREATE TABLE IF NOT EXISTS codex_sessions (
      scope TEXT, thread TEXT, target TEXT, threadId TEXT, path TEXT, rollout BLOB, totals TEXT,
      PRIMARY KEY(scope,thread,target)
    );
    CREATE INDEX IF NOT EXISTS message_owner ON messages(json_extract(scope,'$[0]'),scope,thread);
    CREATE TABLE IF NOT EXISTS daily_usage (
      day TEXT NOT NULL, owner TEXT NOT NULL, requests INTEGER, tokens INTEGER, PRIMARY KEY(day,owner)
    );
    UPDATE jobs SET status='queued' WHERE status IN ('running','checking');
  `);
  // The chat keeps its original address. Each request can target a different
  // document/workspace without copying messages or moving earlier proposals.
  if (!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='targetScope'))
    db.exec('ALTER TABLE jobs ADD COLUMN targetScope TEXT');
  if (!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='trace'))
    db.exec('ALTER TABLE jobs ADD COLUMN trace TEXT');
  const get = db.prepare('SELECT * FROM jobs WHERE owner=? AND id=?');
  const latestJobs = db.prepare(`SELECT thread,documentName,created,updated,status,targetScope FROM jobs
    WHERE rowid IN (SELECT max(rowid) FROM jobs WHERE scope=? GROUP BY thread)`);
  // The account comes from authentication. A thread ID alone is not unique
  // across documents (in particular, identical legacy chats have the same ID).
  const accountChats = db.prepare(`
    WITH threads AS (
      SELECT scope, thread, min(seq) first, max(seq) last FROM messages
      WHERE json_extract(scope,'$[0]')=? GROUP BY scope,thread
    )
    SELECT t.thread id, json_extract(t.scope,'$[1]') document, json_extract(t.scope,'$[2]') workspace,
      substr(m.body,1,100) title, latest.sentAt lastMessageAt, j.documentName, j.created, j.updated, j.status, j.targetScope
    FROM threads t JOIN messages m ON m.seq=t.first JOIN messages latest ON latest.seq=t.last
    LEFT JOIN jobs j ON j.rowid=(SELECT max(rowid) FROM jobs WHERE scope=t.scope AND thread=t.thread)
    ORDER BY t.last DESC`);
  function describe(d,job) {
    if (!job) return d;
    if (job.targetScope) d.target=targetOf(job.targetScope);
    if (job.documentName && job.documentName!=='undefined') d.documentName=job.documentName;
    if (active.includes(job.status) || job.status==='pending' || job.status==='applying') d.status=job.status;
    // Older chats only have job times. Queuing and cancellation don't add a reply.
    d.lastMessageAt ??= active.includes(job.status) || job.status==='cancelled' ? job.created : job.updated;
    return d;
  }
  const byThread = db.prepare("SELECT * FROM jobs WHERE scope=? AND thread=? AND status IN ('queued','running','checking','pending','applying') ORDER BY created DESC LIMIT 1");
  let running, stopped=false, timer;
  const tick = () => {
    if (running || stopped) return;
    clearTimeout(timer);
    timer=setTimeout(()=>void work(),100);
    timer.unref();
  };
  const allowed = (user,mode) => role(user)==='edit' || (role(user)==='ask' && mode==='ask');
  const update = db.prepare('UPDATE jobs SET status=?,updated=?,error=?,input=NULL,result=? WHERE owner=? AND id=?');
  function finish(job,status,error,result=null) {
    update.run(status,Date.now(),error,result && JSON.stringify(result),job.owner,job.id);
  }
  function stop(job,reason) {
    if (running?.owner===job.owner && running.id===job.id) running.controller.abort();
    const trace=JSON.parse(job.trace || '[]');
    if (['running','checking'].includes(trace.at(-1)?.outcome)) {
      Object.assign(trace.at(-1),{outcome:reason,duration:job.duration+Date.now()-job.updated-trace.at(-1).start});
      db.prepare('UPDATE jobs SET trace=? WHERE owner=? AND id=?').run(JSON.stringify(trace),job.owner,job.id);
    }
    finish(job,'cancelled',reason);
  }
  async function work() {
    if (running || stopped) return;
    const job = db.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY created LIMIT 1").get();
    if (!job) return;
    if (legacyBusy()) { timer=setTimeout(()=>void work(),1000);return; }
    const {owner,id} = job;
    const controller = new AbortController();
    running={owner,id,controller};
    const {signal}=controller;
    const started=Date.now();
    const input=JSON.parse(job.input);
    const {conversation,doc,draft,refs,context,mode,message,image,digest} = input;
    const dialog=history.open(owner,conversation);
    const address=[job.scope,job.thread,job.targetScope ?? job.scope];
    const feedback=input.feedback || [];
    const trace=JSON.parse(job.trace || '[]');
    const step=(outcome,extra={})=>{
      const entry=trace.at(-1);
      if (!entry || entry.call!==job.calls) return;
      Object.assign(entry,extra,{outcome,duration:job.duration+Date.now()-started-entry.start});
      db.prepare('UPDATE jobs SET trace=? WHERE owner=? AND id=?').run(JSON.stringify(trace),owner,id);
    };
    const check=()=>{
      signal.throwIfAborted();
      if (!allowed(owner,mode)) throw Error('revoked');
    };
    const progress=async status=>{
      check();
      db.prepare('UPDATE jobs SET status=?,updated=?,iterations=?,calls=?,tokens=?,duration=?,input=? WHERE owner=? AND id=?')
        .run(status,Date.now(),job.iterations,job.calls,job.tokens,job.duration+Date.now()-started,JSON.stringify(input),owner,id);
      await save();
      check();
    };
    try {
      for (;;) {
        check();
        if (!input.generated) {
          if (job.iterations>=4) throw Error('validation');
          const usage=charge(owner);
          if (!usage) throw Error('quota');
          job.calls++;
          trace.push({call:job.calls,start:job.duration+Date.now()-started});
          step('running');
          await progress('running');
          const previous=db.prepare('SELECT * FROM codex_sessions WHERE scope=? AND thread=? AND target=?').get(...address);
          if (previous) previous.total=JSON.parse(previous.totals);
          let saved;
          const output=await generate({context,mode,message,image,feedback,history:input.history,finalAttempt:job.iterations===3},
            AbortSignal.any([signal,AbortSignal.timeout(180000)]),()=>{},input.target?.document ?? conversation.document,
            {previous,save:record=>{saved=record;}});
          check();
          if (saved) {
            db.prepare('INSERT OR REPLACE INTO codex_sessions VALUES(?,?,?,?,?,?,?)')
              .run(...address,saved.threadId,saved.path,saved.rollout,JSON.stringify(saved.total));
          } else if (previous && !image) {
            db.prepare('DELETE FROM codex_sessions WHERE scope=? AND thread=? AND target=?').run(...address);
          }
          usage.tokens+=output.tokens;
          job.tokens+=output.tokens;
          job.iterations++;
          input.generated=output;
          step('checking',{tokens:output.tokens,resumed:output.resumed});
          await progress('checking');
        }
        const {answer,ops}=input.generated;
        const query=ops[0]?.op==='inspect';
        const edits=mode==='edit' && ops.length>0 && !query;
        let geometry;
        if (edits || query) {
          geometry=await render({doc,draft,refs,ops,language:context.interfaceLanguage},signal);
          check();
          if (geometry.error || query) {
            step(geometry.error ? 'invalid' : 'inspect');
            if (job.iterations>=4) throw Error('validation');
            feedback.push(geometry.feedback || JSON.stringify({failed:ops,error:geometry.error}).slice(0,16000));
            input.feedback=feedback;
            delete input.generated;
            continue;
          }
          if (!geometry.preview) throw Error('geometry_unavailable');
        }
        const result={answer,ops:edits ? ops : [],digest,refs,tab:doc.activeTab,preview:geometry?.preview,review:geometry?.review};
        step(edits ? 'proposal' : 'answer');
        transaction(()=>{
          if (!dialog.append('assistant',answer,null,'reply-'+id)) throw Error('deleted');
          finish(job,edits ? 'pending' : 'answered',null,result);
        });
        break;
      }
    } catch(e) {
      if (!signal.aborted) {
        const error=['validation','quota','revoked','geometry_unavailable'].includes(e.message) ? e.message : 'generation';
        if (['running','checking'].includes(trace.at(-1)?.outcome)) step(error);
        finish(job,'failed',error);
        const ru=context.interfaceLanguage==='ru';
        const note= error==='quota' ? (ru?'Исчерпан лимит запросов.':'Request limit reached.') :
          (ru?'Не удалось завершить задание. Можно повторить запрос.':'Could not complete the task. You can retry.');
        dialog.append('system',note,null,'error-'+id);
      }
    } finally {
      if (!stopped) {
        db.prepare('UPDATE jobs SET duration=? WHERE owner=? AND id=?').run(job.duration+Date.now()-started,owner,id);
        await save();
      }
      running=undefined;
      tick();
    }
  }
  function submit(user,input) {
    const {id,conversation:c,doc,message,context,digest,mode,label}=input;
    if (!idPattern.test(id) || !c?.thread || !Array.isArray(doc?.tabs) || !doc.tabs.length || !context ||
        (input.feedback!=null && !Array.isArray(input.feedback)) ||
        typeof message!=='string'|| !message.trim() || message.length>6000 ||
        !/^[a-f0-9]{64}$/.test(digest) || !['ask','edit'].includes(mode)) fail(400);
    if (!allowed(user,mode)) fail(403);
    const dialog=history.open(user,c);
    if (input.target!=null) history.open(user,input.target);
    const targetScope=scopeOf(user,input.target ?? c);
    const existing=get.get(user,id);
    const fingerprint=key(input);
    if (existing) {
      if (existing.fingerprint!==fingerprint) fail(409);
      return publicJob(existing);
    }
    const scope=scopeOf(user,c);
    if (byThread.get(scope,c.thread)) fail(409);
    const now=Date.now();
    const payload={...input,generated:null,history:dialog.context(),feedback:input.feedback?.slice(0,1) ?? []};
    transaction(()=>{
      if (!dialog.append('user',message,label,id)) fail(409);
      db.prepare('INSERT INTO jobs(id,owner,scope,thread,documentName,created,updated,status,mode,fingerprint,input,targetScope) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(id,user,scope,c.thread,String(doc.name).slice(0,200),now,now,'queued',mode,fingerprint,JSON.stringify(payload),targetScope);
    });
    return {id,status:'queued'};
  }
  async function handle(user,input) {
    if (input.action==='submit') {
      const receipt=submit(user,input);
      await save();
      tick();
      return receipt;
    }
    const {id,conversation:c,action,claim}=input;
    const row=get.get(user,id);
    if (!row || !c || row.scope!==scopeOf(user,c) || row.thread!==c.thread) fail(404);
    if (action==='status') return publicJob(row);
    if (action==='cancel') {
      if (active.includes(row.status)) { stop(row,'cancelled'); await save(); }
      return publicJob(get.get(user,id));
    }
    if (action==='claim') {
      if (role(user)!=='edit') fail(403);
      if (scopeOf(user,input.target ?? c)!==(row.targetScope ?? row.scope)) fail(409);
      if (!idPattern.test(claim) || input.digest!==JSON.parse(row.result || '{}').digest ||
        !(row.status==='pending' || (row.status==='applying' && row.claim===claim))) fail(409);
      db.prepare("UPDATE jobs SET status='applying',claim=?,updated=? WHERE owner=? AND id=?").run(claim,Date.now(),user,id);
    } else if (action==='release') {
      if (row.status!=='applying' || !claim || claim!==row.claim) fail(409);
      db.prepare("UPDATE jobs SET status='pending',claim=NULL,updated=? WHERE owner=? AND id=?").run(Date.now(),user,id);
    } else if (action==='resolve') {
      const {decision,text,preview}=input;
      if (!['discarded','applied','revised','failed'].includes(decision)) fail(400);
      if (row.status===decision) return {status:decision};
      if (row.status==='applying' ? !claim || row.claim!==claim : row.status!=='pending' || decision==='applied') fail(409);
      if (decision==='applied' && role(user)!=='edit') fail(403);
      if (preview?.status!==decision) fail(400);
      const {preview:original}=JSON.parse(row.result);
      const sheet = !original.image && preview.drawing===true && preview.image ? {image:preview.image,drawing:true} : {};
      history.open(user,c).history({action:'note',id:'decision-'+id,text,preview:{...original,...sheet,status:decision,caption:preview.caption}});
      db.prepare('UPDATE jobs SET status=?,updated=?,result=NULL,claim=NULL WHERE owner=? AND id=?').run(decision,Date.now(),user,id);
    } else fail(400);
    await save();
    return {status:get.get(user,id).status};
  }
  tick();
  return {
    handle,
    busy:()=>!!running,
    close() { stopped=true;clearTimeout(timer);running?.controller.abort(); },
    revoke(user) {
      for (const row of db.prepare("SELECT owner,id,trace,duration,updated FROM jobs WHERE owner=? AND status IN ('queued','running','checking')").all(user)) stop(row,'revoked');
    },
    history(user,input) {
      const dialog=history.open(user,input);
      const scope=scopeOf(user,input);
      // Older clients expect a scoped list and use the active document for every click.
      if (input.action==='list' && input.allDocuments===true) {
        const dialogs=accountChats.all(user).map(({id,document,workspace,title,lastMessageAt,...job})=>
          describe({id,document,workspace,title,lastMessageAt},job));
        return {dialogs,messages:[],more:false};
      }
      if (input.action==='delete') {
        const job=byThread.get(scope,input.thread);
        if (job && (active.includes(job.status) || job.status==='applying')) fail(409);
        const result=dialog.history(input);
        db.prepare('DELETE FROM codex_sessions WHERE scope=? AND thread=?').run(scope,input.thread);
        db.prepare('DELETE FROM jobs WHERE scope=? AND thread=?').run(scope,input.thread);
        return result;
      }
      const page=dialog.history(input);
      if (page.dialogs) {
        const map=new Map(latestJobs.all(scope).map(j=>[j.thread,j]));
        for (const d of page.dialogs) describe(d,map.get(d.id));
        if (page.thread && !input.before) {
          const job=byThread.get(scope,page.thread);
          // Older clients don't check the target and would try to rebuild against the origin.
          if (job && (input.allDocuments===true || !job.targetScope || job.targetScope===scope)) page.job=publicJob(job);
        }
      }
      return page;
    },
    // Owner-only, one bounded page at a time. The anchor is either the
    // selected job's request or the last message of a chat (including imports).
    review({owner,id,anchor,before,after}) {
      if ((before!=null && after!=null) || (id!=null && anchor!=null) ||
          [before,after,anchor].some(n=>n!=null && (!Number.isSafeInteger(n) || n<1))) fail(400);
      const base=id!=null
        ? db.prepare(`SELECT m.scope,m.thread,m.seq FROM jobs j JOIN messages m
            ON m.scope=j.scope AND m.thread=j.thread AND m.uid=j.id
            WHERE j.owner=? AND j.id=? AND m.who='user'`).get(owner,id)
        : db.prepare("SELECT scope,thread,seq FROM messages WHERE json_extract(scope,'$[0]')=? AND seq=?").get(owner,anchor);
      if (!base) fail(404);
      const {scope,thread,seq}=base;
      const reverse=before!=null || (after==null && id==null);
      const filter=before!=null?'seq<?':after!=null?'seq>?':reverse?'seq<=?':'seq>=?';
      const messages=db.prepare(`SELECT seq,uid,who,body AS text,label,sentAt,payload
        FROM messages LEFT JOIN previews USING(seq) WHERE scope=? AND thread=? AND ${filter}
        ORDER BY seq ${reverse?'DESC':'ASC'} LIMIT 20`).all(scope,thread,before ?? after ?? seq);
      if (!messages.length) fail(404);
      if (reverse) messages.reverse();
      const task=db.prepare(`SELECT id,documentName,mode,status,error,iterations,calls,tokens,duration,trace
        FROM jobs WHERE owner=? AND scope=? AND thread=? AND id=?`);
      const pending=db.prepare(`SELECT json_extract(result,'$.preview') preview FROM jobs
        WHERE owner=? AND scope=? AND thread=? AND id=? AND status IN ('pending','applying')`);
      return {
        earlier:!!db.prepare('SELECT 1 FROM messages WHERE scope=? AND thread=? AND seq<? LIMIT 1').get(scope,thread,messages[0].seq),
        later:!!db.prepare('SELECT 1 FROM messages WHERE scope=? AND thread=? AND seq>? LIMIT 1').get(scope,thread,messages.at(-1).seq),
        messages:messages.map(({uid,payload,...m})=>{
          if (m.who==='user') {
            const job=task.get(owner,scope,thread,uid);
            if (job) m.task={...job,trace:JSON.parse(job.trace || '[]')};
          }
          if (m.who==='assistant' && uid.startsWith('reply-'))
            payload=pending.get(owner,scope,thread,uid.slice(6))?.preview;
          if (payload) m.preview=JSON.parse(payload);
          return m;
        }),
      };
    },
    metrics() {
      const recent=db.prepare('SELECT '+summary+' FROM jobs ORDER BY created DESC LIMIT 200').all();
      return {
        recent:recent.map(({scope,...j})=>({...j,document:JSON.parse(scope)[1],workspace:JSON.parse(scope)[2]})),
        chats:db.prepare(`WITH threads AS (
          SELECT scope,thread,max(seq) anchor,count(*) messages FROM messages GROUP BY scope,thread
        ) SELECT json_extract(t.scope,'$[0]') owner,t.anchor,t.messages,m.sentAt,j.documentName,
            coalesce(m.sentAt,j.updated) updated
          FROM threads t JOIN messages m ON m.seq=t.anchor
          LEFT JOIN jobs j ON j.rowid=(SELECT max(rowid) FROM jobs WHERE scope=t.scope AND thread=t.thread)
          ORDER BY t.anchor DESC`).all(),
        // Aggregate before limiting the activity feed. An occasional user's
        // last job can be much older than the 200 most recent jobs overall.
        totals:db.prepare(`SELECT owner, COUNT(*) tasks, SUM(iterations) iterations,
          SUM(calls) calls, SUM(tokens) tokens, MIN(created) first, MAX(created) last,
          COUNT(DISTINCT date(created/1000,'unixepoch')) activeDays,
          SUM(status='failed') failures, SUM(status='pending') pending,
          SUM(status='cancelled') cancelled,
          AVG(CASE WHEN status NOT IN ('queued','running','checking') THEN duration END) avgDuration
          FROM jobs GROUP BY owner`).all(),
        messages:db.prepare(`WITH chat AS (
          SELECT m.*,coalesce(j.targetScope,m.scope) target FROM messages m
          LEFT JOIN jobs j ON j.owner=json_extract(m.scope,'$[0]') AND j.id=m.uid AND j.scope=m.scope AND j.thread=m.thread
        ) SELECT json_extract(scope,'$[0]') owner,
          SUM(who IN ('user','assistant')) messages, SUM(who='user') sent, SUM(who='assistant') replies,
          COUNT(DISTINCT json_array(scope,thread)) chats, COUNT(DISTINCT target) workspaces,
          COUNT(DISTINCT json_extract(target,'$[1]')) documents,
          COUNT(*) FILTER (WHERE json_extract(payload,'$.status')='applied') applied,
          COUNT(*) FILTER (WHERE json_extract(payload,'$.status')='discarded') discarded,
          COUNT(*) FILTER (WHERE json_extract(payload,'$.status')='revised') revised
          FROM chat LEFT JOIN previews USING(seq) GROUP BY owner`).all(),
        documents:db.prepare(`WITH activity AS (
          SELECT owner, json_extract(coalesce(targetScope,scope),'$[1]') document, documentName, COUNT(*) tasks,
            SUM(tokens) tokens, SUM(status='failed') failures, MAX(created) last
          FROM jobs GROUP BY owner, json_extract(coalesce(targetScope,scope),'$[1]')
        ), ranked AS (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY owner ORDER BY last DESC, document) position FROM activity
        ) SELECT owner, document, documentName, tasks, tokens, failures, last
          FROM ranked WHERE position<=5 ORDER BY owner, position`).all(),
        days:db.prepare('SELECT * FROM daily_usage ORDER BY day DESC LIMIT 1000').all(),
      };
    },
  };
}

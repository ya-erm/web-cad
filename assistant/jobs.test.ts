import { createHmac, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { it, expect, vi } from 'vitest';
import { assistantServer } from './server.mjs';
import { checkpoint } from './cloud.mjs';
import { jobs } from './jobs.mjs';
import { openHistory } from './history.mjs';

it('restores isolated CLI threads by account, chat origin and target, and forgets all targets on deletion',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cli-resume-'));
  const file=join(dir,'state');
  let history=openHistory(file+'.sqlite');
  const store=storage();
  let cloud=checkpoint(store,file);
  let last:string|undefined;
  const start=()=>jobs({history,save:()=>cloud.save({grants:{}}),role:()=>'edit',charge:()=>({tokens:0}),
    legacyBusy:()=>false,generate:async(input,_signal,_status,_doc,session)=>{
      last=session.previous?.threadId;
      if (!input.image) session.save({threadId:last ?? current,path:'private-path',rollout:Buffer.from('private bytes'),total:{input_tokens:9}});
      return {answer:'OK',ops:[],tokens:11};
    }});
  let tasks=start(), current='';
  const chat={thread:'chat',document:'first',workspace:'main'};
  const run=async(user='a',conversation=chat,target=chat,image?:string)=>{
    current=randomUUID();
    const receipt=await tasks.handle(user,{action:'submit',id:current,conversation,target,doc:{tabs:[{}]},digest:'f'.repeat(64),
      mode:'ask',message:'test',context:{},image});
    await vi.waitFor(()=>expect(tasks.metrics().recent.find(t=>t.id===receipt.id)?.status).toBe('answered'));
    expect(JSON.stringify(tasks.metrics())).not.toContain('private-path');
    return current;
  };
  try {
    const first=await run();
    expect(last).toBeUndefined();
    tasks.close();history.close();
    const fresh=join(dir,'restored');
    cloud=checkpoint(store,fresh);
    await cloud.restore();
    history=openHistory(fresh+'.sqlite');
    tasks=start();
    await run();
    expect(last).toBe(first);
    await run('a',chat,chat,'temporary');expect(last).toBe(first);
    await run();expect(last).toBe(first);
    await run('b');expect(last).toBeUndefined();
    await run('a',{...chat,thread:'new'});expect(last).toBeUndefined();
    await run('a',{...chat,document:'other'});expect(last).toBeUndefined();
    await run('a',chat,{...chat,document:'other'});expect(last).toBeUndefined();
    await run('a',chat,{...chat,workspace:'branch'});expect(last).toBeUndefined();
    await run();expect(last).toBe(first);
    tasks.history('a',{...chat,action:'delete'});
    expect(history.db.prepare('SELECT count(*) n FROM codex_sessions').get().n).toBe(3);
  } finally {tasks.close();history.close();rmSync(dir,{recursive:true,force:true});}
});

function storage() {
  const records=new Map<string,{bytes:Buffer;etag:string}>();
  return {
    async get(k:string) {
      const result=records.get(k);
      if (!result) throw Error('missing');
      return result;
    },
    async put(k:string,bytes:Buffer,etag?:string) {
      if (records.get(k)?.etag!==etag) throw Error('conflict');
      const revision=randomUUID();
      records.set(k,{bytes,etag:revision});
      return revision;
    },
    async remove(k:string) {records.delete(k);},
  };
}

it('resumes checking after loss of the worker without running a completed model call again',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-restart-'));
  const owner=randomUUID(), id=randomUUID(), conversation={document:'d',workspace:'w',thread:'t'};
  const store=storage(), file=join(dir,'old');
  let history=openHistory(file+'.sqlite');
  let cloud=checkpoint(store,file);
  let started=false;
  const generate=vi.fn(async()=>({ops:[{op:'sketch'}],answer:'ok',tokens:4}));
  const settings={grants:{},usage:{}};
  const worker=(render:Function)=>jobs({history,save:()=>cloud.save(settings),role:()=>'edit',
    charge:()=>({tokens:0}),generate,render,legacyBusy:()=>false});
  let tasks=worker((_,signal)=>new Promise((_,reject)=>{
    started=true;
    signal.addEventListener('abort',()=>reject(signal.reason));
  }));
  try {
    await tasks.handle(owner,{action:'submit',id,conversation,doc:{tabs:[{}]},digest:'a'.repeat(64),
      mode:'edit',message:'go',context:{}});
    await vi.waitFor(()=>expect(started).toBe(true));
    tasks.close();
    history.close();
    cloud=checkpoint(store,join(dir,'new'));
    await cloud.restore();
    history=openHistory(join(dir,'new.sqlite'));
    tasks=worker(async()=>({preview:{operations:[],parts:[]}}));
    await vi.waitFor(()=>expect(tasks.history(owner,{...conversation,action:'read'}).job.status).toBe('pending'));
    expect(generate).toHaveBeenCalledTimes(1);
  } finally {
    tasks.close();
    history.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('restores a checked job on a fresh machine, isolates accounts and resolves exactly once',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-jobs-'));
  const store=storage();
  const owner=randomUUID(), other=randomUUID(), key=randomUUID()+randomUUID();
  const config={ASSISTANT_OWNER:owner,ASSISTANT_SECRET:key};
  const ticket=(purpose:string,id=owner)=>{
    const data=Buffer.from(JSON.stringify({purpose,id,target:other,nonce:randomUUID(),expires:Date.now()+60000})).toString('base64url');
    return 'Bearer '+data+'.'+createHmac('sha256',key).update(data).digest('base64url');
  };
  const generate=vi.fn(async({feedback})=>({
    answer:'private answer',tokens:17,ops:feedback.length?[{op:'sketch'}]:[{op:'inspect',method:'state'}],
  }));
  const preview={operations:[{name:'profile'}],parts:[]};
  const render=vi.fn(async({ops})=>ops[0].op==='inspect'?{feedback:'measured'}:{preview});
  const file=join(dir,'state.json');
  const cloud=checkpoint(store,file);
  const activity=join(dir,'codex-activity.jsonl');
  writeFileSync(activity,'{"status":"completed"}\n');
  let server=assistantServer(config,file,generate,{cloud,render});
  const start=async()=>{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  };
  const stop=async()=>{server.close();await once(server,'close');};
  const post=(path:string,authorization:string,input={})=>fetch('http://127.0.0.1:'+server.address().port+'/'+path,{
    method:'POST',headers:{Origin:'https://cad.ya-erm.ru',Authorization:authorization},body:JSON.stringify(input),
  });
  const session=async(auth=ticket('chat'))=>'Session '+(await (await post('session',auth)).json()).token;
  const conversation={document:'document',workspace:'main',thread:'thread'};
  const id=randomUUID(),digest='a'.repeat(64);
  const input={action:'submit',id,conversation,doc:{tabs:[{}],activeTab:'s',name:'demo'},digest,mode:'edit',
    message:'private request',context:{interfaceLanguage:'ru'}};
  const read={...conversation,action:'read'};
  try {
    await start();
    const auth=ticket('chat');
    let token=await session(auth);
    expect((await post('session',auth)).status).toBe(401);
    expect((await post('admin',token)).status).toBe(401);
    expect((await post('grant',ticket('grant'),{role:'edit',limit:10})).status).toBe(200);
    const second=await session(ticket('chat',other));
    // Lose the submit response. Repeating it must not start a second generation.
    await post('jobs',token,input);
    expect((await post('jobs',token,input)).status).toBe(200);
    expect((await post('jobs',token,{...input,message:'different'})).status).toBe(409);
    expect((await post('jobs',second,{action:'status',conversation,id})).status).toBe(404);
    expect((await post('grant',ticket('grant'),{role:'off',limit:10})).status).toBe(200);
    expect((await post('history',second,read)).status).toBe(401);
    expect((await post('history',await session(ticket('chat',other)),read)).status).toBe(403);
    await vi.waitFor(async()=>expect((await (await post('history',token,read)).json()).job.status).toBe('pending'));
    await stop();
    mkdirSync(join(dir,'new'));
    const fresh=join(dir,'new/state.json');
    const copy=checkpoint(store,fresh);
    const manifest=await copy.restore();
    expect(readFileSync(join(dir,'new/codex-activity.jsonl'),'utf8')).toEqual(readFileSync(activity,'utf8'));
    expect(manifest.state.usage[owner]).toEqual({requests:2,tokens:34});
    expect(manifest.state.grants[other].role).toBe('off');
    server=assistantServer(config,fresh,generate,{cloud:copy,render});
    await start();
    expect((await post('history',token,read)).status).toBe(401);
    token=await session();
    const page=async()=> (await post('history',token,read)).json();
    const list=async()=> (await (await post('history',token,{...conversation,action:'list'})).json()).dialogs;
    const [pending]=await list();
    expect(pending).toMatchObject({id:'thread',documentName:'demo',lastMessageAt:expect.any(Number),status:'pending'});
    expect((await page()).job).toMatchObject({id,status:'pending',ops:[{op:'sketch'}],preview,digest,answer:'private answer'});
    const review={action:'review',owner,id};
    expect((await post('admin',token,review)).status).toBe(401);
    expect((await post('admin',ticket('admin',other),review)).status).toBe(403);
    expect((await post('admin',ticket('admin'),{...review,owner:other})).status).toBe(404);
    const onceOnly=ticket('admin');
    const details=await (await post('admin',onceOnly,review)).json();
    expect((await post('admin',onceOnly,review)).status).toBe(401);
    expect(details.messages).toMatchObject([
      {text:'private request',task:{id,status:'pending',trace:[{call:1,outcome:'inspect',tokens:17},{call:2,outcome:'proposal',tokens:17}]}},
      {text:'private answer',preview},
    ]);
    expect(JSON.stringify(details)).not.toContain(digest);
    expect(JSON.stringify(details)).not.toContain('measured');
    expect(JSON.stringify(details)).not.toContain('"ops"');
    const claim={action:'claim',id,conversation,claim:randomUUID(),digest};
    expect((await post('jobs',token,{...claim,digest:'wrong'})).status).toBe(409);
    expect((await post('jobs',token,claim)).status).toBe(200);
    expect((await post('jobs',token,claim)).status).toBe(200);
    expect((await list())[0].lastMessageAt).toBe(pending.lastMessageAt);
    expect((await post('jobs',token,{...claim,claim:randomUUID()})).status).toBe(409);
    const resolve={...claim,action:'resolve',decision:'applied',text:'Applied',preview:{status:'applied'}};
    for(let i=0;i<2;i++) expect((await post('jobs',token,resolve)).status).toBe(200);
    expect((await post('jobs',token,claim)).status).toBe(409);
    const result=await page();
    expect(result.dialogs[0].lastMessageAt).toBeGreaterThan(pending.lastMessageAt);
    expect(result.job).toBeUndefined();
    expect(result.messages.map(m=>m.text)).toEqual(['private request','private answer','Applied']);
    expect(result.messages[2].preview).toMatchObject(preview);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(render).toHaveBeenCalledTimes(2);
    const admin=ticket('admin');
    const stats=await (await post('admin',admin)).json();
    expect((await post('admin',admin)).status).toBe(401);
    expect(JSON.stringify(stats)).not.toContain('private');
    const chat={action:'review',owner,anchor:stats.metrics.chats[0].anchor};
    const archived=await (await post('admin',ticket('admin'),chat)).json();
    expect(archived.messages[1].preview).toBeUndefined();
    expect(archived.messages[2].preview).toMatchObject({...preview,status:'applied'});
    expect(stats.metrics.recent[0]).toMatchObject({id,status:'applied',tokens:34,iterations:2,calls:2});
    expect(stats.metrics.totals[0]).toMatchObject({owner,activeDays:1,failures:0,pending:0,iterations:2});
    expect(stats.metrics.messages[0]).toMatchObject({owner,chats:1,documents:1,sent:1,replies:1,applied:1});
    expect(stats.metrics.documents[0]).toMatchObject({owner,documentName:'demo',tasks:1,tokens:34});
    await expect(cloud.save(manifest.state)).rejects.toThrow('conflict');
  } finally {
    if(server.listening) await stop();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('pages reviews in both directions, isolating old chats by account, scope and deletion',()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-pages-'));
  const history=openHistory(join(dir,'review.sqlite'));
  const tasks=jobs({history});
  const chat={document:'model',workspace:'main',thread:'same'};
  try {
    const dialog=history.open('other',chat);
    for (let i=1;i<=44;i++) dialog.append('user','request '+i);
    history.open('other',{...chat,workspace:'branch'}).append('user','another workspace');
    history.open('me',chat).append('user','another account');
    const {anchor,owner}=tasks.metrics().chats.find(c=>c.messages===44);
    expect(()=>tasks.review({anchor,owner:'me'})).toThrow();
    const last=tasks.review({owner,anchor});
    expect(last.messages).toHaveLength(20);
    expect(last.messages.at(-1).text).toBe('request 44');
    expect(last.later).toBe(false);
    const prev=tasks.review({owner,anchor,before:last.messages[0].seq});
    expect(prev.messages).toHaveLength(20);
    expect(tasks.review({owner,anchor,after:prev.messages.at(-1).seq})).toEqual(last);
    expect(tasks.review({owner,anchor,before:prev.messages[0].seq}).messages).toHaveLength(4);
    tasks.history(owner,{...chat,action:'delete'});
    expect(()=>tasks.review({anchor,owner})).toThrow();
  } finally { tasks.close();history.close();rmSync(dir,{recursive:true,force:true}); }
});

it('shows the last job document and legacy time only within the same chat and account',()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-list-'));
  const file=join(dir,'old.sqlite');
  const previous=openHistory(file);
  const chat={document:'d',workspace:'main',thread:'t'};
  previous.open('a',chat).append('user','First question');
  previous.db.exec('ALTER TABLE messages DROP COLUMN sentAt');
  previous.close();
  const history=openHistory(file);
  const tasks=jobs({history});
  try {
    const list=()=>tasks.history('a',{...chat,action:'list'}).dialogs[0];
    expect(list()).toMatchObject({title:'First question',lastMessageAt:null});
    const insert=history.db.prepare(`INSERT INTO jobs
      (id,owner,scope,thread,documentName,created,updated,status,mode)
      VALUES (?,?,?,'t',?,?,?,'answered','ask')`);
    for (const [owner,name,time] of [['a','Old',10],['a','New',30],['b','Private',50]] as const)
      insert.run(name,owner,JSON.stringify([owner,'d','main']),name,time,time+1);
    expect(list()).toMatchObject({documentName:'New',lastMessageAt:31});
    const thread=history.open('a',chat);
    thread.append('assistant','Reply',null,'unique',80);
    thread.append('assistant','Reply',null,'unique',90);
    expect(list()).toMatchObject({documentName:'New',lastMessageAt:80,title:'First question'});
  } finally {
    tasks.close();
    history.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('lists only the signed-in account across documents without conflating identical thread IDs',()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-chats-'));
  const history=openHistory(join(dir,'old.sqlite'));
  const tasks=jobs({history});
  try {
    const first={document:'A',workspace:'main',thread:'same'};
    const second={...first,document:'B'};
    const branch={...first,workspace:'branch'};
    for(const chat of [first,second,branch]){
      history.open('a',chat).append('user',chat.document+chat.workspace);
      history.open('b',chat).append('user','other account');
    }
    const scope=JSON.stringify(['a','B','main']);
    history.db.prepare(`INSERT INTO jobs
      (id,owner,scope,thread,documentName,created,updated,status,mode)
      VALUES ('job','a',?,'same','Pipe',1,2,'pending','edit')`).run(scope);
    history.open('a',second).append('assistant','private response');
    const list={...first,action:'list',owner:'b',allDocuments:true};
    const page=tasks.history('a',list);
    expect(page.messages).toEqual([]);
    expect(page.dialogs).toMatchObject([
      {id:'same',document:'B',workspace:'main',documentName:'Pipe',status:'pending',title:'Bmain'},
      {id:'same',document:'A',workspace:'branch',title:'Abranch'},
      {id:'same',document:'A',workspace:'main',title:'Amain'},
    ]);
    expect(page.dialogs[1].status).toBeUndefined();
    expect(JSON.stringify(page)).not.toMatch(/other account|private response|scope|owner/);
    expect(tasks.history('a',{...first,action:'list'}).dialogs).toHaveLength(1);
    expect(tasks.history('a',{...list,action:'read'}).messages).toMatchObject([{text:'Amain'}]);
    tasks.history('a',{...second,action:'delete'});
    expect(tasks.history('a',list).dialogs.map(row=>row.title)).toEqual(['Abranch','Amain']);
    expect(tasks.history('b',list).dialogs).toHaveLength(3);
  } finally {
    tasks.close();
    history.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('continues one conversation in another model but only claims its proposal in the intended workspace',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-target-'));
  const history=openHistory(join(dir,'history.sqlite'));
  const generate=vi.fn(async(_input:unknown)=>({answer:'suggestion',ops:[{op:'sketch'}],tokens:4}));
  const tasks=jobs({history,save:async()=>{},role:()=>'edit',charge:()=>({tokens:0}),legacyBusy:()=>false,
    generate,render:async()=>({preview:{operations:[],parts:[]}})});
  const conversation={document:'A',workspace:'main',thread:'one'};
  const id=randomUUID(),digest='a'.repeat(64),target={document:'B',workspace:'branch'};
  try {
    history.open('me',conversation).append('user','first');
    await tasks.handle('me',{action:'submit',id,conversation,target,digest,mode:'edit',message:'second',
      context:{document:'Second'},doc:{name:'Second',tabs:[{}]}});
    const read={...conversation,action:'read',allDocuments:true};
    await vi.waitFor(()=>expect(tasks.history('me',read).job).toMatchObject({status:'pending',target}));
    expect(generate.mock.calls[0][0]).toMatchObject({context:{document:'Second'},history:[{text:'first'}]});
    expect(generate.mock.calls[0].at(3)).toBe('B');
    expect(tasks.history('me',{...read,allDocuments:false}).job).toBeUndefined();
    expect(tasks.history('me',{...target,allDocuments:true,action:'list'}).dialogs).toMatchObject([
      {id:'one',document:'A',title:'first',target,documentName:'Second'}]);
    expect(tasks.metrics().messages[0]).toMatchObject({documents:2,chats:1});
    expect(tasks.metrics().recent[0]).toMatchObject(target);
    const claim={action:'claim',claim:randomUUID(),id,digest,conversation};
    await expect(tasks.handle('me',claim)).rejects.toMatchObject({status:409});
    await expect(tasks.handle('me',{...claim,target:{...target,workspace:'main'}})).rejects.toMatchObject({status:409});
    await expect(tasks.handle('me',{...claim,target})).resolves.toEqual({status:'applying'});
    const sheet={status:'applied',drawing:true,image:'data:image/jpeg;base64,/9j/AA=='};
    await tasks.handle('me',{...claim,action:'resolve',decision:'applied',text:'Applied',preview:sheet});
    expect(tasks.history('me',read).messages.at(-1).preview).toMatchObject(sheet);
    expect(tasks.review({owner:'me',id}).messages.at(-1).preview).toMatchObject(sheet);
  } finally {
    tasks.close();
    history.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

it('keeps per-user activity independent of the latest 200 jobs and groups workspaces by document',()=>{
  const dir=mkdtempSync(join(tmpdir(),'webcad-activity-'));
  const history=openHistory(join(dir,'metrics.sqlite'));
  const tasks=jobs({history});
  try {
    const insert=history.db.prepare(`INSERT INTO jobs
      (id,owner,scope,thread,documentName,created,updated,status,mode,duration,tokens)
      VALUES (?,?,?,'thread',?,?,?,?,'edit',?,?)`);
    for (let i=0;i<210;i++) {
      const owner=i<2?'a':'b';
      const document=i<2?'one':String(i%10);
      const workspace='w'+i;
      const scope=JSON.stringify([owner,document,workspace]);
      insert.run(String(i),owner,scope,'doc'+i,i,i,i===0?'failed':'pending',100+i*10,5);
      history.open(owner,{document,workspace,thread:'thread'}).append('user','private');
    }
    const {recent,totals,messages,documents}=tasks.metrics();
    expect(recent.every(t=>t.owner==='b')).toBe(true);
    expect(totals.find(t=>t.owner==='a')).toMatchObject({tasks:2,failures:1,pending:1,avgDuration:105});
    expect(messages.find(m=>m.owner==='a')).toMatchObject({documents:1,chats:2,workspaces:2,sent:2});
    expect(documents.filter(d=>d.owner==='a')).toMatchObject([{documentName:'doc1',tasks:2,tokens:10,failures:1}]);
    expect(documents.filter(d=>d.owner==='b')).toHaveLength(5);
  } finally {
    tasks.close();
    history.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

import { useCloudSync } from '../cloud/syncState';
import type { SelRef } from '../core/types';
import type { Preview, SavedPreview } from './changes';
import type { Scope } from './chatScope';

const service = 'https://vm.ya-erm.ru/webcad-ai/';
export type Role = 'off' | 'ask' | 'edit';
export type Access = { role: Role; admin: boolean };
export interface Job {
  target?:Scope; documentName?:string;
  id:string; status:string; error?:string;
  answer?:string; ops?:unknown[]; preview?:Preview; digest?:string; tab?:string; refs?:SelRef[];
}
type Users = { id:string; displayName:string };
type Usage = { owner:string; day:string; requests:number; tokens:number };
export interface Metrics {
  chats?:{owner:string;anchor:number;messages:number;updated?:number;documentName?:string}[];
  totals:{owner:string;tasks:number;iterations:number;calls:number;tokens:number;first:number;last:number;
    activeDays:number;failures:number;pending:number;cancelled:number;avgDuration:number|null}[];
  messages:{owner:string;messages:number;workspaces:number;documents:number;chats:number;sent:number;replies:number;
    applied:number;discarded:number;revised:number}[];
  documents:{owner:string;document:string;documentName:string;tasks:number;tokens:number;failures:number;last:number}[];
  days:Usage[];
  recent:{id:string;owner:string;thread:string;documentName:string;document:string;workspace:string;created:number;
    updated:number;status:string;iterations:number;calls:number;tokens:number;duration:number;error?:string;mode:string}[];
}
interface Settings {
  day:string;
  grants: Record<string, { role: Role; limit: number }>;
  usage: Record<string, { tokens: number; requests: number }>;
  metrics: Metrics;
}

type Session = {id:string;token:string;expires:number};
let active:Session|undefined;
let opening:Promise<Session>|undefined;
useCloudSync.subscribe((now,last)=>{
  if (now.accountId===last.accountId) return;
  const old=active;
  active=undefined;opening=undefined;
  if (old) void post('logout','Session '+old.token,'{}',AbortSignal.timeout(5000)).catch(()=>{});
});
async function ticket(user:string, purpose:'chat'|'admin'|'grant',signal:AbortSignal,target?:string) {
  const query=new URLSearchParams({assistant:purpose});
  if (target) query.set('target',target);
  const auth=await fetch('https://api.cad.ya-erm.ru/auth/session?'+query,{
    headers:{'X-WebCAD-User':user},cache:'no-store',credentials:'include',signal,redirect:'error',
  });
  const data=await auth.json() as {ticket?:string;users?:Users[]};
  if (!auth.ok || !data.ticket || user!==useCloudSync.getState().accountId) throw Error('403');
  return {authorization:'Bearer '+data.ticket,users:data.users};
}
async function post(action:string,authorization:string,body:string|Blob,signal:AbortSignal) {
  return fetch(service+action,{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',signal,
    headers:{Authorization:authorization,'Content-Type':typeof body==='string'?'application/json':'application/gzip'},body});
}
async function session(user:string) {
  if (user!==useCloudSync.getState().accountId) throw Error('403');
  if (active?.id===user && active.expires>Date.now()+5000) return active;
  if (opening) return opening;
  const signal=AbortSignal.timeout(20000);
  const exchange=ticket(user,'chat',signal).then(async auth=>{
    const response=await post('session',auth.authorization,'{}',signal);
    if (!response.ok) throw Error(String(response.status));
    const data:Session=await response.json();
    if (data.id!==user || user!==useCloudSync.getState().accountId || opening!==exchange) throw Error('403');
    active=data;
    return data;
  });
  opening=exchange;
  try { return await exchange; } finally { if (opening===exchange) opening=undefined; }
}
async function request(user:string,action:'access'|'jobs'|'history'|'admin'|'grant',data:unknown,signal?:AbortSignal,target?:string) {
  const timeout=AbortSignal.timeout(action==='jobs'?60000:25000);
  const stop=signal?AbortSignal.any([signal,timeout]):timeout;
  let body:string|Blob=JSON.stringify(data);
  const size=new TextEncoder().encode(body).length;
  if (action==='jobs' && size>16000) {
    if (size>32*1024*1024) throw Error('413');
    body=await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    if (body.size>8*1024*1024) throw Error('413');
  }
  const admin=action==='admin'||action==='grant'?await ticket(user,action,stop,target):undefined;
  for (let attempt=0;;attempt++) {
    const auth=admin?.authorization ?? 'Session '+(await session(user)).token;
    if (user!==useCloudSync.getState().accountId) throw Error('403');
    const response=await post(action,auth,body,stop);
    if (user!==useCloudSync.getState().accountId) throw Error('403');
    if (response.status===401 && !admin && !attempt) {
      if (active && auth==='Session '+active.token) active=undefined;
      continue;
    }
    if (!response.ok) throw Error(String(response.status));
    return {response,users:admin?.users};
  }
}
export async function jobRequest(user:string,data:unknown,signal?:AbortSignal):Promise<Job> {
  return (await request(user,'jobs',data,signal)).response.json();
}

export async function access(user: string, signal?: AbortSignal): Promise<Access> {
  return (await request(user, 'access', {}, signal)).response.json();
}
export async function historyRequest(user: string, body: unknown, signal?: AbortSignal) {
  return (await request(user, 'history', body, signal)).response.json();
}
export type ReviewTarget={owner:string;id?:string;anchor?:number;before?:number;after?:number};
export type ReviewTask=Pick<Metrics['recent'][number],'id'|'documentName'|'mode'|'status'|'iterations'|'calls'|'tokens'|'duration'|'error'> & {
  trace:{call:number;duration:number;tokens?:number;outcome:string;resumed?:boolean}[];
};
export type ReviewPage={earlier:boolean;later:boolean;messages:{
  seq:number;who:'user'|'assistant'|'system';text:string;label?:string;sentAt?:number;task?:ReviewTask;
  preview?:Preview & Partial<SavedPreview>;
}[]};
export async function review(user:string,target:ReviewTarget,signal:AbortSignal):Promise<ReviewPage> {
  const page=await (await request(user,'admin',{action:'review',...target},signal)).response.json();
  if (!Array.isArray(page.messages)) throw Error('404');
  return page;
}
export async function directory(user: string) {
  const { response, users } = await request(user, 'admin', {});
  return { ...await response.json() as Settings, users: users ?? [] };
}
export async function grant(user: string, target: string, role: Role, limit: number) {
  await request(user, 'grant', { role, limit }, undefined, target);
}

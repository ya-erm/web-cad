import { useCloudSync } from '../cloud/syncState';
import type { SelRef } from '../core/types';
import type { Preview } from './changes';
import type { Scope } from './chatScope';

const service = 'https://vm.ya-erm.ru/webcad-ai/';
export type Role = 'off' | 'ask' | 'edit';
export type Access = { role: Role };
export interface Job {
  target?:Scope; documentName?:string;
  id:string; status:string; error?:string;
  answer?:string; ops?:unknown[]; preview?:Preview; digest?:string; tab?:string; refs?:SelRef[];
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
async function ticket(user:string,signal:AbortSignal) {
  const query=new URLSearchParams({assistant:'chat'});
  const auth=await fetch('https://api.cad.ya-erm.ru/auth/session?'+query,{
    headers:{'X-WebCAD-User':user},cache:'no-store',credentials:'include',signal,redirect:'error',
  });
  const data=await auth.json() as {ticket?:string};
  if (!auth.ok || !data.ticket || user!==useCloudSync.getState().accountId) throw Error('403');
  return {authorization:'Bearer '+data.ticket};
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
  const exchange=ticket(user,signal).then(async auth=>{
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
async function request(user:string,action:'access'|'jobs'|'history',data:unknown,signal?:AbortSignal) {
  const timeout=AbortSignal.timeout(action==='jobs'?60000:25000);
  const stop=signal?AbortSignal.any([signal,timeout]):timeout;
  let body:string|Blob=JSON.stringify(data);
  const size=new TextEncoder().encode(body).length;
  if (action==='jobs' && size>16000) {
    if (size>32*1024*1024) throw Error('413');
    body=await new Response(new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
    if (body.size>8*1024*1024) throw Error('413');
  }
  for (let attempt=0;;attempt++) {
    const auth='Session '+(await session(user)).token;
    if (user!==useCloudSync.getState().accountId) throw Error('403');
    const response=await post(action,auth,body,stop);
    if (user!==useCloudSync.getState().accountId) throw Error('403');
    if (response.status===401 && !attempt) {
      if (active && auth==='Session '+active.token) active=undefined;
      continue;
    }
    if (!response.ok) throw Error(String(response.status));
    return response;
  }
}
export async function jobRequest(user:string,data:unknown,signal?:AbortSignal):Promise<Job> {
  return (await request(user,'jobs',data,signal)).json();
}

export async function access(user: string, signal?: AbortSignal): Promise<Access> {
  return (await request(user, 'access', {}, signal)).json();
}
export async function historyRequest(user: string, body: unknown, signal?: AbortSignal) {
  return (await request(user, 'history', body, signal)).json();
}

import type { CadDocument } from '../core/types';
import type { Editing } from '../store/editorStore';
import { jobRequest, type Job } from './client';
import { tr } from './locale';

export type Conversation = { document:string; workspace:string; thread:string };
export const inProgress = (s?:string) => s==='queued' || s==='running' || s==='checking';
export function jobLabel(s?:string) {
  switch (s) {
    case 'queued': return tr('В очереди…','Queued…');
    case 'running': return tr('Ассистент работает…','Assistant is working…');
    case 'checking': return tr('Проверяю построение…','Checking geometry…');
    case 'pending': return tr('Ждёт решения','Awaiting review');
    case 'applying': return tr('Применение…','Applying…');
    case 'answered': return tr('Ответ получен','Answered');
    case 'applied': return tr('Применено','Applied');
    case 'discarded': return tr('Отклонено','Discarded');
    case 'revised': return tr('На доработке','Revised');
    case 'failed': return tr('Ошибка','Failed');
    case 'cancelled': return tr('Остановлено','Stopped');
    default: return '';
  }
}

// A downloaded document can have a new local ID and timestamps. Only the
// actual model, units and current draft determine applicability.
export async function modelDigest(doc:CadDocument,editing:Editing|null) {
  const json=JSON.stringify({tabs:doc.tabs,units:doc.units,draft:editing?.draft},(_,value)=>{
    if (!value || typeof value!=='object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]]));
  });
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}

export async function awaitResult(user:string,conversation:Conversation,receipt:Job,signal:AbortSignal,status:(s:string)=>void) {
  let job=receipt;
  while (inProgress(job.status)) {
    status(jobLabel(job.status));
    await new Promise(resolve=>setTimeout(resolve,1500));
    signal.throwIfAborted();
    job=await jobRequest(user,{action:'status',conversation,id:job.id},signal);
  }
  return job;
}

// Store only a random claim and receipt, never the conversation or plan.
// A retry after losing the acknowledgement must not run the CAD command twice.
export function receipt(user:string,id:string) {
  const key='webcad.decision.'+user+'.'+id;
  const value=JSON.parse(localStorage.getItem(key) || '{}') as {claim?:string;applied?:boolean};
  return {
    ...value,
    save:(claim:string,applied=false)=>localStorage.setItem(key,JSON.stringify({claim,applied})),
    clear:()=>localStorage.removeItem(key),
  };
}

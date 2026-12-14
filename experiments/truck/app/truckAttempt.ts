export type ImportPath='legacy'|'trimmed'|'cuts'|'none';

export function stepImportPath(edited:boolean,hasStep:boolean,placed:boolean,forceTrimmed:boolean):ImportPath {
  if(edited)return 'cuts';
  if(!hasStep)return 'none';
  return placed||forceTrimmed?'trimmed':'legacy';
}

export class TruckAttemptError extends Error {
  readonly path:ImportPath|undefined;
  constructor(message:string, path:ImportPath|undefined) { super(message); this.path=path; }
}

export function mayTryTrimmed(error:unknown):boolean {
  return error instanceof TruckAttemptError && error.path==='legacy' &&
    !error.message.includes('однозначно сопоставить');
}

/** Keep work in flight and complete results; let failed or partial builds retry.
 * An older request may finish after a replacement was inserted for its key. */
export function retainComplete<K,V>(cache:Map<K,Promise<V>>,key:K,task:Promise<V>,complete:(value:V)=>boolean) {
  cache.set(key,task);
  const evict=()=>{if(cache.get(key)===task)cache.delete(key);};
  void task.then(value=>{if(!complete(value))evict();},evict);
}

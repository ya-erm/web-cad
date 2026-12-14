import {expect,test} from 'vitest';
import {mayTryTrimmed,retainComplete,stepImportPath,TruckAttemptError} from './truckAttempt';

test('retry changes the effective STEP importer or is not attempted',()=>{
  for(const [edited,has,placed] of [[false,true,false],[false,true,true],[true,true,false],[false,false,false]]){
    const first=stepImportPath(edited,has,placed,false);
    const fallback=stepImportPath(edited,has,placed,true);
    expect(mayTryTrimmed(new TruckAttemptError('отказ',first))).toBe(first!==fallback);
  }
  expect(mayTryTrimmed(new TruckAttemptError('порядок нельзя однозначно сопоставить','legacy'))).toBe(false);
  expect(mayTryTrimmed(new TruckAttemptError('запуск',undefined))).toBe(false);
});
test('failed and partial results are not kept, complete and newer attempts are',async()=>{
  const cache=new Map<string,Promise<boolean>>();
  const fail=Promise.reject(Error('timeout'));
  retainComplete(cache,'a',fail,x=>x);
  await expect(fail).rejects.toThrow('timeout');
  expect(cache.has('a')).toBe(false);
  const partial=Promise.resolve(false),complete=Promise.resolve(true);
  retainComplete(cache,'a',partial,x=>x);
  await partial;
  expect(cache.has('a')).toBe(false);
  retainComplete(cache,'a',partial,x=>x);
  retainComplete(cache,'a',complete,x=>x);
  await complete;
  expect(cache.get('a')).toBe(complete);
});

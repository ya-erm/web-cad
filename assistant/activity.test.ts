import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { recordActivity, turnModel, turnUsage } from './codex.mjs';

it('uses only the current CLI turn, including reroutes and interrupted writes',()=>{
  const entry=(type:string,payload:object)=>JSON.stringify({type,payload})+'\n';
  const old=entry('turn_context',{model:'model-a'});
  const prefix=Buffer.from(old);
  const current=entry('turn_context',{model:'model-b'});
  const unrelated=entry('response_item',{type:'turn_context',model:'untrusted'})+
    entry('session_meta',{model:'default'})+entry('event_msg',{type:'task_started',model:'wrong'});
  expect(turnModel(prefix)).toBe('model-a');
  expect(turnModel(prefix,prefix)).toBeUndefined();
  expect(turnModel(Buffer.from(old+unrelated),prefix)).toBeUndefined();
  expect(turnModel(Buffer.from(current),prefix)).toBeUndefined();
  expect(turnModel(Buffer.from(old+current+unrelated+'{"type":"turn_context"'),prefix)).toBe('model-b');
  const reroute=entry('event_msg',{type:'model_reroute',from_model:'model-b',to_model:'model-c'});
  expect(turnModel(Buffer.from(old+current+reroute),prefix)).toBe('model-c');
});

it('appends only a confirmed model slug while preserving older activity bytes',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'assistant-model-'));
  try {
    const file=join(dir,'events');
    await recordActivity(1,'completed',undefined,file);
    const before=readFileSync(file,'utf8');
    for (const model of ['gpt-6.3-astra','another model','sk-secret','https://example.org','model\nprivate',null])
      await recordActivity(2,'failed',{input_tokens:42},file,'Bracket','doc',model);
    const after=readFileSync(file,'utf8');
    expect(after.startsWith(before)).toBe(true);
    const [row,...others]=after.slice(before.length).trim().split('\n').map(s=>JSON.parse(s));
    expect(row).toMatchObject({model:'gpt-6.3-astra',status:'failed',title:'Bracket',usage:{input_tokens:42}});
    expect(row).not.toHaveProperty('model_source');
    for(const other of others) expect(other).not.toHaveProperty('model');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('reports only the current invocation of a resumed conversation',()=>{
  const a={input_tokens:21182,cached_input_tokens:0,output_tokens:19,reasoning_output_tokens:0};
  const b={input_tokens:55794,cached_input_tokens:21179,output_tokens:44,reasoning_output_tokens:0};
  expect(turnUsage(a)).toEqual(a);
  expect(turnUsage(b,a)).toEqual({input_tokens:34612,cached_input_tokens:21179,output_tokens:25,reasoning_output_tokens:0});
});

it('groups renamed documents without exposing IDs or conflating documents with the same title',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'assistant-project-'));
  try {
    const file=join(dir,'events');
    for (const [name,id] of [['A','internal-first'],['B','internal-first'],['B','internal-second'],['A','   '],['A',undefined]])
      await recordActivity(123,'completed',{output_tokens:2},file,name,id);
    const data=readFileSync(file,'utf8');
    expect(data).not.toContain('internal-');
    const [a,b,c,d,e]=data.trim().split('\n').map(line=>JSON.parse(line));
    expect(a.project_id).toMatch(/^[a-f0-9]{64}$/);
    expect(b).toMatchObject({project_id:a.project_id,title:'B',usage:{output_tokens:2}});
    expect(c.project_id).not.toEqual(a.project_id);
    for(const row of [d,e]) expect(row).not.toHaveProperty('project_id');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

it('writes a single-line document title on all outcomes and omits missing or sensitive names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-title-'));
  try {
    const file = join(dir, 'events');
    const outcomes = ['completed', 'timeout', 'cancelled', 'failed'];
    for (const status of outcomes)
      await recordActivity(123, status, { input_tokens: 7 }, file, '  Сборка\r\nтруб\t\u2028Ø24  ');
    await recordActivity(456, 'completed', undefined, file, '🔩'.repeat(121));
    for (const name of [null, '   ', { id:'private' }, 'doc-20261018-143512-k3f9',
      'Проект 1c08b9ed-7704-47b8-9ec7-a876c3930970', 'API_KEY=private', 'Bearer private',
      'https://example.test/?key=private', 'sk-example-test'])
      await recordActivity(789, 'failed', undefined, file, name);
    const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(14);
    outcomes.forEach((status,i) => expect(lines[i]).toMatchObject({
      status, title:'Сборка труб Ø24', usage:{input_tokens:7},
    }));
    expect(lines[4].title).toBe('🔩'.repeat(120));
    for (const row of lines.slice(5)) expect(row).not.toHaveProperty('title');
  } finally {
    rmSync(dir, { recursive:true, force:true });
  }
});

it('keeps only numeric counters and records cancellation without assuming zero usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-activity-'));
  try {
    const file = join(dir, 'events');
    await recordActivity(123, 'completed', { input_tokens: 9, cached_input_tokens: 5,
      output_tokens: 2, reasoning_output_tokens: -1, other: 'private' }, file);
    await recordActivity(456, 'cancelled', undefined, file);
    const [a, b] = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(a).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), start_ms: 123,
      end_ms: expect.any(Number), status: 'completed', usage: { input_tokens: 9, cached_input_tokens: 5, output_tokens: 2 } });
    expect(b.id).not.toBe(a.id);
    expect(b).toMatchObject({ start_ms: 456, status: 'cancelled', usage: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

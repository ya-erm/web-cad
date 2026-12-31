import {expect,it,vi} from 'vitest';
import {record,createActivityHandler} from './activity.mjs';
import {APP_ORIGIN,SESSION_COOKIE} from './auth.mjs';

it('merges tabs across midnight and starts another visit after 30 minutes',()=>{
  const t = Date.parse('2026-12-30T00:00:00Z')/1000;
  const s = record(null,t-25,t+10,t+11);
  record(s,t-10,t+15,t+16);
  record(s,t-10,t+15,t+16);
  expect(s.days['2026-12-29']).toMatchObject({visits:1,seconds:25});
  expect(s.days['2026-12-30']).toMatchObject({visits:0,seconds:15});
  record(s,t+1815,t+1815,t+1815);
  expect(s.days['2026-12-30']).toMatchObject({visits:1,seconds:15});
  expect(s.recent).toEqual([]);
  record(s,t+30*86400,t+30*86400,t+30*86400);
  expect(Object.keys(s.days)).toHaveLength(1);
});

it('separates guest IDs and verified accounts, bounds reports, and drops unrelated fields',async()=>{
  const db = {authenticate:vi.fn(async()=>'alice'),activity:vi.fn(),close:vi.fn()};
  const handler = createActivityHandler((async()=>db) as never);
  const guest = '00000000-0000-4000-8000-000000000001';
  const end = Math.floor(Date.now()/1000);
  const run = async (body:object, cookie='', origin=APP_ORIGIN) => (await handler({
    headers:{origin,cookie,'content-type':'application/json'},httpMethod:'POST',
    body:JSON.stringify({end,start:end-30,...body}),
  },{token:{access_token:'fake'}})).statusCode;
  const cookie = SESSION_COOKIE+'='+'a'.repeat(43);
  expect(await run({guest},'','https://example.org')).toBe(403);
  expect(await run({guest,start:end-90})).toBe(400);
  expect(await run({guest,document:'private'})).toBe(400);
  expect(await run({guest},cookie)).toBe(400);
  expect(await run({account:'alice'})).toBe(401);
  expect(await run({account:'bob'},cookie)).toBe(409);
  expect(db.activity).not.toHaveBeenCalled();
  expect(await run({account:'alice'},cookie)).toBe(204);
  expect(await run({guest})).toBe(204);
  expect(db.activity.mock.calls[0][0]).toBe('u:alice');
  expect(db.activity.mock.calls[1][0]).toMatch(/^g:/);
  expect(db.activity.mock.calls[1][0]).not.toContain(guest);
});

import { expect, it } from 'vitest';
import { activityOf, openSession, updateSession, type Session } from './sessions';

it('opens only the selected thread and keeps drafts and background work across chats', () => {
  const draft = {key:'a',thread:'draft',draft:true};
  const running = {key:'b',thread:'busy',status:'running'};
  const last = {key:'c',thread:'last'};
  const fresh = openSession([last,draft,running]);
  expect(fresh[0].thread).toBeTruthy();
  expect(['last','draft','busy']).not.toContain(fresh[0].thread);
  expect(fresh.slice(1)).toEqual([draft,running]);
  expect(openSession(fresh,'busy')).toEqual([running,draft]);
  expect(openSession(fresh,'draft')[0]).toBe(draft);
  expect(openSession([last],'last')[0].key).not.toBe(last.key);
});

it('keeps a hidden request alive and acknowledges replies one chat at a time', () => {
  let chats: Session[] = [{key:'a',thread:'a',status:'working'}, {key:'b',thread:'b',status:'queued'}];
  expect(activityOf(chats)).toEqual({ working:true, unread:0, retain:true });
  const done = (key:string) => ({key, thread:key, status:'', replies:1});
  chats = updateSession(chats,done('a'),false);
  expect(activityOf(chats)).toEqual({ working:true, unread:1, retain:true });
  chats = updateSession(chats,done('b'),false);
  expect(activityOf(chats)).toEqual({ working:false, unread:2, retain:true });
  chats = updateSession(chats,done('b'),true);
  chats = updateSession(chats,done('b'),false);
  expect(activityOf(chats).unread).toBe(1);
  expect(activityOf(updateSession(chats,done('a'),true))).toEqual({ working:false, unread:0, retain:false });
});

it('preserves drafts and proposals without counting a visible reply or cancellation as unread', () => {
  const chat = {key:'a',thread:'a'};
  const visible = updateSession([chat],{...chat,replies:1,pending:true},true);
  expect(activityOf(updateSession(visible,{...chat,replies:1},false))).toEqual({ working:false, unread:0, retain:true });
  const stopped = updateSession([{...chat,status:'working'}],{...chat,status:'',draft:true},false);
  expect(activityOf(stopped)).toEqual({ working:false, unread:0, retain:true });
});

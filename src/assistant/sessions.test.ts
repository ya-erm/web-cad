import { expect, it } from 'vitest';
import { activityOf, updateSession, type Session } from './sessions';

it('keeps a hidden request alive and acknowledges replies one chat at a time', () => {
  let chats: Session[] = [{key:'a',status:'working'}, {key:'b',status:'queued'}];
  expect(activityOf(chats)).toEqual({ working:true, unread:0, retain:true });
  const done = (key:string) => ({key, status:'', replies:1});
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
  const visible = updateSession([{key:'a'}],{key:'a',replies:1,pending:true},true);
  expect(activityOf(updateSession(visible,{key:'a',replies:1},false))).toEqual({ working:false, unread:0, retain:true });
  const stopped = updateSession([{key:'b',status:'working'}],{key:'b',status:'',draft:true},false);
  expect(activityOf(stopped)).toEqual({ working:false, unread:0, retain:true });
});

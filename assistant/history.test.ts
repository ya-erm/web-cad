import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openHistory } from './history.mjs';

it('archives preview images with their decision, outside the prompt and scoped to the original chat', () => {
  const dir = mkdtempSync(join(tmpdir(), 'webcad-preview-'));
  const file = join(dir,'history.sqlite');
  let db = openHistory(file);
  try {
    const scope = { document:'A', workspace:'main', thread:'sample' };
    const read = { action:'read' };
    const thread = db.open('owner',scope);
    thread.append('user','Test');
    const card = { image:'data:image/jpeg;base64,/9j/AA==', operations:[{ name:'Отвод 2',icon:'transform' }],
      parts:[{ name:'Отвод 2',color:'#aaddcc' }] };
    for (const status of ['discarded','revised','applied']) {
      const note = { action:'note', id:status, text:status, preview:{ ...card, status, drawing:status==='applied' } };
      thread.history(note);
      thread.history(note);
    }
    expect(() => thread.history({ action:'note',id:'bad',text:'bad',preview:{ ...card,status:'failed',image:'https://example.org/img' } })).toThrow();
    expect(JSON.stringify(thread.context())).not.toContain('image');
    db.close();
    db = openHistory(file);
    const restored = db.open('owner',scope);
    const messages = restored.history(read).messages;
    expect(messages).toHaveLength(4);
    expect(messages[1].preview).toEqual({ ...card,status:'discarded' });
    expect(messages[3].preview).toMatchObject({status:'applied', drawing:true, image:card.image});
    expect(db.open('other',scope).history(read).messages).toEqual([]);
    expect(restored.history({action:'list'}).messages).toEqual([]);
    restored.history({action:'delete'});
    expect(restored.history(read).messages).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive:true, force:true });
  }
});

it('isolates conversations, paginates and never restores a removed chat on migration retry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'webcad-history-'));
  const file = join(dir, 'history.sqlite');
  let db = openHistory(file);
  try {
    const scope = { document:'A', workspace:'main', thread:'legacy-1' };
    const read = { action:'read' };
    const batch = { action:'import', messages: [{ id:'1', who:'user', text:'Title' }] };
    const first = db.open('one', scope);
    first.history(batch);
    first.history(batch);
    expect(first.history({action:'list'}).dialogs[0].lastMessageAt).toBeNull();
    for (let n = 0; n < 62; n++) first.append('assistant', String(n));
    db.close();
    db = openHistory(file);
    for (const [user, document, workspace] of [['two','A','main'], ['one','B','main'], ['one','A','dev']]) {
      expect(db.open(user, { ...scope, document, workspace }).history(read).messages).toEqual([]);
    }
    const chat = db.open('one', scope);
    expect(chat.context()).toHaveLength(10);
    const page = chat.history(read);
    expect(page.dialogs).toEqual([{ id:'legacy-1', title:'Title', lastMessageAt:expect.any(Number) }]);
    expect(page.messages).toHaveLength(60);
    expect(page.more).toBe(true);
    expect(chat.history({ ...read, before:page.messages[0].seq }).messages.map((m:{text:string}) => m.text))
      .toEqual(['Title','0','1']);
    chat.history({ action:'delete' });
    chat.history(batch);
    expect(chat.append('assistant', 'late')).toBe(false);
    expect(chat.history(read).thread).toBeUndefined();
    expect(chat.history(read).dialogs).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive:true, force:true });
  }
});

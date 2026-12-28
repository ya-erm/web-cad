import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openHistory } from './history.mjs';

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
    for (let n = 0; n < 62; n++) first.append('assistant', String(n));
    db.close();
    db = openHistory(file);
    for (const [user, document, workspace] of [['two','A','main'], ['one','B','main'], ['one','A','dev']]) {
      expect(db.open(user, { ...scope, document, workspace }).history(read).messages).toEqual([]);
    }
    const chat = db.open('one', scope);
    expect(chat.context()).toHaveLength(10);
    const page = chat.history(read);
    expect(page.dialogs).toEqual([{ id:'legacy-1', title:'Title' }]);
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

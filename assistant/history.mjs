import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';

const valid = (s, limit) => typeof s === 'string' && s.length > 0 && s.length <= limit && !s.includes('\0');

// Only a display snapshot is stored. It cannot be replayed as an edit.
function snapshot(card) {
  if (!['applied','discarded','revised','failed'].includes(card.status) ||
      (card.image != null && (!valid(card.image, 95000) || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/.test(card.image))) ||
      [card.notice,card.caption].some(s => s != null && typeof s !== 'string')) throw Error('Invalid preview');
  const rows = list => list.map(({ name, detail, value, icon, color, change }) => {
    if (!valid(name, 4096) || [detail,value,icon,color,change].some(v => v != null && typeof v !== 'string') ||
        (color && !/^#[a-f0-9]{6}$/i.test(color))) throw Error('Invalid row');
    return { name, detail, value, icon, color, change };
  });
  return JSON.stringify({ status:card.status, image:card.image, drawing:card.drawing===true || undefined, notice:card.notice, caption:card.caption,
    operations:rows(card.operations), parts:rows(card.parts) });
}

export function openHistory(file) {
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`
    PRAGMA secure_delete = ON;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS messages (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, thread TEXT NOT NULL,
      uid TEXT NOT NULL, who TEXT NOT NULL, body TEXT NOT NULL, label TEXT, sentAt INTEGER,
      UNIQUE(scope, thread, uid)
    );
    CREATE INDEX IF NOT EXISTS timeline ON messages(scope, thread, seq);
    CREATE TABLE IF NOT EXISTS previews (
      seq INTEGER PRIMARY KEY REFERENCES messages(seq) ON DELETE CASCADE, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deleted (scope TEXT, thread TEXT, PRIMARY KEY(scope, thread));
  `);
  // Existing messages and undated imports must not acquire the migration date.
  if (!db.prepare('PRAGMA table_info(messages)').all().some(column => column.name === 'sentAt'))
    db.exec('ALTER TABLE messages ADD COLUMN sentAt INTEGER');
  const removed = db.prepare('SELECT 1 FROM deleted WHERE scope=? AND thread=?');
  const insert = db.prepare('INSERT INTO messages(scope,thread,uid,who,body,label,sentAt) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING');
  const recent = db.prepare(`SELECT seq,who,body AS text,label FROM messages
    WHERE scope=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT ?`);
  const preview = db.prepare('SELECT payload FROM previews WHERE seq=?');
  const savePreview = db.prepare('INSERT OR IGNORE INTO previews(seq,payload) SELECT seq,? FROM messages WHERE scope=? AND thread=? AND uid=? AND who=\'system\'');
  const list = db.prepare(`SELECT m.thread AS id,substr(m.body,1,100) AS title,latest.sentAt AS lastMessageAt FROM messages m
    JOIN (SELECT min(seq) AS first,max(seq) AS last FROM messages WHERE scope=? GROUP BY thread) t
    ON m.seq=t.first JOIN messages latest ON latest.seq=t.last ORDER BY t.last DESC`);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      fn();
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function open(user, { document, workspace, thread }) {
    if (!valid(document, 256) || !valid(workspace, 256) || (thread != null && !valid(thread, 100))) throw Error('Invalid scope');
    const scope = JSON.stringify([user,document,workspace]);
    function append(who, text, label, uid = randomUUID(), sentAt = Date.now()) {
      if (!thread || !['user','assistant','system'].includes(who) || !valid(text, 131072) ||
          (label != null && !valid(label, 4096)) || !valid(uid, 100)) throw Error('Invalid message');
      if (removed.get(scope, thread)) return false;
      insert.run(scope, thread, uid, who, text, label ?? null, sentAt);
      return true;
    }
    return {
      append,
      context() {
        if (!thread || removed.get(scope, thread)) throw Error('Missing thread');
        return recent.all(scope, thread, Number.MAX_SAFE_INTEGER, 10).reverse()
          .map(({ who, text, label }) => ({ who, text: text.slice(0,1800), label }));
      },
      history(input) {
        if (input.action === 'list') return { dialogs:list.all(scope), messages:[], more:false };
        if (input.action === 'read') {
          const dialogs = list.all(scope);
          const selected = thread && !removed.get(scope, thread) ? thread : dialogs[0]?.id;
          const before = input.before ?? Number.MAX_SAFE_INTEGER;
          if (!Number.isSafeInteger(before) || before < 1) throw Error('Invalid cursor');
          const rows = selected ? recent.all(scope, selected, before, 61) : [];
          const messages = rows.slice(0,60).reverse();
          for (const message of messages) {
            const card = message.who === 'system' && preview.get(message.seq);
            if (card) message.preview = JSON.parse(card.payload);
          }
          return { dialogs, thread: selected, messages, more: rows.length > 60 };
        }
        if (!thread) throw Error('Missing thread');
        if (input.action === 'delete') {
          transaction(() => {
            db.prepare('DELETE FROM messages WHERE scope=? AND thread=?').run(scope, thread);
            db.prepare('INSERT OR IGNORE INTO deleted VALUES(?,?)').run(scope, thread);
          });
        } else if (input.action === 'import' && thread.startsWith('legacy-') &&
            Array.isArray(input.messages) && input.messages.length <= 60) {
          transaction(() => {
            for (const {who,text,label,id} of input.messages) {
              if (!valid(id, 100)) throw Error('Missing message id');
              append(who, text, label, id, null);
            }
          });
        } else if (input.action === 'note') {
          transaction(() => {
            if (!valid(input.id,100) || !append('system', input.text, null, input.id)) throw Error('Invalid note');
            if (input.preview) savePreview.run(snapshot(input.preview), scope, thread, input.id);
          });
        } else throw Error('Unsupported action');
        return { ok:true };
      },
    };
  }
  return { db, open, transaction, close: () => db.close() };
}

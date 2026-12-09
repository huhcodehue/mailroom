import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { db } from './db.js';
import { config } from './config.js';
import { decrypt } from './crypto.js';

function client(mb) {
  const c = new ImapFlow({
    host: config.imapHost,
    port: config.imapPort,
    secure: true,
    auth: { user: mb.address, pass: decrypt(mb.password_enc) },
    logger: false,
    socketTimeout: 60_000,
  });
  c.on('error', () => {}); // errors surface through the awaited calls
  return c;
}

const stripTags = (h) => h.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const insert = db.prepare(`INSERT OR IGNORE INTO emails
  (mailbox_id, uid, from_addr, from_name, subject, text, html, attachments, received_at)
  VALUES (?,?,?,?,?,?,?,?,?)`);
const touch = db.prepare('UPDATE mailboxes SET last_uid = MAX(last_uid, ?), last_sync_at = ? WHERE id = ?');

/** Pull new messages from the mailbox INBOX into the local database. Returns number of new emails. */
export async function syncMailbox(mb) {
  const c = client(mb);
  let added = 0;
  try {
    await c.connect();
    const lock = await c.getMailboxLock('INBOX');
    try {
      let maxUid = mb.last_uid;
      for await (const msg of c.fetch(`${mb.last_uid + 1}:*`, { uid: true, source: true, internalDate: true }, { uid: true })) {
        if (msg.uid <= mb.last_uid) continue; // "n:*" always returns the last message even if older
        const p = await simpleParser(msg.source);
        const from = p.from?.value?.[0];
        const html = typeof p.html === 'string' ? p.html.slice(0, 1_000_000) : null;
        const text = (p.text || (html ? stripTags(html) : '')).slice(0, 300_000);
        const when = (p.date || msg.internalDate || new Date()).getTime();
        const r = insert.run(mb.id, msg.uid, from?.address || '', from?.name || '', (p.subject || '').slice(0, 500), text, html, p.attachments?.length || 0, Math.min(when, Date.now()));
        added += r.changes;
        maxUid = Math.max(maxUid, msg.uid);
      }
      touch.run(maxUid, Date.now(), mb.id);
    } finally {
      lock.release();
    }
  } finally {
    await c.logout().catch(() => {});
  }
  return added;
}

/** Permanently remove messages (by IMAP UID) from the real mailbox. Throws on failure. */
export async function deleteUids(mb, uids) {
  if (!uids.length) return;
  const c = client(mb);
  try {
    await c.connect();
    const lock = await c.getMailboxLock('INBOX');
    try {
      await c.messageDelete(uids.join(','), { uid: true });
    } finally {
      lock.release();
    }
  } finally {
    await c.logout().catch(() => {});
  }
}

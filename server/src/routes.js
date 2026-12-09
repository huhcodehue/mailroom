import express from 'express';
import { db } from './db.js';
import { config } from './config.js';
import { requireAuth } from './auth.js';
import { decrypt } from './crypto.js';
import { buildCandidates } from './generator.js';
import { startGenerate, startDelete, hasActiveJob } from './jobs.js';
import { syncMailbox, deleteUids } from './imap.js';

export const api = express.Router();

api.get('/health', (req, res) => res.json({ ok: true }));
api.get('/config', (req, res) => res.json({ domain: config.domain, retentionDays: config.retentionDays, maxPerJob: config.maxPerJob }));

const protectedApi = express.Router();
protectedApi.use(requireAuth);
api.use(protectedApi);

const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const like = (s) => `%${String(s || '').toLowerCase().replace(/[\\%_]/g, (c) => '\\' + c)}%`;
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => { console.error(e); bad(res, e.message || 'Server error', 500); });

/** Resolve the mailbox ids a request refers to: explicit ids, or "everything matching this filter". Always scoped to the user. */
function resolveMailboxIds(userId, body) {
  if (body?.all) {
    return db.prepare(`SELECT id FROM mailboxes WHERE user_id = ? AND archived = ? AND address LIKE ? ESCAPE '\\'`)
      .all(userId, body.archived ? 1 : 0, like(body.search)).map((r) => r.id);
  }
  const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Number.isInteger).slice(0, 5000) : [];
  if (!ids.length) return [];
  return db.prepare(`SELECT id FROM mailboxes WHERE user_id = ? AND id IN (${ids.map(() => '?').join(',')})`).all(userId, ...ids).map((r) => r.id);
}

const ownMailbox = (userId, id) => db.prepare('SELECT * FROM mailboxes WHERE id = ? AND user_id = ?').get(Number(id), userId);

/* ---------- generate ---------- */
protectedApi.post('/generate', (req, res) => {
  const { mode, username, firstName, lastName } = req.body || {};
  const allowNumbers = !!req.body?.allowNumbers;
  const count = Number(req.body?.count);
  if (!['username', 'name'].includes(mode)) return bad(res, 'Choose username or name and surname.');
  if (!Number.isInteger(count) || count < 1 || count > config.maxPerJob) return bad(res, `Enter a whole number from 1 to ${config.maxPerJob}.`);
  if (hasActiveJob(req.user.id)) return bad(res, 'Another job is still running. Wait for it to finish.', 409);

  let candidates;
  try { candidates = buildCandidates({ mode, username, firstName, lastName, allowNumbers, count }); }
  catch (e) { return bad(res, e.message); }

  const taken = db.prepare('SELECT 1 FROM mailboxes WHERE address = ?');
  candidates = candidates.filter((c) => !taken.get(`${c}@${config.domain}`));
  if (!allowNumbers && candidates.length < count) {
    return bad(res, `Only ${candidates.length} unused variations exist without numbers. Tick "Add numbers" or lower the amount.`);
  }
  res.json({ jobId: startGenerate(req.user.id, { candidates, count }) });
});

protectedApi.get('/jobs/:id', (req, res) => {
  const j = db.prepare('SELECT id,type,total,done,failed,status,message FROM jobs WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!j) return bad(res, 'Job not found', 404);
  res.json(j);
});

/* ---------- mailboxes ---------- */
protectedApi.get('/mailboxes', (req, res) => {
  const archived = req.query.archived === '1' ? 1 : 0;
  const pageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 50));
  const page = Math.max(1, Number(req.query.page) || 1);
  const s = like(req.query.search);
  const total = db.prepare(`SELECT COUNT(*) c FROM mailboxes WHERE user_id=? AND archived=? AND address LIKE ? ESCAPE '\\'`).get(req.user.id, archived, s).c;
  const items = db.prepare(`
    SELECT m.id, m.address, m.archived, m.created_at,
      (SELECT COUNT(*) FROM emails e WHERE e.mailbox_id = m.id) AS total,
      (SELECT COUNT(*) FROM emails e WHERE e.mailbox_id = m.id AND e.is_read = 0) AS unread,
      (SELECT MAX(received_at) FROM emails e WHERE e.mailbox_id = m.id) AS last_received
    FROM mailboxes m
    WHERE m.user_id = ? AND m.archived = ? AND m.address LIKE ? ESCAPE '\\'
    ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`).all(req.user.id, archived, s, pageSize, (page - 1) * pageSize);
  res.json({ items, total, page, pageSize });
});

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
protectedApi.get('/mailboxes/export.csv', (req, res) => {
  const idList = String(req.query.ids || '').split(',').map(Number).filter(Number.isInteger);
  let rows;
  if (idList.length) {
    rows = db.prepare(`SELECT * FROM mailboxes WHERE user_id = ? AND id IN (${idList.map(() => '?').join(',')}) ORDER BY id`).all(req.user.id, ...idList);
  } else {
    rows = db.prepare(`SELECT * FROM mailboxes WHERE user_id=? AND archived=? AND address LIKE ? ESCAPE '\\' ORDER BY id`)
      .all(req.user.id, req.query.archived === '1' ? 1 : 0, like(req.query.search));
  }
  const lines = ['address,password,imap_host,imap_port,archived,created'];
  for (const m of rows) {
    lines.push([m.address, decrypt(m.password_enc), config.imapHost, config.imapPort, m.archived ? 'yes' : 'no', new Date(m.created_at).toISOString()].map(csvCell).join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="mailboxes.csv"');
  res.send(lines.join('\n'));
});

protectedApi.post('/mailboxes/archive', (req, res) => {
  const ids = resolveMailboxIds(req.user.id, req.body);
  const flag = req.body?.archived ? 1 : 0;
  const stmt = db.prepare('UPDATE mailboxes SET archived = ? WHERE id = ?');
  db.transaction(() => ids.forEach((id) => stmt.run(flag, id)))();
  res.json({ count: ids.length });
});

protectedApi.post('/mailboxes/delete', (req, res) => {
  if (hasActiveJob(req.user.id)) return bad(res, 'Another job is still running. Wait for it to finish.', 409);
  const ids = resolveMailboxIds(req.user.id, req.body);
  if (!ids.length) return bad(res, 'Nothing selected.');
  const items = ids.length ? db.prepare(`SELECT id, address FROM mailboxes WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids) : [];
  res.json({ jobId: startDelete(req.user.id, items), total: items.length });
});

protectedApi.get('/mailboxes/:id', (req, res) => {
  const m = ownMailbox(req.user.id, req.params.id);
  if (!m) return bad(res, 'Mailbox not found', 404);
  res.json({ mailbox: { id: m.id, address: m.address, archived: m.archived } });
});

protectedApi.get('/mailboxes/:id/credentials', (req, res) => {
  const m = ownMailbox(req.user.id, req.params.id);
  if (!m) return bad(res, 'Mailbox not found', 404);
  res.json({ address: m.address, password: decrypt(m.password_enc), imapHost: config.imapHost, imapPort: config.imapPort, webmail: `https://${config.imapHost}/SOGo/` });
});

protectedApi.post('/mailboxes/:id/sync', wrap(async (req, res) => {
  const m = ownMailbox(req.user.id, req.params.id);
  if (!m) return bad(res, 'Mailbox not found', 404);
  const added = await syncMailbox(m);
  res.json({ added });
}));

protectedApi.get('/mailboxes/:id/emails', (req, res) => {
  const m = ownMailbox(req.user.id, req.params.id);
  if (!m) return bad(res, 'Mailbox not found', 404);
  const pageSize = 30;
  const page = Math.max(1, Number(req.query.page) || 1);
  const unreadOnly = req.query.filter === 'unread' ? 1 : 0;
  const where = 'mailbox_id = ? AND (? = 0 OR is_read = 0)';
  const total = db.prepare(`SELECT COUNT(*) c FROM emails WHERE ${where}`).get(m.id, unreadOnly).c;
  const items = db.prepare(`SELECT id, from_addr, from_name, subject, received_at, is_read, substr(text, 1, 140) AS preview
    FROM emails WHERE ${where} ORDER BY received_at DESC, id DESC LIMIT ? OFFSET ?`).all(m.id, unreadOnly, pageSize, (page - 1) * pageSize);
  res.json({ items, total, page, pageSize });
});

/* ---------- emails ---------- */
const ownEmail = (userId, id) => db.prepare(`SELECT e.* FROM emails e JOIN mailboxes m ON m.id = e.mailbox_id WHERE e.id = ? AND m.user_id = ?`).get(Number(id), userId);

protectedApi.get('/emails/:id', (req, res) => {
  const e = ownEmail(req.user.id, req.params.id);
  if (!e) return bad(res, 'Email not found', 404);
  if (!e.is_read) db.prepare('UPDATE emails SET is_read = 1, read_at = ? WHERE id = ?').run(Date.now(), e.id);
  res.json({ email: { id: e.id, from_addr: e.from_addr, from_name: e.from_name, subject: e.subject, text: e.text, html: e.html, attachments: e.attachments, received_at: e.received_at } });
});

function ownedEmailIds(userId, ids) {
  const list = (Array.isArray(ids) ? ids : []).map(Number).filter(Number.isInteger).slice(0, 5000);
  if (!list.length) return [];
  return db.prepare(`SELECT e.id FROM emails e JOIN mailboxes m ON m.id = e.mailbox_id WHERE m.user_id = ? AND e.id IN (${list.map(() => '?').join(',')})`)
    .all(userId, ...list).map((r) => r.id);
}

protectedApi.post('/emails/mark', (req, res) => {
  const ids = ownedEmailIds(req.user.id, req.body?.ids);
  const read = !!req.body?.read;
  const stmt = db.prepare('UPDATE emails SET is_read = ?, read_at = ? WHERE id = ?');
  const now = Date.now();
  db.transaction(() => ids.forEach((id) => stmt.run(read ? 1 : 0, read ? now : null, id)))();
  res.json({ count: ids.length });
});

protectedApi.post('/emails/delete', (req, res) => {
  let ids;
  if (req.body?.all) {
    const m = ownMailbox(req.user.id, req.body.mailboxId);
    if (!m) return bad(res, 'Mailbox not found', 404);
    ids = db.prepare('SELECT id FROM emails WHERE mailbox_id = ?').all(m.id).map((r) => r.id);
  } else {
    ids = ownedEmailIds(req.user.id, req.body?.ids);
  }
  if (!ids.length) return res.json({ count: 0 });

  const rows = db.prepare(`SELECT e.id, e.uid, e.mailbox_id FROM emails e WHERE e.id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  const del = db.prepare('DELETE FROM emails WHERE id = ?');
  db.transaction(() => rows.forEach((r) => del.run(r.id)))();
  res.json({ count: rows.length });

  // Also remove the real messages from the mail server, in the background.
  const byMb = new Map();
  rows.forEach((r) => { if (!byMb.has(r.mailbox_id)) byMb.set(r.mailbox_id, []); byMb.get(r.mailbox_id).push(r.uid); });
  for (const [mbId, uids] of byMb) {
    const mb = db.prepare('SELECT * FROM mailboxes WHERE id = ?').get(mbId);
    if (mb) deleteUids(mb, uids).catch((e) => console.warn(`[delete] IMAP removal failed for ${mb.address}: ${e.message}`));
  }
});

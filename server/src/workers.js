import { db } from './db.js';
import { config } from './config.js';
import { syncMailbox, deleteUids } from './imap.js';

async function pool(items, size, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

let syncing = false;
export async function syncAll() {
  if (syncing) return;
  syncing = true;
  try {
    const rows = db.prepare('SELECT * FROM mailboxes ORDER BY COALESCE(last_sync_at, 0) ASC').all();
    let added = 0, errors = 0;
    await pool(rows, config.syncConcurrency, async (mb) => {
      try { added += await syncMailbox(mb); } catch (e) { errors++; if (errors <= 3) console.warn(`[sync] ${mb.address}: ${e.message}`); }
    });
    if (added || errors) console.log(`[sync] ${rows.length} mailboxes, ${added} new emails, ${errors} errors`);
  } finally {
    syncing = false;
  }
}

/** Permanently delete emails that were read more than RETENTION_DAYS ago. */
export async function cleanupRead() {
  const cutoff = Date.now() - config.retentionDays * 86_400_000;
  const rows = db.prepare(`
    SELECT e.id, e.uid, e.mailbox_id, m.address, m.password_enc
    FROM emails e JOIN mailboxes m ON m.id = e.mailbox_id
    WHERE e.is_read = 1 AND e.read_at IS NOT NULL AND e.read_at < ?`).all(cutoff);
  if (!rows.length) return;
  const byMailbox = new Map();
  for (const r of rows) {
    if (!byMailbox.has(r.mailbox_id)) byMailbox.set(r.mailbox_id, { mb: r, items: [] });
    byMailbox.get(r.mailbox_id).items.push(r);
  }
  const del = db.prepare('DELETE FROM emails WHERE id = ?');
  let removed = 0;
  await pool([...byMailbox.values()], config.syncConcurrency, async ({ mb, items }) => {
    try {
      await deleteUids(mb, items.map((i) => i.uid)); // remove from the real mailbox first
      db.transaction(() => items.forEach((i) => del.run(i.id)))();
      removed += items.length;
    } catch (e) {
      console.warn(`[cleanup] ${mb.address}: ${e.message} (will retry next run)`);
    }
  });
  console.log(`[cleanup] permanently deleted ${removed} read emails older than ${config.retentionDays} days`);
}

export function startWorkers() {
  setTimeout(() => syncAll().catch(console.error), 5_000);
  setInterval(() => syncAll().catch(console.error), config.syncIntervalMs);
  setTimeout(() => cleanupRead().catch(console.error), 30_000);
  setInterval(() => cleanupRead().catch(console.error), 60 * 60 * 1000);
}

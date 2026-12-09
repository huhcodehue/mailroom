import crypto from 'node:crypto';
import { db } from './db.js';
import { config } from './config.js';
import { encrypt, randomPassword } from './crypto.js';
import { createMailbox, deleteMailbox } from './mailcow.js';

const running = new Set(); // one background job per user at a time
export const hasActiveJob = (userId) => running.has(userId);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function newJob(userId, type, total) {
  const id = crypto.randomBytes(8).toString('hex');
  db.prepare(`INSERT INTO jobs (id,user_id,type,total,status,created_at) VALUES (?,?,?,?, 'running', ?)`).run(id, userId, type, total, Date.now());
  return id;
}
const bump = (id, col) => db.prepare(`UPDATE jobs SET ${col} = ${col} + 1 WHERE id = ?`).run(id);
const finish = (id, status, message) =>
  db.prepare('UPDATE jobs SET status=?, message=?, finished_at=? WHERE id=?').run(status, message, Date.now(), id);

const addressTaken = db.prepare('SELECT 1 FROM mailboxes WHERE address = ?');
const saveMailbox = db.prepare('INSERT INTO mailboxes (user_id,address,local_part,password_enc,created_at) VALUES (?,?,?,?,?)');

/** Create `count` mailboxes from a candidate list, a few at a time. Runs in the background. */
export function startGenerate(userId, { candidates, count }) {
  const jobId = newJob(userId, 'generate', count);
  running.add(userId);
  const s = { idx: 0, created: 0, inflight: 0, consecutiveFails: 0, abort: false, lastError: '' };

  async function worker() {
    for (;;) {
      if (s.abort || s.created >= count) return;
      if (s.created + s.inflight >= count) { await sleep(50); continue; }
      const local = candidates[s.idx++];
      if (!local) { if (s.inflight === 0) return; await sleep(50); continue; }
      const address = `${local}@${config.domain}`;
      if (addressTaken.get(address)) continue;
      s.inflight++;
      try {
        const password = randomPassword();
        await createMailbox(local, password);
        saveMailbox.run(userId, address, local, encrypt(password), Date.now());
        s.created++; s.consecutiveFails = 0;
        bump(jobId, 'done');
      } catch (e) {
        if (e.duplicate) continue; // taken in Mailcow already: just try the next variation
        s.lastError = e.message;
        s.consecutiveFails++;
        if (s.consecutiveFails >= 8) s.abort = true;
      } finally {
        s.inflight--;
      }
    }
  }

  (async () => {
    try {
      await Promise.all(Array.from({ length: config.createConcurrency }, worker));
      if (s.created >= count) finish(jobId, 'done', `Created ${s.created} mailboxes.`);
      else if (s.created > 0) finish(jobId, 'partial', `Created ${s.created} of ${count}. Stopped: ${s.lastError || 'ran out of unused variations'}.`);
      else finish(jobId, 'failed', `Nothing was created: ${s.lastError || 'no unused variations left'}.`);
    } catch (e) {
      finish(jobId, 'failed', e.message);
    } finally {
      running.delete(userId);
    }
  })();
  return jobId;
}

/** Delete mailboxes from Mailcow (with all their mail) and from our database. */
export function startDelete(userId, items) {
  const jobId = newJob(userId, 'delete', items.length);
  running.add(userId);
  let next = 0, lastError = '';
  const del = db.prepare('DELETE FROM mailboxes WHERE id = ?');

  async function worker() {
    while (next < items.length) {
      const m = items[next++];
      try {
        await deleteMailbox(m.address);
        del.run(m.id);
        bump(jobId, 'done');
      } catch (e) {
        lastError = e.message;
        bump(jobId, 'failed');
      }
    }
  }

  (async () => {
    try {
      await Promise.all(Array.from({ length: 5 }, worker));
      const j = db.prepare('SELECT done, failed FROM jobs WHERE id = ?').get(jobId);
      if (j.failed === 0) finish(jobId, 'done', `Deleted ${j.done} mailboxes.`);
      else finish(jobId, 'partial', `Deleted ${j.done}, ${j.failed} failed: ${lastError}.`);
    } catch (e) {
      finish(jobId, 'failed', e.message);
    } finally {
      running.delete(userId);
    }
  })();
  return jobId;
}

import { config } from './config.js';

async function call(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${config.mailcowUrl}/api/v1${path}`, {
    method,
    headers: { 'X-API-Key': config.mailcowKey, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) throw new Error(`Mailcow API HTTP ${res.status}${res.status === 401 || res.status === 403 ? ' (check the API key and its IP allow-list)' : ''}`);
  if (typeof data === 'string') throw new Error('Mailcow API returned a non-JSON reply. Check MAILCOW_URL.');
  return data;
}

// Mailcow answers 200 with [{type:'success'|'danger', msg:...}] even for errors.
const failure = (data) => (Array.isArray(data) ? data : [data]).find((r) => r && r.type && r.type !== 'success');
const msgOf = (f) => (Array.isArray(f.msg) ? f.msg.join(' ') : String(f.msg ?? f.type));

export async function createMailbox(localPart, password) {
  const address = `${localPart}@${config.domain}`;
  const data = await call('/add/mailbox', {
    method: 'POST',
    body: {
      local_part: localPart,
      domain: config.domain,
      name: localPart,
      quota: String(config.quotaMb),
      password,
      password2: password,
      active: '1',
      force_pw_update: '0',
      tls_enforce_in: '0',
      tls_enforce_out: '0',
    },
  });
  const f = failure(data);
  if (f) {
    const err = new Error(msgOf(f));
    err.duplicate = /exist/i.test(err.message);
    throw err;
  }
  // Incoming only: switch off SMTP submission for this mailbox. Not fatal if the Mailcow version lacks the flag.
  try {
    await call('/edit/mailbox', { method: 'POST', body: { items: [address], attr: { smtp_access: '0' } } });
  } catch (e) {
    console.warn(`[mailcow] could not disable SMTP for ${address}: ${e.message}`);
  }
  return address;
}

export async function deleteMailbox(address) {
  const data = await call('/delete/mailbox', { method: 'POST', body: [address] });
  const f = failure(data);
  // Already gone counts as success.
  if (f && !/not_found|no_object|does not exist|object_not_found|invalid_mailbox/i.test(msgOf(f))) throw new Error(msgOf(f));
}

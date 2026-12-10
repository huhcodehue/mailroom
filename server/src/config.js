import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const need = (k) => {
  const v = process.env[k];
  if (!v || v.startsWith('change-me') || v.startsWith('paste-')) throw new Error(`Missing or unchanged env var: ${k}. Edit server/.env`);
  return v;
};
const num = (k, d) => (process.env[k] ? Number(process.env[k]) : d);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const mailcowUrl = need('MAILCOW_URL').replace(/\/+$/, '');
const encKey = Buffer.from(need('ENCRYPTION_KEY'), 'hex');
if (encKey.length !== 32) throw new Error('ENCRYPTION_KEY must be 64 hex characters (openssl rand -hex 32)');

export const config = {
  port: num('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  trustProxy: num('TRUST_PROXY', 1),
  cookieSecure: process.env.COOKIE_SECURE !== 'false',
  serveFrontend: process.env.SERVE_FRONTEND !== 'false',
  publicDir: path.resolve(__dirname, '../../public'),
  dbPath: process.env.DB_PATH || path.resolve(__dirname, '../data/mailroom.db'),
  sessionSecret: need('SESSION_SECRET'),
  encKey,
  domain: need('MAIL_DOMAIN').toLowerCase(),
  mailcowUrl,
  mailcowKey: need('MAILCOW_API_KEY'),
  imapHost: process.env.IMAP_HOST || new URL(mailcowUrl).hostname,
  imapPort: num('IMAP_PORT', 993),
  quotaMb: num('MAILBOX_QUOTA_MB', 25),
  maxPerJob: num('MAX_PER_JOB', 1000),
  retentionDays: num('RETENTION_DAYS', 30),
  syncIntervalMs: num('SYNC_INTERVAL_SECONDS', 120) * 1000,
  syncConcurrency: num('SYNC_CONCURRENCY', 8),
  createConcurrency: num('CREATE_CONCURRENCY', 4),
};

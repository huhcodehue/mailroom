# Mailroom

Create hundreds of **receive-only mailboxes** on your own domain in one click, read what arrives in a web app, archive or delete them in bulk, and let read emails clean themselves up after 30 days.

```
 You ──► Vercel (static site: HTML + Tailwind + JS)
              │  /api/*  is proxied (same origin, so login cookies just work)
              ▼
        api.yourdomain.space  ──►  Contabo VPS
                                    ├─ Mailcow (Docker)  ← real mail server, mailboxes live here
                                    └─ Mailroom API (Node.js + SQLite)
                                          • talks to Mailcow's admin API to create / delete mailboxes
                                          • reads each mailbox over IMAP and stores new mail
Namecheap = DNS only (points your domain at the VPS)
```

**Replace `yourdomain.space` with your real domain everywhere in this guide.** About 1 to 2 hours the first time.

---

## What you need

- A domain on **Namecheap**
- A **Contabo VPS** with Ubuntu 22.04 or 24.04, at least **4 GB RAM** (Mailcow needs it) and a few dozen GB of disk
- A **GitHub** account and a **Vercel** account (free tier is fine)
- A computer with SSH

---

## Step 1: Prepare the VPS

SSH in (`ssh root@VPS_IP`) and run:

```bash
apt update && apt -y upgrade
apt -y install git curl ufw build-essential python3 openssl
curl -fsSL https://get.docker.com | sh          # installs Docker + Compose
hostnamectl set-hostname mail.yourdomain.space  # Mailcow requires a proper FQDN

# Firewall: SSH + mail + web. Port 3000 (the API) is only opened to Mailcow's Docker network.
ufw default deny incoming
ufw allow 22,25,80,143,443,465,587,993,995,110,4190/tcp
ufw allow from 172.22.1.0/24 to any port 3000 proto tcp
ufw --force enable
```

Contabo also has an optional firewall in its customer panel. If you use it, allow the same ports.
Because Mailroom is **incoming only**, you do not need outbound port 25 (the one Contabo restricts) or reverse DNS for sending.

---

## Step 2: DNS records at Namecheap

Namecheap → Domain List → **Manage** → **Advanced DNS**. Make sure **Nameservers** is set to *Namecheap BasicDNS*, and that *Mail Settings* is **not** set to Email Forwarding. Delete any default parking records, then add:

| Type  | Host    | Value                              | Notes |
|-------|---------|------------------------------------|-------|
| A     | `mail`  | `VPS_IP`                           | mail server name |
| A     | `api`   | `VPS_IP`                           | Mailroom API |
| MX    | `@`     | `mail.yourdomain.space.` priority 10 | where incoming mail goes |
| TXT   | `@`     | `v=spf1 mx -all`                   | |
| TXT   | `_dmarc`| `v=DMARC1; p=none`                 | |
| CNAME | `autodiscover` | `mail.yourdomain.space.`    | optional, for mail apps |
| CNAME | `autoconfig`   | `mail.yourdomain.space.`    | optional |

You will add the **DKIM** TXT record in Step 4. DNS usually updates within minutes; check with `dig MX yourdomain.space`.

---

## Step 3: Install Mailcow

```bash
cd /opt
git clone https://github.com/mailcow/mailcow-dockerized
cd mailcow-dockerized
./generate_config.sh        # enter mail.yourdomain.space when asked; choose the stable branch
nano mailcow.conf
```

In `mailcow.conf`, add or change this line so the certificate also covers your API name:

```
ADDITIONAL_SAN=api.yourdomain.space
```

Then start it:

```bash
docker compose pull
docker compose up -d
```

Wait a few minutes, then open `https://mail.yourdomain.space`. Log in as **admin** with the default password printed in Mailcow's docs (`moohoo`) and **change it immediately** (top right → Edit).

---

## Step 4: Configure Mailcow for bulk mailboxes

In the Mailcow admin UI:

1. **E-Mail → Configuration → Domains → Add domain** → `yourdomain.space`.
   Set these limits, otherwise bulk creation stops after 10 mailboxes:
   - **Max. possible mailboxes**: `1000` (or more)
   - **Max. quota per mailbox (MiB)**: `100`
   - **Domain quota (MiB)**: at least *mailboxes × per-mailbox quota* (for example 1000 × 25 = `25000`). Make sure your VPS disk can hold it.
   - **Default mailbox quota**: `25`
2. **DKIM**: on the same Domains page, open the domain's DKIM section, generate a 2048-bit key, and copy the TXT record to Namecheap (host `dkim._domainkey`).
3. **System → Configuration → Access → API**:
   - Tick **Activate API** with **read/write access**.
   - In "Allow API access from these IPs" add your **VPS_IP** and `172.22.1.1` (comma or space separated).
   - Copy the generated API key. You need it in Step 5.
4. Check **System → Configuration → Options → Password policy**. Mailroom generates 24-character random passwords, so default rules pass.

Test the API from the VPS (should print JSON, not an error):

```bash
curl -s -H "X-API-Key: YOUR_KEY" https://mail.yourdomain.space/api/v1/get/domain/all | head -c 300
```

---

## Step 5: Put the code on GitHub

On your computer, unzip this project, then:

```bash
cd mailroom
git init && git add . && git commit -m "Mailroom"
# create an empty PRIVATE repo on github.com first, then:
git remote add origin https://github.com/YOU/mailroom.git
git branch -M main && git push -u origin main
```

`.gitignore` already keeps `.env` and the database out of Git. Keep the repository private.

---

## Step 6: Run the API on the VPS

```bash
# Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt -y install nodejs

useradd -r -m -s /usr/sbin/nologin mailroom
git clone https://github.com/YOU/mailroom.git /opt/mailroom
cd /opt/mailroom/server
npm install --omit=dev
cp .env.example .env
nano .env
```

Fill in `.env`:

| Setting | Value |
|---|---|
| `SESSION_SECRET` | output of `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | another `openssl rand -hex 32` (**back it up**: it protects stored mailbox passwords; losing it means losing access to them) |
| `MAIL_DOMAIN` | `yourdomain.space` |
| `MAILCOW_URL` | `https://mail.yourdomain.space` |
| `MAILCOW_API_KEY` | the key from Step 4 |
| `IMAP_HOST` | `mail.yourdomain.space` |
| `MAILBOX_QUOTA_MB` | `25` (must fit inside your Mailcow domain limits) |

Create your login (there is no public sign-up, on purpose) and start the service:

```bash
node scripts/user.js yourname 'a-long-password-here'
chown -R mailroom:mailroom /opt/mailroom
cp /opt/mailroom/deploy/mailroom.service /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now mailroom
journalctl -u mailroom -f          # should say: Mailroom API listening on 0.0.0.0:3000
```

Add more users any time with the same `node scripts/user.js` command. Running it for an existing name resets that password.

### Expose the API as `https://api.yourdomain.space`

Mailcow already owns ports 80 and 443, so we hook the API into Mailcow's own nginx:

```bash
cp /opt/mailroom/deploy/mailcow-api-nginx.conf /opt/mailcow-dockerized/data/conf/nginx/api.conf
nano /opt/mailcow-dockerized/data/conf/nginx/api.conf     # replace YOURDOMAIN
cd /opt/mailcow-dockerized
docker compose up -d                                       # picks up ADDITIONAL_SAN
docker compose restart acme-mailcow nginx-mailcow
```

Give the certificate a minute, then test: `curl https://api.yourdomain.space/api/health` → `{"ok":true}`.

---

## Step 7: Deploy the website on Vercel

1. Edit `vercel.json` and replace `api.YOURDOMAIN.space` with your real API hostname. Commit and push.
2. On vercel.com: **Add New → Project →** import your GitHub repo. Leave the defaults (they come from `vercel.json`): build command `npm run build`, output directory `dist`. Set Framework Preset to **Other** if asked.
3. Click **Deploy**. Open the Vercel URL and sign in with the user from Step 6.
4. Optional custom domain, for example `app.yourdomain.space`: in Vercel → Settings → Domains add it, then in Namecheap add `CNAME app → cname.vercel-dns.com.`

Every `git push` redeploys the site. To update the API after a push: `cd /opt/mailroom && git pull && cd server && npm install --omit=dev && systemctl restart mailroom`.

---

## Step 8: Try it

1. Sign in → **Generate** → enter `alice` (or switch to Name and surname: Alice / Storm), keep "Add numbers" ticked, choose `10`, click **Create mailboxes**.
2. Watch the progress card. Roughly 1 to 3 seconds per mailbox, so 500 takes several minutes. You can close the tab; the server keeps going.
3. Open **My Mailboxes** → click an address → send it an email from Gmail. It shows up within about 2 minutes (or press **Check mail**).

---

## How it behaves

- **Names:** a name like Alice Storm becomes `alicestorm`, `alice.storm`, `astorm`, `storm.alice`, and so on. With numbers on, it adds suffixes such as `astorm2323` or `alice.stormxu10`. Existing addresses are skipped automatically, so you always get the exact number you asked for.
- **Without numbers**, only a few dozen variations exist per name. If you ask for more, you get a clear message instead of a partial batch.
- **Incoming only:** each mailbox has SMTP sending switched off (`smtp_access=0`). If your Mailcow version ignores that flag, the API logs a warning. Check the mailbox's settings in Mailcow, or leave it, since outbound port 25 is blocked on Contabo anyway.
- **Archive** only hides a mailbox from *My Mailboxes* (it moves to *Archived*). It keeps receiving mail. **Delete** removes the address and its mail permanently, and later mail to it bounces.
- **Mass actions:** tick boxes, use "Select page", or "Select all N matching" to act on every mailbox in the current search.
- **30-day cleanup:** every hour the server permanently deletes emails that were **read** more than 30 days ago, both from the app and from the mail server. Unread emails are never auto-deleted. Change it with `RETENTION_DAYS`.
- **Mail sync:** the server checks every mailbox over IMAP every 2 minutes (`SYNC_INTERVAL_SECONDS`). For 1000+ mailboxes raise this to 300.
- **Passwords:** each mailbox gets a random password, stored AES-256-encrypted. *Login details* on a mailbox shows it, so you can also use any mail app or Mailcow's SOGo webmail. *Export CSV* downloads them in bulk.
- Attachments are not stored by the web app (they remain in the real mailbox until it is deleted).

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Generate says "Mailcow API HTTP 401/403" | API key wrong, or the VPS IP / `172.22.1.1` is missing from the API allow-list (Step 4). |
| Stops after 10 mailboxes: "max mailboxes" | Raise **Max. possible mailboxes** and domain quota on the Mailcow domain. |
| Stops with a quota error | Domain quota is too small for *count × MAILBOX_QUOTA_MB*. |
| Password error | A stricter Mailcow password policy; relax it or tell me the rule and lengthen the generator. |
| `api.` URL shows a certificate warning | `ADDITIONAL_SAN` missing, or the `api` A record isn't live yet. Fix, then restart `acme-mailcow`. |
| Login works on the API but not on Vercel | `vercel.json` destination wrong, or `COOKIE_SECURE=false` while using HTTPS. |
| Mail never appears | Check the MX record (`dig MX yourdomain.space`), ports 25/993 open, and `journalctl -u mailroom` for `[sync]` errors. |
| 502 from `api.` | Service down (`systemctl status mailroom`) or the `ufw allow from 172.22.1.0/24 … 3000` rule is missing. |
| `npm install` fails on better-sqlite3 | `apt install build-essential python3`, then retry. |

---

## Run it locally (optional)

```bash
npm install && npm run build            # builds Tailwind CSS into public/styles.css
cd server && npm install && cp .env.example .env   # fill in .env, set COOKIE_SECURE=false and SERVE_FRONTEND=true
node scripts/user.js me 'a-long-password'
npm start                               # open http://localhost:3000
```

The API needs a reachable Mailcow, so local testing only fully works against your real VPS.

---

## Security and responsible use

- Keep the GitHub repo private, never commit `.env`, and use long, unique passwords. Sign-in is rate-limited and sessions are HttpOnly cookies. Back up `server/data/` and `ENCRYPTION_KEY`.
- Email bodies are shown inside a sandboxed frame with remote content blocked, so tracking pixels and scripts do not run.
- Only use this on a domain you own, for mail you are entitled to receive. Do not use bulk addresses to evade a service's sign-up limits or terms, and keep an `abuse@yourdomain.space` mailbox so complaints reach you.

## Project layout

```
public/            index.html + app.js (the whole UI)
src/input.css      Tailwind entry   ·   tailwind.config.js
vercel.json        build settings + /api proxy to your VPS
server/src/        Express API: auth, Mailcow client, name generator, IMAP sync, jobs, workers
server/scripts/    user.js (create users / reset passwords)
deploy/            systemd unit + Mailcow nginx snippet
```

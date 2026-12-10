# Mailroom

Create hundreds of **receive-only mailboxes** on your own domain in one click, read what arrives in a web app, archive or delete them in bulk, and let read emails delete themselves after 30 days.

Everything runs on **one Contabo VPS**. GitHub only stores your code.

```
                    Namecheap (DNS only)
        afroraw.space  →  points at your VPS IP
                              │
              ┌───────────────▼────────────────────────┐
              │ Contabo VPS                            │
              │                                        │
 Browser ───► │ Mailcow nginx (ports 80/443)           │
 app.afroraw  │    └─► Mailroom (Node.js, port 3000)   │
 .space       │          • serves the website          │
              │          • /api  (login, generator…)   │
              │          • talks to Mailcow's API      │
 Other mail ─►│ Mailcow mail server (port 25, 993…)    │
 servers      │    mail.afroraw.space  (mailboxes)     │
              └────────────────────────────────────────┘
GitHub (private repo) ──git pull──► VPS      (this is how you deploy updates)
```

| Name | What it is |
|---|---|
| `mail.afroraw.space` | the mail server and Mailcow admin panel |
| `app.afroraw.space`  | **your website** (login, generate, read mail) |
| `you@afroraw.space`  | the addresses you generate |

> I assumed the website address is `app.afroraw.space` (your domain is afroraw.space). If you want a different name, replace it everywhere in this guide **and** in `deploy/mailcow-app-nginx.conf`.

Time needed: about 1 to 2 hours the first time.

---

## What you need

- Domain `afroraw.space` on **Namecheap**
- A **Contabo VPS** running Ubuntu 22.04 or 24.04 with **at least 4 GB RAM** (Mailcow needs it) and enough disk for your mailboxes
- A **GitHub** account
- A way to SSH into the VPS (Terminal on Mac/Linux, or PowerShell on Windows)

Throughout, `VPS_IP` means your server's IPv4 address from the Contabo welcome email.

---

## Step 1: Put the code on GitHub

1. On github.com, create a new **private** repository called `mailroom` (empty, no README).
2. On your computer, unzip the project and run inside the `mailroom` folder:

```bash
git init
git add .
git commit -m "Mailroom"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/mailroom.git
git push -u origin main
```

`.gitignore` already keeps passwords (`.env`) and the database out of Git.

---

## Step 2: Add DNS records at Namecheap

Namecheap → **Domain List** → **Manage** next to afroraw.space → **Advanced DNS**.

First check:
- **Nameservers** (Domain tab) is set to *Namecheap BasicDNS*.
- **Mail Settings** (Advanced DNS tab) is **not** "Email Forwarding".
- Delete the default parking records (the URL redirect and the `www` CNAME).

Then add these records (in Namecheap, **Host** `@` means the root domain; never type the full domain in Host):

| Type  | Host    | Value                                  | TTL |
|-------|---------|----------------------------------------|-----|
| A     | `mail`  | `VPS_IP`                               | Automatic |
| A     | `app`   | `VPS_IP`                               | Automatic |
| MX    | `@`     | `mail.afroraw.space.` (priority `10`)  | Automatic |
| TXT   | `@`     | `v=spf1 mx -all`                       | Automatic |
| TXT   | `_dmarc`| `v=DMARC1; p=none`                     | Automatic |
| CNAME | `autodiscover` | `mail.afroraw.space.`           | Automatic |
| CNAME | `autoconfig`   | `mail.afroraw.space.`           | Automatic |

You will add one more record (DKIM) in Step 6. Nothing else is needed: **no `api` record**, because the website and API share `app.afroraw.space`.

Check it worked (may take a few minutes), from your computer:

```bash
nslookup mail.afroraw.space
nslookup app.afroraw.space
nslookup -type=mx afroraw.space
```

---

## Step 3: Prepare the VPS

Connect: `ssh root@VPS_IP`, then:

```bash
apt update && apt -y upgrade
apt -y install git curl ufw build-essential python3 openssl
curl -fsSL https://get.docker.com | sh        # installs Docker and Compose
hostnamectl set-hostname mail.afroraw.space   # Mailcow needs a proper hostname

# Firewall: SSH, web, and mail ports. Port 3000 is open only to Mailcow's Docker network.
ufw default deny incoming
ufw allow 22,25,80,110,143,443,465,587,993,995,4190/tcp
ufw allow from 172.22.1.0/24 to any port 3000 proto tcp
ufw --force enable
```

Contabo also has an optional firewall in its customer panel. If you use it, allow the same ports.

Because Mailroom only **receives** mail, you do not need outbound port 25 (the one Contabo restricts) or reverse DNS.

---

## Step 4: Install Mailcow (the mail server)

```bash
cd /opt
git clone https://github.com/mailcow/mailcow-dockerized
cd mailcow-dockerized
./generate_config.sh
```

When asked, enter the hostname `mail.afroraw.space`, your timezone, and choose the **master** (stable) branch. Then edit the config:

```bash
nano mailcow.conf
```

Add this line (so Mailcow's HTTPS certificate also covers your website name):

```
ADDITIONAL_SAN=app.afroraw.space
```

Save (Ctrl+O, Enter, Ctrl+X) and start Mailcow:

```bash
docker compose pull
docker compose up -d
```

Wait 3 to 5 minutes, then open **https://mail.afroraw.space** in your browser. Log in as `admin` with the default password from Mailcow's documentation (`moohoo`) and **change it immediately** (top right → Edit).

---

## Step 5: Configure Mailcow for bulk mailboxes

In the Mailcow admin panel:

**A. Add your domain.** **E-Mail → Configuration → Domains → Add domain** → `afroraw.space`. Set the limits, otherwise creation stops after 10 mailboxes:

| Setting | Value |
|---|---|
| Max. possible mailboxes | `1000` (or more) |
| Default mailbox quota (MiB) | `25` |
| Max. quota per mailbox (MiB) | `100` |
| Domain quota (MiB) | at least *mailboxes × 25*, e.g. `25000` for 1000 mailboxes. Make sure your VPS disk can hold it. |

**B. Create an API key.** **System → Configuration → Access → API**:
1. Tick **Activate API** with **read/write** access.
2. In **Allow API access from these IPs** enter `VPS_IP 172.22.1.1` (separated by a space).
3. Click save, and **copy the API key**. You need it in Step 7.

**C. Test the API** from the VPS (it should print JSON, not an error):

```bash
curl -s -H "X-API-Key: YOUR_API_KEY" https://mail.afroraw.space/api/v1/get/domain/all | head -c 300
```

---

## Step 6: Add the DKIM record

DKIM is a signature record. It is mainly for sending, but Mailcow expects it and some senders check it.

1. In Mailcow: **E-Mail → Configuration → Domains** → open `afroraw.space` → **DKIM**.
2. Choose key length **2048** and click **Add**.
3. Copy the TXT value it shows. In Namecheap add: Type **TXT**, Host `dkim._domainkey`, Value = the copied text.

---

## Step 7: Install Mailroom on the VPS

```bash
# Node.js 20
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt -y install nodejs

# A locked-down user to run the app
useradd -r -m -s /usr/sbin/nologin mailroom

# Download your code. For a private repo, set up a deploy key first (see the tip below).
git clone git@github.com:YOUR-USERNAME/mailroom.git /opt/mailroom
cd /opt/mailroom/server
npm install --omit=dev
cp .env.example .env
nano .env
```

> **Tip: access to a private repo.** On the VPS run `ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519 && cat ~/.ssh/id_ed25519.pub`. On GitHub open your repo → **Settings → Deploy keys → Add deploy key**, paste the key and save (read-only is fine). Then run `ssh -T git@github.com` once and answer `yes`.

Fill in `.env` (the domain names are already set to afroraw.space):

| Setting | What to put |
|---|---|
| `SESSION_SECRET` | run `openssl rand -hex 32` and paste the result |
| `ENCRYPTION_KEY` | run `openssl rand -hex 32` again and paste a **different** result. **Back it up.** It encrypts the stored mailbox passwords, and losing it means losing them. |
| `MAILCOW_API_KEY` | the API key from Step 5 |
| `MAILBOX_QUOTA_MB` | `25` (must fit inside your Mailcow domain limits) |

Then set permissions, create **your login**, and start the service. Note there is no public sign-up, on purpose:

```bash
cd /opt/mailroom/server
mkdir -p data
chown mailroom:mailroom .env data && chmod 600 .env
runuser -u mailroom -- node scripts/user.js yourname 'a-long-password-here'

cp /opt/mailroom/deploy/mailroom.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now mailroom
journalctl -u mailroom -n 20 --no-pager
```

The log should say `Mailroom API listening on 0.0.0.0:3000`. If it complains about a missing setting, fix `.env` and run `systemctl restart mailroom`.

To add more users later, or reset a password, run the same `runuser -u mailroom -- node scripts/user.js name 'password'` command.

---

## Step 8: Publish the site at app.afroraw.space

Mailcow already owns ports 80 and 443, so we plug the website into Mailcow's own nginx:

```bash
cp /opt/mailroom/deploy/mailcow-app-nginx.conf /opt/mailcow-dockerized/data/conf/nginx/app.conf
cd /opt/mailcow-dockerized
docker compose up -d                              # applies ADDITIONAL_SAN
docker compose restart acme-mailcow               # requests the certificate for app.afroraw.space
sleep 60
docker compose restart nginx-mailcow
```

Test it:

```bash
curl https://app.afroraw.space/api/health
```

You should see `{"ok":true}`. Now open **https://app.afroraw.space** in your browser and sign in.

If you get a certificate warning, wait a few minutes and check `docker compose logs acme-mailcow | tail -30`. The usual cause is that the `app` DNS record hasn't propagated yet.

---

## Step 9: Try it

1. Sign in → **Generate**. Enter `alice` (or switch to *Name and surname*: Alice / Storm), keep **Add numbers** ticked, choose `10`, and click **Create mailboxes**.
2. Watch the progress card. It takes roughly 1 to 3 seconds per mailbox, so 500 takes several minutes. You can close the tab and the server keeps going.
3. Open **My Mailboxes** → click an address → send it an email from Gmail. It appears within about 2 minutes (or press **Check mail**).

---

## Updating the site later

Edit code on your computer, push to GitHub, then on the VPS:

```bash
bash /opt/mailroom/deploy/update.sh
```

This pulls the latest code, installs dependencies and restarts the app. Front-end changes only need a browser refresh after the pull.

---

## How it behaves

- **Names:** Alice Storm becomes `alicestorm`, `alice.storm`, `astorm`, `storm.alice`, and so on. With numbers on you also get `astorm2323` or `alice.stormxu10`. Addresses that already exist are skipped, so you get the exact count you asked for.
- **Without numbers**, only a few dozen variations exist per name. Asking for more gives a clear message instead of a partial batch.
- **Incoming only:** each mailbox has SMTP sending switched off (`smtp_access=0`). If your Mailcow version ignores that flag, the app logs a warning. Check one mailbox's settings in Mailcow, or leave it, since outbound port 25 is blocked on Contabo anyway.
- **Archive** only hides a mailbox from *My Mailboxes* (it moves to *Archived*) and it keeps receiving mail. **Delete** removes the address and its mail permanently, and later mail to it bounces.
- **Mass actions:** tick boxes, use *Select page*, or *Select all N matching* to act on every mailbox in the current search.
- **30-day cleanup:** every hour the server permanently deletes emails that were **read** more than 30 days ago, from both the app and the mail server. Unread emails are never auto-deleted. Change it with `RETENTION_DAYS` in `.env`.
- **Mail sync:** every mailbox is checked over IMAP every 2 minutes (`SYNC_INTERVAL_SECONDS`). For 1000+ mailboxes raise it to `300`.
- **Passwords:** each mailbox gets a random password, stored encrypted. *Login details* shows it, so you can also use any mail app or Mailcow's webmail at `https://mail.afroraw.space/SOGo/`. *Export CSV* downloads them in bulk.
- Attachments are not stored by the web app. They stay in the real mailbox until it is deleted.
- The page loads Tailwind CSS and fonts from public CDNs, so the browser needs internet access.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| Generate says "Mailcow API HTTP 401/403" | Wrong API key, or `VPS_IP` / `172.22.1.1` is missing from the API allow-list (Step 5B). |
| Stops after 10 mailboxes | Raise **Max. possible mailboxes** and the domain quota in Mailcow (Step 5A). |
| Stops with a quota error | Domain quota is smaller than *count × MAILBOX_QUOTA_MB*. |
| Password error | Mailcow has a stricter password policy. Relax it under System → Configuration → Options. |
| Certificate warning on app. | `ADDITIONAL_SAN` missing, or the `app` DNS record isn't live yet. Fix it, then `docker compose restart acme-mailcow nginx-mailcow`. |
| 502 Bad Gateway | The app isn't running (`systemctl status mailroom`), or the `ufw allow from 172.22.1.0/24 … 3000` rule is missing. |
| Sign-in works then logs you out | `COOKIE_SECURE=false` while using HTTPS (or `true` while using plain http locally). |
| Mail never appears | Check the MX record (`nslookup -type=mx afroraw.space`), that ports 25 and 993 are open, and `journalctl -u mailroom -f` for `[sync]` errors. |
| `npm install` fails on better-sqlite3 | `apt install build-essential python3`, then retry. |

---

## Run it on your own computer (optional)

```bash
cd server && npm install && cp .env.example .env
# fill in .env and set COOKIE_SECURE=false
node scripts/user.js me 'a-long-password'
npm start        # open http://localhost:3000
```

The app needs a reachable Mailcow to create mailboxes, so full testing only works against your real VPS.

---

## Security and responsible use

- Keep the GitHub repo private and never commit `.env`. Use long, unique passwords. Sign-in is rate-limited and sessions use HttpOnly cookies.
- Back up `/opt/mailroom/server/data/` and your `ENCRYPTION_KEY`.
- Email bodies display inside a sandboxed frame with remote content blocked, so tracking pixels and scripts don't run.
- Only use this for a domain you own and mail you are entitled to receive. Don't use bulk addresses to get around other services' sign-up limits or terms, and keep an `abuse@afroraw.space` mailbox so complaints reach you.

## Project layout

```
public/            the website: index.html + app.js
server/src/        the Node.js app: login, Mailcow client, name generator, IMAP sync, jobs
server/scripts/    user.js (create users / reset passwords)
deploy/            mailroom.service (systemd), mailcow-app-nginx.conf, update.sh
```

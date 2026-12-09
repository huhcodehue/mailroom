/* Mailroom frontend: vanilla JS single-page app. All API calls go to /api (proxied to the VPS by Vercel). */
(() => {
  'use strict';

  /* ---------- helpers ---------- */
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const app = $('#app');
  const state = { user: null, config: { domain: 'example.space', retentionDays: 30, maxPerJob: 1000 } };

  const ICONS = {
    trash: '<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/>',
    archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11h14V8M10 12h4"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/>',
    download: '<path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9m-3 3l3 3"/>',
  };
  const icon = (n, size = 16) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

  function ago(ts) {
    if (!ts) return 'never';
    const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
    return new Date(ts).toLocaleDateString();
  }

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch('/api' + path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* not json */ }
    if (res.status === 401 && !path.startsWith('/login')) {
      state.user = null;
      renderLogin('Your session expired. Sign in again.');
      throw new Error('Session expired');
    }
    if (!res.ok) throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), { status: res.status });
    return data;
  }

  function toast(msg, kind = 'ok') {
    const el = document.createElement('div');
    el.setAttribute('role', 'status');
    el.className = `pointer-events-auto max-w-md rounded-md px-4 py-2.5 text-sm shadow-lg ${kind === 'err' ? 'bg-warn text-white' : 'bg-ink text-white'}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(() => el.remove(), kind === 'err' ? 6000 : 3000);
  }

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied'); }
    catch { toast('Copy failed. Select the text and copy it manually.', 'err'); }
  }

  function confirmDialog({ title, text, confirmLabel = 'Confirm', danger = false, typeToConfirm = '' }) {
    return new Promise((resolve) => {
      const wrap = document.createElement('div');
      wrap.className = 'fixed inset-0 z-50 flex items-end justify-center bg-ink/50 p-3 sm:items-center';
      wrap.innerHTML = `
        <div role="dialog" aria-modal="true" class="card w-full max-w-md p-5 shadow-xl">
          <h2 class="text-lg font-bold">${esc(title)}</h2>
          <p class="mt-2 text-sm text-muted">${esc(text)}</p>
          ${typeToConfirm ? `<label class="mt-4 block text-sm">Type <b class="font-mono">${esc(typeToConfirm)}</b> to continue
            <input id="dlg-type" class="field mt-1 font-mono" autocomplete="off" /></label>` : ''}
          <div class="mt-5 flex justify-end gap-2">
            <button class="btn btn-ghost" data-x="no">Cancel</button>
            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-x="yes" ${typeToConfirm ? 'disabled' : ''}>${esc(confirmLabel)}</button>
          </div>
        </div>`;
      document.body.appendChild(wrap);
      const yes = $('[data-x=yes]', wrap);
      const done = (v) => { wrap.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') done(false); };
      document.addEventListener('keydown', onKey);
      $('[data-x=no]', wrap).onclick = () => done(false);
      yes.onclick = () => done(true);
      wrap.addEventListener('click', (e) => { if (e.target === wrap) done(false); });
      const t = $('#dlg-type', wrap);
      if (t) { t.addEventListener('input', () => { yes.disabled = t.value.trim() !== typeToConfirm; }); t.focus(); } else yes.focus();
    });
  }

  /* ---------- background job banner ---------- */
  let jobTimer = null;
  function trackJob(jobId, label, onDone) {
    sessionStorage.setItem('mr_job', JSON.stringify({ jobId, label }));
    clearTimeout(jobTimer);
    const el = $('#job-banner');
    const tick = async () => {
      try {
        const j = await api('/jobs/' + jobId);
        const pct = j.total ? Math.min(100, Math.round(((j.done + j.failed) / j.total) * 100)) : 0;
        const finished = j.status !== 'running';
        const bad = j.status === 'failed' || j.status === 'partial';
        el.innerHTML = `
          <div class="card p-4 shadow-xl" role="status" aria-live="polite">
            <div class="flex items-center justify-between gap-3">
              <p class="text-sm font-medium">${esc(label)}</p>
              <p class="font-mono text-xs text-muted">${j.done + j.failed} / ${j.total}</p>
            </div>
            <div class="mt-2 h-2 overflow-hidden rounded-full bg-paper">
              <div class="h-full ${bad ? 'bg-warn' : 'bg-accent'}" style="width:${pct}%"></div>
            </div>
            ${finished ? `<p class="mt-2 text-sm ${bad ? 'text-warn' : 'text-muted'}">${esc(j.message)}</p>
              <div class="mt-3 flex justify-end"><button class="btn btn-ghost" id="job-close">Dismiss</button></div>`
              : `<p class="mt-2 text-xs text-muted">Running on the server. You can leave this page.</p>`}
          </div>`;
        if (finished) {
          sessionStorage.removeItem('mr_job');
          $('#job-close').onclick = () => { el.innerHTML = ''; };
          if (onDone) onDone(j);
          return;
        }
      } catch (e) {
        if (e.status === 404) { el.innerHTML = ''; sessionStorage.removeItem('mr_job'); return; }
      }
      jobTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  /* ---------- login ---------- */
  function renderLogin(notice = '') {
    app.innerHTML = `
      <main class="mx-auto grid min-h-screen max-w-5xl items-center gap-10 px-5 py-10 md:grid-cols-2">
        <section>
          <h1 class="text-4xl font-bold leading-tight sm:text-5xl">Mailroom</h1>
          <p class="mt-4 max-w-md text-muted">Create hundreds of receive-only mailboxes on your own domain, read what arrives, and clear them out when you are done.</p>
          <p class="mt-8 font-mono text-sm leading-7 text-ink/80">alice@${esc(state.config.domain)}<br>astorm2323@${esc(state.config.domain)}<br>alice.stormxu10@${esc(state.config.domain)}</p>
        </section>
        <form id="login" class="card p-6 shadow-sm" novalidate>
          <h2 class="text-xl font-bold">Sign in</h2>
          ${notice ? `<p class="mt-2 rounded-md bg-warn-soft px-3 py-2 text-sm text-warn">${esc(notice)}</p>` : ''}
          <label class="mt-4 block text-sm font-medium" for="lu">Username</label>
          <input id="lu" class="field mt-1" autocomplete="username" required autofocus />
          <label class="mt-4 block text-sm font-medium" for="lp">Password</label>
          <input id="lp" type="password" class="field mt-1" autocomplete="current-password" required />
          <p id="lerr" class="mt-3 hidden text-sm text-warn" role="alert"></p>
          <button class="btn btn-primary mt-5 w-full" type="submit">Sign in</button>
        </form>
      </main>`;
    $('#login').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('button', e.target); btn.disabled = true;
      try {
        const r = await api('/login', { method: 'POST', body: { username: $('#lu').value.trim(), password: $('#lp').value } });
        state.user = r.user;
        location.hash = '#/generate';
        boot();
      } catch (err) {
        const p = $('#lerr'); p.textContent = err.message; p.classList.remove('hidden'); btn.disabled = false;
      }
    });
  }

  /* ---------- shell ---------- */
  function renderShell() {
    if ($('#view')) return;
    app.innerHTML = `
      <header class="sticky top-0 z-30 bg-ink text-white">
        <div class="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <a href="#/generate" class="text-lg font-bold tracking-tight">Mailroom</a>
          <button id="burger" class="btn-icon !text-white hover:!bg-white/10 md:hidden" aria-label="Menu" aria-expanded="false">${icon('menu', 20)}</button>
          <nav id="nav" class="hidden items-center gap-1 text-sm md:flex">
            <a data-nav="generate" href="#/generate" class="rounded-md px-3 py-1.5">Generate</a>
            <a data-nav="mailboxes" href="#/mailboxes" class="rounded-md px-3 py-1.5">My Mailboxes</a>
            <a data-nav="archived" href="#/archived" class="rounded-md px-3 py-1.5">Archived</a>
            <span class="mx-2 h-5 w-px bg-white/20"></span>
            <span class="px-2 text-white/70">${esc(state.user.username)}</span>
            <button id="logout" class="rounded-md px-3 py-1.5 hover:bg-white/10">Sign out</button>
          </nav>
        </div>
      </header>
      <main id="view" class="mx-auto max-w-6xl px-4 py-6 sm:py-8"></main>`;
    $('#burger').onclick = () => {
      const nav = $('#nav'); const open = nav.classList.toggle('hidden') === false;
      nav.classList.toggle('flex', open); nav.classList.toggle('flex-col', open);
      nav.classList.toggle('items-stretch', open); nav.classList.toggle('pb-3', open);
      $('#burger').setAttribute('aria-expanded', String(open));
    };
    $('#logout').onclick = async () => { await api('/logout', { method: 'POST' }).catch(() => {}); state.user = null; location.hash = ''; renderLogin(); };
  }

  function setActive(name) {
    $$('[data-nav]').forEach((a) => {
      const on = a.dataset.nav === name;
      a.classList.toggle('bg-white/15', on);
      a.classList.toggle('text-white', on);
      a.classList.toggle('text-white/75', !on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    const nav = $('#nav');
    if (window.innerWidth < 768 && nav) { nav.classList.add('hidden'); nav.classList.remove('flex', 'flex-col', 'pb-3'); }
  }

  /* ---------- generate ---------- */
  function sampleAddresses(mode, v, nums) {
    const strip = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    let bases;
    if (mode === 'name') {
      const f = strip(v.first), l = strip(v.last);
      if (!f || !l) return [];
      bases = [`${f}${l}`, `${f}.${l}`, `${f[0]}${l}`, `${l}${f}`, `${f}_${l[0]}`];
    } else {
      const u = strip(v.user);
      if (!u) return [];
      bases = [u, `the${u}`, `${u}.mail`, `real${u}`, `${u}hq`];
    }
    const suffix = ['2323', 'xu10', '57', '4821', 'qd7'];
    return bases.map((b, i) => (nums ? b + suffix[i] : b) + '@' + state.config.domain);
  }

  function viewGenerate() {
    const v = $('#view');
    const max = state.config.maxPerJob;
    v.innerHTML = `
      <div class="grid gap-6 lg:grid-cols-5">
        <form id="gen" class="card p-5 sm:p-6 lg:col-span-3" novalidate>
          <h1 class="text-2xl font-bold">Generate mailboxes</h1>
          <p class="mt-1 text-sm text-muted">Each address gets its own receive-only mailbox on <b class="font-mono">${esc(state.config.domain)}</b>.</p>

          <div class="mt-5 inline-flex rounded-md border border-line bg-paper p-1 text-sm" role="tablist" aria-label="Name source">
            <button type="button" role="tab" data-mode="username" class="rounded px-3 py-1.5 font-medium">Username</button>
            <button type="button" role="tab" data-mode="name" class="rounded px-3 py-1.5 font-medium">Name and surname</button>
          </div>

          <div id="f-username" class="mt-4">
            <label class="block text-sm font-medium" for="g-user">Username</label>
            <input id="g-user" class="field mt-1" placeholder="alice" autocomplete="off" />
          </div>
          <div id="f-name" class="mt-4 grid hidden gap-4 sm:grid-cols-2">
            <div><label class="block text-sm font-medium" for="g-first">Name</label>
              <input id="g-first" class="field mt-1" placeholder="Alice" autocomplete="off" /></div>
            <div><label class="block text-sm font-medium" for="g-last">Surname</label>
              <input id="g-last" class="field mt-1" placeholder="Storm" autocomplete="off" /></div>
          </div>

          <label class="mt-5 flex items-start gap-3 text-sm">
            <input id="g-nums" type="checkbox" class="mt-0.5 h-4 w-4 accent-accent" checked />
            <span><b class="font-medium">Add numbers to addresses</b><br><span class="text-muted">Needed for large batches. Without numbers only a few dozen variations exist per name.</span></span>
          </label>

          <label class="mt-5 block text-sm font-medium" for="g-count">How many mailboxes (1 to ${max})</label>
          <div class="mt-1 flex flex-wrap items-center gap-2">
            <input id="g-count" type="number" min="1" max="${max}" value="10" inputmode="numeric" class="field w-32" />
            ${[10, 50, 100, 500].filter((n) => n <= max).map((n) => `<button type="button" data-preset="${n}" class="btn btn-ghost !px-3 !py-1.5">${n}</button>`).join('')}
          </div>

          <p id="g-err" class="mt-4 hidden rounded-md bg-warn-soft px-3 py-2 text-sm text-warn" role="alert"></p>
          <button id="g-go" class="btn btn-primary mt-6 w-full sm:w-auto" type="submit">Create mailboxes</button>
        </form>

        <aside class="lg:col-span-2">
          <div class="card p-5">
            <h2 class="text-sm font-medium text-muted">What the addresses will look like</h2>
            <ul id="g-preview" class="mt-3 space-y-2 font-mono text-sm break-all"></ul>
            <p class="mt-4 text-xs text-muted">A preview only. The server picks the final variations and skips any that already exist.</p>
          </div>
          <div class="card mt-4 p-5 text-sm text-muted">
            Mailboxes are for incoming mail only. Read emails are deleted automatically ${state.config.retentionDays} days after you read them.
          </div>
        </aside>
      </div>`;

    let mode = 'username';
    const setMode = (m) => {
      mode = m;
      $$('[data-mode]', v).forEach((b) => {
        const on = b.dataset.mode === m;
        b.setAttribute('aria-selected', String(on));
        b.classList.toggle('bg-white', on); b.classList.toggle('shadow-sm', on); b.classList.toggle('text-muted', !on);
      });
      $('#f-username').classList.toggle('hidden', m !== 'username');
      $('#f-name').classList.toggle('hidden', m !== 'name');
      $('#f-name').classList.toggle('grid', m === 'name');
      preview();
    };
    const preview = () => {
      const list = sampleAddresses(mode, { user: $('#g-user').value, first: $('#g-first').value, last: $('#g-last').value }, $('#g-nums').checked);
      $('#g-preview').innerHTML = list.length ? list.map((a) => `<li>${esc(a)}</li>`).join('')
        : '<li class="font-sans text-muted">Type a name to see examples.</li>';
    };
    $$('[data-mode]', v).forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
    $$('[data-preset]', v).forEach((b) => (b.onclick = () => { $('#g-count').value = b.dataset.preset; }));
    ['#g-user', '#g-first', '#g-last', '#g-nums'].forEach((s) => $(s).addEventListener('input', preview));
    setMode('username');

    $('#gen').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#g-err'); err.classList.add('hidden');
      const btn = $('#g-go'); btn.disabled = true;
      try {
        const body = {
          mode, username: $('#g-user').value, firstName: $('#g-first').value, lastName: $('#g-last').value,
          allowNumbers: $('#g-nums').checked, count: Number($('#g-count').value),
        };
        const r = await api('/generate', { method: 'POST', body });
        toast('Started. Creating mailboxes…');
        trackJob(r.jobId, `Creating ${body.count} mailboxes`, (j) => { if (j.done) toast(`${j.done} mailboxes ready in My Mailboxes`); });
      } catch (ex) {
        err.textContent = ex.message; err.classList.remove('hidden');
      } finally { btn.disabled = false; }
    });
  }

  /* ---------- mailbox list (My Mailboxes / Archived) ---------- */
  function viewMailboxes(archived) {
    const v = $('#view');
    const st = { page: 1, search: '', selected: new Set(), allMatching: false, data: null };
    v.innerHTML = `
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 class="text-2xl font-bold">${archived ? 'Archived' : 'My Mailboxes'}</h1>
          <p id="mb-sub" class="text-sm text-muted">Loading…</p>
        </div>
        <input id="mb-search" type="search" class="field sm:max-w-xs" placeholder="Search addresses" aria-label="Search addresses" />
      </div>
      <div id="mb-bar" class="card mt-4 flex flex-wrap items-center gap-2 px-3 py-2"></div>
      <div id="mb-list" class="card mt-3 divide-y divide-line overflow-hidden"></div>
      <div id="mb-pager" class="mt-4 flex items-center justify-between text-sm"></div>`;

    const bodyFor = () => (st.allMatching ? { all: true, archived, search: st.search } : { ids: [...st.selected] });
    const count = () => (st.allMatching ? st.data.total : st.selected.size);

    async function load() {
      const q = new URLSearchParams({ archived: archived ? 1 : 0, search: st.search, page: st.page, pageSize: 50 });
      st.data = await api('/mailboxes?' + q);
      if (st.page > 1 && !st.data.items.length) { st.page = Math.max(1, st.page - 1); return load(); }
      draw();
    }

    function draw() {
      const d = st.data;
      $('#mb-sub').textContent = `${d.total} ${archived ? 'archived' : 'active'} mailbox${d.total === 1 ? '' : 'es'}`;
      const pageIds = d.items.map((m) => m.id);
      const allOnPage = pageIds.length > 0 && pageIds.every((id) => st.selected.has(id));
      const n = count();
      $('#mb-bar').innerHTML = `
        <label class="flex items-center gap-2 px-1 text-sm"><input id="sel-all" type="checkbox" class="h-4 w-4 accent-accent" ${allOnPage ? 'checked' : ''} ${pageIds.length ? '' : 'disabled'} /> Select page</label>
        ${n ? `<span class="text-sm text-muted">${n} selected</span>` : ''}
        ${allOnPage && d.total > pageIds.length && !st.allMatching ? `<button id="sel-match" class="text-sm font-medium text-accent underline">Select all ${d.total} matching</button>` : ''}
        <span class="flex-1"></span>
        <button class="btn btn-ghost" id="b-arch" ${n ? '' : 'disabled'}>${icon('archive')} ${archived ? 'Unarchive' : 'Archive'}</button>
        <button class="btn btn-ghost" id="b-exp">${icon('download')} Export CSV</button>
        <button class="btn btn-danger" id="b-del" ${n ? '' : 'disabled'}>${icon('trash')} Delete</button>`;

      $('#mb-list').innerHTML = d.items.length ? d.items.map((m) => `
        <div class="flex items-center gap-3 px-3 py-3 hover:bg-paper/60">
          <input type="checkbox" data-sel="${m.id}" class="h-4 w-4 shrink-0 accent-accent" aria-label="Select ${esc(m.address)}" ${st.selected.has(m.id) || st.allMatching ? 'checked' : ''} />
          <a href="#/mailbox/${m.id}" class="min-w-0 flex-1">
            <span class="block truncate font-mono text-sm font-medium">${esc(m.address)}</span>
            <span class="block text-xs text-muted">${m.total} email${m.total === 1 ? '' : 's'} · last ${m.last_received ? ago(m.last_received) : 'none yet'}</span>
          </a>
          ${m.unread ? `<span class="chip bg-accent-soft text-accent-dark">${m.unread} unread</span>` : ''}
          <button class="btn-icon hidden sm:inline-flex" data-copy="${esc(m.address)}" title="Copy address" aria-label="Copy address">${icon('copy')}</button>
          <button class="btn-icon" data-one-arch="${m.id}" title="${archived ? 'Unarchive' : 'Archive'}" aria-label="${archived ? 'Unarchive' : 'Archive'}">${icon('archive')}</button>
          <button class="btn-icon hover:!text-warn" data-one-del="${m.id}" title="Delete" aria-label="Delete">${icon('trash')}</button>
        </div>`).join('')
        : `<div class="px-4 py-12 text-center text-sm text-muted">${st.search ? 'No mailbox matches that search.'
          : archived ? 'Nothing archived. Archived mailboxes appear here.' : 'No mailboxes yet. <a class="font-medium text-accent underline" href="#/generate">Generate some</a>.'}</div>`;

      const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
      $('#mb-pager').innerHTML = pages > 1 ? `
        <button class="btn btn-ghost" id="pg-prev" ${st.page <= 1 ? 'disabled' : ''}>Previous</button>
        <span class="text-muted">Page ${st.page} of ${pages}</span>
        <button class="btn btn-ghost" id="pg-next" ${st.page >= pages ? 'disabled' : ''}>Next</button>` : '';
      wire();
    }

    function wire() {
      const on = (s, fn) => { const el = $(s); if (el) el.onclick = fn; };
      $('#sel-all').onchange = (e) => {
        st.allMatching = false;
        st.data.items.forEach((m) => (e.target.checked ? st.selected.add(m.id) : st.selected.delete(m.id)));
        draw();
      };
      on('#sel-match', () => { st.allMatching = true; draw(); });
      $$('[data-sel]').forEach((c) => (c.onchange = () => {
        if (st.allMatching) { st.allMatching = false; st.selected = new Set(st.data.items.map((m) => m.id)); }
        const id = Number(c.dataset.sel);
        c.checked ? st.selected.add(id) : st.selected.delete(id);
        draw();
      }));
      $$('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy)));
      $$('[data-one-arch]').forEach((b) => (b.onclick = () => doArchive({ ids: [Number(b.dataset.oneArch)] })));
      $$('[data-one-del]').forEach((b) => (b.onclick = () => doDelete({ ids: [Number(b.dataset.oneDel)] }, 1)));
      on('#b-arch', () => doArchive(bodyFor()));
      on('#b-del', () => doDelete(bodyFor(), count()));
      on('#b-exp', () => {
        const p = new URLSearchParams({ archived: archived ? 1 : 0, search: st.search });
        if (!st.allMatching && st.selected.size) p.set('ids', [...st.selected].join(','));
        window.location.href = '/api/mailboxes/export.csv?' + p;
      });
      on('#pg-prev', () => { st.page--; load(); });
      on('#pg-next', () => { st.page++; load(); });
    }

    async function doArchive(body) {
      try {
        const r = await api('/mailboxes/archive', { method: 'POST', body: { ...body, archived: !archived } });
        toast(`${r.count} mailbox${r.count === 1 ? '' : 'es'} ${archived ? 'moved back to My Mailboxes' : 'archived'}`);
        st.selected.clear(); st.allMatching = false; load();
      } catch (e) { toast(e.message, 'err'); }
    }

    async function doDelete(body, n) {
      const ok = await confirmDialog({
        title: `Delete ${n} mailbox${n === 1 ? '' : 'es'}?`,
        text: 'This permanently removes the address and every email in it. Anyone who emails it afterwards will get a bounce. This cannot be undone.',
        confirmLabel: 'Delete permanently', danger: true, typeToConfirm: n >= 20 ? 'DELETE' : '',
      });
      if (!ok) return;
      try {
        const r = await api('/mailboxes/delete', { method: 'POST', body });
        st.selected.clear(); st.allMatching = false;
        trackJob(r.jobId, `Deleting ${r.total} mailbox${r.total === 1 ? '' : 'es'}`, () => load());
      } catch (e) { toast(e.message, 'err'); }
    }

    let t;
    $('#mb-search').addEventListener('input', (e) => {
      clearTimeout(t);
      t = setTimeout(() => { st.search = e.target.value.trim(); st.page = 1; st.selected.clear(); st.allMatching = false; load(); }, 250);
    });
    load().catch((e) => toast(e.message, 'err'));
  }

  /* ---------- single mailbox ---------- */
  async function viewMailbox(id) {
    const v = $('#view');
    const st = { page: 1, filter: 'all', selected: new Set(), open: null, data: null, mb: null };
    v.innerHTML = '<p class="text-sm text-muted">Loading…</p>';
    try { st.mb = (await api('/mailboxes/' + id)).mailbox; } catch (e) { v.innerHTML = `<p class="text-warn">${esc(e.message)}</p>`; return; }

    v.innerHTML = `
      <a href="#/${st.mb.archived ? 'archived' : 'mailboxes'}" class="inline-flex items-center gap-1 text-sm text-muted hover:text-ink">${icon('back')} ${st.mb.archived ? 'Archived' : 'My Mailboxes'}</a>
      <div class="mt-2 flex flex-wrap items-center justify-between gap-3">
        <div class="flex min-w-0 items-center gap-2">
          <h1 class="truncate font-mono text-lg font-medium sm:text-xl">${esc(st.mb.address)}</h1>
          <button class="btn-icon" id="m-copy" aria-label="Copy address">${icon('copy')}</button>
        </div>
        <div class="flex flex-wrap gap-2">
          <button class="btn btn-ghost" id="m-cred">${icon('key')} Login details</button>
          <button class="btn btn-ghost" id="m-sync">${icon('refresh')} Check mail</button>
          <button class="btn btn-ghost" id="m-arch">${icon('archive')} ${st.mb.archived ? 'Unarchive' : 'Archive'}</button>
          <button class="btn btn-danger" id="m-del">${icon('trash')} Delete mailbox</button>
        </div>
      </div>
      <div id="m-cred-box" class="card mt-4 hidden p-4 text-sm"></div>
      <div class="mt-5 grid gap-4 lg:grid-cols-5">
        <section id="m-listwrap" class="lg:col-span-2">
          <div class="card">
            <div id="m-bar" class="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2"></div>
            <div id="m-list" class="divide-y divide-line"></div>
          </div>
          <div id="m-pager" class="mt-3 flex items-center justify-between text-sm"></div>
        </section>
        <section id="m-reader" class="hidden lg:col-span-3 lg:block"></section>
      </div>`;

    $('#m-copy').onclick = () => copy(st.mb.address);
    $('#m-cred').onclick = async () => {
      const box = $('#m-cred-box');
      if (!box.classList.contains('hidden')) { box.classList.add('hidden'); return; }
      try {
        const c = await api(`/mailboxes/${id}/credentials`);
        box.classList.remove('hidden');
        box.innerHTML = `
          <p class="text-muted">Use these in any mail app (IMAP) or in webmail. Sending is disabled on this mailbox.</p>
          <dl class="mt-3 grid gap-x-4 gap-y-2 font-mono text-xs sm:grid-cols-[8rem_1fr] sm:text-sm">
            <dt class="text-muted">Username</dt><dd class="break-all">${esc(c.address)}</dd>
            <dt class="text-muted">Password</dt><dd class="break-all">${esc(c.password)} <button class="ml-2 font-sans text-accent underline" data-c="${esc(c.password)}">copy</button></dd>
            <dt class="text-muted">IMAP server</dt><dd>${esc(c.imapHost)}, port ${esc(c.imapPort)} (SSL/TLS)</dd>
            <dt class="text-muted">Webmail</dt><dd><a class="text-accent underline" target="_blank" rel="noopener noreferrer" href="${esc(c.webmail)}">${esc(c.webmail)}</a></dd>
          </dl>`;
        $('[data-c]', box).onclick = (e) => copy(e.target.dataset.c);
      } catch (e) { toast(e.message, 'err'); }
    };
    $('#m-sync').onclick = async () => {
      try { await api(`/mailboxes/${id}/sync`, { method: 'POST' }); await load(); toast('Up to date'); } catch (e) { toast(e.message, 'err'); }
    };
    $('#m-arch').onclick = async () => {
      try { await api('/mailboxes/archive', { method: 'POST', body: { ids: [Number(id)], archived: !st.mb.archived } }); toast(st.mb.archived ? 'Moved back to My Mailboxes' : 'Archived'); location.hash = st.mb.archived ? '#/mailboxes' : '#/archived'; }
      catch (e) { toast(e.message, 'err'); }
    };
    $('#m-del').onclick = async () => {
      const ok = await confirmDialog({ title: 'Delete this mailbox?', text: `${st.mb.address} and all of its emails will be permanently removed.`, confirmLabel: 'Delete permanently', danger: true });
      if (!ok) return;
      try { const r = await api('/mailboxes/delete', { method: 'POST', body: { ids: [Number(id)] } }); trackJob(r.jobId, 'Deleting mailbox', () => { location.hash = '#/mailboxes'; }); }
      catch (e) { toast(e.message, 'err'); }
    };

    async function load() {
      const q = new URLSearchParams({ page: st.page, filter: st.filter });
      st.data = await api(`/mailboxes/${id}/emails?${q}`);
      drawList();
    }

    function drawList() {
      const d = st.data;
      const ids = d.items.map((e) => e.id);
      const allOn = ids.length > 0 && ids.every((x) => st.selected.has(x));
      const n = st.selected.size;
      $('#m-bar').innerHTML = `
        <input id="e-all" type="checkbox" class="h-4 w-4 accent-accent" aria-label="Select all on page" ${allOn ? 'checked' : ''} ${ids.length ? '' : 'disabled'} />
        <select id="e-filter" class="rounded-md border border-line bg-white px-2 py-1 text-sm" aria-label="Filter">
          <option value="all" ${st.filter === 'all' ? 'selected' : ''}>All (${d.total})</option>
          <option value="unread" ${st.filter === 'unread' ? 'selected' : ''}>Unread</option>
        </select>
        <span class="flex-1"></span>
        ${n ? `<button class="btn-icon" id="e-read" title="Mark read">✓</button><button class="btn-icon hover:!text-warn" id="e-del" aria-label="Delete selected" title="Delete selected">${icon('trash')}</button>` : ''}
        <button class="text-xs text-muted underline hover:text-warn" id="e-wipe">Delete all</button>`;
      $('#m-list').innerHTML = d.items.length ? d.items.map((e) => `
        <div class="flex gap-3 px-3 py-3 ${st.open === e.id ? 'bg-accent-soft' : 'hover:bg-paper/60'}">
          <input type="checkbox" data-e="${e.id}" class="mt-1 h-4 w-4 shrink-0 accent-accent" aria-label="Select email" ${st.selected.has(e.id) ? 'checked' : ''} />
          <button class="min-w-0 flex-1 text-left" data-open="${e.id}">
            <span class="flex items-baseline justify-between gap-2">
              <span class="truncate text-sm ${e.is_read ? '' : 'font-bold'}">${esc(e.from_name || e.from_addr || 'Unknown sender')}</span>
              <span class="shrink-0 text-xs text-muted">${ago(e.received_at)}</span>
            </span>
            <span class="block truncate text-sm ${e.is_read ? 'text-muted' : 'font-medium'}">${esc(e.subject || '(no subject)')}</span>
            <span class="block truncate text-xs text-muted">${esc(e.preview || '')}</span>
          </button>
        </div>`).join('')
        : `<p class="px-4 py-10 text-center text-sm text-muted">${st.filter === 'unread' ? 'No unread emails.' : 'No emails yet. New mail appears here within about two minutes, or tap Check mail.'}</p>`;
      const pages = Math.max(1, Math.ceil(d.total / d.pageSize));
      $('#m-pager').innerHTML = pages > 1 ? `<button class="btn btn-ghost" id="p-prev" ${st.page <= 1 ? 'disabled' : ''}>Newer</button><span class="text-muted">${st.page} / ${pages}</span><button class="btn btn-ghost" id="p-next" ${st.page >= pages ? 'disabled' : ''}>Older</button>` : '';

      $('#e-all').onchange = (e) => { ids.forEach((x) => (e.target.checked ? st.selected.add(x) : st.selected.delete(x))); drawList(); };
      $('#e-filter').onchange = (e) => { st.filter = e.target.value; st.page = 1; st.selected.clear(); load(); };
      $$('[data-e]').forEach((c) => (c.onchange = () => { const x = Number(c.dataset.e); c.checked ? st.selected.add(x) : st.selected.delete(x); drawList(); }));
      $$('[data-open]').forEach((b) => (b.onclick = () => openEmail(Number(b.dataset.open))));
      const on = (s, fn) => { const el = $(s); if (el) el.onclick = fn; };
      on('#p-prev', () => { st.page--; load(); });
      on('#p-next', () => { st.page++; load(); });
      on('#e-read', async () => { await api('/emails/mark', { method: 'POST', body: { ids: [...st.selected], read: true } }); st.selected.clear(); load(); });
      on('#e-del', async () => {
        const ok = await confirmDialog({ title: `Delete ${n} email${n === 1 ? '' : 's'}?`, text: 'They are removed permanently.', confirmLabel: 'Delete', danger: true });
        if (!ok) return;
        await api('/emails/delete', { method: 'POST', body: { ids: [...st.selected] } });
        st.selected.clear(); if (st.open && !ids.includes(st.open)) { /* keep */ } closeReader(); load();
      });
      on('#e-wipe', async () => {
        const ok = await confirmDialog({ title: 'Delete every email in this mailbox?', text: `All ${d.total} emails are removed permanently. The mailbox itself stays.`, confirmLabel: 'Delete all emails', danger: true });
        if (!ok) return;
        await api('/emails/delete', { method: 'POST', body: { mailboxId: Number(id), all: true } });
        st.selected.clear(); closeReader(); load();
      });
    }

    function closeReader() {
      st.open = null;
      $('#m-reader').innerHTML = '';
      $('#m-reader').classList.add('hidden'); $('#m-reader').classList.add('lg:block');
      $('#m-listwrap').classList.remove('hidden');
    }

    async function openEmail(eid) {
      try {
        const { email } = await api('/emails/' + eid);
        st.open = eid;
        const item = st.data.items.find((x) => x.id === eid); if (item) item.is_read = 1;
        const rd = $('#m-reader');
        rd.classList.remove('hidden');
        $('#m-listwrap').classList.add('hidden'); $('#m-listwrap').classList.add('lg:block');
        const doc = email.html
          ? `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><base target="_blank"><style>body{font-family:system-ui,sans-serif;font-size:14px;margin:12px;word-wrap:break-word}</style>${email.html}`
          : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{font-family:system-ui,sans-serif;font-size:14px;margin:12px;white-space:pre-wrap;word-wrap:break-word}</style>${esc(email.text || '(empty message)')}`;
        rd.innerHTML = `
          <article class="card overflow-hidden">
            <div class="border-b border-line p-4">
              <button class="mb-2 inline-flex items-center gap-1 text-sm text-muted hover:text-ink lg:hidden" id="r-back">${icon('back')} Back to list</button>
              <h2 class="text-lg font-bold break-words">${esc(email.subject || '(no subject)')}</h2>
              <p class="mt-1 text-sm break-all"><span class="text-muted">From</span> ${esc(email.from_name ? `${email.from_name} <${email.from_addr}>` : email.from_addr)}</p>
              <p class="text-xs text-muted">${new Date(email.received_at).toLocaleString()}${email.attachments ? ` · ${email.attachments} attachment${email.attachments > 1 ? 's' : ''} (not stored)` : ''}</p>
              <div class="mt-3 flex gap-2">
                <button class="btn btn-ghost" id="r-unread">Mark unread</button>
                <button class="btn btn-ghost hover:!text-warn" id="r-del">${icon('trash')} Delete</button>
              </div>
            </div>
            <iframe title="Email content" sandbox="allow-popups allow-popups-to-escape-sandbox" class="h-[60vh] w-full bg-white"></iframe>
          </article>`;
        $('iframe', rd).srcdoc = doc;
        $('#r-back').onclick = closeReader;
        $('#r-unread').onclick = async () => { await api('/emails/mark', { method: 'POST', body: { ids: [eid], read: false } }); closeReader(); load(); };
        $('#r-del').onclick = async () => { await api('/emails/delete', { method: 'POST', body: { ids: [eid] } }); closeReader(); toast('Email deleted'); load(); };
        drawList();
      } catch (e) { toast(e.message, 'err'); }
    }

    $('#m-reader').innerHTML = '<div class="card hidden p-10 text-center text-sm text-muted lg:block">Select an email to read it.</div>';
    await load().catch((e) => toast(e.message, 'err'));
  }

  /* ---------- router / boot ---------- */
  async function route() {
    if (!state.user) return renderLogin();
    renderShell();
    const [name, arg] = (location.hash.replace(/^#\/?/, '') || 'generate').split('/');
    setActive(name === 'mailbox' ? 'mailboxes' : name);
    window.scrollTo(0, 0);
    if (name === 'mailboxes') viewMailboxes(false);
    else if (name === 'archived') viewMailboxes(true);
    else if (name === 'mailbox' && arg) viewMailbox(arg);
    else viewGenerate();
  }

  async function boot() {
    try { state.config = { ...state.config, ...(await fetch('/api/config').then((r) => r.json())) }; } catch { /* use defaults */ }
    try { state.user = (await api('/me')).user; } catch { state.user = null; }
    await route();
    const saved = sessionStorage.getItem('mr_job');
    if (state.user && saved) { const { jobId, label } = JSON.parse(saved); trackJob(jobId, label); }
  }

  window.addEventListener('hashchange', route);
  boot();
})();

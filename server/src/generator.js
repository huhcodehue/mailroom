import { randomInt } from 'node:crypto';

const strip = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const alnum = (s) => strip(s).replace(/[^a-z0-9]/g, '');
const userClean = (s) => strip(s).replace(/[^a-z0-9._-]/g, '').replace(/([._-])\1+/g, '$1').replace(/^[._-]+|[._-]+$/g, '');
const WORDS = ['the', 'real', 'its', 'mr', 'hey', 'official', 'mail', 'inbox', 'hello', 'contact', 'team', 'hq', 'online'];
const LETTERS = [...'abcdefghijklmnopqrstuvwxyz'];
const pick = (a) => a[randomInt(a.length)];
const letters = (n) => Array.from({ length: n }, () => pick(LETTERS)).join('');
const valid = (s) => s.length >= 3 && s.length <= 40 && /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/.test(s);

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Variations that contain no digits. This is a small, finite set.
function plainVariations({ mode, username, firstName, lastName }) {
  const out = new Set();
  if (mode === 'name') {
    const f = alnum(firstName), l = alnum(lastName);
    if (!f || !l) throw new Error('Enter both a name and a surname (letters or digits).');
    const fi = f[0], li = l[0];
    [f + l, `${f}.${l}`, `${f}_${l}`, l + f, `${l}.${f}`, `${l}_${f}`, fi + l, `${fi}.${l}`, `${fi}_${l}`,
      f + li, `${f}.${li}`, l + fi, `${l}.${fi}`, f, l].forEach((x) => out.add(x));
    for (const w of WORDS) for (const b of [f + l, `${f}.${l}`]) { out.add(`${b}.${w}`); out.add(`${w}.${b}`); }
  } else {
    const u = userClean(username);
    if (u.length < 2) throw new Error('Enter a username with at least 2 letters or digits.');
    const a = alnum(u);
    [u, a, u.replace(/[._-]/g, '.'), u.replace(/[._-]/g, '_')].forEach((x) => out.add(x));
    for (const w of WORDS) [w + a, a + w, `${w}.${a}`, `${a}.${w}`, `${a}_${w}`].forEach((x) => out.add(x));
  }
  return [...out].filter(valid);
}

function withNumber(base) {
  const sep = pick(['', '', '.', '_', '-']);
  switch (randomInt(5)) {
    case 0: return base + randomInt(1, 100);
    case 1: return base + randomInt(100, 10000);
    case 2: return base + letters(2) + randomInt(1, 100);        // alice.stormxu10
    case 3: return base + sep + randomInt(1, 1000);
    default: return base + letters(1) + randomInt(10, 1000);
  }
}

/**
 * Returns a shuffled list of unique, valid local-parts.
 * Without numbers: the full finite set. With numbers: roughly count*2+80 candidates (extras cover collisions).
 */
export function buildCandidates(opts) {
  const plain = plainVariations(opts);
  if (!opts.allowNumbers) return shuffle(plain);

  const pool = new Set(plain);
  const target = opts.count * 2 + 80;
  let guard = target * 30;
  while (pool.size < target && guard-- > 0) {
    const c = withNumber(pick(plain));
    if (valid(c)) pool.add(c);
  }
  return shuffle([...pool]);
}

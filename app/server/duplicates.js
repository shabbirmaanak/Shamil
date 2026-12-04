// Duplicate detection — four kinds, all offline:
//   identical  : byte-for-byte the same content (hash)
//   same-text  : different files, (nearly) the same text — e.g. report.docx and report.pdf
//   photo      : the same picture re-saved / resized / compressed (perceptual hash, on demand)
//   versions   : same name family — "Report (1).pdf", "Report final.pdf", "Copy of Report.pdf"
// Nothing here changes files. It only proposes which file to keep.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { tokenize } from './cluster.js';

// ---------------------------------------------------------------- name families
const VERSION_NOISE = [
  /^copy of\s+/i,
  /\s*\(\d+\)$/,
  /[\s._-]+copy(\s*\d+)?$/i,
  /[\s._-]+(final|draft|new|old|latest|edited|updated|revised|backup|bak)(\s*\d+)?$/i,
  /[\s._-]+v(er(sion)?)?\s*\d+(\.\d+)*$/i,
  /[\s._-]+rev\s*\d+$/i,
  /[\s._-]+\d{4}[-_.]\d{1,2}[-_.]\d{1,2}$/,
  /\s*-\s*\d+$/,
];
const GENERIC = new Set(['untitled', 'image', 'img', 'document', 'doc', 'scan', 'new', 'file', 'download', 'photo', 'screenshot', 'video', 'audio', 'presentation', 'book', 'sheet']);

export function familyName(name) {
  let base = name.replace(/\.[^.]+$/, '').toLowerCase().trim();
  for (let pass = 0; pass < 4; pass++) {
    const before = base;
    for (const re of VERSION_NOISE) base = base.replace(re, '').trim();
    if (base === before) break;
  }
  base = base.replace(/[\s._-]+/g, ' ').trim();
  return base.length < 3 || GENERIC.has(base) ? null : base;
}

// A name that marks a duplicate copy: "Copy of x", "x (1)", "x copy", "x - Copy"
function looksLikeCopy(name) {
  const b = name.replace(/\.[^.]+$/, '');
  return /^copy of\s/i.test(b) || /\(\d+\)$/.test(b) || /[\s._-]copy(\s*\d+)?$/i.test(b);
}
// A name that marks a version: copy marks plus final / draft / v2 / rev 3 …
function looksLikeVersion(name) {
  const b = name.replace(/\.[^.]+$/, '');
  return looksLikeCopy(name) || VERSION_NOISE.slice(3, 6).some((re) => re.test(b));
}

// ---------------------------------------------------------------- MinHash for near-identical text
const NH = 32;
const SEEDS = Array.from({ length: NH }, (_, i) => [(Math.imul(i + 1, 0x9e3779b1) | 1) >>> 0, Math.imul(i + 7, 0x85ebca6b) >>> 0]);
function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
function minhash(text) {
  const toks = [...new Set(tokenize(text))];
  if (toks.length < 25) return null;
  // 2-word shingles keep word order meaningful
  const words = tokenize(text).slice(0, 1500);
  const sh = new Set();
  for (let i = 0; i + 1 < words.length; i++) sh.add(words[i] + ' ' + words[i + 1]);
  const sig = new Uint32Array(NH).fill(0xffffffff);
  for (const s of sh) {
    const h = hash32(s);
    for (let k = 0; k < NH; k++) {
      let x = (Math.imul(h, SEEDS[k][0]) + SEEDS[k][1]) >>> 0;
      x ^= x >>> 15;
      x = Math.imul(x, 0x2c1b3c6d) >>> 0;
      if (x < sig[k]) sig[k] = x;
    }
  }
  return sig;
}
function simSig(a, b) {
  let s = 0;
  for (let k = 0; k < NH; k++) if (a[k] === b[k]) s++;
  return s / NH;
}

// ---------------------------------------------------------------- perceptual photo hash (dHash)
let canvasMod;
async function loadCanvas() {
  if (canvasMod === undefined) {
    try {
      canvasMod = await import('@napi-rs/canvas');
    } catch {
      canvasMod = null;
    }
  }
  return canvasMod;
}
const PHOTO_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
export function isPhoto(it) {
  return PHOTO_EXT.has(it.ext) && it.size > 0 && it.size < 60 * 1024 * 1024;
}
export async function photoHash(file) {
  const cv = await loadCanvas();
  if (!cv) return null;
  const img = await cv.loadImage(await fs.readFile(file));
  const c = cv.createCanvas(9, 8);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0, 9, 8);
  const d = x.getImageData(0, 0, 9, 8).data;
  const g = (px, py) => {
    const i = (py * 9 + px) * 4;
    return d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
  };
  let hi = 0, lo = 0;
  for (let py = 0; py < 8; py++)
    for (let px = 0; px < 8; px++) {
      const bit = g(px, py) > g(px + 1, py) ? 1 : 0;
      const n = py * 8 + px;
      if (n < 32) hi = (hi | (bit << n)) >>> 0;
      else lo = (lo | (bit << (n - 32))) >>> 0;
    }
  return [hi, lo];
}
function popcount(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}
const hamming = (a, b) => popcount((a[0] ^ b[0]) >>> 0) + popcount((a[1] ^ b[1]) >>> 0);

// ---------------------------------------------------------------- union-find
function groups(n, pairs) {
  const p = Array.from({ length: n }, (_, i) => i);
  const f = (i) => (p[i] === i ? i : (p[i] = f(p[i])));
  for (const [a, b] of pairs) p[f(a)] = f(b);
  const g = new Map();
  for (let i = 0; i < n; i++) {
    const r = f(i);
    if (!g.has(r)) g.set(r, []);
    g.get(r).push(i);
  }
  return [...g.values()].filter((x) => x.length > 1);
}

// ---------------------------------------------------------------- suggestion: which file to keep
function suggestKeep(members, type) {
  const sorted = [...members].sort((a, b) => {
    if (type === 'versions') return b.mtime - a.mtime; // newest version
    if (type === 'photo' && a.size !== b.size) return b.size - a.size; // best quality
    const ca = looksLikeCopy(a.name), cb = looksLikeCopy(b.name);
    if (ca !== cb) return ca ? 1 : -1; // the one that is not called "copy"
    if (a.mtime !== b.mtime) return a.mtime - b.mtime; // the original (oldest)
    return a.rel.length - b.rel.length;
  });
  const why = {
    versions: 'newest version',
    photo: 'largest (best quality) copy',
    identical: 'original name / oldest file',
    'same-text': 'original name / oldest file',
  }[type];
  return { keep: sorted[0].id, why };
}

function setId(type, ids) {
  return type + ':' + crypto.createHash('sha1').update([...ids].sort().join(',')).digest('hex').slice(0, 12);
}

// items need: id, name, rel, ext, kind, size, mtime, text, hash (exact content hash or null), phash (optional)
export function findSets(items, { sigCache } = {}) {
  const sets = [];
  const inExact = new Map(); // id -> exact group key
  // 1) identical content
  const byHash = new Map();
  items.forEach((it) => it.hash && it.size > 0 && byHash.set(it.hash, [...(byHash.get(it.hash) || []), it]));
  for (const [h, g] of byHash) {
    if (g.length < 2) continue;
    g.forEach((it) => inExact.set(it.id, h));
    sets.push(makeSet('identical', g, 'Exactly the same content'));
  }
  // 2) same text, different files (e.g. .docx vs .pdf, re-saved documents)
  const sigItems = [];
  for (const it of items) {
    if (!it.text || it.text.length < 200) continue;
    let sig = sigCache?.get(it.id);
    if (sig === undefined) {
      sig = minhash(it.text);
      sigCache?.set(it.id, sig);
    }
    if (sig) sigItems.push([it, sig]);
  }
  const buckets = new Map();
  sigItems.forEach(([, sig], i) => {
    for (let b = 0; b < NH / 4; b++) {
      const key = b + ':' + sig[b * 4] + ',' + sig[b * 4 + 1] + ',' + sig[b * 4 + 2] + ',' + sig[b * 4 + 3];
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(i);
    }
  });
  const pairs = [];
  const seen = new Set();
  for (const list of buckets.values()) {
    if (list.length < 2 || list.length > 200) continue;
    for (let x = 0; x < list.length; x++)
      for (let y = x + 1; y < list.length; y++) {
        const a = list[x], b = list[y];
        const k = a < b ? a + ',' + b : b + ',' + a;
        if (seen.has(k)) continue;
        seen.add(k);
        const A = sigItems[a][0], B = sigItems[b][0];
        if (inExact.get(A.id) && inExact.get(A.id) === inExact.get(B.id)) continue;
        if (simSig(sigItems[a][1], sigItems[b][1]) >= 0.8) pairs.push([a, b]);
      }
  }
  for (const g of groups(sigItems.length, pairs)) {
    const members = g.map((i) => sigItems[i][0]);
    if (new Set(members.map((m) => inExact.get(m.id) || m.id)).size < 2) continue;
    sets.push(makeSet('same-text', members, 'Different files with the same (or almost the same) text'));
  }
  // 3) similar photos (only when perceptual hashes were computed)
  const photos = items.filter((it) => it.phash);
  if (photos.length > 1 && photos.length <= 12000) {
    const pp = [];
    for (let a = 0; a < photos.length; a++)
      for (let b = a + 1; b < photos.length; b++) {
        if (hamming(photos[a].phash, photos[b].phash) <= 5) {
          const ea = inExact.get(photos[a].id);
          if (ea && ea === inExact.get(photos[b].id)) continue;
          pp.push([a, b]);
        }
      }
    for (const g of groups(photos.length, pp)) {
      const members = g.map((i) => photos[i]);
      if (new Set(members.map((m) => inExact.get(m.id) || m.id)).size < 2) continue;
      sets.push(makeSet('photo', members, 'The same picture saved more than once (resized or re-compressed)'));
    }
  }
  // 4) versions of the same name, with different content
  const fam = new Map();
  for (const it of items) {
    const f = familyName(it.name);
    if (!f) continue;
    const key = it.kind + '|' + f;
    if (!fam.has(key)) fam.set(key, []);
    fam.get(key).push(it);
  }
  for (const [key, g] of fam) {
    if (g.length < 2) continue;
    if (new Set(g.map((m) => inExact.get(m.id) || m.id)).size < 2) continue; // all identical: already reported
    // only report when at least one name really looks like a copy/version
    if (!g.some((m) => looksLikeVersion(m.name)) && new Set(g.map((m) => m.ext)).size === g.length) continue;
    sets.push(makeSet('versions', g, `Several versions of “${key.split('|')[1]}”`));
  }
  const order = { identical: 0, 'same-text': 1, photo: 2, versions: 3 };
  sets.sort((a, b) => order[a.type] - order[b.type] || b.wasted - a.wasted);
  return sets;
}

function makeSet(type, members, reason) {
  const { keep, why } = suggestKeep(members, type);
  const keepItem = members.find((m) => m.id === keep);
  const wasted = type === 'versions' ? 0 : members.reduce((s, m) => s + m.size, 0) - keepItem.size;
  return { id: setId(type, members.map((m) => m.id)), type, reason, keep, keepWhy: why, ids: members.map((m) => m.id), wasted };
}

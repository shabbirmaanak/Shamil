#!/usr/bin/env node
// Shamil — local server. Runs on your computer; your phone can connect over
// the same Wi-Fi with a PIN. Nothing is ever uploaded to the internet.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { exec, execFile } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { extract, kindOf, extOf } from './extract.js';
import { initOcr, ocrLangs, ocrStats, ocrAvgMs } from './ocr.js';
import { slug, normalize } from './cluster.js';
import { applyPlan, undo, undoStatus, journalSummary, appendJournal, forgetJournal, UNDO_FILE, LINK_DIR, REVIEW_DIR, LEGACY_DUP_UNDO, safeFolderName } from './apply.js';
import { pickFolderNative, listDrives, moveToTrash, trashAvailable } from './system.js';
import { findSets, isPhoto, photoHash } from './duplicates.js';
import { createLibraryHandler, createLibraryState } from './library/routes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const PORT = +opt('--port', process.env.SHAMIL_PORT || 4949);
const LOCAL_ONLY = flag('--local-only');
// Desktop-app mode: open in its own window, keep one copy running, close when the window closes.
const APP_MODE = flag('--app');
const DATA_DIR = path.join(os.homedir(), '.shamil');
const PIN = process.env.SHAMIL_PIN || String(crypto.randomInt(100000, 999999));
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
// Coming from the earlier "Omnisort" version: carry settings, cache and OCR corrections over once.
const LEGACY_DATA_DIR = path.join(os.homedir(), '.omnisort');
if (!fs.existsSync(DATA_DIR) && fs.existsSync(LEGACY_DATA_DIR)) {
  try {
    fs.cpSync(LEGACY_DATA_DIR, DATA_DIR, { recursive: true, filter: (src) => !src.startsWith(path.join(LEGACY_DATA_DIR, 'window')) });
  } catch {}
}
fs.mkdirSync(path.join(DATA_DIR, 'workspaces'), { recursive: true });

// Keep running even if one file triggers an unexpected error; write it to a log file.
const LOG_FILE = path.join(DATA_DIR, 'shamil.log');
function logError(where, err) {
  const line = `[${new Date().toISOString()}] ${where}: ${err?.stack || err}\n`;
  console.error('  ! ' + where + ': ' + (err?.message || err));
  try { fs.appendFileSync(LOG_FILE, line); } catch {}
}
process.on('uncaughtException', (err) => logError('uncaught', err));
process.on('unhandledRejection', (err) => logError('unhandled', err));

function withTimeout(promise, ms, label) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => (t = setTimeout(() => rej(new Error('Timed out: ' + label)), ms)))]).finally(() => clearTimeout(t));
}

// ---------------------------------------------------------------- state
const CACHE_FILE = path.join(DATA_DIR, 'extract-cache.json');
let cache = readJson(CACHE_FILE, {});
let cacheDirty = false;
setInterval(() => {
  if (cacheDirty) {
    cacheDirty = false;
    fsp.writeFile(CACHE_FILE, JSON.stringify(cache)).catch(() => {});
  }
}, 5000).unref();

// OCR corrections. Like al-jisr: the raw reading (text_clean) is never overwritten;
// corrections live separately (edited_text) and form local ground-truth pairs.
const CORR_FILE = path.join(DATA_DIR, 'ocr-corrections.json');
let corrections = readJson(CORR_FILE, {});
function saveCorrections() {
  return fsp.writeFile(CORR_FILE, JSON.stringify(corrections, null, 1));
}

const state = {
  root: null,
  recursive: false,
  items: [], // {id,name,path,rel,ext,kind,size,mtime,hash,text,title,meta,script}
  pods: [],
  assign: {},
  why: {},
  ws: { overrides: {}, renames: {} },
  job: { running: false, phase: 'idle', done: 0, total: 0, current: '' },
};

function wsFile(root) {
  return path.join(DATA_DIR, 'workspaces', crypto.createHash('sha1').update(root).digest('hex').slice(0, 16) + '.json');
}
function saveWs() {
  if (state.root) fsp.writeFile(wsFile(state.root), JSON.stringify({ root: state.root, ...state.ws })).catch(() => {});
}
function readJson(p, d) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return d;
  }
}

// ---------------------------------------------------------------- scanning
const DUP_UNDO = LEGACY_DUP_UNDO;
const SKIP_DIRS = new Set(['node_modules', LINK_DIR, REVIEW_DIR, '_Omnisort', '_Omnisort Duplicates', '$RECYCLE.BIN', 'System Volume Information', '.Trash', '.git']);
const SKIP_FILES = new Set([UNDO_FILE, DUP_UNDO, '.DS_Store', 'desktop.ini', 'Thumbs.db']);
const MAX_FILES = 10000;

async function walk(root, recursive) {
  const out = [];
  async function go(dir, depth) {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name.startsWith('.') || SKIP_FILES.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (recursive && depth < 8 && !SKIP_DIRS.has(e.name) && !e.name.endsWith('.app')) await go(p, depth + 1);
      } else if (e.isFile()) out.push(p);
    }
  }
  await go(root, 0);
  return out;
}

// Fast fingerprint: size + first and last 64 KB. Full hash only to confirm a match.
async function quickHash(p, size) {
  const h = crypto.createHash('sha1');
  const fh = await fsp.open(p, 'r');
  try {
    const n = Math.min(65536, size);
    const b = Buffer.alloc(n);
    await fh.read(b, 0, n, 0);
    h.update(b);
    if (size > n) {
      await fh.read(b, 0, n, Math.max(0, size - n));
      h.update(b);
    }
  } finally {
    await fh.close();
  }
  h.update(String(size));
  return h.digest('hex');
}

async function fullHash(p) {
  const h = crypto.createHash('sha1');
  await new Promise((res, rej) => fs.createReadStream(p).on('data', (d) => h.update(d)).on('end', res).on('error', rej));
  return h.digest('hex');
}

const OCR_IMAGE = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff']);
function needsOcr(ext, c) {
  if (OCR_IMAGE.has(ext)) return !c?.ocr;
  if (ext === 'pdf') return !c?.ocr && (c?.text || '').replace(/\s/g, '').length < 40;
  return false;
}

async function readOne(p, st, ocr) {
  const name = path.basename(p);
  const ext = extOf(name);
  const key = `${name}|${st.size}|${Math.round(st.mtimeMs)}`;
  let c = cache[key];
  if (!c || (ocr && needsOcr(ext, c))) {
    let ex;
    try {
      ex = await withTimeout(extract({ path: p, name, ext, size: st.size }, { ocr }), 120000, name);
    } catch (err) {
      logError('read ' + p, err);
      ex = { text: '', title: '', meta: { error: String(err.message || err).slice(0, 200) }, method: 'name-only' };
    }
    c = { text: ex.text, title: ex.title, meta: ex.meta, method: ex.method, ocr: ocr || !!c?.ocr, qhash: c?.qhash, hash: c?.hash };
    cache[key] = c;
    cacheDirty = true;
  }
  return { key, c, name, ext };
}

function toItem(root, p, st, r, seenIds) {
  let id = crypto.createHash('sha1').update(r.key).digest('hex').slice(0, 12);
  while (seenIds.has(id)) id = crypto.createHash('sha1').update(id + p).digest('hex').slice(0, 12);
  seenIds.add(id);
  const corr = corrections[r.key];
  const c = r.c;
  return {
    id, key: r.key, name: r.name, path: p, edited: corr?.edited_text || null, rel: path.relative(root, p), ext: r.ext, kind: kindOf(r.ext),
    size: st.size, mtime: st.mtimeMs, raw: c.text || '', text: corr?.edited_text || c.text || '', title: c.title || '',
    meta: c.meta || {}, method: c.method, script: c.meta?.script || 'none', ocrDone: !!c.ocr, duplicates: [], hash: null, phash: c.phash || null,
  };
}

async function findDuplicates(items) {
  const bySize = new Map();
  items.forEach((it) => it.size > 0 && bySize.set(it.size, [...(bySize.get(it.size) || []), it]));
  const groups = new Map();
  for (const same of bySize.values()) {
    if (same.length < 2) continue;
    for (const it of same) {
      if (state.job.cancel) return;
      const c = cache[it.key];
      try {
        if (!c.qhash) { c.qhash = await quickHash(it.path, it.size); cacheDirty = true; }
        let h = c.qhash;
        if (it.size > 128 * 1024 && it.size <= 200 * 1024 * 1024) {
          if (!c.hash) { c.hash = await fullHash(it.path); cacheDirty = true; }
          h = c.hash;
        }
        groups.set(h, [...(groups.get(h) || []), it]);
      } catch {}
    }
  }
  for (const [h, g] of groups) {
    g.forEach((it) => (it.hash = h));
    if (g.length > 1) g.forEach((it) => (it.duplicates = g.filter((x) => x !== it).map((x) => x.id)));
  }
}

async function scan(root, recursive, ocr = false) {
  state.job = { running: true, kind: 'scan', cancel: false, phase: 'Finding files', done: 0, total: 0, current: '', startedAt: Date.now() };
  const paths = await walk(root, recursive);
  // For the time estimate: files that may need OCR are counted apart from the rest,
  // because one OCR page takes seconds and a normal file takes milliseconds.
  const isCand = (p) => ocr && (OCR_IMAGE.has(extOf(p)) || extOf(p) === 'pdf');
  const lanes = Math.max(2, Math.min(8, os.cpus().length));
  Object.assign(state.job, {
    total: paths.length, phase: ocr ? 'Reading + OCR' : 'Reading', lanes,
    candTotal: paths.filter(isCand).length, candDone: 0, otherDone: 0, otherMs: 0, ocrRunsAtStart: ocrStats.runs,
  });
  const items = [];
  const seenIds = new Set();
  let next = 0;
  async function worker() {
    while (next < paths.length && !state.job.cancel) {
      const p = paths[next++];
      let st;
      try {
        st = await fsp.stat(p);
      } catch {
        state.job.done++;
        continue;
      }
      state.job.current = path.basename(p);
      const t0 = Date.now();
      const r = await readOne(p, st, ocr);
      items.push(toItem(root, p, st, r, seenIds));
      if (isCand(p)) state.job.candDone++;
      else { state.job.otherDone++; state.job.otherMs += Date.now() - t0; }
      state.job.done++;
    }
  }
  await Promise.all(Array.from({ length: lanes }, worker));
  const cancelled = state.job.cancel;
  if (!cancelled) {
    state.job.phase = 'Checking duplicates';
    await findDuplicates(items);
  }
  items.sort((a, b) => a.rel.localeCompare(b.rel));
  state.root = root;
  state.recursive = recursive;
  state.items = items;
  state.pods = [];
  state.assign = {};
  state.why = {};
  state.ws = { overrides: {}, renames: {}, dupIgnore: [], ...readJson(wsFile(root), {}) };
  state.ws.dupIgnore ||= [];
  if (!cancelled) refreshDuplicates();
  else { state.dupSets = []; state.dupIndex = new Map(); }
  state.job = {
    running: false, kind: 'scan', cancel: false, done: items.length, total: paths.length, current: '',
    phase: cancelled ? `Stopped — ${items.length} of ${paths.length} files read` : 'Scanned',
  };
}

// ---------------------------------------------------------------- duplicates
let sigCache = new Map();
function refreshDuplicates() {
  if (refreshDuplicates.items !== state.items) sigCache = new Map();
  refreshDuplicates.items = state.items;
  const ignore = new Set(state.ws.dupIgnore || []);
  state.dupSets = findSets(state.items, { sigCache }).filter((s) => !ignore.has(s.id));
  state.dupIndex = new Map();
  for (const set of state.dupSets) for (const id of set.ids) state.dupIndex.set(id, [...(state.dupIndex.get(id) || []), set]);
}

async function computePhotoHashes() {
  const todo = state.items.filter((it) => isPhoto(it) && !it.phash);
  state.job = { running: true, kind: 'photos', cancel: false, phase: 'Comparing photos', done: 0, total: todo.length, current: '', startedAt: Date.now(), photoMs: 0 };
  let next = 0;
  async function lane() {
    while (next < todo.length && !state.job.cancel) {
      const it = todo[next++];
      state.job.current = it.name;
      try {
        const t0 = Date.now();
        it.phash = await photoHash(it.path);
        state.job.photoMs += Date.now() - t0;
        const c = cache[it.key];
        if (c && it.phash) { c.phash = it.phash; cacheDirty = true; }
      } catch {}
      state.job.done++;
    }
  }
  await Promise.all([lane(), lane(), lane()]);
  const cancelled = state.job.cancel;
  state.photosChecked = !cancelled;
  refreshDuplicates();
  state.job = { running: false, kind: 'photos', cancel: false, done: todo.length, total: todo.length, current: '',
    phase: cancelled ? 'Photo check stopped' : 'Photos compared' };
}

function removeItems(ids) {
  const gone = new Set(ids);
  state.items = state.items.filter((it) => !gone.has(it.id));
  state.pods.forEach((p) => (p.members = p.members.filter((id) => !gone.has(id))));
  state.pods = state.pods.filter((p) => p.members.length);
  ids.forEach((id) => delete state.assign[id]);
  refreshDuplicates();
}

function logAction(entry) {
  try { fs.appendFileSync(path.join(DATA_DIR, 'actions.log'), JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n'); } catch {}
}

function dupItem(it) {
  return { id: it.id, name: it.name, rel: it.rel, ext: it.ext, kind: it.kind, size: it.size, mtime: it.mtime, pod: state.assign[it.id] || null };
}

// Grouping runs in a worker thread so Stop can end it immediately.
let sortWorker = null;
function runSortWorker(k) {
  return new Promise((resolve, reject) => {
    const items = state.items.map((it) => ({
      id: it.id, name: it.name, rel: it.rel, kind: it.kind, script: it.script, title: it.title, text: it.text.slice(0, 8000),
    }));
    sortWorker = new Worker(new URL('./sort-worker.js', import.meta.url), { workerData: { items, k, overrides: state.ws.overrides } });
    let done = false;
    sortWorker.once('message', (r) => { done = true; resolve(r); });
    sortWorker.once('error', (e) => { done = true; reject(e); });
    sortWorker.once('exit', () => {
      sortWorker = null;
      if (!done) reject(new Error('cancelled'));
    });
  });
}

async function runSort(k) {
  state.job = { running: true, kind: 'sort', cancel: false, phase: 'Sorting', done: 0, total: state.items.length, current: '', startedAt: Date.now() };
  try {
    const res = await runSortWorker(k);
    res.pods.forEach((p) => {
      if (state.ws.renames[p.id]) p.name = state.ws.renames[p.id];
    });
    state.pods = res.pods;
    state.assign = res.assign;
    state.why = res.why;
  } finally {
    state.job = { running: false, kind: 'sort', cancel: false, phase: 'Sorted', done: state.items.length, total: state.items.length, current: '' };
  }
}

function itemMap() {
  if (itemMap.items !== state.items) {
    itemMap.items = state.items;
    itemMap.map = new Map(state.items.map((i) => [i.id, i]));
  }
  return itemMap.map;
}

function podStats(p) {
  const byId = itemMap();
  const members = p.members.map((id) => byId.get(id)).filter(Boolean);
  const size = members.reduce((s, m) => s + m.size, 0);
  const kinds = {};
  members.forEach((m) => (kinds[m.kind] = (kinds[m.kind] || 0) + 1));
  const dupes = members.filter((m) => state.dupIndex?.has(m.id)).length;
  return { ...p, count: members.length, size, kinds, dupes };
}

function publicItem(it) {
  return {
    id: it.id, name: it.name, rel: it.rel, ext: it.ext, kind: it.kind, size: it.size, mtime: it.mtime,
    script: it.script, method: it.method, dup: state.dupIndex?.get(it.id)?.length || 0, dupType: state.dupIndex?.get(it.id)?.[0]?.type || null, pod: state.assign[it.id] || null,
    edited: !!it.edited, confidence: confidenceBand(it), ocrDone: it.ocrDone,
  };
}

// high / medium / low, as in the al-jisr confidence architecture
function confidenceBand(it) {
  const c = it.meta?.ocrConfidence;
  if (c == null || !String(it.method).includes('ocr')) return null;
  if (it.edited) return 'verified';
  return c >= 85 ? 'high' : c >= 65 ? 'medium' : 'low';
}

// Script purity: in Arabic-script text, flag Latin / Gujarati / Devanagari intrusions.
function scriptPurity(text) {
  const t = text.slice(0, 6000);
  const arabic = (t.match(/[\u0600-\u06ff\u0750-\u077f\ufb50-\ufeff]/g) || []).length;
  if (arabic < 20) return [];
  const out = [];
  const latin = (t.match(/[A-Za-z]/g) || []).length;
  const guj = (t.match(/[\u0a80-\u0aff]/g) || []).length;
  const dev = (t.match(/[\u0900-\u097f]/g) || []).length;
  if (latin / arabic > 0.05) out.push(`${latin} Latin letters inside Arabic-script text`);
  if (guj) out.push(`${guj} Gujarati characters inside Arabic-script text`);
  if (dev) out.push(`${dev} Devanagari characters inside Arabic-script text`);
  return out;
}

const fold = (s) => normalize(String(s || '')).replace(/\s+/g, ' ');
function search(q, limit = 40) {
  const nq = fold(q).trim();
  if (!nq) return { byName: [], byText: [] };
  const byName = [], byText = [];
  for (const it of state.items) {
    if (fold(it.name + ' ' + it.title + ' ' + it.rel).includes(nq)) byName.push({ id: it.id, name: it.name });
    else {
      const ft = fold(it.text);
      const at = ft.indexOf(nq);
      if (at >= 0) {
        const start = Math.max(0, at - 40);
        byText.push({ id: it.id, name: it.name, snippet: ft.slice(start, at + nq.length + 60), mark: [at - start, at - start + nq.length] });
      }
    }
    if (byName.length + byText.length >= limit) break;
  }
  return { byName, byText };
}

// ---------------------------------------------------------------- auth
const tokens = new Set();
const pinTries = new Map();
function isLocal(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function authed(req) {
  if (isLocal(req)) return true;
  const m = /(?:^|;\s*)omni=([a-f0-9]{48})/.exec(req.headers.cookie || '');
  return !!(m && tokens.has(m[1]));
}

// ---------------------------------------------------------------- http
const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  bmp: 'image/bmp', pdf: 'application/pdf', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', aac: 'audio/aac', flac: 'audio/flac',
  txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8', json: 'application/json',
  ico: 'image/x-icon', webmanifest: 'application/manifest+json',
};

function send(res, code, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(code, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : headers['Content-Type'] || 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}

async function body(req) {
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > 1e6) throw new Error('Body too large');
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

// ---------------------------------------------------------------- Khidmat Guzar Library mode
const libraryState = createLibraryState();
const libraryApi = createLibraryHandler(libraryState, {
  send, body, isLocal, authed, extract, extOf, kindOf, MIME, LOCAL_ONLY, DATA_DIR, logError,
});

function lanUrls() {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${PORT}`);
  }
  return urls;
}

async function listDirs(p) {
  const target = p ? path.resolve(p) : os.homedir();
  const entries = await fsp.readdir(target, { withFileTypes: true });
  const dirs = entries
    .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('$'))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  let roots = [];
  if (process.platform === 'win32') {
    roots = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => d + ':\\').filter((d) => fs.existsSync(d));
  }
  const home = os.homedir();
  const quick = ['Downloads', 'Desktop', 'Documents', 'Pictures']
    .map((d) => path.join(home, d))
    .filter((d) => fs.existsSync(d));
  return { path: target, parent: path.dirname(target) !== target ? path.dirname(target) : null, dirs, roots, quick, drives: listDrives(), sep: path.sep };
}

function streamFile(req, res, it) {
  const type = MIME[it.ext] || 'application/octet-stream';
  const size = it.size;
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(it.name)}`,
    // Uploaded content must never run scripts inside the app origin.
    'X-Content-Type-Options': 'nosniff',
  };
  if (['svg', 'html', 'htm', 'xml', 'js'].includes(it.ext)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  // File content must never run scripts inside the app origin.
  if (it.ext !== 'pdf') headers['Content-Security-Policy'] = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox";
  if (range && size) {
    const start = range[1] ? +range[1] : 0;
    const end = range[2] ? Math.min(+range[2], size - 1) : size - 1;
    if (start >= size) return send(res, 416, 'Range not satisfiable');
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(it.path, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...headers, 'Content-Length': size });
    fs.createReadStream(it.path).pipe(res);
  }
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  if (p === '/api/auth' && m === 'POST') {
    const ip = req.socket.remoteAddress;
    const t = pinTries.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - t.at > 60000) Object.assign(t, { n: 0, at: Date.now() });
    if (++t.n > 8) return send(res, 429, { error: 'Too many tries. Wait a minute.' });
    pinTries.set(ip, t);
    const { pin } = await body(req);
    if (String(pin) !== PIN) return send(res, 401, { error: 'Wrong PIN' });
    const token = crypto.randomBytes(24).toString('hex');
    tokens.add(token);
    return send(res, 200, { ok: true }, { 'Set-Cookie': `omni=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000` });
  }
  // The app window (and phones) say "still here" every 15 s; in app mode Shamil
  // closes itself a little while after the last window is gone.
  if (p === '/api/ping') {
    lastPing = Date.now();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/quit' && m === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'Only on the computer' });
    send(res, 200, { ok: true });
    setTimeout(shutdown, 300);
    return;
  }

  if (p === '/api/info') {
    return send(res, 200, {
      version: VERSION, authed: authed(req), local: isLocal(req), lan: LOCAL_ONLY ? [] : lanUrls(), app: APP_MODE, shamil: true,
      pin: isLocal(req) ? PIN : undefined, ocr: ocrLangs(), platform: process.platform, lsd: ocrLangs().some((l) => !['ara', 'eng'].includes(l)),
    });
  }
  // Mounted before the PIN gate below: a share link's token is itself the credential.
  if (p.startsWith('/api/library/')) return await libraryApi(req, res, url);
  if (!authed(req)) return send(res, 401, { error: 'PIN required' });

  if (p === '/api/fs') return send(res, 200, await listDirs(url.searchParams.get('path')));

  if (p === '/api/job') return send(res, 200, { ...state.job, eta: estimate(state.job), elapsed: state.job.startedAt ? Date.now() - state.job.startedAt : 0, ocrAvgMs: ocrAvgMs() });

  if (p === '/api/estimate') {
    // Rough times for actions that are not tracked file-by-file.
    const n = state.items.length;
    return send(res, 200, {
      sortMs: 200 + n * 0.15, applyMs: 150 + n * 3, undoMs: 150 + Math.max(n, +(url.searchParams.get('n') || 0)) * 3 + (+(url.searchParams.get('trash') || 0)) * 400, ocrAvgMs: ocrAvgMs(),
    });
  }

  if (p === '/api/scan' && m === 'POST') {
    if (state.job.running) return send(res, 409, { error: 'A scan is already running' });
    const { root, recursive, ocr } = await body(req);
    const dir = path.resolve(String(root || ''));
    const st = await fsp.stat(dir).catch(() => null);
    if (!st?.isDirectory()) return send(res, 400, { error: 'Folder not found' });
    state.userRecursive = !!recursive;
    state.useOcr = !!ocr;
    state.photosChecked = false;
    scan(dir, !!recursive, !!ocr).catch((err) => {
      state.job = { running: false, phase: 'Error: ' + err.message, done: 0, total: 0, current: '' };
    });
    return send(res, 202, { started: true });
  }

  if (p === '/api/workspace') {
    return send(res, 200, {
      root: state.root, recursive: !!state.userRecursive, items: state.items.map(publicItem),
      pods: state.pods.map(podStats), undo: state.root ? await undoStatus(state.root) : { pending: false },
      corrections: Object.keys(corrections).length,
      sep: path.sep,
    });
  }

  if (p === '/api/sort' && m === 'POST') {
    if (!state.items.length) return send(res, 400, { error: 'Scan a folder first' });
    if (state.job.running) return send(res, 409, { error: 'Busy — press Stop first' });
    const { k } = await body(req);
    try {
      await runSort(k ? +k : undefined);
    } catch (err) {
      if (err.message === 'cancelled') return send(res, 200, { cancelled: true });
      throw err;
    }
    return send(res, 200, { pods: state.pods.map(podStats), assign: state.assign });
  }

  const im = /^\/api\/item\/([a-f0-9]{12})$/.exec(p);
  if (im) {
    const it = state.items.find((i) => i.id === im[1]);
    if (!it) return send(res, 404, { error: 'Not found' });
    return send(res, 200, {
      ...publicItem(it), path: it.path, title: it.title, meta: it.meta, text: it.text.slice(0, 4000),
      raw: it.raw.slice(0, 20000), editedText: it.edited, purity: scriptPurity(it.text),
      why: state.why[it.id] || [],
      duplicates: (state.dupIndex?.get(it.id) || []).map((set) => ({
        id: set.id, type: set.type, reason: set.reason,
        others: set.ids.filter((x) => x !== it.id).map((x) => itemMap().get(x)?.rel).filter(Boolean),
      })),
    });
  }
  const fm = /^\/api\/file\/([a-f0-9]{12})$/.exec(p);
  if (fm) {
    const it = state.items.find((i) => i.id === fm[1]);
    if (!it) return send(res, 404, 'Not found');
    return streamFile(req, res, it);
  }

  const cm = /^\/api\/item\/([a-f0-9]{12})\/correct$/.exec(p);
  if (cm && m === 'POST') {
    const it = state.items.find((i) => i.id === cm[1]);
    if (!it) return send(res, 404, { error: 'Not found' });
    const { text } = await body(req);
    const edited = String(text ?? '').slice(0, 200000);
    if (!edited.trim() || edited === it.raw) {
      delete corrections[it.key];
      it.edited = null;
      it.text = it.raw;
    } else {
      corrections[it.key] = { file: it.name, text_clean: it.raw, edited_text: edited, ocr_confidence: it.meta?.ocrConfidence ?? null, script: it.script, updated_at: new Date().toISOString() };
      it.edited = edited;
      it.text = edited;
    }
    await saveCorrections();
    return send(res, 200, { ok: true, edited: !!it.edited });
  }

  if (p === '/api/cancel' && m === 'POST') {
    if (state.job.running) state.job.cancel = true;
    if (sortWorker) await sortWorker.terminate();
    return send(res, 200, { ok: true });
  }

  const om = /^\/api\/item\/([a-f0-9]{12})\/ocr$/.exec(p);
  if (om && m === 'POST') {
    const it = state.items.find((i) => i.id === om[1]);
    if (!it) return send(res, 404, { error: 'Not found' });
    const st = await fsp.stat(it.path).catch(() => null);
    if (!st) return send(res, 404, { error: 'File is gone' });
    const c = cache[it.key];
    if (c) c.ocr = false; // force a fresh OCR pass for this file
    const r = await readOne(it.path, st, true);
    Object.assign(it, { raw: r.c.text || '', text: it.edited || r.c.text || '', meta: r.c.meta || {}, method: r.c.method, script: r.c.meta?.script || 'none', ocrDone: true });
    return send(res, 200, { ok: true, method: it.method, chars: it.raw.length });
  }

  if (p === '/api/pick-folder' && m === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'The folder window opens on the computer only' });
    const { start } = await body(req);
    const r = await pickFolderNative(start || state.root || undefined);
    if (r.error) logError('folder window', r.error);
    return send(res, 200, r);
  }

  if (p === '/api/duplicates') {
    const byId = itemMap();
    const sets = (state.dupSets || []).map((s) => ({ ...s, items: s.ids.map((id) => byId.get(id)).filter(Boolean).map(dupItem) }));
    const files = new Set(sets.flatMap((s) => s.ids)).size;
    return send(res, 200, {
      sets, summary: { sets: sets.length, files, wasted: sets.reduce((a, s) => a + s.wasted, 0) },
      photosChecked: !!state.photosChecked, photos: state.items.filter(isPhoto).length,
      reviewPending: state.root ? ((await journalSummary(state.root)).duplicates?.review || 0) + ((await journalSummary(state.root)).duplicates?.trash || 0) > 0 : false,
    });
  }

  if (p === '/api/duplicates/photos' && m === 'POST') {
    if (state.job.running) return send(res, 409, { error: 'Busy — press Stop first' });
    computePhotoHashes().catch((e) => logError('photos', e));
    return send(res, 202, { started: true });
  }

  if (p === '/api/duplicates/resolve' && m === 'POST') {
    const { setId, keep, action, confirm } = await body(req);
    const set = (state.dupSets || []).find((s) => s.id === setId);
    if (!set) return send(res, 404, { error: 'This duplicate set no longer exists. Refresh.' });
    if (action === 'ignore') {
      state.ws.dupIgnore = [...new Set([...(state.ws.dupIgnore || []), set.id])];
      saveWs();
      refreshDuplicates();
      return send(res, 200, { ok: true });
    }
    const keepIds = new Set((keep || []).filter((id) => set.ids.includes(id)));
    if (!keepIds.size) return send(res, 400, { error: 'Keep at least one file.' });
    const byId = itemMap();
    const others = set.ids.filter((id) => !keepIds.has(id)).map((id) => byId.get(id)).filter(Boolean);
    if (!others.length) return send(res, 400, { error: 'Nothing to move — every file is marked Keep.' });

    if (action === 'review') {
      const kept = byId.get([...keepIds][0]);
      const dir = path.join(state.root, REVIEW_DIR, safeFolderName('Duplicates of ' + kept.name.replace(/\.[^.]+$/, '')));
      await fsp.mkdir(dir, { recursive: true });
      const ops = [];
      const moved = [], errors = [];
      for (const it of others) {
        try {
          let to = path.join(dir, it.name);
          for (let i = 1; fs.existsSync(to); i++) to = path.join(dir, it.name.replace(/(\.[^.]+)?$/, ` (${i})$1`));
          try { await fsp.rename(it.path, to); } catch (e) {
            if (e.code !== 'EXDEV') throw e;
            await fsp.copyFile(it.path, to, fs.constants.COPYFILE_EXCL); await fsp.unlink(it.path);
          }
          ops.push({ op: 'review', from: it.path, to, set: set.id, at: new Date().toISOString() });
          moved.push(it.id);
        } catch (e) { errors.push({ file: it.rel, error: e.message }); }
      }
      if (ops.length) await appendJournal(state.root, ops); // recorded in undo_sort.json
      logAction({ action: 'review', set: set.id, moved: others.filter((o) => moved.includes(o.id)).map((o) => o.path) });
      removeItems(moved);
      return send(res, 200, { ok: true, moved: moved.length, errors, folder: path.relative(state.root, dir) });
    }

    if (action === 'trash') {
      // Consent gate: the UI must send the exact confirmation the user ticked.
      if (confirm !== 'MOVE_TO_TRASH') return send(res, 400, { error: 'Please confirm before moving files to the Trash.' });
      for (const o of others) {
        const t = await trashAvailable(o.path);
        if (!t.ok) {
          const where = t.reason === 'network' ? 'a network / shared drive' : 'a USB stick or memory card';
          return send(res, 400, {
            error: `“${o.rel}” is on ${where}, which has no ${process.platform === 'win32' ? 'Recycle Bin' : 'Trash'} — files there would be erased permanently. Use “Move others to review folder” instead.`,
            noTrash: true,
          });
        }
      }
      const r = await moveToTrash(others.map((o) => o.path));
      const done = others.filter((o) => r.trashed.includes(o.path));
      const at = new Date().toISOString();
      // Recorded in undo_sort.json, with the file's place in the Trash, so Undo can pull it back.
      if (done.length) await appendJournal(state.root, done.map((o) => ({ op: 'trash', from: o.path, trashPath: r.trashPaths?.[o.path] || null, set: set.id, at })));
      logAction({ action: 'trash', set: set.id, trashed: r.trashed, failed: r.failed });
      removeItems(done.map((o) => o.id));
      return send(res, 200, { ok: true, trashed: done.length, errors: r.failed.map((f) => ({ file: path.relative(state.root, f.file), error: f.error })) });
    }
    return send(res, 400, { error: 'Unknown action' });
  }

  if (p === '/api/duplicates/restore' && m === 'POST') {
    try {
      const r = await undo(state.root, { only: 'duplicates' });
      logAction({ action: 'restore-duplicates', restored: r.restored, problems: r.problems });
      await rescanKeep(!!state.userRecursive);
      return send(res, 200, { ok: true, ...r });
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  }

  if (p === '/api/search') return send(res, 200, search(url.searchParams.get('q') || ''));

  if (p === '/api/ground-truth.jsonl') {
    // Local training pairs (image path, raw OCR, corrected text) for a future offline LSD model.
    const lines = Object.entries(corrections).map(([key, c]) => {
      const it = state.items.find((i) => i.key === key);
      return JSON.stringify({ image_path: it?.path || null, ...c });
    });
    return send(res, 200, lines.join('\n') + (lines.length ? '\n' : ''), {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': 'attachment; filename="shamil-ocr-ground-truth.jsonl"',
    });
  }

  if (p === '/api/move-item' && m === 'POST') {
    const { id, podId, newPodName } = await body(req);
    const it = state.items.find((i) => i.id === id);
    if (!it) return send(res, 404, { error: 'Item not found' });
    let pod = state.pods.find((x) => x.id === podId);
    if (!pod && newPodName) {
      const name = String(newPodName).slice(0, 60).trim();
      pod = state.pods.find((x) => x.name === name) || { id: slug(name), name, auto: false, members: [] };
      if (!state.pods.includes(pod)) state.pods.push(pod);
    }
    if (!pod) return send(res, 400, { error: 'Pod not found' });
    state.pods.forEach((x) => (x.members = x.members.filter((mid) => mid !== id)));
    pod.members.push(id);
    state.assign[id] = pod.id;
    state.ws.overrides[id] = pod.name;
    state.why[id] = ['You placed this file here'];
    state.pods = state.pods.filter((x) => x.members.length);
    saveWs();
    return send(res, 200, { ok: true, pods: state.pods.map(podStats), assign: state.assign });
  }

  if (p === '/api/rename-pod' && m === 'POST') {
    const { podId, name } = await body(req);
    const pod = state.pods.find((x) => x.id === podId);
    const nm = String(name || '').trim().slice(0, 60);
    if (!pod || !nm) return send(res, 400, { error: 'Bad request' });
    pod.name = nm;
    state.ws.renames[podId] = nm;
    // pinned items keep following the renamed pod
    for (const [iid, pn] of Object.entries(state.ws.overrides)) if (state.assign[iid] === podId) state.ws.overrides[iid] = nm;
    saveWs();
    return send(res, 200, { ok: true, pods: state.pods.map(podStats) });
  }

  if (p === '/api/forget-overrides' && m === 'POST') {
    state.ws = { overrides: {}, renames: {} };
    saveWs();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/apply' && m === 'POST') {
    const { mode } = await body(req);
    if (!state.pods.length) return send(res, 400, { error: 'Sort first' });
    const byId = new Map(state.items.map((i) => [i.id, i]));
    const plan = state.pods.map((pod) => ({ podName: pod.name, files: pod.members.map((id) => byId.get(id)?.path).filter(Boolean) }));
    try {
      const r = await applyPlan(state.root, plan, mode);
      if (mode === 'move') await rescanKeep(true);
      return send(res, 200, r);
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  }

  // What a folder's undo_sort.json contains — shown before anything else when a folder is picked.
  if (p === '/api/undo-info') {
    const dir = path.resolve(url.searchParams.get('root') || state.root || '');
    const st = await fsp.stat(dir).catch(() => null);
    if (!st?.isDirectory()) return send(res, 400, { error: 'Folder not found' });
    return send(res, 200, { root: dir, ...(await journalSummary(dir)) });
  }

  if (p === '/api/undo/forget' && m === 'POST') {
    const { root, confirm } = await body(req);
    if (confirm !== 'FORGET') return send(res, 400, { error: 'Please confirm first.' });
    const dir = path.resolve(root || state.root || '');
    const r = await forgetJournal(dir);
    logAction({ action: 'forget-undo', root: dir, ...r });
    return send(res, 200, { ok: true, ...r });
  }

  // Undo everything recorded in undo_sort.json: the sort, review-folder moves and Trash.
  if (p === '/api/undo' && m === 'POST') {
    if (state.job.running) return send(res, 409, { error: 'Busy — press Stop first' });
    const { root } = await body(req);
    const dir = path.resolve(root || state.root || '');
    try {
      state.job = { running: true, kind: 'undo', cancel: false, phase: 'Undoing', done: 0, total: 0, current: '', startedAt: Date.now() };
      const r = await undo(dir);
      logAction({ action: 'undo', root: dir, restored: r.restored, fromTrash: r.fromTrash, problems: r.problems });
      if (dir === state.root) Object.assign(state, { pods: [], assign: {}, why: {} });
      return send(res, 200, { ok: true, root: dir, ...r });
    } catch (err) {
      return send(res, 400, { error: err.message });
    } finally {
      state.job = { running: false, kind: 'undo', cancel: false, phase: 'Undone', done: 0, total: 0, current: '' };
    }
  }

  // Open the sorted result (or one group's folder) in Finder / File Explorer.
  if (p === '/api/open-folder' && m === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'Folders can only be opened on the computer' });
    if (!state.root) return send(res, 400, { error: 'No folder yet' });
    const { podId } = await body(req);
    const st = await undoStatus(state.root);
    const base = st.pending && st.mode === 'link' ? path.join(state.root, LINK_DIR) : state.root;
    let target = base;
    if (podId) {
      const pod = state.pods.find((x) => x.id === podId);
      if (pod) target = path.join(base, safeFolderName(pod.name));
    }
    if (!fs.existsSync(target)) target = base;
    if (!path.resolve(target).startsWith(path.resolve(state.root))) return send(res, 403, { error: 'Outside the sorted folder' });
    openInFileManager(target);
    return send(res, 200, { ok: true, path: target });
  }

  // Start over: forget the current scan (files on disk are not touched).
  if (p === '/api/reset' && m === 'POST') {
    if (state.job.running) return send(res, 409, { error: 'Busy — press Stop first' });
    Object.assign(state, { root: null, items: [], pods: [], assign: {}, why: {}, dupSets: [], dupIndex: new Map(), photosChecked: false });
    return send(res, 200, { ok: true });
  }

  if (p === '/api/reveal' && m === 'POST') {
    if (!isLocal(req)) return send(res, 403, { error: 'Only on the computer' });
    const { id } = await body(req);
    const it = state.items.find((i) => i.id === id);
    if (!it) return send(res, 404, { error: 'Not found' });
    const q = JSON.stringify(it.path);
    const cmd = process.platform === 'darwin' ? `open -R ${q}` : process.platform === 'win32' ? `explorer /select,${q}` : `xdg-open ${JSON.stringify(path.dirname(it.path))}`;
    exec(cmd);
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'Unknown endpoint' });
}

// Time left for the running job, in milliseconds (null while it cannot be estimated yet).
function estimate(j) {
  if (!j.running) return 0;
  if (j.kind === 'sort') return Math.max(0, 200 + j.total * 0.15 - (Date.now() - j.startedAt));
  if (j.kind === 'photos') {
    if (j.done < 2) return null;
    return ((j.total - j.done) * (j.photoMs / j.done)) / 3;
  }
  if (j.kind === 'scan') {
    if (!j.total || j.phase === 'Finding files') return null;
    if (j.phase === 'Checking duplicates') return 1000; // shows "Almost done"
    const remCand = j.candTotal - j.candDone;
    const remOther = j.total - j.candTotal - j.otherDone;
    const otherAvg = j.otherDone >= 5 ? j.otherMs / j.otherDone : 15;
    // share of OCR candidates that really needed OCR (cached files are instant)
    const runs = ocrStats.runs - j.ocrRunsAtStart;
    const frac = j.candDone >= 3 ? Math.min(1, runs / j.candDone) : 1;
    const ms = remCand * frac * ocrAvgMs() + (remOther * otherAvg) / (j.lanes || 4);
    return j.done < 3 && remCand ? null : ms;
  }
  return null;
}

function openInFileManager(dir) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer.exe' : 'xdg-open';
  execFile(cmd, [dir], () => {});
}

// Re-scan after files moved, but keep the same pods (ids are stable across moves).
async function rescanKeep(recursive) {
  const keep = { pods: state.pods, assign: state.assign, why: state.why, userRecursive: state.userRecursive, photosChecked: state.photosChecked };
  await scan(state.root, recursive, false);
  Object.assign(state, keep);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    // Block cross-site requests from other web pages (CSRF / DNS rebinding).
    const host = (req.headers.host || '').split(':')[0];
    const okHost = host === 'localhost' || host === '127.0.0.1' || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.endsWith('.local');
    if (!okHost) return send(res, 403, 'Forbidden host');
    if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) {
      return send(res, 403, { error: 'Cross-origin request blocked' });
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    let f = url.pathname === '/' ? 'index.html' : url.pathname === '/library' || url.pathname === '/library/' ? 'library/index.html' : decodeURIComponent(url.pathname.slice(1));
    const full = path.join(PUBLIC, path.normalize(f));
    if (!full.startsWith(PUBLIC)) return send(res, 403, 'Forbidden');
    const data = await fsp.readFile(full).catch(() => null);
    if (!data) return send(res, 404, 'Not found');
    send(res, 200, data, { 'Content-Type': MIME[path.extname(full).slice(1)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  } catch (err) {
    if (!res.headersSent) send(res, 500, { error: String(err?.message || err) });
  }
});

// ---------------------------------------------------------------- app window
let lastPing = 0;
const startedAt = Date.now();

function shutdown() {
  try { if (cacheDirty) fs.writeFileSync(CACHE_FILE, JSON.stringify(cache)); } catch {}
  process.exit(0);
}

// Opens Shamil in its own app window (no tabs or address bar) using Edge or Chrome,
// with a separate profile kept in ~/.shamil/window. Falls back to the default browser.
function openAppWindow(url) {
  const profile = path.join(DATA_DIR, 'window');
  const appArgs = [`--app=${url}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1440,900'];
  const detached = (cmd, args) => {
    try {
      const { spawn } = require_child();
      const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: false });
      c.on('error', () => {});
      c.unref();
      return true;
    } catch { return false; }
  };
  if (process.platform === 'darwin') {
    const home = os.homedir();
    for (const name of ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium', 'Vivaldi', 'Arc']) {
      if ([`/Applications/${name}.app`, `${home}/Applications/${name}.app`].some((p) => fs.existsSync(p))) {
        if (detached('open', ['-na', name, '--args', ...appArgs])) return name;
      }
    }
    detached('open', [url]);
    return 'default browser';
  }
  if (process.platform === 'win32') {
    const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
    const rel = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
    for (const r of rel) for (const root of roots) {
      const exe = path.join(root, r);
      if (fs.existsSync(exe) && detached(exe, appArgs)) return path.basename(exe);
    }
    detached('cmd', ['/c', 'start', '""', url]);
    return 'default browser';
  }
  for (const b of ['google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge']) {
    try { execFileSync_('which', [b]); if (detached(b, appArgs)) return b; } catch {}
  }
  detached('xdg-open', [url]);
  return 'default browser';
}

import * as childProcess from 'node:child_process';
function require_child() { return childProcess; }
function execFileSync_(cmd, args) { return childProcess.execFileSync(cmd, args, { stdio: 'ignore' }); }

if (APP_MODE) {
  setInterval(() => {
    const now = Date.now();
    // window closed (no ping for 45 s) — or it never opened within 3 minutes
    if ((lastPing && now - lastPing > 45000 && !state.job.running) || (!lastPing && now - startedAt > 180000)) shutdown();
  }, 10000).unref();
}

server.listen(PORT, LOCAL_ONLY ? '127.0.0.1' : '0.0.0.0', async () => {
  const local = `http://localhost:${PORT}`;
  console.log(`  [+${Math.round(process.uptime() * 1000)}ms since node process start] server listening`);
  console.log('\n  Shamil ' + VERSION + ' — running offline on this computer');
  console.log('  Developed by: Shabbir Maanak');
  console.log('  ─────────────────────────────────────────────');
  console.log('  On this computer:  ' + local);
  if (!LOCAL_ONLY) {
    lanUrls().forEach((u) => console.log('  On your phone:     ' + u + '   (same Wi-Fi)'));
    console.log('  Phone PIN:         ' + PIN);
  }
  console.log('  Your files never leave this machine. Press Ctrl+C to stop.\n');
  initOcr().then((w) => console.log(w ? `  OCR ready: ${ocrLangs().join(' + ')}\n` : '  OCR not available\n'));
  if (APP_MODE) {
    const how = openAppWindow(local);
    console.log(`  [+${Math.round(process.uptime() * 1000)}ms since node process start] window opened with: ${how}\n`);
  } else if (flag('--open')) {
    const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
    exec(`${cmd} ${local}`);
  }
});
server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE') {
    // Shamil is already running: just bring up a window for it instead of starting twice.
    let running = false;
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/info`);
      running = !!(await r.json()).shamil;
    } catch {}
    if (running && (APP_MODE || flag('--open'))) {
      if (APP_MODE) openAppWindow(`http://localhost:${PORT}`);
      else exec(`${process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open'} http://localhost:${PORT}`);
      console.log('Shamil is already running — opened a window for it.');
      return setTimeout(() => process.exit(0), 500);
    }
    console.error(`Port ${PORT} is busy. Shamil may already be running — open http://localhost:${PORT}`);
  } else console.error(err);
  process.exit(1);
});
process.on('SIGINT', () => {
  if (cacheDirty) fs.writeFileSync(CACHE_FILE, JSON.stringify(cache));
  process.exit(0);
});

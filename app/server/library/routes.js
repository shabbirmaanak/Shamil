// HTTP routes for the Khidmat Guzar Library mode — /api/library/* and, without
// the PIN, the time-limited /api/library/share/:token link.
// Mounted from server/index.js, which passes in the small set of helpers it
// already has (send/body/isLocal/extract/etc.) so nothing here duplicates them.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openDb, dbPathFor, CATEGORIES, STATUSES, LANGUAGES } from './db.js';
import { defaultLibraryRoot, ensureLibraryFolders, copyIntoLibrary, moveToCategory, deleteLibraryFile, absolutePath, backupLibrary } from './storage.js';
import { isValidDuration, SHARE_DURATIONS } from './share.js';
import { indexDoc, searchRag } from './rag.js';
import { downloadModel, modelStatus } from './embeddings.js';
import { toHijri, formatHijri, HIJRI_MONTH_NAMES } from './hijri.js';

const UPLOAD_MAX = 300 * 1024 * 1024; // matches extract.js's own ceiling for a single file

export function createLibraryState() {
  return { root: null, db: null, dataDir: null, ragJob: { running: false, phase: 'idle', pct: 0 } };
}

function publicDoc(d) {
  return { ...d, hijriLabel: d.hijri ? formatHijri(d.hijri) : '' };
}

async function readBodyToTemp(req, dataDir, maxBytes) {
  await fsp.mkdir(path.join(dataDir, 'tmp'), { recursive: true });
  const tmp = path.join(dataDir, 'tmp', crypto.randomBytes(8).toString('hex'));
  const out = fs.createWriteStream(tmp);
  let n = 0;
  try {
    for await (const chunk of req) {
      n += chunk.length;
      if (n > maxBytes) throw new Error('File too large');
      out.write(chunk);
    }
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())));
  } catch (err) {
    out.destroy();
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
  return { tmp, size: n };
}

export function createLibraryHandler(state, ctx) {
  const { send, body, isLocal, extract, extOf, kindOf, LOCAL_ONLY, logError } = ctx;

  function needRoot(res) {
    if (!state.root || !state.db) { send(res, 400, { error: 'Open the Library first' }); return false; }
    return true;
  }

  async function ensureOpen(root) {
    const dir = path.resolve(root || defaultLibraryRoot());
    await ensureLibraryFolders(dir);
    if (state.db) state.db.close();
    state.root = dir;
    state.dataDir = ctx.DATA_DIR;
    state.db = openDb(dbPathFor(dir));
    return dir;
  }

  return async function libraryApi(req, res, url) {
    const p = url.pathname;
    const m = req.method;

    // Public, token-gated — no PIN. Still requires phone access to be on for a
    // non-local caller, same spirit as the rest of the app's phone features.
    const shareMatch = /^\/api\/library\/share\/([a-f0-9]{32})$/.exec(p);
    if (shareMatch && m === 'GET') {
      if (!isLocal(req) && LOCAL_ONLY) return send(res, 403, { error: 'Phone access is off' });
      if (!needRoot(res)) return;
      const link = state.db.getShareLink(shareMatch[1]);
      if (!link) return send(res, 404, { error: 'This link has expired or does not exist.' });
      const doc = state.db.getDoc(link.docId);
      if (!doc) return send(res, 404, { error: 'The document is gone.' });
      return streamLibraryFile(req, res, state.root, doc, ctx);
    }

    if (!ctx.authed(req)) return send(res, 401, { error: 'PIN required' });

    if (p === '/api/library/info' && m === 'GET') {
      return send(res, 200, {
        open: !!state.root, root: state.root, categories: CATEGORIES, statuses: STATUSES, languages: LANGUAGES,
        hijriMonths: HIJRI_MONTH_NAMES, counts: state.db ? state.db.counts() : null, model: modelStatus(), ragJob: state.ragJob,
        today: formatHijri(toHijri(new Date())),
      });
    }

    if (p === '/api/library/open' && m === 'POST') {
      const { root } = await body(req);
      try {
        const dir = await ensureOpen(root);
        return send(res, 200, { ok: true, root: dir, counts: state.db.counts() });
      } catch (err) {
        return send(res, 400, { error: err.message });
      }
    }

    if (p === '/api/library/docs' && m === 'GET') {
      if (!needRoot(res)) return;
      const category = url.searchParams.get('category') || undefined;
      const status = url.searchParams.get('status') || undefined;
      const q = url.searchParams.get('q');
      const docs = q ? state.db.search(q) : state.db.listDocs({ category, status });
      return send(res, 200, { docs: docs.map(publicDoc) });
    }

    if (p === '/api/library/search' && m === 'GET') {
      if (!needRoot(res)) return;
      const q = url.searchParams.get('q') || '';
      const exact = state.db.search(q, 20).map(publicDoc);
      const semantic = await searchRag(state.db, q, { dataDir: state.dataDir, limit: 12 });
      return send(res, 200, { exact, semantic });
    }

    const docMatch = /^\/api\/library\/doc\/([a-f0-9]+)$/.exec(p);
    if (docMatch) {
      if (!needRoot(res)) return;
      const id = docMatch[1];
      if (m === 'GET') {
        const doc = state.db.getDoc(id);
        if (!doc) return send(res, 404, { error: 'Not found' });
        const chunks = state.db.chunksForDoc(id);
        return send(res, 200, { ...publicDoc(doc), excerpt: chunks[0]?.text || '', shareLinks: state.db.listShareLinksForDoc(id) });
      }
      if (m === 'PATCH') {
        const fields = await body(req);
        const current = state.db.getDoc(id);
        if (!current) return send(res, 404, { error: 'Not found' });
        if (fields.category && fields.category !== current.category) {
          try {
            const newRel = await moveToCategory(state.root, current.relPath, fields.category);
            fields.relPath = newRel;
          } catch (err) { return send(res, 400, { error: 'Could not move the file: ' + err.message }); }
        }
        const updated = state.db.updateDoc(id, fields);
        return send(res, 200, publicDoc(updated));
      }
      if (m === 'DELETE') {
        const doc = state.db.getDoc(id);
        if (!doc) return send(res, 404, { error: 'Not found' });
        const { confirm } = await body(req).catch(() => ({}));
        if (confirm !== 'DELETE') return send(res, 400, { error: 'Please confirm before deleting.' });
        await deleteLibraryFile(state.root, doc.relPath);
        state.db.deleteDoc(id);
        return send(res, 200, { ok: true });
      }
    }

    const fileMatch = /^\/api\/library\/file\/([a-f0-9]+)$/.exec(p);
    if (fileMatch && m === 'GET') {
      if (!needRoot(res)) return;
      const doc = state.db.getDoc(fileMatch[1]);
      if (!doc) return send(res, 404, { error: 'Not found' });
      return streamLibraryFile(req, res, state.root, doc, ctx);
    }

    if (p === '/api/library/add' && m === 'POST') {
      if (!needRoot(res)) return;
      const category = decodeURIComponent(url.searchParams.get('category') || 'Other');
      const filename = decodeURIComponent(url.searchParams.get('filename') || 'untitled');
      let tmp;
      try {
        ({ tmp } = await readBodyToTemp(req, state.dataDir, UPLOAD_MAX));
        const tmpNamed = path.join(path.dirname(tmp), filename.replace(/[/\\]/g, '_'));
        await fsp.rename(tmp, tmpNamed);
        const { relPath, size, hash } = await copyIntoLibrary(state.root, tmpNamed, category);
        await fsp.unlink(tmpNamed).catch(() => {});
        const ext = extOf(filename);
        let text = '', script = 'none';
        try {
          const abs = absolutePath(state.root, relPath);
          const ex = await extract({ path: abs, name: filename, ext, size }, { ocr: false });
          text = ex.text || '';
        } catch (err) { logError?.('library extract ' + filename, err); }
        const doc = state.db.createDoc({
          title: filename.replace(/\.[^.]+$/, ''), category, filename, relPath, ext, size, hash,
          language: url.searchParams.get('language') || undefined,
          mauze: url.searchParams.get('mauze') || '', tags: url.searchParams.get('tags') || '', notes: url.searchParams.get('notes') || '',
        });
        if (text.trim()) indexDoc(state.db, doc.id, text, { dataDir: state.dataDir }).catch((err) => logError?.('library index ' + filename, err));
        return send(res, 200, publicDoc(doc));
      } catch (err) {
        if (tmp) await fsp.unlink(tmp).catch(() => {});
        return send(res, 400, { error: err.message });
      }
    }

    if (p === '/api/library/backup' && m === 'POST') {
      if (!isLocal(req)) return send(res, 403, { error: 'Backup runs on the computer only' });
      if (!needRoot(res)) return;
      const { destDir } = await body(req);
      try {
        const r = await backupLibrary(state.root, destDir || path.join(os.homedir(), 'Documents'));
        return send(res, 200, { ok: true, ...r });
      } catch (err) {
        return send(res, 400, { error: 'Backup failed: ' + err.message });
      }
    }

    if (p === '/api/library/share' && m === 'POST') {
      if (!needRoot(res)) return;
      const { docId, days } = await body(req);
      if (!isValidDuration(days)) return send(res, 400, { error: 'Choose 1, 7 or 30 days.' });
      const doc = state.db.getDoc(docId);
      if (!doc) return send(res, 404, { error: 'Not found' });
      const link = state.db.createShareLink(docId, +days);
      return send(res, 200, { ...link, durations: SHARE_DURATIONS });
    }

    const revokeMatch = /^\/api\/library\/share\/([a-f0-9]{32})$/.exec(p);
    if (revokeMatch && m === 'DELETE') {
      if (!needRoot(res)) return;
      state.db.revokeShareLink(revokeMatch[1]);
      return send(res, 200, { ok: true });
    }

    if (p === '/api/library/rag/enable' && m === 'POST') {
      if (state.ragJob.running) return send(res, 409, { error: 'Already working' });
      state.ragJob = { running: true, phase: 'Downloading local search model…', pct: 0 };
      downloadModel(state.dataDir, (info) => {
        if (info?.progress != null) state.ragJob.pct = Math.round(info.progress);
      }).then(async (r) => {
        if (r.ok) {
          state.ragJob = { running: true, phase: 'Re-indexing your documents…', pct: 100 };
          await reindexAll(state).catch((err) => logError?.('reindex', err));
          state.ragJob = { running: false, phase: 'Smarter search is ready', pct: 100 };
        } else {
          state.ragJob = { running: false, phase: 'Could not download the model: ' + r.error, pct: 0 };
        }
      });
      return send(res, 202, { started: true });
    }

    if (p === '/api/library/rag/status' && m === 'GET') {
      return send(res, 200, { model: modelStatus(), ragJob: state.ragJob });
    }

    return send(res, 404, { error: 'Unknown library endpoint' });
  };
}

async function reindexAll(state) {
  for (const doc of state.db.listDocs({ limit: 100000 })) {
    const chunks = state.db.chunksForDoc(doc.id);
    const text = chunks.map((c) => c.text).join(' ');
    if (text.trim()) await indexDoc(state.db, doc.id, text, { dataDir: state.dataDir });
  }
}

function streamLibraryFile(req, res, root, doc, ctx) {
  const abs = absolutePath(root, doc.relPath);
  const st = fs.statSync(abs, { throwIfNoEntry: false });
  if (!st) return ctx.send(res, 404, { error: 'The file is missing from disk' });
  const headers = {
    'Content-Type': ctx.MIME[doc.ext] || 'application/octet-stream',
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(doc.filename)}`,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'private, max-age=300',
  };
  if (['svg', 'html', 'htm', 'xml', 'js'].includes(doc.ext)) headers['Content-Type'] = 'text/plain; charset=utf-8';
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  fs.createReadStream(abs).pipe(res);
}

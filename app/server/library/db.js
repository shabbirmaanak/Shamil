// Khidmat Guzar Library — the persistent archive database.
// SQLite via Node's built-in node:sqlite (no native module, ships with Node 22,
// which is exactly what Shamil already bundles). Fully offline, single file on disk.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import crypto from 'node:crypto';

export const CATEGORIES = ['Bayaan', 'Sabaq', 'Ilmi Mawaad', 'Waaz', 'Awraaq', 'Kutub', 'Manzoori', 'Reports', 'Other'];
export const STATUSES = ['Draft', 'Under review', 'Manzoor'];
export const LANGUAGES = ['English', 'Arabic', 'LSD', 'Other'];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Draft',
  language TEXT NOT NULL DEFAULT 'Other',
  hijri_year INTEGER, hijri_month INTEGER, hijri_day INTEGER,
  mauze TEXT DEFAULT '',
  tags TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  filename TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  ext TEXT NOT NULL,
  size INTEGER NOT NULL DEFAULT 0,
  hash TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_category ON docs(category);
CREATE INDEX IF NOT EXISTS idx_docs_status ON docs(status);

CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
  id UNINDEXED, title, mauze, tags, notes, filename
);

CREATE TABLE IF NOT EXISTS share_links (
  token TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_doc ON share_links(doc_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- RAG: text chunks + their embedding vectors (Float32 packed as BLOB)
CREATE TABLE IF NOT EXISTS chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  text TEXT NOT NULL,
  embedding BLOB,
  embed_kind TEXT
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
`;

export function openDb(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return wrap(db);
}

function nowIso() { return new Date().toISOString(); }
export function newId() { return crypto.randomBytes(9).toString('hex'); }

function wrap(db) {
  const stmt = (sql) => db.prepare(sql);

  const insertDoc = stmt(`INSERT INTO docs
    (id, title, category, status, language, hijri_year, hijri_month, hijri_day, mauze, tags, notes, filename, rel_path, ext, size, hash, added_at, updated_at)
    VALUES (:id, :title, :category, :status, :language, :hijri_year, :hijri_month, :hijri_day, :mauze, :tags, :notes, :filename, :rel_path, :ext, :size, :hash, :added_at, :updated_at)`);
  const insertFts = stmt(`INSERT INTO docs_fts (id, title, mauze, tags, notes, filename) VALUES (:id, :title, :mauze, :tags, :notes, :filename)`);
  const deleteFts = stmt(`DELETE FROM docs_fts WHERE id = ?`);
  const getDocStmt = stmt(`SELECT * FROM docs WHERE id = ?`);
  const deleteDocStmt = stmt(`DELETE FROM docs WHERE id = ?`);
  const countAll = stmt(`SELECT category, status, COUNT(*) as n FROM docs GROUP BY category, status`);

  function normTags(tags) {
    if (Array.isArray(tags)) return tags.map((t) => String(t).trim()).filter(Boolean).join(', ');
    return String(tags || '').trim();
  }

  function rowToDoc(r) {
    if (!r) return null;
    const hijri = r.hijri_year ? { year: r.hijri_year, month: r.hijri_month, day: r.hijri_day } : null;
    return {
      id: r.id, title: r.title, category: r.category, status: r.status, language: r.language,
      hijri, mauze: r.mauze, tags: r.tags, notes: r.notes,
      filename: r.filename, relPath: r.rel_path, ext: r.ext, size: r.size, hash: r.hash,
      addedAt: r.added_at, updatedAt: r.updated_at,
    };
  }

  return {
    raw: db,

    createDoc(fields) {
      const id = newId();
      const row = {
        id,
        title: String(fields.title || fields.filename || 'Untitled').slice(0, 300),
        category: CATEGORIES.includes(fields.category) ? fields.category : 'Other',
        status: STATUSES.includes(fields.status) ? fields.status : 'Draft',
        language: LANGUAGES.includes(fields.language) ? fields.language : 'Other',
        hijri_year: fields.hijri?.year ?? null,
        hijri_month: fields.hijri?.month ?? null,
        hijri_day: fields.hijri?.day ?? null,
        mauze: String(fields.mauze || '').slice(0, 200),
        tags: normTags(fields.tags).slice(0, 500),
        notes: String(fields.notes || '').slice(0, 5000),
        filename: fields.filename,
        rel_path: fields.relPath,
        ext: fields.ext,
        size: fields.size || 0,
        hash: fields.hash || null,
        added_at: nowIso(),
        updated_at: nowIso(),
      };
      db.exec('BEGIN');
      try {
        insertDoc.run(row);
        insertFts.run({ id, title: row.title, mauze: row.mauze, tags: row.tags, notes: row.notes, filename: row.filename });
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return rowToDoc(getDocStmt.get(id));
    },

    getDoc(id) { return rowToDoc(getDocStmt.get(id)); },

    updateDoc(id, fields) {
      const existing = getDocStmt.get(id);
      if (!existing) return null;
      const merged = {
        title: fields.title !== undefined ? String(fields.title).slice(0, 300) : existing.title,
        category: fields.category !== undefined && CATEGORIES.includes(fields.category) ? fields.category : existing.category,
        status: fields.status !== undefined && STATUSES.includes(fields.status) ? fields.status : existing.status,
        language: fields.language !== undefined && LANGUAGES.includes(fields.language) ? fields.language : existing.language,
        hijri_year: fields.hijri !== undefined ? (fields.hijri?.year ?? null) : existing.hijri_year,
        hijri_month: fields.hijri !== undefined ? (fields.hijri?.month ?? null) : existing.hijri_month,
        hijri_day: fields.hijri !== undefined ? (fields.hijri?.day ?? null) : existing.hijri_day,
        mauze: fields.mauze !== undefined ? String(fields.mauze).slice(0, 200) : existing.mauze,
        tags: fields.tags !== undefined ? normTags(fields.tags).slice(0, 500) : existing.tags,
        notes: fields.notes !== undefined ? String(fields.notes).slice(0, 5000) : existing.notes,
        rel_path: fields.relPath !== undefined ? fields.relPath : existing.rel_path,
      };
      db.exec('BEGIN');
      try {
        stmt(`UPDATE docs SET title=:title, category=:category, status=:status, language=:language,
          hijri_year=:hijri_year, hijri_month=:hijri_month, hijri_day=:hijri_day,
          mauze=:mauze, tags=:tags, notes=:notes, rel_path=:rel_path, updated_at=:updated_at WHERE id=:id`)
          .run({ ...merged, rel_path: merged.rel_path, updated_at: nowIso(), id });
        deleteFts.run(id);
        insertFts.run({ id, title: merged.title, mauze: merged.mauze, tags: merged.tags, notes: merged.notes, filename: existing.filename });
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      return rowToDoc(getDocStmt.get(id));
    },

    deleteDoc(id) {
      db.exec('BEGIN');
      try {
        deleteFts.run(id);
        deleteDocStmt.run(id);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },

    listDocs({ category, status, limit = 2000 } = {}) {
      let sql = 'SELECT * FROM docs WHERE 1=1';
      const params = {};
      if (category) { sql += ' AND category = :category'; params.category = category; }
      if (status) { sql += ' AND status = :status'; params.status = status; }
      sql += ' ORDER BY added_at DESC LIMIT :limit';
      params.limit = limit;
      return stmt(sql).all(params).map(rowToDoc);
    },

    counts() {
      const out = { byCategory: {}, byStatus: {}, total: 0 };
      for (const cat of CATEGORIES) out.byCategory[cat] = 0;
      for (const st of STATUSES) out.byStatus[st] = 0;
      for (const r of countAll.all()) {
        out.byCategory[r.category] = (out.byCategory[r.category] || 0) + r.n;
        out.byStatus[r.status] = (out.byStatus[r.status] || 0) + r.n;
        out.total += r.n;
      }
      return out;
    },

    // Prefix search across title/tags/mauze/notes/filename — works with LSD/Arabic.
    search(q, limit = 40) {
      const term = String(q || '').trim();
      if (!term) return [];
      const ftsQuery = term.split(/\s+/).filter(Boolean).map((w) => `"${w.replace(/"/g, '')}"*`).join(' ');
      if (!ftsQuery) return [];
      try {
        const rows = stmt(`SELECT docs.*, bm25(docs_fts) as rank FROM docs_fts
          JOIN docs ON docs.id = docs_fts.id
          WHERE docs_fts MATCH :q ORDER BY rank LIMIT :limit`).all({ q: ftsQuery, limit });
        return rows.map(rowToDoc);
      } catch {
        // FTS5 query syntax errors (odd punctuation): fall back to a plain LIKE scan.
        const like = `%${term}%`;
        return stmt(`SELECT * FROM docs WHERE title LIKE :like OR tags LIKE :like OR mauze LIKE :like
          OR notes LIKE :like OR filename LIKE :like LIMIT :limit`).all({ like, limit }).map(rowToDoc);
      }
    },

    // -------------------------------------------------- share links
    createShareLink(docId, days) {
      const token = crypto.randomBytes(16).toString('hex');
      const created = new Date();
      const expires = new Date(created.getTime() + days * 86400000);
      stmt(`INSERT INTO share_links (token, doc_id, created_at, expires_at) VALUES (?, ?, ?, ?)`)
        .run(token, docId, created.toISOString(), expires.toISOString());
      return { token, expiresAt: expires.toISOString() };
    },
    getShareLink(token) {
      const row = stmt(`SELECT * FROM share_links WHERE token = ?`).get(token);
      if (!row) return null;
      if (new Date(row.expires_at).getTime() < Date.now()) return null;
      return { token: row.token, docId: row.doc_id, createdAt: row.created_at, expiresAt: row.expires_at };
    },
    revokeShareLink(token) { stmt('DELETE FROM share_links WHERE token = ?').run(token); },
    listShareLinksForDoc(docId) {
      return stmt('SELECT * FROM share_links WHERE doc_id = ? ORDER BY created_at DESC').all(docId)
        .map((r) => ({ token: r.token, createdAt: r.created_at, expiresAt: r.expires_at, expired: new Date(r.expires_at).getTime() < Date.now() }));
    },
    pruneExpiredShareLinks() { stmt(`DELETE FROM share_links WHERE expires_at < ?`).run(nowIso()); },

    // -------------------------------------------------- settings
    getSetting(key, def = null) {
      const row = stmt('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? row.value : def;
    },
    setSetting(key, value) {
      stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
    },

    // -------------------------------------------------- RAG chunks
    replaceChunks(docId, chunks, embedKind) {
      db.exec('BEGIN');
      try {
        stmt('DELETE FROM chunks WHERE doc_id = ?').run(docId);
        const ins = stmt('INSERT INTO chunks (id, doc_id, ord, text, embedding, embed_kind) VALUES (?, ?, ?, ?, ?, ?)');
        chunks.forEach((c, i) => ins.run(newId(), docId, i, c.text, c.embedding ? Buffer.from(c.embedding.buffer ?? c.embedding) : null, embedKind));
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    allChunks() {
      return stmt(`SELECT chunks.*, docs.title as doc_title, docs.category as doc_category FROM chunks
        JOIN docs ON docs.id = chunks.doc_id`).all();
    },
    chunksForDoc(docId) { return stmt('SELECT * FROM chunks WHERE doc_id = ? ORDER BY ord').all(docId); },
    hasChunks(docId) { return !!stmt('SELECT 1 FROM chunks WHERE doc_id = ? LIMIT 1').get(docId); },

    close() { db.close(); },
  };
}

export function dbPathFor(libraryRoot) {
  return path.join(libraryRoot, '.khidmat', 'archive.db');
}

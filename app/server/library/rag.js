// Ties the chunker/embedder (embeddings.js) to the archive database (db.js):
// indexing a document's extracted text, and answering a "search by meaning" query
// with the matching source passages — the handoff's offline RAG, Level 1.
import { chunkText, embedChunks, embedQuery, cosine, bufferToVector } from './embeddings.js';

export async function indexDoc(db, docId, text, { dataDir } = {}) {
  const pieces = chunkText(text);
  if (!pieces.length) { db.replaceChunks(docId, [], null); return { chunks: 0 }; }
  const { kind, vectors } = await embedChunks(pieces, { dataDir });
  const chunks = pieces.map((t, i) => ({ text: t, embedding: vectors[i] }));
  db.replaceChunks(docId, chunks, kind);
  return { chunks: chunks.length, kind };
}

// Returns top matches across every indexed chunk, each with the doc it belongs to,
// the passage text, and a 0..1-ish similarity score — so the UI can always show sources.
export async function searchRag(db, query, { dataDir, limit = 12 } = {}) {
  const term = String(query || '').trim();
  if (!term) return [];
  const rows = db.allChunks();
  if (!rows.length) return [];
  const byKind = new Map();
  for (const r of rows) {
    if (!r.embedding) continue;
    if (!byKind.has(r.embed_kind)) byKind.set(r.embed_kind, []);
    byKind.get(r.embed_kind).push(r);
  }
  const scored = [];
  for (const [kind, kindRows] of byKind) {
    const qvec = await embedQuery(term, kind);
    for (const r of kindRows) {
      const vec = bufferToVector(r.embedding);
      const score = cosine(qvec, vec);
      scored.push({ score, docId: r.doc_id, docTitle: r.doc_title, docCategory: r.doc_category, text: r.text });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  // At most 3 passages per document, so one long document doesn't crowd out the rest.
  const perDoc = new Map();
  const out = [];
  for (const s of scored) {
    const n = perDoc.get(s.docId) || 0;
    if (n >= 3) continue;
    perDoc.set(s.docId, n + 1);
    out.push(s);
    if (out.length >= limit) break;
  }
  return out;
}

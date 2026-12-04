// Offline RAG — "search by meaning" with source passages (handoff Step 2, Level 1).
//
// Two backends, chosen per chunk and recorded as embed_kind so a query is always
// compared against vectors of the same kind:
//
//  "lexical" (default, always available, zero network): a feature-hashed, Arabic/LSD-
//    and English-aware bag-of-words vector built from the same tokenizer cluster.js
//    uses for sorting. It catches shared-root / shared-word meaning, not synonyms.
//
//  "model" (optional, off by default): sentence embeddings from a small local
//    multilingual model (@huggingface/transformers, ONNX, CPU). The model file is
//    fetched once from Hugging Face and cached under the data folder; after that it
//    never calls out. Document text and queries are still never sent anywhere —
//    only the generic pretrained model weights are downloaded, once, like the
//    tesseract.js OCR language data already bundled with Shamil. A user who never
//    opts in, or who has no internet, keeps full semantic search via "lexical".
import path from 'node:path';
import fs from 'node:fs/promises';
import { tokenize } from '../cluster.js';

const LEXICAL_DIM = 512;
export const MODEL_ID = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';

// ---------------------------------------------------------------- chunking
// Splits extracted text into overlapping passages so a search result can point at
// the exact bit of the document that matched, not just the file as a whole.
export function chunkText(text, { maxChars = 700, overlap = 100 } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const paras = clean.split(/(?<=[.!?؟۔\n])\s+/);
  const chunks = [];
  let cur = '';
  for (const part of paras) {
    if ((cur + ' ' + part).length > maxChars && cur) {
      chunks.push(cur.trim());
      cur = cur.slice(Math.max(0, cur.length - overlap)) + ' ' + part;
    } else {
      cur = cur ? cur + ' ' + part : part;
    }
  }
  if (cur.trim()) chunks.push(cur.trim());
  // A single very long "paragraph" (no punctuation) falls back to a hard split.
  return chunks.flatMap((c) => {
    if (c.length <= maxChars * 1.5) return [c];
    const out = [];
    for (let i = 0; i < c.length; i += maxChars - overlap) out.push(c.slice(i, i + maxChars));
    return out;
  });
}

// ---------------------------------------------------------------- lexical backend
function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export function embedLexical(text) {
  const toks = tokenize(text);
  const vec = new Float32Array(LEXICAL_DIM);
  if (!toks.length) return vec;
  const tf = new Map();
  for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
  for (const [t, count] of tf) {
    const h = hash32(t);
    const idx = h % LEXICAL_DIM;
    const sign = h & 0x10000 ? 1 : -1;
    vec[idx] += sign * (1 + Math.log(count));
    // a second, independent slot per token softens hash collisions
    const h2 = hash32(t + '#2');
    vec[h2 % LEXICAL_DIM] += (h2 & 0x10000 ? 1 : -1) * 0.5 * (1 + Math.log(count));
  }
  return l2norm(vec);
}

function l2norm(vec) {
  let s = 0;
  for (let i = 0; i < vec.length; i++) s += vec[i] * vec[i];
  const n = Math.sqrt(s) || 1;
  for (let i = 0; i < vec.length; i++) vec[i] /= n;
  return vec;
}

export function cosine(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) s += a[i] * b[i];
  return s; // both sides are already L2-normalised
}

// ---------------------------------------------------------------- model backend (optional)
let pipelinePromise = null;
let modelState = { enabled: false, ready: false, loading: false, error: null };

export function modelStatus() {
  return { ...modelState };
}

function cacheDirFor(dataDir) {
  return path.join(dataDir, 'models', 'embeddings');
}

async function hasCachedModel(dataDir) {
  try {
    const dir = cacheDirFor(dataDir);
    const entries = await fs.readdir(dir, { recursive: true }).catch(() => []);
    return entries.some((f) => String(f).endsWith('.onnx'));
  } catch { return false; }
}

// Loads the model from the local cache only — never touches the network.
// Returns true if it is ready to embed, false otherwise (falls back to lexical).
export async function tryLoadCachedModel(dataDir) {
  if (modelState.ready) return true;
  if (!(await hasCachedModel(dataDir))) return false;
  try {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.allowRemoteModels = false;
    env.localModelPath = cacheDirFor(dataDir);
    env.cacheDir = cacheDirFor(dataDir);
    pipelinePromise = pipeline('feature-extraction', MODEL_ID, { local_files_only: true });
    await pipelinePromise;
    modelState = { enabled: true, ready: true, loading: false, error: null };
    return true;
  } catch (err) {
    modelState = { enabled: false, ready: false, loading: false, error: String(err?.message || err) };
    pipelinePromise = null;
    return false;
  }
}

// Explicit, user-initiated one-time download of the model weights from Hugging Face.
// Only called from a button the user clicks; never automatic. Everything after this
// call is served from the local cache (tryLoadCachedModel), with no further network use.
export async function downloadModel(dataDir, onProgress) {
  modelState = { enabled: false, ready: false, loading: true, error: null };
  try {
    const { pipeline, env } = await import('@huggingface/transformers');
    env.allowRemoteModels = true;
    env.allowLocalModels = true;
    env.cacheDir = cacheDirFor(dataDir);
    await fs.mkdir(cacheDirFor(dataDir), { recursive: true });
    pipelinePromise = pipeline('feature-extraction', MODEL_ID, {
      progress_callback: onProgress,
    });
    await pipelinePromise;
    env.allowRemoteModels = false; // from now on, local cache only
    modelState = { enabled: true, ready: true, loading: false, error: null };
    return { ok: true };
  } catch (err) {
    const notInstalled = err?.code === 'ERR_MODULE_NOT_FOUND';
    const networkIssue = /fetch failed|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(String(err?.message || err?.cause?.message || err));
    const message = notInstalled
      ? 'Couldn\'t find the smarter-search engine files. Reinstall Shamil, or if running from source, run "npm install" in the app folder.'
      : networkIssue
      ? 'Couldn\'t reach the internet to download the model. Check your connection and try again — the lexical "by meaning" search still works fully offline in the meantime.'
      : String(err?.message || err);
    modelState = { enabled: false, ready: false, loading: false, error: message };
    pipelinePromise = null;
    return { ok: false, error: message };
  }
}

export async function embedWithModel(texts) {
  if (!pipelinePromise) throw new Error('Model not loaded');
  const extractor = await pipelinePromise;
  const out = [];
  for (const t of texts) {
    const r = await extractor(t, { pooling: 'mean', normalize: true });
    out.push(Float32Array.from(r.data));
  }
  return out;
}

// ---------------------------------------------------------------- unified API
// Embeds a batch of chunk texts with whichever backend is currently active.
export async function embedChunks(texts, { dataDir } = {}) {
  if (modelState.ready) {
    try { return { kind: 'model', vectors: await embedWithModel(texts) }; } catch { /* fall through */ }
  }
  return { kind: 'lexical', vectors: texts.map(embedLexical) };
}

export async function embedQuery(text, kind) {
  if (kind === 'model' && modelState.ready) {
    try { return (await embedWithModel([text]))[0]; } catch { /* fall through */ }
  }
  return embedLexical(text);
}

export function bufferToVector(buf) {
  if (!buf) return new Float32Array(0);
  const ab = buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf;
  return new Float32Array(ab);
}

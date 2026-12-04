// Multi-Modal Extraction Layer — pulls text + metadata out of each file, offline.
import fs from 'node:fs/promises';
import path from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import { ocrImage } from './ocr.js';

const MAX_TEXT = 12000;

export const KINDS = {
  document: ['pdf', 'doc', 'docx', 'odt', 'rtf', 'pages', 'epub', 'txt', 'md'],
  slides: ['ppt', 'pptx', 'odp', 'key'],
  sheet: ['xls', 'xlsx', 'ods', 'csv', 'tsv', 'numbers', 'parquet'],
  image: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'svg', 'psd'],
  video: ['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm'],
  audio: ['mp3', 'm4a', 'wav', 'aac', 'ogg', 'flac', 'opus'],
  code: ['js', 'ts', 'jsx', 'tsx', 'py', 'json', 'sql', 'html', 'css', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'yml', 'yaml', 'xml', 'swift', 'kt'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'tgz'],
  installer: ['dmg', 'pkg', 'exe', 'msi', 'apk', 'appimage', 'deb'],
  font: ['ttf', 'otf', 'woff', 'woff2'],
};
const EXT_KIND = Object.fromEntries(Object.entries(KINDS).flatMap(([k, exts]) => exts.map((e) => [e, k])));

export function kindOf(ext) {
  return EXT_KIND[ext] || 'other';
}

const OCR_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff']);
const PLAIN_EXT = new Set([...KINDS.code, 'txt', 'md', 'csv', 'tsv', 'rtf', 'log', 'ini', 'env']);

export async function extract(item, { ocr = true } = {}) {
  const ext = item.ext;
  const out = { text: '', title: '', meta: {}, method: 'name-only' };
  try {
    if (item.size === 0) return { ...out, method: 'empty' };
    if (PLAIN_EXT.has(ext)) {
      const buf = await readHead(item.path, 64 * 1024);
      out.text = ext === 'rtf' ? stripRtf(buf.toString('utf8')) : buf.toString('utf8');
      if (ext === 'csv' || ext === 'tsv') out.meta.columns = out.text.split(/\r?\n/)[0]?.slice(0, 300);
      out.method = 'text';
    } else if (ext === 'pdf' && item.size > 150 * 1024 * 1024) {
      out.meta.note = 'Too large to read — sorted by name';
    } else if (ext === 'pdf') {
      Object.assign(out, await extractPdf(item.path, ocr));
    } else if (['docx', 'pptx', 'xlsx', 'odt', 'odp', 'ods', 'epub'].includes(ext) && item.size < 200 * 1024 * 1024) {
      Object.assign(out, await extractOffice(item.path, ext));
    } else if (OCR_EXT.has(ext) && ocr && item.size < 25 * 1024 * 1024) {
      const buf = await fs.readFile(item.path);
      const r = await ocrImage(buf);
      out.text = r.text;
      out.meta.ocrConfidence = r.confidence;
      out.method = 'ocr';
    }
  } catch (err) {
    out.meta.error = String(err?.message || err).slice(0, 200);
  }
  out.text = clean(out.text).slice(0, MAX_TEXT);
  out.meta.script = detectScript(out.text);
  return out;
}

async function readHead(p, n) {
  const fh = await fs.open(p, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function clean(t) {
  return String(t || '')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripRtf(s) {
  return s.replace(/\\[a-z]+-?\d* ?|[{}]/gi, ' ');
}

function xmlText(xml, tag) {
  // Collect inner text of <tag ...>text</tag> (e.g. w:t, a:t, t) and paragraph breaks.
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g');
  const parts = [];
  let m;
  while ((m = re.exec(xml))) parts.push(decodeXml(m[1]));
  return parts.join(' ');
}

function stripXml(xml) {
  return decodeXml(xml.replace(/<\/(w:p|text:p|p|div|h\d|li)>/g, '\n').replace(/<[^>]+>/g, ' '));
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

async function extractOffice(p, ext) {
  const buf = await fs.readFile(p);
  const files = unzipSync(new Uint8Array(buf), {
    filter: (f) => /\.(xml|xhtml|html|htm)$/i.test(f.name) && f.originalSize < 20 * 1024 * 1024,
  });
  const get = (name) => (files[name] ? strFromU8(files[name]) : '');
  const res = { text: '', title: '', meta: {}, method: ext };
  const core = get('docProps/core.xml');
  if (core) {
    res.title = xmlText(core, 'dc:title');
    const author = xmlText(core, 'dc:creator');
    if (author) res.meta.author = author;
  }
  if (ext === 'docx') {
    res.text = xmlText(get('word/document.xml').replace(/<\/w:p>/g, '</w:p>\n<w:t>\n</w:t>'), 'w:t');
  } else if (ext === 'pptx') {
    const slides = Object.keys(files)
      .filter((f) => /^ppt\/(slides|notesSlides)\/\w+\d+\.xml$/.test(f))
      .sort((a, b) => num(a) - num(b));
    res.meta.slides = slides.filter((s) => s.includes('/slides/')).length;
    res.text = slides.map((s) => xmlText(get(s), 'a:t')).join('\n');
  } else if (ext === 'xlsx') {
    const wb = get('xl/workbook.xml');
    const sheets = [...wb.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => decodeXml(m[1]));
    res.meta.sheets = sheets;
    res.text = sheets.join(' ') + '\n' + xmlText(get('xl/sharedStrings.xml'), 't');
  } else if (ext === 'epub') {
    res.text = Object.keys(files)
      .filter((f) => /\.(xhtml|html|htm)$/i.test(f))
      .slice(0, 40)
      .map((f) => stripXml(get(f)))
      .join('\n');
  } else {
    res.text = stripXml(get('content.xml'));
  }
  return res;
}

function num(s) {
  return parseInt((s.match(/(\d+)\.xml$/) || [])[1] || '0', 10);
}

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsPromise;
}

async function extractPdf(p, ocr) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await fs.readFile(p));
  const task = pdfjs.getDocument({ data, verbosity: 0, isEvalSupported: false, disableFontFace: true });
  const doc = await task.promise;
  const res = { text: '', title: '', meta: { pages: doc.numPages }, method: 'pdf-text' };
  try {
    const info = await doc.getMetadata().catch(() => null);
    if (info?.info?.Title) res.title = String(info.info.Title);
    if (info?.info?.Author) res.meta.author = String(info.info.Author);
    const pages = Math.min(doc.numPages, 6);
    const chunks = [];
    for (let i = 1; i <= pages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      chunks.push(tc.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join(''));
      page.cleanup();
    }
    res.text = chunks.join('\n');
    // Scanned PDF (no text layer): render the first pages and OCR them.
    if (ocr && res.text.replace(/\s/g, '').length < 40) {
      const r = await ocrPdfPages(doc, Math.min(doc.numPages, 3));
      if (r.text) {
        res.text = r.text;
        res.method = 'pdf-ocr';
        res.meta.ocrConfidence = r.confidence;
      }
    }
  } finally {
    await task.destroy();
  }
  return res;
}

async function ocrPdfPages(doc, pages) {
  const texts = [];
  const confs = [];
  for (let i = 1; i <= pages; i++) {
    try {
      const page = await doc.getPage(i);
      const viewport = page.getViewport({ scale: 2 });
      const factory = doc.canvasFactory;
      const { canvas, context } = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const png = canvas.toBuffer ? canvas.toBuffer('image/png') : null;
      factory.destroy?.({ canvas, context });
      page.cleanup();
      if (!png) break;
      const r = await ocrImage(png);
      texts.push(r.text);
      if (r.text) confs.push(r.confidence);
    } catch {
      break; // canvas support not available on this machine — skip OCR for PDFs
    }
  }
  const confidence = confs.length ? Math.round(confs.reduce((x, y) => x + y, 0) / confs.length) : 0;
  return { text: texts.join('\n').trim(), confidence };
}

// Rough script detection so Arabic / LSD documents can be grouped and flagged.
export function detectScript(text) {
  const s = text.slice(0, 4000);
  let arabic = 0, latin = 0, gujarati = 0, devanagari = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if ((c >= 0x0600 && c <= 0x06ff) || (c >= 0x0750 && c <= 0x077f) || (c >= 0xfb50 && c <= 0xfeff)) arabic++;
    else if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) latin++;
    else if (c >= 0x0a80 && c <= 0x0aff) gujarati++;
    else if (c >= 0x0900 && c <= 0x097f) devanagari++;
  }
  const total = arabic + latin + gujarati + devanagari;
  if (total < 10) return 'none';
  const best = Object.entries({ arabic, latin, gujarati, devanagari }).sort((a, b) => b[1] - a[1])[0];
  // LSD uses Arabic script plus the extended letters پ چ ژ ڈ ٹ ڑ ں ھ ے گ etc.
  if (best[0] === 'arabic' && /[پچژڈٹڑںھےگکۓ]/.test(s)) return 'lsd/urdu';
  return best[0];
}

export function extOf(name) {
  const e = path.extname(name).slice(1).toLowerCase();
  return e;
}

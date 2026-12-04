// Copies the bundled offline OCR language data (Arabic + English) into models/ocr/
// and gzips any extra .traineddata the user dropped there (e.g. the LSD model).
// Runs after `npm install` and again at every server start. No network access.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The desktop app keeps OCR models in the user's folder (~/.shamil/models/ocr), because
// an installed app may not write inside its own folder. Run from source: models/ocr.
export const OCR_DIR = process.env.SHAMIL_OCR_DIR || path.join(ROOT, 'models', 'ocr');
const BUNDLED_DIR = path.join(ROOT, 'models', 'ocr');

export function setupOcr({ quiet = false } = {}) {
  fs.mkdirSync(OCR_DIR, { recursive: true });
  const bundled = [
    ['@tesseract.js-data/ara', 'ara'],
    ['@tesseract.js-data/eng', 'eng'],
  ];
  for (const [pkg, lang] of bundled) {
    const dest = path.join(OCR_DIR, `${lang}.traineddata.gz`);
    if (fs.existsSync(dest)) continue;
    // Prefer the "best_int" model (more accurate), fall back to the fast one.
    const candidates = [
      path.join(BUNDLED_DIR, `${lang}.traineddata.gz`),
      ...['4.0.0_best_int', '4.0.0'].map((v) => path.join(ROOT, 'node_modules', pkg, v, `${lang}.traineddata.gz`)),
    ].filter((p) => p !== dest);
    const src = candidates.find((p) => fs.existsSync(p));
    if (src) {
      fs.copyFileSync(src, dest);
      if (!quiet) console.log(`[shamil] OCR language ready: ${lang}`);
    } else if (!quiet) {
      console.warn(`[shamil] OCR language data missing for ${lang} (run npm install)`);
    }
  }
  // Any plain .traineddata dropped in by the user (e.g. lsd.traineddata) -> .gz
  for (const f of fs.readdirSync(OCR_DIR)) {
    if (!f.endsWith('.traineddata')) continue;
    const gz = path.join(OCR_DIR, f + '.gz');
    const src = path.join(OCR_DIR, f);
    if (!fs.existsSync(gz) || fs.statSync(gz).mtimeMs < fs.statSync(src).mtimeMs) {
      fs.writeFileSync(gz, zlib.gzipSync(fs.readFileSync(src)));
      if (!quiet) console.log(`[shamil] Custom OCR model installed: ${f.replace('.traineddata', '')}`);
    }
  }
  return listOcrLangs();
}

export function listOcrLangs() {
  if (!fs.existsSync(OCR_DIR)) return [];
  return fs
    .readdirSync(OCR_DIR)
    .filter((f) => f.endsWith('.traineddata.gz'))
    .map((f) => f.replace('.traineddata.gz', ''))
    .sort((a, b) => order(a) - order(b));
}

// Custom script models (lsd etc.) first, then Arabic, then English.
function order(l) {
  if (l === 'eng') return 3;
  if (l === 'ara') return 2;
  return 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  setupOcr();
}

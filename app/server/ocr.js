// Offline OCR engine. Uses tesseract.js (WebAssembly) with language files read
// from models/ocr/ on disk — never from the internet.
//
// Plug-in slot for the Lisan ud-Dawat (LSD) model:
//   Drop  lsd.traineddata  (or any other Tesseract model) into models/ocr/
//   and restart. It is picked up automatically and used together with Arabic.
import { createWorker } from 'tesseract.js';
import { OCR_DIR, setupOcr } from '../scripts/setup-ocr.js';

let workerPromise = null;
let activeLangs = [];
let queue = Promise.resolve();

// Real OCR timings on this computer, used for time estimates.
export const ocrStats = { runs: 0, totalMs: 0 };
export function ocrAvgMs() {
  return ocrStats.runs ? ocrStats.totalMs / ocrStats.runs : 2500; // first guess: 2.5 s per page
}

export function ocrLangs() {
  return activeLangs.slice();
}

export async function initOcr() {
  activeLangs = setupOcr({ quiet: true });
  if (!activeLangs.length) return null;
  if (!workerPromise) {
    workerPromise = createWorker(activeLangs.join('+'), 1, {
      langPath: OCR_DIR,
      cachePath: OCR_DIR,
      cacheMethod: 'none',
      gzip: true,
      logger: () => {},
      errorHandler: () => {},
    }).catch((err) => {
      console.warn('[shamil] OCR engine failed to start:', err?.message || err);
      workerPromise = null;
      return null;
    });
  }
  return workerPromise;
}

// Recognise text in an image buffer (PNG/JPEG/WebP/BMP/TIFF/GIF).
// Calls are serialised so a big folder does not exhaust memory.
export function ocrImage(buffer) {
  const job = queue.then(async () => {
    const worker = await initOcr();
    if (!worker) return { text: '', confidence: 0 };
    let timer;
    try {
      const t0 = Date.now();
      const { data } = await Promise.race([
        worker.recognize(buffer),
        new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('OCR timed out')), 90000))),
      ]);
      ocrStats.runs++;
      ocrStats.totalMs += Date.now() - t0;
      return { text: (data.text || '').trim(), confidence: Math.round(data.confidence || 0) };
    } catch (err) {
      if (String(err?.message).includes('timed out')) await resetOcr(); // start a fresh engine
      return { text: '', confidence: 0, error: String(err?.message || err) };
    } finally {
      clearTimeout(timer);
    }
  });
  queue = job.catch(() => {});
  return job;
}

async function resetOcr() {
  const p = workerPromise;
  workerPromise = null;
  try {
    const w = await p;
    await w?.terminate();
  } catch {}
}

export async function shutdownOcr() {
  if (workerPromise) {
    const w = await workerPromise;
    if (w) await w.terminate().catch(() => {});
    workerPromise = null;
  }
}

// Khidmat Guzar Library — file storage on disk.
// Documents/Khidmat Archive/
//   Bayaan/ Sabaq/ Ilmi Mawaad/ Waaz/ Awraaq/ Kutub/ Manzoori/ Reports/ Other/
//   .khidmat/archive.db      <- all details (SQLite)
// Files are COPIED in — originals are never touched — and stay readable in
// Finder / File Explorer even without the app.
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { safeFolderName } from '../apply.js';
import { CATEGORIES } from './db.js';

export function defaultLibraryRoot() {
  return path.join(os.homedir(), 'Documents', 'Khidmat Archive');
}

export async function ensureLibraryFolders(root) {
  await fs.mkdir(path.join(root, '.khidmat'), { recursive: true });
  for (const cat of CATEGORIES) await fs.mkdir(path.join(root, safeFolderName(cat)), { recursive: true });
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

async function freeName(dir, filename) {
  let candidate = filename;
  const { name, ext } = path.parse(filename);
  for (let i = 1; await exists(path.join(dir, candidate)); i++) candidate = `${name} (${i})${ext}`;
  return candidate;
}

export async function hashFile(p) {
  const h = crypto.createHash('sha1');
  await new Promise((res, rej) => fss.createReadStream(p).on('data', (d) => h.update(d)).on('end', res).on('error', rej));
  return h.digest('hex');
}

// Copy a source file into the library under its category folder. Returns {relPath, filename, size, hash}.
export async function copyIntoLibrary(root, sourcePath, category) {
  const catDir = safeFolderName(CATEGORIES.includes(category) ? category : 'Other');
  const dir = path.join(root, catDir);
  await fs.mkdir(dir, { recursive: true });
  const original = path.basename(sourcePath);
  const filename = await freeName(dir, original);
  const dest = path.join(dir, filename);
  await fs.copyFile(sourcePath, dest);
  const st = await fs.stat(dest);
  const hash = await hashFile(dest);
  return { relPath: path.join(catDir, filename), filename, size: st.size, hash };
}

// Move a document's file to a new category folder (category change). Returns new relPath.
export async function moveToCategory(root, currentRelPath, newCategory) {
  const from = path.join(root, currentRelPath);
  const catDir = safeFolderName(CATEGORIES.includes(newCategory) ? newCategory : 'Other');
  const dir = path.join(root, catDir);
  await fs.mkdir(dir, { recursive: true });
  const filename = path.basename(currentRelPath);
  const name = await freeName(dir, filename);
  const to = path.join(dir, name);
  try {
    await fs.rename(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
  return path.join(catDir, name);
}

export async function deleteLibraryFile(root, relPath) {
  const p = path.join(root, relPath);
  await fs.unlink(p).catch(() => {});
}

export function absolutePath(root, relPath) {
  const p = path.resolve(root, relPath);
  if (!p.startsWith(path.resolve(root))) throw new Error('Path escapes the library');
  return p;
}

// One-click backup: zip the whole library (files + .khidmat/archive.db) into destDir.
export async function backupLibrary(root, destDir) {
  const { execFile } = await import('node:child_process');
  await fs.mkdir(destDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outFile = path.join(destDir, `Khidmat Archive Backup ${stamp}.zip`);
  await new Promise((resolve, reject) => {
    // zip (mac/linux) or PowerShell Compress-Archive (windows) — both already on the OS.
    if (process.platform === 'win32') {
      const ps = `Compress-Archive -Path ${JSON.stringify(root + '\\*')} -DestinationPath ${JSON.stringify(outFile)} -Force`;
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], (err) => (err ? reject(err) : resolve()));
    } else {
      execFile('zip', ['-qry', outFile, '.'], { cwd: root }, (err) => (err ? reject(err) : resolve()));
    }
  });
  const st = await fs.stat(outFile);
  return { path: outFile, size: st.size };
}

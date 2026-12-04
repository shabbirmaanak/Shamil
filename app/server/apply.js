// Execution & File Operations Layer — safe, reversible changes on disk.
//
// Every change Shamil makes in a folder is written, in order, to <root>/undo_sort.json
// (the "journal"). Undo replays the journal backwards — days later too, after a restart:
//   move / symlink / hardlink / copy : "Apply to disk" of the sort
//   review                           : duplicate moved to "_Shamil Duplicates"
//   trash                            : duplicate moved to the Trash / Recycle Bin
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { restoreFromTrash } from './system.js';

export const UNDO_FILE = 'undo_sort.json';
export const LEGACY_DUP_UNDO = 'undo_duplicates.json';
export const LINK_DIR = '_Shamil';
export const REVIEW_DIR = '_Shamil Duplicates';
const SORT_OPS = new Set(['move', 'symlink', 'hardlink', 'copy']);
const DUP_OPS = new Set(['review', 'trash']);

export function safeFolderName(name) {
  const s = String(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')
    .trim()
    .slice(0, 80);
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) || !s ? `Pod ${s || 'unnamed'}` : s;
}

async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function freePath(p) {
  if (!(await exists(p))) return p;
  const { dir, name, ext } = path.parse(p);
  for (let i = 1; i < 10000; i++) {
    const c = path.join(dir, `${name} (${i})${ext}`);
    if (!(await exists(c))) return c;
  }
  throw new Error('No free file name for ' + p);
}

export async function moveFile(from, to) {
  try {
    await fs.rename(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fs.copyFile(from, to, fss.constants.COPYFILE_EXCL);
    await fs.unlink(from);
  }
}

// ---------------------------------------------------------------- journal
export async function readJournal(root) {
  let rec = null;
  try {
    rec = JSON.parse(await fs.readFile(path.join(root, UNDO_FILE), 'utf8'));
  } catch {}
  // Older Shamil versions kept duplicate moves in a separate file: fold it in.
  try {
    const legacy = JSON.parse(await fs.readFile(path.join(root, LEGACY_DUP_UNDO), 'utf8'));
    rec ||= { version: 2, app: 'Shamil', root, mode: null, ops: [], createdDirs: [] };
    for (const o of legacy.ops || []) rec.ops.push({ op: 'review', from: o.from, to: o.to, at: o.at || rec.createdAt });
    rec.legacy = true;
  } catch {}
  if (rec) {
    rec.ops ||= [];
    rec.createdDirs ||= [];
  }
  return rec;
}

async function writeJournal(root, rec) {
  const clean = { ...rec };
  delete clean.legacy;
  if (clean.ops.length) await fs.writeFile(path.join(root, UNDO_FILE), JSON.stringify({ ...clean, version: 2, app: 'Shamil', root }, null, 2));
  else await fs.rm(path.join(root, UNDO_FILE), { force: true });
  if (rec.legacy) await fs.rm(path.join(root, LEGACY_DUP_UNDO), { force: true });
}

export async function appendJournal(root, ops) {
  const rec = (await readJournal(root)) || { version: 2, app: 'Shamil', root, mode: null, ops: [], createdDirs: [], createdAt: new Date().toISOString() };
  rec.ops.push(...ops);
  rec.updatedAt = new Date().toISOString();
  await writeJournal(root, rec);
}

export function hasSortOps(rec) {
  return !!rec?.ops?.some((o) => SORT_OPS.has(o.op));
}

// ---------------------------------------------------------------- apply the sort
export async function applyPlan(root, plan, mode) {
  if (!['move', 'link'].includes(mode)) throw new Error('Unknown mode');
  const prev = await readJournal(root);
  if (hasSortOps(prev)) throw new Error('A previous sort is still applied. Undo it first (undo_sort.json exists).');
  const ops = [];
  const createdDirs = [];
  const errors = [];
  const base = mode === 'link' ? path.join(root, LINK_DIR) : root;
  const at = new Date().toISOString();
  for (const { podName, files } of plan) {
    const dir = path.join(base, safeFolderName(podName));
    if (!(await exists(dir))) {
      await fs.mkdir(dir, { recursive: true });
      createdDirs.push(dir);
    }
    for (const from of files) {
      try {
        if (mode === 'move' && path.dirname(from) === dir) continue;
        const to = await freePath(path.join(dir, path.basename(from)));
        if (mode === 'move') {
          await moveFile(from, to);
          ops.push({ op: 'move', from, to, group: podName, at });
        } else {
          const how = await linkFile(from, to);
          ops.push({ op: how, from, to, group: podName, at });
        }
      } catch (err) {
        errors.push({ file: from, error: err.message });
      }
    }
  }
  const rec = prev || { ops: [], createdDirs: [] };
  rec.mode = mode;
  rec.createdAt = at;
  rec.ops.push(...ops);
  rec.createdDirs = [...(rec.createdDirs || []), ...createdDirs];
  await writeJournal(root, rec);
  return { done: ops.length, errors, mode };
}

async function linkFile(from, to) {
  try {
    await fs.symlink(from, to, 'file');
    return 'symlink';
  } catch (err) {
    // Windows without Developer Mode cannot create symlinks: fall back to a hard link.
    try {
      await fs.link(from, to);
      return 'hardlink';
    } catch {
      // Some USB / SD drives (FAT32, exFAT) cannot hold shortcuts. Copy only small files,
      // so a big drive never fills up; for the rest, the user should choose "Move the files".
      const { size } = await fs.stat(from);
      if (size > 25 * 1024 * 1024) throw new Error('This drive does not support shortcuts. Use "Move the files" (with Undo) instead.');
      await fs.copyFile(from, to, fss.constants.COPYFILE_EXCL);
      return 'copy';
    }
  }
}

// ---------------------------------------------------------------- summary for the "previous sort" screen
export async function journalSummary(root) {
  const rec = await readJournal(root);
  if (!rec || !rec.ops.length) return { pending: false };
  const groups = new Map();
  let sortCount = 0, review = 0, trash = 0;
  for (const o of rec.ops) {
    if (SORT_OPS.has(o.op)) {
      sortCount++;
      const g = o.group || path.basename(path.dirname(o.to));
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push({ name: path.basename(o.from), from: path.relative(root, o.from), op: o.op });
    } else if (o.op === 'review') review++;
    else if (o.op === 'trash') trash++;
  }
  return {
    pending: true,
    mode: hasSortOps(rec) ? rec.mode : null,
    count: sortCount,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt || rec.createdAt,
    groups: [...groups].map(([name, files]) => ({ name, count: files.length, files: files.slice(0, 300) })),
    duplicates: {
      review,
      trash,
      files: rec.ops.filter((o) => DUP_OPS.has(o.op)).slice(0, 300).map((o) => ({ op: o.op, name: path.basename(o.from), from: path.relative(root, o.from) })),
    },
  };
}

// ---------------------------------------------------------------- undo (whole journal, or only duplicates)
// Returns a report: { restored, fromTrash, problems: [{file, reason, detail}] }
export async function undo(root, { only } = {}) {
  const rec = await readJournal(root);
  if (!rec || !rec.ops.length) throw new Error('Nothing to undo in this folder.');
  const want = (o) => (only === 'duplicates' ? DUP_OPS.has(o.op) : true);
  const todo = rec.ops.map((o, i) => ({ ...o, i })).filter(want).reverse(); // newest first
  const failedIdx = new Set();
  const problems = [];
  const failedTrashFrom = new Set(); // files that could not come back from the Trash
  // where a sorted file originally came from: its location before "Apply to disk"
  const origin = new Map(rec.ops.filter((o) => SORT_OPS.has(o.op)).map((o) => [o.to, o.from]));
  const shown = (p) => path.relative(root, origin.get(p) || p) || p;
  let restored = 0, fromTrash = 0;

  for (let k = 0; k < todo.length; k++) {
    const o = todo[k];
    const rel = path.relative(root, o.from) || o.from;
    try {
      if (o.op === 'trash') {
        // Restore every consecutive trash entry in one batch (one Finder / PowerShell call)
        const batch = [o];
        while (k + 1 < todo.length && todo[k + 1].op === 'trash') batch.push(todo[++k]);
        const ready = [];
        for (const b of batch) {
          const r = shown(b.from);
          if (!(await driveConnected(b.from))) { problems.push({ file: r, reason: 'drive-missing' }); failedIdx.add(b.i); failedTrashFrom.add(b.from); continue; }
          if (await exists(b.from)) { problems.push({ file: r, reason: 'conflict' }); failedIdx.add(b.i); failedTrashFrom.add(b.from); continue; }
          await fs.mkdir(path.dirname(b.from), { recursive: true });
          ready.push(b);
        }
        const results = ready.length ? await restoreFromTrash(ready.map((b) => ({ from: b.from, trashPath: b.trashPath }))) : [];
        ready.forEach((b, j) => {
          const r = results[j] || { status: 'error', detail: 'No answer from the Trash' };
          if (r.status === 'restored') { restored++; fromTrash++; }
          else { problems.push({ file: shown(b.from), reason: r.status, detail: r.detail }); failedIdx.add(b.i); failedTrashFrom.add(b.from); }
        });
        continue;
      }
      if (!(await driveConnected(o.from))) { problems.push({ file: rel, reason: 'drive-missing' }); failedIdx.add(o.i); continue; }
      if (o.op === 'move' || o.op === 'review') {
        if (!(await exists(o.to))) {
          // already reported above if it is the same file that could not come back from the Trash
          if (!failedTrashFrom.has(o.to)) problems.push({ file: rel, reason: 'moved-away', detail: path.relative(root, o.to) });
          failedIdx.add(o.i);
          continue;
        }
        if (await exists(o.from)) { problems.push({ file: rel, reason: 'conflict' }); failedIdx.add(o.i); continue; }
        await fs.mkdir(path.dirname(o.from), { recursive: true });
        await moveFile(o.to, o.from);
        restored++;
      } else {
        // symlink / hardlink / copy: remove the link; the original was never moved
        if (await exists(o.to)) await fs.unlink(o.to);
        restored++;
      }
    } catch (err) {
      problems.push({ file: rel, reason: 'error', detail: err.message });
      failedIdx.add(o.i);
    }
  }

  // Tidy up folders Shamil created, only if they are now empty.
  const dirs = new Set([...(only === 'duplicates' ? [] : rec.createdDirs), ...todo.filter((o) => o.op === 'review').map((o) => path.dirname(o.to))]);
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) {
    try { await fs.rmdir(dir); } catch {}
  }
  // (also the folder names used by the earlier "Omnisort" version)
  for (const d of [REVIEW_DIR, '_Omnisort Duplicates', ...(only === 'duplicates' ? [] : [LINK_DIR, '_Omnisort'])]) {
    try { await fs.rmdir(path.join(root, d)); } catch {}
  }

  // Keep in the journal only what could not be undone (so it can be retried later).
  const doneIdx = new Set(todo.map((o) => o.i).filter((i) => !failedIdx.has(i)));
  rec.ops = rec.ops.filter((_, i) => !doneIdx.has(i));
  if (!hasSortOps(rec)) rec.mode = null;
  if (only !== 'duplicates') rec.createdDirs = rec.createdDirs.filter((d) => fss.existsSync(d));
  await writeJournal(root, rec);
  return { restored, fromTrash, problems, mode: rec.mode };
}

// e.g. /Volumes/MAANAK_SSD/... or E:\... — is that drive still plugged in?
async function driveConnected(p) {
  const abs = path.resolve(p);
  if (process.platform === 'win32') return exists(path.parse(abs).root);
  const parts = abs.split(path.sep).filter(Boolean);
  if (parts[0] === 'Volumes' && parts[1]) return exists(path.join('/', parts[0], parts[1]));
  if (parts[0] === 'media' && parts[2]) return exists(path.join('/', parts[0], parts[1], parts[2]));
  return true;
}

export async function undoStatus(root) {
  const s = await journalSummary(root);
  return s.pending
    ? { pending: !!s.mode, mode: s.mode, count: s.count, createdAt: s.createdAt, duplicates: s.duplicates.review + s.duplicates.trash, any: true }
    : { pending: false, any: false };
}

// Drop what is left in the journal (after the user has seen what could not be restored).
export async function forgetJournal(root) {
  const rec = await readJournal(root);
  await fs.rm(path.join(root, UNDO_FILE), { force: true });
  await fs.rm(path.join(root, LEGACY_DUP_UNDO), { force: true });
  return { forgotten: rec?.ops?.length || 0 };
}

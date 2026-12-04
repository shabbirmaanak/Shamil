// Operating-system helpers: native folder dialog, connected drives, and the Trash.
// Nothing here deletes files permanently — "trash" always uses the system Trash /
// Recycle Bin so the user can restore files.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { maxBuffer: 4 * 1024 * 1024, windowsHide: true, ...opts }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code ?? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// PowerShell script -> -EncodedCommand (UTF-16LE base64): no quoting problems with any path.
function ps(script) {
  const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script;
  return run('powershell.exe', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(full, 'utf16le').toString('base64')]);
}
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

// ---------------------------------------------------------------- native folder dialog
export async function pickFolderNative(startDir) {
  if (process.platform === 'darwin') {
    // JavaScript for Automation: brings the Finder folder window to the front and
    // falls back to no start folder if the start folder cannot be used.
    const jxa = `function run(argv) {
      var app = Application.currentApplication();
      app.includeStandardAdditions = true;
      app.activate();
      var opts = { withPrompt: "Choose a folder for Shamil to sort" };
      if (argv.length && argv[0]) { try { opts.defaultLocation = Path(argv[0]); } catch (e) {} }
      function ask(o) { return app.chooseFolder(o).toString(); }
      try { return ask(opts); } catch (e) {
        if (e.errorNumber === -128) return "__CANCEL__";
        if (opts.defaultLocation) {
          try { return ask({ withPrompt: opts.withPrompt }); } catch (e2) {
            if (e2.errorNumber === -128) return "__CANCEL__";
            throw e2;
          }
        }
        throw e;
      }
    }`;
    let r = await run('osascript', ['-l', 'JavaScript', '-e', jxa, startDir || '']);
    if (r.code !== 0 && !/-128|cancel/i.test(r.stderr)) {
      // Plain AppleScript as a second attempt
      r = await run('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose a folder for Shamil to sort")']);
    }
    const out = r.stdout.trim();
    if (out === '__CANCEL__' || /-128|User cancel/i.test(r.stderr)) return { cancelled: true };
    if (r.code !== 0 || !out) return { error: (r.stderr || 'The folder window could not open').trim().slice(0, 300) };
    return { path: out.replace(/\/$/, '') || '/' };
  }
  if (process.platform === 'win32') {
    // Modern Explorer-style folder window (IFileOpenDialog), attached to the browser window
    // so it opens in front. Falls back to the classic folder tree if that fails.
    const cs = `
using System; using System.Runtime.InteropServices;
public static class OmniPick {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FileOpenDialogRCW {}
  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(); void SetFileTypeIndex(); void GetFileTypeIndex(); void Advise(); void Unadvise();
    void SetOptions(uint fos); void GetOptions(out uint fos);
    void SetDefaultFolder(IShellItem psi); void SetFolder(IShellItem psi); void GetFolder(); void GetCurrentSelection();
    void SetFileName(); void GetFileName(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string t); void SetFileNameLabel();
    void GetResult(out IShellItem psi);
  }
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(); void GetParent();
    void GetDisplayName(uint sigdn, [MarshalAs(UnmanagedType.LPWStr)] out string name);
    void GetAttributes(); void Compare();
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem item);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  public static string Pick(string start) {
    var d = (IFileOpenDialog)new FileOpenDialogRCW();
    d.SetOptions(0x20 | 0x40 | 0x800); // pick folders, file system only, path must exist
    d.SetTitle("Choose a folder for Shamil to sort");
    d.SetOkButtonLabel("Use this folder");
    if (!string.IsNullOrEmpty(start)) {
      try { IShellItem f; SHCreateItemFromParsingName(start, IntPtr.Zero, typeof(IShellItem).GUID, out f); d.SetFolder(f); } catch {}
    }
    int hr = d.Show(GetForegroundWindow());
    if (hr != 0) return "__CANCEL__";
    IShellItem r; d.GetResult(out r);
    string p; r.GetDisplayName(0x80058000, out p);
    return p;
  }
}`;
    let r = await ps(
      `try { Add-Type -TypeDefinition @'\n${cs}\n'@ -Language CSharp; [Console]::Out.Write([OmniPick]::Pick(${psQuote(startDir || '')})) } catch { [Console]::Out.Write('__FAIL__ ' + $_.Exception.Message) }`
    );
    let out = r.stdout.trim();
    if (!out || out.startsWith('__FAIL__')) {
      r = await ps(
        'Add-Type -AssemblyName System.Windows.Forms;' +
          '$d=New-Object System.Windows.Forms.FolderBrowserDialog;' +
          "$d.Description='Choose a folder for Shamil to sort';$d.ShowNewFolderButton=$false;" +
          (startDir ? `$d.SelectedPath=${psQuote(startDir)};` : '') +
          '$w=New-Object System.Windows.Forms.Form -Property @{TopMost=$true};' +
          "if($d.ShowDialog($w) -eq 'OK'){[Console]::Out.Write($d.SelectedPath)}else{[Console]::Out.Write('__CANCEL__')}"
      );
      out = r.stdout.trim();
      if (r.code !== 0 && !out) return { error: r.stderr.trim() || 'The folder window could not open' };
    }
    if (!out || out === '__CANCEL__') return { cancelled: true };
    return { path: out };
  }
  // Linux desktops
  for (const [cmd, args] of [
    ['zenity', ['--file-selection', '--directory', '--title=Choose a folder for Shamil']],
    ['kdialog', ['--getexistingdirectory', startDir || os.homedir()]],
  ]) {
    const r = await run(cmd, args);
    if (r.code === 0) return { path: r.stdout.trim() };
    if (r.code === 1) return { cancelled: true };
  }
  return { error: 'No folder window available on this system' };
}

// ---------------------------------------------------------------- connected drives
const winDrives = { at: 0, list: [] };
export function listDrives() {
  const drives = [];
  const add = (p, name) => {
    try {
      if (fs.statSync(p).isDirectory()) drives.push({ path: p, name: name || path.basename(p) || p });
    } catch {}
  };
  if (process.platform === 'darwin') {
    const seen = new Set();
    // 1) mounted volumes from the system mount table (needs no folder permission)
    try {
      const out = execFileSync('/sbin/mount', [], { encoding: 'utf8', timeout: 3000 });
      for (const line of out.split('\n')) {
        const m = / on (\/Volumes\/.+?) \(/.exec(line);
        if (m && !seen.has(m[1])) { seen.add(m[1]); drives.push({ path: m[1], name: path.basename(m[1]) }); }
      }
    } catch {}
    // 2) plus anything listed in /Volumes
    for (const v of safeReaddir('/Volumes')) {
      const p = path.join('/Volumes', v);
      let real = p;
      try { real = fs.realpathSync(p); } catch {}
      if (real === '/') continue; // "Macintosh HD" alias of the system disk — listed once below
      if (!v.startsWith('.') && !seen.has(p)) { seen.add(p); add(p, v); }
    }
    let sysName = 'Macintosh HD';
    for (const v of safeReaddir('/Volumes')) { try { if (fs.realpathSync(path.join('/Volumes', v)) === '/') sysName = v; } catch {} }
    drives.unshift({ path: '/', name: sysName });
  } else if (process.platform === 'win32') {
    // Drive letter + volume name, e.g. "E: MAANAK_SSD" (cached for a few seconds)
    if (!winDrives.at || Date.now() - winDrives.at > 15000) {
      winDrives.list = [];
      try {
        const out = execFileSync('powershell.exe', ['-NoProfile', '-Command',
          "Get-CimInstance Win32_LogicalDisk | ForEach-Object { $_.DeviceID + '|' + $_.VolumeName + '|' + $_.DriveType }"], { encoding: 'utf8', timeout: 6000, windowsHide: true });
        for (const line of out.split(/\r?\n/)) {
          const [id, label, type] = line.trim().split('|');
          if (!/^[A-Z]:$/.test(id || '')) continue;
          const kind = { 2: 'USB', 3: '', 4: 'Network', 5: 'CD' }[type] ?? '';
          winDrives.list.push({ path: id + '\\', name: `${id} ${label || (kind || 'Local Disk')}`.trim(), kind });
        }
      } catch {}
      if (!winDrives.list.length) for (const l of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') if (fs.existsSync(l + ':\\')) winDrives.list.push({ path: l + ':\\', name: l + ':' });
      winDrives.at = Date.now();
    }
    for (const d of winDrives.list) if (fs.existsSync(d.path)) drives.push(d);
  } else {
    const user = os.userInfo().username;
    for (const base of [`/media/${user}`, `/run/media/${user}`, '/media', '/mnt']) {
      for (const v of safeReaddir(base)) if (v !== user) add(path.join(base, v), v);
    }
  }
  return drives;
}

function safeReaddir(p) {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- does this drive have a Trash?
// Windows has no Recycle Bin on USB sticks / SD cards (removable) or network shares, and
// Mac/Linux delete files on network shares immediately. On those drives we refuse "Trash"
// and offer the review folder instead, so nothing is ever erased by accident.
export async function trashAvailable(file) {
  if (process.platform === 'win32') {
    const root = path.parse(path.resolve(file)).root; // e.g. "E:\\" or "\\\\server\\share\\"
    if (root.startsWith('\\\\')) return { ok: false, reason: 'network' };
    const r = await ps(`[Console]::Out.Write(([System.IO.DriveInfo]${psQuote(root)}).DriveType)`);
    const type = r.stdout.trim();
    if (type === 'Removable') return { ok: false, reason: 'removable' };
    if (type === 'Network') return { ok: false, reason: 'network' };
    return { ok: true };
  }
  // macOS / Linux: find the mount that holds the file and check for network file systems
  const r = await run('df', ['-P', file]);
  const mountPoint = r.stdout.trim().split('\n').pop()?.split(/\s+/).slice(5).join(' ');
  const m = await run('mount', []);
  const line = m.stdout.split('\n').find((l) => mountPoint && l.includes(' on ' + mountPoint + ' '));
  if (line && /\((smbfs|afpfs|nfs|webdav|cifs|ftp|fuse\.sshfs)|\btype (nfs|cifs|smb|sshfs)/i.test(line)) return { ok: false, reason: 'network' };
  return { ok: true };
}

// ---------------------------------------------------------------- Trash / Recycle Bin
// Returns { trashed: [paths], failed: [{file, error}] }. Never deletes permanently.
export async function moveToTrash(paths) {
  const trashed = [], failed = [];
  const trashPaths = {}; // original path -> where it now sits in the Trash (for Undo)
  if (!paths.length) return { trashed, failed, trashPaths };
  if (process.platform === 'darwin') {
    // Finder "delete" = move to Trash (supports "Put Back"). Finder returns the item in the
    // Trash, so we can record its exact location for a later Undo.
    const r = await run('osascript', [
      '-e', 'on run argv',
      '-e', 'set out to ""',
      '-e', 'repeat with p in argv',
      '-e', 'try',
      '-e', 'set f to (POSIX file (p as text)) as alias',
      '-e', 'tell application "Finder" to set t to (delete f)',
      '-e', 'set out to out & "OK" & tab & (POSIX path of (t as alias)) & linefeed',
      '-e', 'on error e',
      '-e', 'set out to out & "ERR" & tab & e & linefeed',
      '-e', 'end try',
      '-e', 'end repeat',
      '-e', 'return out',
      '-e', 'end run',
      ...paths,
    ]);
    const lines = r.stdout.split('\n').filter(Boolean);
    paths.forEach((f, i) => {
      const [st, val] = (lines[i] || '').split('\t');
      if (st === 'OK') trashPaths[f] = val;
      else if (r.code !== 0 || st === 'ERR') failed.push({ file: f, error: val || r.stderr.trim() || 'Finder could not move it to the Trash' });
    });
  } else if (process.platform === 'win32') {
    const r = await ps(
      'Add-Type -AssemblyName Microsoft.VisualBasic;$bad=@();' +
        `foreach($p in @(${paths.map(psQuote).join(',')})){try{[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin')}catch{$bad+=$p}};` +
        "[Console]::Out.Write(($bad -join \"`n\"))"
    );
    const bad = new Set(r.stdout.split('\n').map((s) => s.trim()).filter(Boolean));
    if (r.code !== 0) paths.forEach((f) => bad.add(f));
    paths.forEach((f) => bad.has(f) && failed.push({ file: f, error: 'Could not move to the Recycle Bin' }));
  } else {
    for (const f of paths) {
      const r = await run('gio', ['trash', f]);
      if (r.code !== 0) failed.push({ file: f, error: r.stderr.trim() || 'gio trash not available' });
      else trashPaths[f] = findLinuxTrash(f)?.file || null;
    }
  }
  const failedSet = new Set(failed.map((x) => x.file));
  for (const f of paths) if (!failedSet.has(f) && !fs.existsSync(f)) trashed.push(f);
  for (const f of paths) if (!failedSet.has(f) && fs.existsSync(f)) failed.push({ file: f, error: 'Still on disk after Trash request' });
  return { trashed, failed, trashPaths };
}

// ---------------------------------------------------------------- restore from Trash / Recycle Bin
// entries: [{ from, trashPath }] -> [{ status: 'restored' | 'missing' | 'error', detail }]
//   missing = no longer in the Trash (emptied, or restored by hand)
export async function restoreFromTrash(entries) {
  if (!entries.length) return [];
  if (process.platform === 'darwin') {
    const args = [];
    for (const e of entries) {
      let tp = e.trashPath;
      if (!tp) tp = path.join(os.homedir(), '.Trash', path.basename(e.from)); // best guess for old records
      args.push(tp.replace(/\/$/, ''), path.dirname(e.from), path.basename(e.from));
    }
    const r = await run('osascript', [
      '-e', 'on run argv',
      '-e', 'set out to ""',
      '-e', 'set i to 1',
      '-e', 'repeat while i <= (count argv)',
      '-e', 'set tp to item i of argv',
      '-e', 'set dd to item (i + 1) of argv',
      '-e', 'set nm to item (i + 2) of argv',
      '-e', 'set a to missing value',
      '-e', 'try',
      '-e', 'set a to (POSIX file tp) as alias',
      '-e', 'end try',
      '-e', 'if a is missing value then',
      '-e', 'set out to out & "MISSING" & linefeed',
      '-e', 'else',
      '-e', 'try',
      '-e', 'set d to (POSIX file dd) as alias',
      '-e', 'tell application "Finder"',
      '-e', 'set m to move a to d',
      '-e', 'if name of m is not nm then set name of m to nm',
      '-e', 'end tell',
      '-e', 'set out to out & "OK" & linefeed',
      '-e', 'on error e',
      '-e', 'set out to out & "ERR " & e & linefeed',
      '-e', 'end try',
      '-e', 'end if',
      '-e', 'set i to i + 3',
      '-e', 'end repeat',
      '-e', 'return out',
      '-e', 'end run',
      ...args,
    ]);
    const lines = r.stdout.split('\n').filter(Boolean);
    return entries.map((e, i) => {
      const l = lines[i] || '';
      if (l === 'OK' && fs.existsSync(e.from)) return { status: 'restored' };
      if (l === 'MISSING') return { status: 'missing' };
      return { status: 'error', detail: l.replace(/^ERR /, '') || r.stderr.trim() || 'Finder could not restore it' };
    });
  }
  if (process.platform === 'win32') {
    // Find each file in the Recycle Bin by its original location and move it back.
    const list = entries.map((e) => psQuote(e.from)).join(',');
    const r = await ps(
      '$sh=New-Object -ComObject Shell.Application;$bin=$sh.Namespace(10);' +
        `foreach($orig in @(${list})){` +
        '$dir=Split-Path $orig -Parent;$leaf=Split-Path $orig -Leaf;$base=[IO.Path]::GetFileNameWithoutExtension($leaf);' +
        '$hit=$null;foreach($it in $bin.Items()){ $od=$bin.GetDetailsOf($it,1); if($od -eq $dir -and ($it.Name -eq $leaf -or $it.Name -eq $base)){ $hit=$it } };' +
        'if(-not $hit){ [Console]::Out.WriteLine("MISSING"); continue };' +
        'try{ $sh.Namespace($dir).MoveHere($hit,0x14); $n=0; while(-not (Test-Path -LiteralPath $orig) -and $n -lt 30){ Start-Sleep -Milliseconds 200; $n++ };' +
        'if(Test-Path -LiteralPath $orig){[Console]::Out.WriteLine("OK")}else{[Console]::Out.WriteLine("ERR Not back after restore")} }catch{ [Console]::Out.WriteLine("ERR "+$_.Exception.Message) } }'
    );
    const lines = r.stdout.split(/\r?\n/).filter(Boolean);
    return entries.map((e, i) => {
      const l = lines[i] || '';
      if (l === 'OK') return { status: 'restored' };
      if (l === 'MISSING') return { status: 'missing' };
      return { status: 'error', detail: l.replace(/^ERR /, '') || r.stderr.trim() || 'Could not restore from the Recycle Bin' };
    });
  }
  // Linux (freedesktop Trash)
  return entries.map((e) => {
    const hit = findLinuxTrash(e.from, e.trashPath);
    if (!hit) return { status: 'missing' };
    try {
      fs.renameSync(hit.file, e.from);
      if (hit.info) fs.rmSync(hit.info, { force: true });
      return { status: 'restored' };
    } catch (err) {
      return { status: 'error', detail: err.message };
    }
  });
}

function findLinuxTrash(original, known) {
  const base = path.join(os.homedir(), '.local/share/Trash');
  if (known && fs.existsSync(known)) {
    const info = path.join(base, 'info', path.basename(known) + '.trashinfo');
    return { file: known, info: fs.existsSync(info) ? info : null };
  }
  let best = null;
  for (const f of safeReaddir(path.join(base, 'info'))) {
    if (!f.endsWith('.trashinfo')) continue;
    const info = path.join(base, 'info', f);
    let txt = '';
    try { txt = fs.readFileSync(info, 'utf8'); } catch { continue; }
    const p = /^Path=(.*)$/m.exec(txt)?.[1];
    const d = /^DeletionDate=(.*)$/m.exec(txt)?.[1] || '';
    if (!p) continue;
    let decoded;
    try { decoded = decodeURIComponent(p); } catch { decoded = p; }
    if (decoded !== original) continue;
    const file = path.join(base, 'files', f.replace(/\.trashinfo$/, ''));
    if (fs.existsSync(file) && (!best || d > best.d)) best = { file, info, d };
  }
  return best;
}

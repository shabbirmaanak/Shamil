# Shamil (شامل) — project handoff for Claude Code

Shamil is an **offline desktop file sorter** for Mac and Windows. You point it at any folder (Desktop, Downloads, office archives, USB or external drives). It reads every file (PDF, DOCX, PPTX, XLSX, text and images, with optional Arabic and English OCR). Then it groups files by meaning and shows the groups on a physics canvas in a local web UI. Files never leave the machine. There is no cloud AI.

- **Owner / credit:** Shabbir Maanak. "Developed by: Shabbir Maanak" must stay in the app footer and on the site.
- **Former name:** Omnisort. It was renamed because omnisort.win already exists. Legacy names are still handled on purpose (see below).
- **Version:** 0.3.0
- **Context:** the user works in English, Arabic and Lisān ud-Daʿwat (LSD, Arabic script). Arabic and LSD support is a core feature, not an extra.

## Repo layout

```
app/        The Shamil app (Node.js ESM local server + canvas web UI)
website/    Static landing page (Vercel-ready) incl. the tutorial video
video/      Scripts that filmed/rendered the marketing tutorial (Playwright + ffmpeg)
docs/       Original PRD (as "Omnisort AI") and the al-jisr OCR business-logic doc
```

## app/ — how it works

- `server/index.js` is the local HTTP server. It serves `public/` and the JSON API.
  - **Port 4949.** The server binds `0.0.0.0` so phones can connect.
  - Requests from localhost skip the PIN. Other devices on the LAN need the 6-digit PIN.
  - The PIN is random on each start. `SHAMIL_PIN` sets a fixed PIN.
  - Host and Origin are checked against CSRF.
- Flags:
  - `--open` opens the browser.
  - `--app` opens a dedicated window using Edge, Chrome or Brave with its own profile in `~/.shamil/window`. It runs as a single instance and exits automatically 45 s after the last `/api/ping`.
  - `--local-only` turns phone access off.
  - `--port`.
- **Data folder:** `~/.shamil`. On first run it is migrated from `~/.omnisort`. `SHAMIL_OCR_DIR` overrides the OCR language-data folder. The desktop builds use `~/.shamil/models/ocr`.
- `server/extract.js` reads file text:
  - pdfjs-dist **legacy** build. Use `task.destroy()`, not `doc.destroy()`.
  - fflate for Office zips.
  - Each file has a timeout and a size limit.
- `server/ocr.js` runs tesseract.js **offline** with `ara` and `eng` data from `@tesseract.js-data/*`. `scripts/setup-ocr.js` copies that data in on postinstall. OCR is **off by default**. It can run on all files or on one file from the drawer button. An OCR timeout resets the worker.
  - Optional `@napi-rs/canvas` (dynamic import) handles OCR of scanned PDFs and photo dHash. **Known gap:** it is not listed in `package.json`. `scripts/build-desktop.sh` expects it in `node_modules`. Add it as an optionalDependency and verify.
- `server/cluster.js` + `server/sort-worker.js` group the files.
  - TF-IDF and cosine k-means with k-means++ seeding, several restarts, and k chosen by silhouette. `maxK = min(16, n-1, max(3, round(1.6·√n)))`.
  - This runs in a worker thread, so **Stop** cancels it right away.
  - Group names come from category dictionaries plus a coverage filter: a term must appear in at least 50% of the group's files.
  - Arabic normalisation folds ه/ة, ي/ى, ك/ک and strips harakat, but the original spelling is kept for display.
- `server/duplicates.js` finds four kinds of duplicates:
  - exact (hash, plus a quick hash of the first and last 64 KB);
  - same text (MinHash LSH, 32 hashes, bands of 4, threshold 0.8);
  - similar photos (dHash, Hamming distance ≤5, only on request);
  - versions (filename-family regex).
  It suggests which file to keep. **Nothing is ever deleted without explicit user consent.** Removed files go to the OS Trash or Recycle Bin.
- `server/apply.js` applies a sort:
  - Modes: shortcut folders in `_Shamil/` (default) or move. Reviewed duplicates go to `_Shamil Duplicates/`.
  - Every operation is written to **`undo_sort.json` (v2)** in the sorted folder: move, symlink, hardlink, copy, review, trash (with `trashPath`).
  - Undo replays newest first, restores files from the Trash, and reports any problems: missing, conflict, drive-missing, moved-away, error.
  - It still reads the legacy `undo_duplicates.json` and cleans up legacy `_Omnisort*` folders.
- `server/system.js` holds the OS helpers:
  - Mac: native folder picker via JXA; trash and restore via Finder; drives from `/sbin/mount` and `/Volumes`.
  - Windows: `IFileOpenDialog` via PowerShell `-EncodedCommand`; Recycle Bin via VisualBasic `DeleteFile`; restore via `Shell.Application` Namespace(10); drive names from `Win32_LogicalDisk`.
  - Linux: `gio trash`.
  - The Trash action is blocked on removable and network drives.
- `public/` is the UI: canvas physics, glass design, a loader with ETA, disclaimer checkboxes before sorting and before duplicates, done cards, an undo panel with the groups→pile animation, and the 📱 phone-access modal.
  - **Palette:** `#0E1B2A` `#17324A` `#2F5D7C` `#E7EDF2` `#C9A227` (gold accent).
- API endpoints (all `/api/...`):
  - info, ping, quit, auth;
  - fs, pick-folder, job, estimate, scan, workspace, sort, cancel;
  - item/:id, item/:id/ocr, item/:id/correct, file/:id, search;
  - duplicates, duplicates/photos, duplicates/resolve, duplicates/restore;
  - move-item, rename-pod, forget-overrides, apply, undo, undo-info, undo/forget;
  - open-folder, reset, reveal, ground-truth.jsonl.

### Run / test
```bash
cd app
npm install                # postinstall copies OCR language data
npm start                  # http://localhost:4949
npm test                   # scripts/selftest.js
```
Launchers for end users: `start-mac.command` and `start-windows.bat`. Each one stops an old copy on port 4949, checks dependencies, runs `npm install`, then starts the server.

### Desktop builds
`scripts/build-desktop.sh` (run on Linux or Mac; needs rsvg-convert, icnsutil, ImageMagick and NSIS):
- It bundles Node **22** runtimes from npm: `node-bin-darwin-arm64`, `node-darwin-x64`, `node-win-x64`.
- It trims the payload. **Keep** tesseract-core's `.js` + `.wasm` files and delete the `*.wasm.js` ones. Node needs the former.
- **Mac:** `Shamil.app`, a universal app with the bash launcher `desktop/mac/Shamil` and bundle ID `app.shamil.desktop`. It is not signed, so users must click "Open Anyway" in System Settings → Privacy & Security once, or run `xattr -dr com.apple.quarantine /Applications/Shamil.app`.
- **Windows:** per-user NSIS installer (`desktop/win/installer.nsi`) to `%LOCALAPPDATA%\Programs\Shamil`. `Shamil.vbs` launches node.exe hidden. It is not signed, so users see SmartScreen: More info → Run anyway.
- Last build outputs (not in this repo because they're too big; now include "Smarter search", see above):
  - `Shamil-0.3.0-mac.zip`, 165 MB, sha256 `c7532cf6624a9463eb3f24b6acd6acc065908a490abc1e349a5171cfbd3d2043`
  - `Shamil-Setup-0.3.0.exe`, 69 MB, sha256 `9d62a656d48affcf93c87f66dd61145a8de7661d7da08dbed16711e22abf33bd`
  - Copies are in `~/Documents/Media Sort/Shamil Desktop/` on the owner's Mac.

## Khidmat Guzar Library mode (`server/library/`, `public/library/`)
A second mode inside the same app and server, reached at `/library` (linked from the sorter's top bar). A fixed-category archive with its own persistent SQLite database, plus offline semantic ("by meaning") search — the two items from the original upgrade handoff, built together. New, distinct UI (sidebar + document list, a calmer "archive" look) rather than the sorter's physics canvas; same server, same install, same PIN.

- **Storage:** `Documents/Khidmat Archive/` by default — `Bayaan/ Sabaq/ Ilmi Mawaad/ Waaz/ Awraaq/ Kutub/ Manzoori/ Reports/ Other/` plus `.khidmat/archive.db`. Files are **copied in**; the original is never touched. Changing a document's category physically moves its file (`server/library/storage.js`).
- **Database:** `server/library/db.js`, via Node's built-in `node:sqlite` (ships with Node 22, which is exactly what `build-desktop.sh` already bundles — no extra native module, no extra platform-binary problem). Docs table + an FTS5 virtual table for prefix search across title/tags/Mauze/notes/filename (works with LSD/Arabic, same as the sorter's search). Also holds share-link tokens, settings, and RAG chunks/embeddings.
- **Hijri date:** `server/library/hijri.js` — the civil/tabular Islamic calendar (same algorithm family as ICU's `islamic-civil`), converted locally; no lookup service. Accurate to within the normal ±1 day any tabular Hijri calendar has against real moon sighting.
- **Status workflow:** Draft → Under review → Manzoor, a plain field on each document.
- **Share links:** a random token + expiry (1 / 7 / 30 days) stored in the db. `GET /api/library/share/:token` is mounted *before* the PIN gate in `server/index.js` — the token is itself the credential — but still refuses a non-local caller when phone access (`--local-only`) is off.
- **Backup:** one click zips the whole library (files + `.khidmat/archive.db`) via the OS's own `zip` (mac/Linux) or `Compress-Archive` (Windows) — no bundled zip library.
- **Offline RAG ("search by meaning with sources"), `server/library/embeddings.js` + `rag.js`:** extracted text (reusing `server/extract.js`) is chunked into passages and embedded, so a search result always points at the exact passage that matched, not just the file. Two backends, recorded per chunk as `embed_kind` so a query only ever compares like-with-like:
  - **`lexical` (default, always on, zero network):** a feature-hashed bag-of-words vector built from `cluster.js`'s own tokenizer (same Arabic/LSD normalisation the sorter uses). Verified: ranks genuinely related passages well above unrelated ones in both English and Arabic/LSD, with no model and no network.
  - **`model` ("Smarter search", optional, off by default):** sentence embeddings from a small multilingual model (`Xenova/paraphrase-multilingual-MiniLM-L12-v2`) via `@huggingface/transformers` (optionalDependency, same per-platform-binary pattern as `@napi-rs/canvas`). The model is fetched **once**, only when the user clicks "Download model & enable" in the Library's "Smarter search" panel, and cached under `~/.shamil/models/embeddings`; after that it never calls out. Document text and queries are still never sent anywhere — only the generic pretrained weights are downloaded, the same way the tesseract OCR language data already ships. **Now actually shipped in the built desktop app** (`build-desktop.sh`), not just `npm start` from source — see below. **Still not verified end-to-end on real hardware** — this sandbox's network policy blocks `huggingface.co` outright, so the download itself has never been run to completion: only the npm install, the "library open → enable → download fails cleanly → stays on lexical" fallback path (verified over real HTTP, including the friendly "couldn't reach the internet" message), and the packaged build's file layout (see below) were actually run. Try "Smarter search" → "Download model & enable" on a normal internet connection and confirm `/api/library/rag/status` reports `ready: true` and that Arabic/LSD queries genuinely rank better than the lexical backend's.
    - **Desktop-build size fix:** `@huggingface/transformers` declares `onnxruntime-node` + `onnxruntime-web` + `sharp` as hard dependencies, and an earlier pass of this build script just `npm uninstall`'d the whole package before packaging — so "Smarter search" silently didn't exist in the shipped Mac/Windows app at all (only in a from-source `npm start`). Fixed: in Node, `@huggingface/transformers` only ever runs CPU inference through `onnxruntime-node` (`backends/onnx.js` picks it unconditionally; `embedWithModel()` never passes a device) — `onnxruntime-web`'s WASM/WebGPU binaries are never touched (verified: importing `onnxruntime-web/webgpu` still works with its `.wasm` files deleted), and `sharp`'s image decoding is dead weight for text embeddings too. Both split their binaries per platform, same as `@napi-rs/canvas`, so `build-desktop.sh` now strips each to the one platform it ships (keeping only `ort.webgpu.bundle.min.mjs`, the single file Node's resolver actually loads, out of all of `onnxruntime-web`) and re-fetches `@img/sharp-darwin-{arm64,x64}` + `@img/sharp-libvips-darwin-{arm64,x64}` for the Mac build, `@img/sharp-win32-x64` for Windows — the same way it already does for canvas. Net cost: **+45 MB** on the Mac zip (120→165 MB), **+29 MB** on the Windows installer (40→69 MB), for a real, working local semantic-search model instead of a silently-missing one.
    - Along the way, a real bug was found and fixed: `POST /api/library/rag/enable` was missing the `needRoot` guard every other Library endpoint has, so calling it before `/api/library/open` crashed into a raw `path must be a string` error instead of the normal "Open the Library first" message. `downloadModel()`'s error message is also now clearer for the two real failure modes (no internet; package genuinely missing) instead of a bare `fetch failed` or an outdated "this build doesn't include it" claim.
    - **A second real bug, found on real hardware and fixed:** the sorter's top bar links to the Library as `href="/library"` (no trailing slash). The server correctly serves `public/library/index.html` for that exact path, but a browser resolves that page's *relative* `style.css`/`app.js`/`../icon.svg` against `/library` as if "library" were a filename, not a folder — landing on the **sorter's own root `app.js`** (its physics-canvas script) instead of the Library's. The sorter's script then drew its own canvas full of circles on top of the Library's shell, which is what first showed up when this was tried on a real Mac. Fixed with one `<base href="/library/">` tag in `public/library/index.html`'s `<head>`; verified with a headless-browser load of `/library` (no slash) confirming `/library/app.js` + `/library/style.css` now load, no `<canvas>` appears, and no console errors.
    - **A third real bug, found on real hardware and fixed — this one serious:** in the `--app` desktop window, the server exits 45s after the last `/api/ping` (it assumes the window was closed). The sorter's own `public/app.js` pings itself every 15s to stay alive, but `public/library/app.js` never did this at all — it was simply missing. So anyone who opened the Library and stayed on it (completely normal use) would have the whole server silently kill itself out from under them ~45s later, after which *everything* fails: page navigation, "+Add documents," Smarter Search, all of it, with no warning and no way to tell why. This is almost certainly what showed up as a Chrome `ERR_CONNECTION_REFUSED` page and an "Added 0, 10 failed" toast on real hardware. Fixed by adding the same ping heartbeat to `public/library/app.js`; verified with a headless-browser load of `/library` watching real network traffic, confirming `/api/ping` now fires immediately on load and again on the 15s interval.
  - Level 2 from the handoff (written answers from a local LLM) is **not built** — out of scope for this pass, left as a clear extension point on top of `rag.js`'s chunk index.
- API: all under `/api/library/...` — `info`, `open`, `docs`, `search`, `doc/:id` (GET/PATCH/DELETE), `file/:id`, `add` (raw-body upload, not multipart — one `POST` per file with `?category=&filename=`), `backup`, `share` (POST/DELETE), `share/:token` (public), `rag/enable`, `rag/status`.

## website/
- Static HTML/CSS/JS with no build step. To preview: `node preview-server.js` → http://localhost:5050. While previewing, `/downloads/*` is served from `../Shamil Desktop`.
- **`assets/config.js` is the only file to edit per release:** version, download URLs, checksums, contact email, tutorial video path.
- `vercel.json` sets security headers. `.vercelignore` keeps the preview tooling out of the deploy.

## video/
- `film.py` films the real app with a Playwright CDP screencast, a fake cursor, and scene markers written to timeline.json.
- `gfx.py` renders cards and captions as HTML → PNG.
- `render.py` builds per-scene encodes → concat → a synthesized music pad. Output is `Shamil-Tutorial.mp4` (1:46, 1080p, now in `website/assets/shamil-tutorial.mp4`).
- `film_phone.py` is the **unfinished** phone-access tutorial. It films the desktop 📱 modal, then a phone context entering the PIN, browsing, searching and previewing. Its never-finished render step would put the phone footage in a phone mockup with captions.
- Paths are hard-coded to `/home/claude/film/...`. Change them to a local folder before running. The demo data was a 45-file sample "Downloads" folder (English, Arabic and LSD docs, invoices, scans, duplicates). Recreate a similar one.

## Status / open work
1. **GitHub:** push this project to `https://github.com/shabbirmaanak/Shamil.git` (branch `main`). Put the installers on a **GitHub Release v0.3.0**, not in git, because the Mac zip is over 100 MB. Add a `.gitignore` for `node_modules`, `models/ocr/*.traineddata` and build outputs. Fill in the README download section.
2. **Vercel:** deploy `website/` only after the owner has reviewed it on localhost and provided credentials. First set the real download URLs (for example the GitHub Release links) in `assets/config.js`. The 0.1 and 0.2 changelog entries have no dates yet. Ask the owner.
3. **Phone-access tutorial video:** finish `video/film_phone.py` and add a render step.
4. **Not yet tested on real hardware:** Windows features (dialogs, Recycle Bin restore) and Mac Finder trash/restore inside the packaged app.
5. **Optional:** check trademark/domain for "Shamil". An iOS app named "Shamil | شامل" exists in Utilities.
6. **LSD OCR model slot:** the plan is to add an LSD recognition model later. It must stay **offline**. The al-jisr OCR uses Gemini (cloud), so it is reference only; see `docs/`.
7. **Khidmat Guzar Library's optional model-based search ("Smarter search"):** now ships in the built desktop app too (see the Library mode section above for the size fix), and a real crash-into-cryptic-error bug on `/api/library/rag/enable` was fixed. The one thing still not run to completion anywhere is the actual Hugging Face download — this sandbox's network policy blocks `huggingface.co` outright. Try "Smarter search" → "Download model & enable" on a normal connection and confirm it downloads, caches under `~/.shamil/models/embeddings`, `/api/library/rag/status` reports `ready: true`, and Arabic/LSD search quality genuinely improves over lexical.
8. **Library mode's sorting accuracy item from the original handoff (Step 1/2, classification instead of clustering) is still open** — this pass covered the Library archive + RAG search only.
9. **Not yet tested:** the Library's phone-access/share-link flow from an actual second device, and a real multi-day backup/restore cycle.

## Rules for working on this project
- **Offline only.** No cloud AI, telemetry or remote fonts in the app. The owner's users have critical files.
- **Never delete user files without consent.** Use the OS Trash, and log every change to `undo_sort.json`.
- Keep Mac and Windows at feature parity.
- Keep the credit "Developed by: Shabbir Maanak".
- When `.command` files are copied around they lose their executable bit. Run `chmod +x start-mac.command`.

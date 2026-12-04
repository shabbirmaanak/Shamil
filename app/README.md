# Shamil — offline file sorter

**Developed by: Shabbir Maanak**

*Shamil* (شامل) means "comprehensive, all-inclusive": one app that reads every kind of file. It was previously called Omnisort.

Shamil reads a messy folder (Downloads, Desktop, a shared drive), works out what each file is about, and pulls the files into named groups on a physics canvas. Then it can make those groups real on disk, with a one-click Undo.

**Privacy:** everything runs on your own computer. No cloud AI, no uploads, no tracking. Phones on the same Wi-Fi can open the app with a PIN. Files go straight from the computer to the phone over your own network.

## What it reads

| Files | How |
|---|---|
| PDF | Text layer. Scanned PDFs (no text layer) are OCR'd, first 3 pages |
| Word, PowerPoint, Excel (.docx .pptx .xlsx), OpenDocument, EPUB | Text, slide text and notes, sheet names and cells, title, author |
| Images (.png .jpg .webp .bmp .tif .gif) | **Offline OCR**: Arabic + English, plus any custom model you add (LSD) |
| Text, CSV, Markdown, code | Content |
| Video, audio, archives, installers | Name, type, size, date |

It also finds **duplicate files** (same content) and detects the **script**: Latin, Arabic, Lisān ud-Daʿwat/Urdu, Gujarati.

## How it groups files (no AI model)

Each file turns into a list of weighted words taken from its name, title, text and OCR output. Arabic is normalised first: diacritics removed, alef forms unified. Shamil compares the files with cosine similarity and groups them with k-means. It picks the number of groups by itself. Built-in word lists (Finance, Legal, Education, Events, Religious/LSD, and more) give each group a readable name. Each file shows **“Why it is here”**: the words that matched.

When you drag a file to another group, Shamil remembers your choice. That choice is kept when you sort again.

## Lisān ud-Daʿwat features (ported from the al-jisr OCR design, all offline)

- **Letter folding for search and grouping.** Diacritics and tatweel are removed. The heh family (ة ه ہ ھ ۀ), yeh (ى ی ي) and kaf (ك ک) are folded together, and Arabic-Indic digits become 0–9. A search for الدعوه finds الدعوة.
- **Title-first search.** The search box first lists files whose names match, then files whose text or OCR reading matches. The matched words are highlighted.
- **Confidence levels.** Every OCR reading is rated *high* (85%+), *medium* (65–84%) or *low* (under 65%). Medium and low readings show a warning and an amber dot on the card.
- **Script check.** A warning appears when Latin, Gujarati or Devanagari letters show up inside Arabic-script text.
- **Corrections that keep the original.** You can fix any OCR reading in the side panel. The raw reading (`text_clean`) is never overwritten; your fix is saved separately (`edited_text`) in `~/.shamil/ocr-corrections.json`. **Download corrections** exports the pairs (image path, raw reading, corrected text) as JSONL. You can use them later to train a local LSD model.
- **Kanz al-Marjaan display.** Arabic and LSD text uses Kanz al-Marjaan with ligatures and contextual forms turned on (`liga calt rlig dlig ccmp`). Install the font on the computer, or put `Kanz-al-Marjaan.ttf` in `public/fonts/` so phones get it too.

Note: al-jisr.org itself reads pages with a cloud vision model (Gemini). That model cannot run offline, so Shamil uses its own offline OCR instead.

## Desktop apps (recommended)

Both apps include everything they need, Node.js included, so there is nothing else to install. They run fully offline.

| | File | Install |
|---|---|---|
| **Mac** (Apple Silicon and Intel) | `Shamil-<version>-mac.zip` → `Shamil.app` | Unzip, drag **Shamil** into **Applications**, double-click. |
| **Windows 10/11** (64-bit) | `Shamil-Setup-<version>.exe` | Run it. No administrator rights are needed. It adds a desktop and Start-menu shortcut, and an uninstaller. |

- Shamil opens in its **own window**. It uses Microsoft Edge on Windows, and Chrome or Edge on Mac if one is installed; otherwise it opens in your default browser.
- Starting it again while it is open just brings back its window.
- The **⏻** button in the top bar quits Shamil. It also quits by itself about a minute after its window is closed.
- **First start on a Mac:** if macOS says it can't check the app, open **System Settings → Privacy & Security** and click **Open Anyway**. Allow access to the folders you sort. The first time you use the Trash, also allow Shamil to control Finder.
- **First start on Windows:** SmartScreen may show "Windows protected your PC". Click **More info → Run anyway**. Allow network access if you want to use Shamil from your phone.
- Settings, cache, OCR corrections and logs are kept in `~/.shamil` (Mac) or `%USERPROFILE%\.shamil` (Windows). To add the LSD OCR model to the desktop app, put `lsd.traineddata` in `~/.shamil/models/ocr`.
- **To rebuild the apps:** run `scripts/build-desktop.sh`. It needs NSIS, rsvg-convert, ImageMagick, zip and `pip install icnsutil`. It downloads only from the npm registry.

## Install and run (from source)

You need **Node.js 18 or newer**. Download the LTS version from nodejs.org. The first start runs `npm install`, which needs internet one time. After that, Shamil runs fully offline.

- **macOS:** double-click `start-mac.command`. The first time, right-click it → Open.
- **Windows:** double-click `start-windows.bat`.
- **Terminal:** `npm install`, then `npm start`. Use `npm run start:local-only` to turn phone access off.

The browser opens at `http://localhost:4949`.

## Use it

1. **Choose folder.** Pick Downloads, Desktop, or any folder. Tick **Subfolders** to include files inside subfolders.
2. **Scan.** Shamil reads every file. The files appear as a chaos pile.
   - **OCR is off by default**, which makes scanning fast (about 3,000 files per second once cached; around 1 second for 3,000 new documents). Files are sorted by name, document text and type.
   - Turn on **OCR** before Scan to also read the text inside photos and scanned PDFs. This is slower.
   - To read only one image, open it in the side panel and press **Read text with OCR**.
   - Press **Stop** at any time. The files read so far stay on the canvas and can be sorted.
3. **Sort.** The files fly into named groups. Sorting runs in the background, and **Stop** cancels it.
4. **Adjust.** Drag a file to another group, or use the group menu in the side panel. Click a group's title to rename it.
5. **Apply to disk.**
   - *Shortcut folders (safest):* creates `_Shamil/<Group>/` with links. The originals do not move.
   - *Move the files:* moves the files into `<Group>/` folders and writes `undo_sort.json`.
6. **Undo** puts everything back.

## External drives (HDD, SSD, USB, SD card)

- On the computer, **Choose folder** opens the system's own folder window (Finder on Mac, File Explorer on Windows). It shows every connected drive.
- The in-app folder list (also used on phones) has a **Drives** row. It lists `/Volumes` on Mac and drive letters on Windows.
- USB and SD drives formatted as FAT32 or exFAT cannot hold shortcuts. On such drives, use **Move the files** (with Undo) when you apply the groups. Shamil will not fill the drive with copies.
- macOS may ask once whether Terminal can access files on a removable volume. Click **Allow**.

## Duplicates

Click **Duplicates** in the top bar. The number on the button counts the files involved. Shamil finds four kinds:

| Kind | What it means |
|---|---|
| **Identical** | Byte-for-byte the same file, saved more than once (e.g. `invoice.pdf`, `invoice (1).pdf`) |
| **Same content** | Different files with the same text, e.g. a Word file and its PDF, or a document re-saved |
| **Similar photo** | The same picture re-saved, resized or compressed. Press **Compare photos** (it runs only when you ask) |
| **Versions** | The same name family: `Budget.txt`, `Budget v2.txt`, `Budget final.txt`. The content differs, so check before removing |

For each group, Shamil suggests the file to keep:
- **Identical and Same content:** the original name, oldest file.
- **Similar photo:** the largest copy.
- **Versions:** the newest file.

Tick the file(s) you want to keep, then choose what to do:
- **Not duplicates — keep all:** hides the group. Nothing changes.
- **Move others to review folder:** moves the other files into `_Shamil Duplicates/`. **Put them all back** undoes this at any time (`undo_duplicates.json`).
- **Move others to Trash…:** shows the exact list first. You must tick “I have checked the list”. Files go to the Trash or Recycle Bin, never permanently deleted, so you can restore them. On Mac, the first time, allow Terminal to control Finder.

Every action is logged in `~/.shamil/actions.log`.

## Phone access

Click 📱 on the computer. It shows an address like `http://192.168.1.20:4949` and a 6-digit PIN. Open the address on a phone on the same Wi-Fi and enter the PIN. You can browse, preview, regroup, and apply from the phone.
The PIN changes each time Shamil starts. To set a fixed PIN, set the environment variable `SHAMIL_PIN=123456`.

## Adding the Lisān ud-Daʿwat (LSD) OCR model

See `models/ocr/README.md`. In short: put `lsd.traineddata` in `models/ocr/` and restart.

## Files and folders

```
server/index.js    local web server + API (scan, sort, move, apply, undo, phone PIN)
server/extract.js  text extraction for every file type
server/ocr.js      offline OCR engine (tesseract.js, models from models/ocr/)
server/cluster.js  TF-IDF + k-means grouping, group names, explanations
server/apply.js    move / link files, undo_sort.json, undo
public/            the canvas app (works on desktop and phone)
models/ocr/        OCR language models (Arabic, English, + yours)
~/.shamil/       cache of extracted text and your group choices (on this computer only)
```

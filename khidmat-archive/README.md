# Khidmat Archive (v0.1)

A desktop app for Khidmat Guzars to keep Bayaan, Sabaq, Ilmi Mawaad, Waaz, Awraaq, Kutub,
Manzoori and Reports in one place. **Every document stays on the computer.** No cloud, no
account, no AI reading the files.

## What v1 does
- **Install like any program**: Windows `.exe` installer, Mac `.dmg`. No Docker, no setup.
- **Add documents**: click *Add documents* or drag files in. Each gets a category, status,
  language, Hijri date, Mauze/Majlis, tags and notes. Many files can be added at once.
- **Sidebar**: All documents, the 9 categories and 3 statuses (Draft → Under review → Manzoor), with counts.
- **Search**: type to search titles, tags, Mauze, notes and file names (prefix search, works with LSD/Arabic letters).
- **Right-to-left**: titles and fields switch to RTL when typed in LSD/Arabic.
- **Phone access** (Settings): a switch plus a PIN. While on, open `http://<computer-ip>:8787`
  on a phone on the same Wi-Fi to search, open and download. Off = nothing reachable.
  After 5 wrong PINs, login is locked for 5 minutes.
- **Share links**: *Copy share link* on any document gives a link that expires after 1, 7 or 30 days.
  It works only while the computer is on and phone access is on.
- **Backup**: one click zips all files and details to a USB drive or another folder.

## How files are stored
```
Documents/Khidmat Archive/
  Bayaan/  Sabaq/  Ilmi Mawaad/  Waaz/  Awraaq/  Kutub/  Manzoori/  Reports/  Other/
  .khidmat/archive.db      <- all details (SQLite)
```
Files are **copied** in (originals untouched) and stay readable in Explorer/Finder even without the app.
Changing a document's category moves its file to the new folder.

## Code map
| File | What it does |
|---|---|
| `lib/main.dart` | Starts the app, opens the library, restores phone access |
| `lib/models.dart` | Categories, statuses, languages, the `Doc` model |
| `lib/db.dart` | SQLite tables, full-text search, settings, share links |
| `lib/storage.dart` | Library folder, copy/move/delete files, backup zip |
| `lib/server.dart` | Built-in phone web page, PIN login, share links |
| `lib/screens/` | Home (sidebar + list), add/edit form, settings |
| `installer/windows.iss` | Inno Setup script for the Windows installer |

## First-time setup (developer, one time)
1. Install Flutter 3.22 or newer.
2. In this folder run:
   ```
   flutter create . --platforms=windows,macos --project-name khidmat_archive
   flutter pub get
   ```
   This adds the `windows/` and `macos/` folders. It keeps the existing `lib/` and `pubspec.yaml`.
3. **macOS only:** in `macos/Runner/DebugProfile.entitlements` **and** `Release.entitlements`, set
   `com.apple.security.app-sandbox` to `<false/>`. This lets the app use `Documents/Khidmat Archive`
   and run the phone server. It's fine for a `.dmg` outside the App Store.
4. Run it: `flutter run -d windows` or `flutter run -d macos`.

> This code was written without a Flutter toolchain, so it hasn't been compiled yet.
> If the first `flutter run` shows errors, send them over and they're usually quick fixes.

## Building the installers
**Windows**
```
flutter build windows --release
```
Then open `installer/windows.iss` in Inno Setup 6.3+ and click Compile. Output: `dist/KhidmatArchive-Setup-0.1.0.exe`.
The first time phone access is turned on, Windows Firewall asks for permission. Choose *Private networks*.

**Mac**
```
flutter build macos --release
hdiutil create -volname "Khidmat Archive" -srcfolder "build/macos/Build/Products/Release/khidmat_archive.app" -ov -format UDZO "dist/KhidmatArchive-0.1.0.dmg"
```

**Signing:** unsigned apps show a warning (Windows SmartScreen; Mac "unidentified developer").
To remove it, buy a Windows code-signing certificate and an Apple Developer account
(for notarisation). Fine to skip during testing.

## Roadmap
- **v2:** reviewer accounts on the phone page (approve or comment there), Hijri date picker with auto conversion,
  bulk edit, duplicate detection, LSD/Arabic font bundled (e.g. Noto Naskh Arabic), PIN stored hashed.
- **v3:** text search inside PDFs and Word files, links between related documents (Waaz ↔ Awraaq),
  version history, a local LSD OCR engine (fully offline).

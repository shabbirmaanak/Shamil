#!/bin/bash
# Builds the Shamil desktop apps:
#   dist/Shamil-<version>-mac.zip      Shamil.app (Apple Silicon + Intel), Node.js bundled
#   dist/Shamil-Setup-<version>.exe    Windows installer (64-bit), Node.js bundled
#
# Needs: node + npm, makensis (NSIS), rsvg-convert (or python3 + pip: cairosvg as a fallback),
# python3 (pip: icnsutil), zip, ImageMagick (convert).
# Works on Linux and macOS. Everything is fetched from the npm registry only.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
NODE_VERSION="${NODE_VERSION:-22.23.4}"
OUT="$ROOT/dist"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$OUT"
echo "Shamil $VERSION — bundling Node.js $NODE_VERSION"

fetch() { # fetch <npm package@version> <dest dir>  (extracts the package tarball)
  mkdir -p "$2"
  (cd "$WORK" && npm pack "$1" --silent >/dev/null)
  local tgz
  tgz="$(ls -t "$WORK"/*.tgz | head -1)"
  tar -xzf "$tgz" -C "$2" --strip-components=1
  rm -f "$tgz"
}

# ---------------------------------------------------------------- 1. app payload
PAY="$WORK/payload"
mkdir -p "$PAY"
cp -R "$ROOT/server" "$ROOT/public" "$ROOT/scripts" "$ROOT/package.json" "$ROOT/README.md" "$PAY/"
mkdir -p "$PAY/models/ocr" && cp "$ROOT/models/ocr/README.md" "$PAY/models/ocr/"
(cd "$PAY" && npm install --omit=dev --ignore-scripts --no-audit --no-fund --silent)
# OCR language data ships inside the app
(cd "$PAY" && SHAMIL_OCR_DIR="$PAY/models/ocr" node scripts/setup-ocr.js)
# keep only what runs: drop source maps, typings and pdf.js parts the app never loads
rm -rf "$PAY/node_modules/.bin"                          # install-time helper links, not needed to run
find "$PAY/node_modules" \( -name "*.map" -o -name "*.d.ts" -o -name "*.d.mts" -o -name "*.md" \) -type f -delete
rm -rf "$PAY/node_modules/pdfjs-dist/web" "$PAY/node_modules/pdfjs-dist/build" "$PAY/node_modules/pdfjs-dist/image_decoders" \
       "$PAY/node_modules/pdfjs-dist/types" "$PAY/node_modules/@tesseract.js-data/ara/4.0.0" "$PAY/node_modules/@tesseract.js-data/eng/4.0.0"
rm -rf "$PAY/node_modules/@napi-rs/canvas-"*            # platform binaries are added per platform below
rm -f "$PAY/node_modules/tesseract.js-core/"*.wasm.js      # browser-only copies of the OCR engine (Node uses .js + .wasm)
# The Library's optional "smarter search" model backend (@huggingface/transformers) needs
# onnxruntime-node (native CPU inference) and depends on onnxruntime-web + sharp too, but in
# Node.js it only ever runs through onnxruntime-node: backends/onnx.js picks it unconditionally
# (apis.IS_NODE_ENV), and embedWithModel() never passes a device, so the execution provider is
# always the default 'cpu' — onnxruntime-web's WASM/WebGPU binaries and sharp's image decoder
# are dead weight for text embeddings. Both split their binaries per platform (like
# @napi-rs/canvas), so the same per-platform strip-and-refetch below keeps them. Verified by
# importing 'onnxruntime-web/webgpu' with its .wasm files removed (still imports fine — they're
# only touched lazily, if a wasm/webgpu session is ever actually created) and by loading a real
# model through onnxruntime-node directly (CPU session creation succeeds).
rm -rf "$PAY/node_modules/onnxruntime-node/bin/napi-v6/linux"   # never shipped to either target
find "$PAY/node_modules/onnxruntime-web/dist" -type f ! -name 'ort.webgpu.bundle.min.mjs' -delete
rm -rf "$PAY/node_modules/@img/sharp-linux-"* "$PAY/node_modules/@img/sharp-libvips-linux-"* "$PAY/node_modules/@img/sharp-wasm32"
CANVAS_VER="$(node -p "require('$PAY/node_modules/@napi-rs/canvas/package.json').version")"
SHARP_VER="$(node -p "require('$PAY/node_modules/sharp/package.json').version")"
LIBVIPS_VER="$(node -p "require('$PAY/node_modules/sharp/package.json').optionalDependencies['@img/sharp-libvips-darwin-arm64']")"

# ---------------------------------------------------------------- 2. icons
ICON="$WORK/icon"
mkdir -p "$ICON"
if command -v rsvg-convert >/dev/null 2>&1; then
  for s in 16 32 48 64 128 256 512 1024; do rsvg-convert -w $s -h $s "$ROOT/public/icon.svg" -o "$ICON/icon-$s.png"; done
else
  # rsvg-convert isn't always installable (e.g. some minimal Linux build hosts); cairosvg
  # (pip install cairosvg) renders the same SVG → PNG without it.
  echo "  (rsvg-convert not found — using cairosvg instead)"
  python3 -c "
import cairosvg
for s in [16, 32, 48, 64, 128, 256, 512, 1024]:
    cairosvg.svg2png(url='$ROOT/public/icon.svg', write_to='$ICON/icon-%d.png' % s, output_width=s, output_height=s)
"
fi
python3 - "$ICON" <<'PY'
import sys, icnsutil
d = sys.argv[1]
img = icnsutil.IcnsFile()
for size, key in [(16, 'icp4'), (32, 'icp5'), (64, 'icp6'), (128, 'ic07'), (256, 'ic08'), (512, 'ic09'), (1024, 'ic10')]:
    img.add_media(key, file=f"{d}/icon-{size}.png")
img.write(f"{d}/Shamil.icns")
PY
convert "$ICON/icon-16.png" "$ICON/icon-32.png" "$ICON/icon-48.png" "$ICON/icon-64.png" "$ICON/icon-128.png" "$ICON/icon-256.png" "$ICON/Shamil.ico"

# ---------------------------------------------------------------- 3. macOS: Shamil.app
APP="$WORK/mac/Shamil.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/node/arm64" "$APP/Contents/Resources/node/x86_64"
sed "s/__VERSION__/$VERSION/g" "$ROOT/desktop/mac/Info.plist" > "$APP/Contents/Info.plist"
printf 'APPL????' > "$APP/Contents/PkgInfo"
cp "$ROOT/desktop/mac/Shamil" "$APP/Contents/MacOS/Shamil"
chmod 755 "$APP/Contents/MacOS/Shamil"
cp "$ICON/Shamil.icns" "$APP/Contents/Resources/Shamil.icns"
cp -R "$PAY" "$APP/Contents/Resources/app"
fetch "@napi-rs/canvas-darwin-arm64@$CANVAS_VER" "$APP/Contents/Resources/app/node_modules/@napi-rs/canvas-darwin-arm64"
fetch "@napi-rs/canvas-darwin-x64@$CANVAS_VER" "$APP/Contents/Resources/app/node_modules/@napi-rs/canvas-darwin-x64"
fetch "@img/sharp-darwin-arm64@$SHARP_VER" "$APP/Contents/Resources/app/node_modules/@img/sharp-darwin-arm64"
fetch "@img/sharp-darwin-x64@$SHARP_VER" "$APP/Contents/Resources/app/node_modules/@img/sharp-darwin-x64"
fetch "@img/sharp-libvips-darwin-arm64@$LIBVIPS_VER" "$APP/Contents/Resources/app/node_modules/@img/sharp-libvips-darwin-arm64"
fetch "@img/sharp-libvips-darwin-x64@$LIBVIPS_VER" "$APP/Contents/Resources/app/node_modules/@img/sharp-libvips-darwin-x64"
rm -rf "$APP/Contents/Resources/app/node_modules/onnxruntime-node/bin/napi-v6/win32"   # mac payload: drop Windows binaries
fetch "node-bin-darwin-arm64@$NODE_VERSION" "$WORK/n-mac-arm64"
fetch "node-darwin-x64@$NODE_VERSION" "$WORK/n-mac-x64"
cp "$WORK/n-mac-arm64/bin/node" "$APP/Contents/Resources/node/arm64/node"
cp "$WORK/n-mac-x64/bin/node" "$APP/Contents/Resources/node/x86_64/node"
chmod 755 "$APP/Contents/Resources/node/"*/node
rm -f "$OUT/Shamil-$VERSION-mac.zip"
(cd "$WORK/mac" && zip -qry "$OUT/Shamil-$VERSION-mac.zip" Shamil.app)
echo "  ✓ dist/Shamil-$VERSION-mac.zip"

# ---------------------------------------------------------------- 4. Windows: installer
WIN="$WORK/win"
mkdir -p "$WIN/node"
cp -R "$PAY" "$WIN/app"
fetch "@napi-rs/canvas-win32-x64-msvc@$CANVAS_VER" "$WIN/app/node_modules/@napi-rs/canvas-win32-x64-msvc"
fetch "@img/sharp-win32-x64@$SHARP_VER" "$WIN/app/node_modules/@img/sharp-win32-x64"
rm -rf "$WIN/app/node_modules/onnxruntime-node/bin/napi-v6/darwin" "$WIN/app/node_modules/onnxruntime-node/bin/napi-v6/win32/arm64"  # win payload: keep only win32/x64
fetch "node-win-x64@$NODE_VERSION" "$WORK/n-win-x64"
cp "$WORK/n-win-x64/bin/node.exe" "$WIN/node/node.exe"
cp "$ROOT/desktop/win/Shamil.vbs" "$WIN/Shamil.vbs"
cp "$ICON/Shamil.ico" "$WIN/Shamil.ico"
makensis -V2 -DVERSION="$VERSION" -DSRC="$WIN" -DOUTFILE="$OUT/Shamil-Setup-$VERSION.exe" "$ROOT/desktop/win/installer.nsi"
echo "  ✓ dist/Shamil-Setup-$VERSION.exe"
ls -lh "$OUT"

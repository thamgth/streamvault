#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_NAME="StreamVault"
APP_BUNDLE="$ROOT_DIR/${APP_NAME}.app"
DMG_OUT="$ROOT_DIR/StreamVault-macOS.dmg"
ICON_SRC="$ROOT_DIR/assets/icon-1024.png"

echo "==> Nettoyage..."
rm -rf "$APP_BUNDLE" "$DMG_OUT" "$ROOT_DIR/build-macos-tmp"
TMP_DIR="$ROOT_DIR/build-macos-tmp"
mkdir -p "$TMP_DIR/AppIcon.iconset"

echo "==> Génération de AppIcon.icns..."
sips -z 16 16     "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_16x16.png"      >/dev/null
sips -z 32 32     "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_16x16@2x.png"   >/dev/null
sips -z 32 32     "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_32x32.png"      >/dev/null
sips -z 64 64     "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_32x32@2x.png"   >/dev/null
sips -z 128 128   "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_128x128.png"    >/dev/null
sips -z 256 256   "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_128x128@2x.png" >/dev/null
sips -z 256 256   "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_256x256.png"    >/dev/null
sips -z 512 512   "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_256x256@2x.png" >/dev/null
sips -z 512 512   "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_512x512.png"    >/dev/null
sips -z 1024 1024 "$ICON_SRC" --out "$TMP_DIR/AppIcon.iconset/icon_512x512@2x.png" >/dev/null
iconutil -c icns "$TMP_DIR/AppIcon.iconset" -o "$TMP_DIR/AppIcon.icns"

echo "==> Compilation du binaire natif universel (arm64 + x86_64)..."
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Resources/app"
clang -O2 -Wall -Wextra -fobjc-arc \
  -framework Cocoa \
  -mmacosx-version-min=11.0 \
  -arch arm64 -arch x86_64 \
  "$ROOT_DIR/macos/StreamVaultMacLauncher.m" \
  -o "$APP_BUNDLE/Contents/MacOS/StreamVault"

echo "==> Assemblage de ${APP_NAME}.app..."
cp "$ROOT_DIR/macos/Info.plist" "$APP_BUNDLE/Contents/Info.plist"
printf "APPL????" > "$APP_BUNDLE/Contents/PkgInfo"
cp "$TMP_DIR/AppIcon.icns" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"

# Copy Node.js app files cleanly inside Resources/app
cp "$ROOT_DIR/server.js" "$ROOT_DIR/package.json" "$ROOT_DIR/README.md" \
   "$ROOT_DIR/start.command" "$ROOT_DIR/install-engines.command" \
   "$APP_BUNDLE/Contents/Resources/app/"
cp -R "$ROOT_DIR/lib" "$ROOT_DIR/public" "$ROOT_DIR/assets" "$APP_BUNDLE/Contents/Resources/app/"
chmod +x "$APP_BUNDLE/Contents/MacOS/StreamVault" \
         "$APP_BUNDLE/Contents/Resources/app/start.command" \
         "$APP_BUNDLE/Contents/Resources/app/install-engines.command"

echo "==> Signature ad-hoc..."
codesign --force --deep --sign - "$APP_BUNDLE"

echo "==> Vérification du binaire et de la signature..."
lipo -info "$APP_BUNDLE/Contents/MacOS/StreamVault"
codesign --verify --deep --strict --verbose=2 "$APP_BUNDLE"

echo "==> Création de StreamVault-macOS.dmg..."
DMG_STAGE="$TMP_DIR/dmg-stage"
mkdir -p "$DMG_STAGE"
cp -R "$APP_BUNDLE" "$DMG_STAGE/"
ln -s /Applications "$DMG_STAGE/Applications"

hdiutil create \
  -volname "StreamVault" \
  -srcfolder "$DMG_STAGE" \
  -ov \
  -format UDZO \
  "$DMG_OUT"

rm -rf "$TMP_DIR"
echo "==> OK ! ${DMG_OUT} prêt."
ls -lh "$DMG_OUT"

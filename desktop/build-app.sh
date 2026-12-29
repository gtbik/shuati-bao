#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DESKTOP_DIR="$ROOT_DIR/desktop"
APP_NAME="刷题宝"
APP_DIR="$ROOT_DIR/${APP_NAME}.app"
CONTENTS_DIR="$APP_DIR/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"
APP_RES_DIR="$RESOURCES_DIR/app"

echo "==> 清理旧的 ${APP_NAME}.app"
rm -rf "$APP_DIR"
mkdir -p "$MACOS_DIR" "$APP_RES_DIR"

echo "==> 生成原生 macOS 图标 (AppIcon.icns)"
TMP_ICON_DIR="$(mktemp -d /tmp/shuatibao-build.XXXXXX)"
trap 'rm -rf "$TMP_ICON_DIR"' EXIT

ICONSET_DIR="$TMP_ICON_DIR/AppIcon.iconset"
MOD_CACHE="$TMP_ICON_DIR/module-cache"
mkdir -p "$ICONSET_DIR" "$MOD_CACHE"
swift -module-cache-path "$MOD_CACHE" "$DESKTOP_DIR/generate_icon.swift" "$RESOURCES_DIR/AppIcon.icns"

echo "==> 编译原生 Swift 桌面程序"
swiftc -O \
  -module-cache-path "$MOD_CACHE" \
  -framework AppKit \
  -framework WebKit \
  -framework Foundation \
  "$DESKTOP_DIR/main.swift" \
  -o "$MACOS_DIR/ShuatiBao"

echo "==> 打包前端与专业题库资源"
cp "$ROOT_DIR/server.js" "$APP_RES_DIR/server.js"
cp -R "$ROOT_DIR/public" "$APP_RES_DIR/public"
mkdir -p "$APP_RES_DIR/data"
cp -R "$ROOT_DIR/data/banks" "$APP_RES_DIR/data/banks"
cp "$ROOT_DIR/data/online-catalog.json" "$APP_RES_DIR/data/online-catalog.json"

echo "==> 写入 Info.plist"
cat > "$CONTENTS_DIR/Info.plist" << 'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>刷题宝</string>
  <key>CFBundleExecutable</key>
  <string>ShuatiBao</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.shuatibao.desktop</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>刷题宝</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
</dict>
</plist>
EOF

echo "==> 完成！独立应用已生成：$APP_DIR"

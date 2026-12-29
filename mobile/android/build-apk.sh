#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
ANDROID_DIR="$ROOT_DIR/mobile/android"
SDK_DIR="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"

if [ ! -d "$BUILD_TOOLS" ]; then
  BUILD_TOOLS="$(ls -d "$SDK_DIR"/build-tools/* | tail -n 1)"
fi
if [ ! -f "$PLATFORM_JAR" ]; then
  PLATFORM_JAR="$(ls "$SDK_DIR"/platforms/*/android.jar | tail -n 1)"
fi

if [ -x "/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin/javac" ]; then
  export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

echo "==> 1. 构建移动端独立题库与前端包"
node "$ROOT_DIR/mobile/build-www.js"

WORK_DIR="$(mktemp -d /tmp/shuatibao-apk.XXXXXX)"
trap 'rm -rf "$WORK_DIR"' EXIT

RES_DIR="$WORK_DIR/res"
ASSETS_DIR="$WORK_DIR/assets"
GEN_DIR="$WORK_DIR/gen"
OBJ_DIR="$WORK_DIR/obj"
DEX_DIR="$WORK_DIR/dex"
mkdir -p "$RES_DIR/mipmap-xxhdpi" "$ASSETS_DIR/www" "$GEN_DIR" "$OBJ_DIR" "$DEX_DIR"

echo "==> 2. 生成安卓应用图标"
MOD_CACHE="$WORK_DIR/swift-cache"
mkdir -p "$MOD_CACHE"
swift -module-cache-path "$MOD_CACHE" -e '
import AppKit
let size: CGFloat = 192
guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 192, pixelsHigh: 192, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { exit(1) }
rep.size = NSSize(width: size, height: size)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let rect = NSRect(x: 0, y: 0, width: size, height: size)
let path = NSBezierPath(roundedRect: rect.insetBy(dx: 8, dy: 8), xRadius: 38, yRadius: 38)
NSGradient(starting: NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.98, alpha: 1), ending: NSColor(calibratedRed: 0.11, green: 0.30, blue: 0.84, alpha: 1))?.draw(in: path, angle: -55)
let font = NSFont(name: "PingFangSC-Semibold", size: 96) ?? NSFont.boldSystemFont(ofSize: 96)
let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white]
let s = "刷" as NSString
let ts = s.size(withAttributes: attrs)
s.draw(at: NSPoint(x: (size - ts.width)/2, y: (size - ts.height)/2 + 2), withAttributes: attrs)
NSGraphicsContext.restoreGraphicsState()
let png = rep.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
' "$RES_DIR/mipmap-xxhdpi/ic_launcher.png"

cp -R "$ROOT_DIR/mobile/www/index.html" "$ASSETS_DIR/www/"
cp -R "$ROOT_DIR/mobile/www/css" "$ASSETS_DIR/www/"
mkdir -p "$ASSETS_DIR/www/js"
cp "$ROOT_DIR/mobile/www/js/mobile-bundle.js" "$ASSETS_DIR/www/js/"

echo "==> 3. 编译 Android 资源 (aapt2)"
"$BUILD_TOOLS/aapt2" compile --dir "$RES_DIR" -o "$WORK_DIR/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$WORK_DIR/unaligned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  --java "$GEN_DIR" \
  -A "$ASSETS_DIR" \
  "$WORK_DIR/res.zip"

echo "==> 4. 编译 Java 源码 (javac) 并转换为 DEX (d8)"
javac --release 11 \
  -classpath "$PLATFORM_JAR" \
  -d "$OBJ_DIR" \
  "$ANDROID_DIR/src/com/shuatibao/app/MainActivity.java" \
  "$GEN_DIR/com/shuatibao/app/R.java"

CLASS_FILES=$(find "$OBJ_DIR" -name "*.class")
"$BUILD_TOOLS/d8" --min-api 24 --lib "$PLATFORM_JAR" --output "$DEX_DIR" $CLASS_FILES

echo "==> 5. 注入 classes.dex 并对齐签名"
(cd "$DEX_DIR" && zip -q "$WORK_DIR/unaligned.apk" classes.dex)
"$BUILD_TOOLS/zipalign" -f -p 4 "$WORK_DIR/unaligned.apk" "$WORK_DIR/aligned.apk"

KEYSTORE="$ANDROID_DIR/shuatibao-release.keystore"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias shuatibao \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass shuatibao123 -keypass shuatibao123 \
    -dname "CN=ShuatiBao, OU=App, O=ShuatiBao, L=Beijing, S=Beijing, C=CN" >/dev/null 2>&1
fi

OUT_APK="$ROOT_DIR/刷题宝-android.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias shuatibao \
  --ks-pass pass:shuatibao123 \
  --key-pass pass:shuatibao123 \
  --out "$OUT_APK" \
  "$WORK_DIR/aligned.apk"

"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK" >/dev/null
echo "==> 完成！安卓独立安装包已生成：$OUT_APK"
ls -lh "$OUT_APK"

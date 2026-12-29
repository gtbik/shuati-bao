#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
IOS_WWW="$ROOT_DIR/mobile/ios/ShuatiBao/www"
IOS_ICON="$ROOT_DIR/mobile/ios/ShuatiBao/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png"

node "$ROOT_DIR/mobile/build-www.js"

rm -rf "$IOS_WWW"
mkdir -p "$IOS_WWW/css" "$IOS_WWW/js"
cp "$ROOT_DIR/mobile/www/index.html" "$IOS_WWW/"
cp -R "$ROOT_DIR/mobile/www/css/"* "$IOS_WWW/css/"
cp "$ROOT_DIR/mobile/www/js/mobile-bundle.js" "$IOS_WWW/js/"

TMP_CACHE="$(mktemp -d /tmp/shuatibao-ios-icon.XXXXXX)"
trap 'rm -rf "$TMP_CACHE"' EXIT
swift -module-cache-path "$TMP_CACHE" -e '
import AppKit
let size: CGFloat = 1024
guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024, bitsPerSample: 8, samplesPerPixel: 3, hasAlpha: false, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { exit(1) }
rep.size = NSSize(width: size, height: size)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let rect = NSRect(x: 0, y: 0, width: size, height: size)
NSGradient(starting: NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.98, alpha: 1), ending: NSColor(calibratedRed: 0.11, green: 0.30, blue: 0.84, alpha: 1))?.draw(in: rect, angle: -55)
let font = NSFont(name: "PingFangSC-Semibold", size: 520) ?? NSFont.boldSystemFont(ofSize: 520)
let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white]
let s = "刷" as NSString
let ts = s.size(withAttributes: attrs)
s.draw(at: NSPoint(x: (size - ts.width)/2, y: (size - ts.height)/2 + 16), withAttributes: attrs)
NSGraphicsContext.restoreGraphicsState()
let png = rep.representation(using: .png, properties: [:])!
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]))
' "$IOS_ICON"

echo "==> iOS 工程资源与图标已同步完成：$ROOT_DIR/mobile/ios/ShuatiBao.xcodeproj"

import AppKit
import CoreGraphics

func renderPng(pixelSize: Int) -> Data {
    let size = CGFloat(pixelSize)
    let scale = size / 1024.0
    let rect = NSRect(x: 0, y: 0, width: size, height: size)

    guard let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: pixelSize,
        pixelsHigh: pixelSize,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    ) else { fatalError("bitmap failed") }
    rep.size = NSSize(width: size, height: size)

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high

    let inset = 48.0 * scale
    let cardRect = rect.insetBy(dx: inset, dy: inset)
    let path = NSBezierPath(roundedRect: cardRect, xRadius: 196 * scale, yRadius: 196 * scale)

    let gradient = NSGradient(
        starting: NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.98, alpha: 1.0),
        ending: NSColor(calibratedRed: 0.11, green: 0.30, blue: 0.84, alpha: 1.0)
    )
    gradient?.draw(in: path, angle: -55)

    let font = NSFont(name: "PingFangSC-Semibold", size: 500 * scale) ?? NSFont.boldSystemFont(ofSize: 500 * scale)
    let attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.white]
    let title = "刷" as NSString
    let textSize = title.size(withAttributes: attrs)
    title.draw(at: NSPoint(x: (size - textSize.width) / 2, y: (size - textSize.height) / 2 + 12 * scale), withAttributes: attrs)

    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

// Build valid Windows ICO containing PNG frames (16, 32, 48, 64, 256)
let sizes = [16, 32, 48, 64, 256]
let pngs = sizes.map { renderPng(pixelSize: $0) }

var ico = Data()
// ICONDIR header (6 bytes): reserved=0, type=1 (ICO), count=sizes.count
func appendU16(_ d: inout Data, _ v: UInt16) {
    var le = v.littleEndian
    withUnsafeBytes(of: &le) { d.append(contentsOf: $0) }
}
func appendU32(_ d: inout Data, _ v: UInt32) {
    var le = v.littleEndian
    withUnsafeBytes(of: &le) { d.append(contentsOf: $0) }
}

appendU16(&ico, 0)
appendU16(&ico, 1)
appendU16(&ico, UInt16(sizes.count))

var offset = UInt32(6 + sizes.count * 16)
for (idx, sz) in sizes.enumerated() {
    let dim: UInt8 = sz >= 256 ? 0 : UInt8(sz)
    ico.append(dim)       // width
    ico.append(dim)       // height
    ico.append(0)         // color count
    ico.append(0)         // reserved
    appendU16(&ico, 1)    // color planes
    appendU16(&ico, 32)   // bits per pixel
    appendU32(&ico, UInt32(pngs[idx].count))
    appendU32(&ico, offset)
    offset += UInt32(pngs[idx].count)
}
for png in pngs {
    ico.append(png)
}

let outPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "app.ico"
try ico.write(to: URL(fileURLWithPath: outPath))
print("Generated Windows ICO at \(outPath) (\(ico.count) bytes)")

import AppKit
import CoreGraphics

func renderIcon(pixelSize: Int) -> Data {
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
    ) else {
        fatalError("Failed to create bitmap")
    }
    rep.size = NSSize(width: size, height: size)

    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high

    let inset = 86.0 * scale
    let cardRect = rect.insetBy(dx: inset, dy: inset)
    let radius = 196.0 * scale
    let path = NSBezierPath(roundedRect: cardRect, xRadius: radius, yRadius: radius)

    // Gradient background
    let gradient = NSGradient(
        starting: NSColor(calibratedRed: 0.23, green: 0.51, blue: 0.98, alpha: 1.0),
        ending: NSColor(calibratedRed: 0.11, green: 0.30, blue: 0.84, alpha: 1.0)
    )
    gradient?.draw(in: path, angle: -55)

    // Subtle inner highlight
    let highlightPath = NSBezierPath(roundedRect: cardRect.insetBy(dx: 4 * scale, dy: 4 * scale), xRadius: 192 * scale, yRadius: 192 * scale)
    NSColor(white: 1.0, alpha: 0.18).setStroke()
    highlightPath.lineWidth = max(1, 6 * scale)
    highlightPath.stroke()

    // Crisp character "刷"
    let font = NSFont(name: "PingFangSC-Semibold", size: 470 * scale) ?? NSFont.boldSystemFont(ofSize: 470 * scale)
    let attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: NSColor.white
    ]
    let title = "刷" as NSString
    let textSize = title.size(withAttributes: attrs)
    let textPoint = NSPoint(
        x: (size - textSize.width) / 2,
        y: (size - textSize.height) / 2 + 12 * scale
    )
    title.draw(at: textPoint, withAttributes: attrs)

    // Green check badge at bottom-right
    let badgeDiameter = 176.0 * scale
    let badgeRect = NSRect(x: size - inset - badgeDiameter + 20 * scale, y: inset - 16 * scale, width: badgeDiameter, height: badgeDiameter)
    let badgePath = NSBezierPath(ovalIn: badgeRect)
    NSColor(calibratedRed: 0.086, green: 0.639, blue: 0.290, alpha: 1.0).setFill()
    badgePath.fill()
    NSColor.white.setStroke()
    badgePath.lineWidth = max(1, 14 * scale)
    badgePath.stroke()

    let check = NSBezierPath()
    check.move(to: NSPoint(x: badgeRect.minX + 46 * scale, y: badgeRect.midY - 2 * scale))
    check.line(to: NSPoint(x: badgeRect.midX - 6 * scale, y: badgeRect.minY + 52 * scale))
    check.line(to: NSPoint(x: badgeRect.maxX - 44 * scale, y: badgeRect.maxY - 50 * scale))
    check.lineWidth = max(1.5, 20 * scale)
    check.lineCapStyle = .round
    check.lineJoinStyle = .round
    NSColor.white.setStroke()
    check.stroke()

    NSGraphicsContext.restoreGraphicsState()

    guard let pngData = rep.representation(using: .png, properties: [:]) else {
        fatalError("Failed to encode PNG")
    }
    return pngData
}

let outputIcns = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/AppIcon.icns"

let chunks: [(String, Int)] = [
    ("icp4", 16),
    ("icp5", 32),
    ("icp6", 64),
    ("ic07", 128),
    ("ic08", 256),
    ("ic09", 512),
    ("ic10", 1024),
    ("ic11", 32),
    ("ic12", 64),
    ("ic13", 256),
    ("ic14", 512)
]

var body = Data()
for (ostype, px) in chunks {
    let png = renderIcon(pixelSize: px)
    body.append(contentsOf: ostype.utf8)
    var chunkLen = UInt32(8 + png.count).bigEndian
    withUnsafeBytes(of: &chunkLen) { body.append(contentsOf: $0) }
    body.append(png)
}

var icns = Data()
icns.append(contentsOf: "icns".utf8)
var totalLen = UInt32(8 + body.count).bigEndian
withUnsafeBytes(of: &totalLen) { icns.append(contentsOf: $0) }
icns.append(body)

try icns.write(to: URL(fileURLWithPath: outputIcns))
print("Generated valid ICNS at \(outputIcns) (\(icns.count) bytes)")

import Cocoa
import CoreGraphics
import Foundation

// Renders the 青简·咫尺 (OneMoreStep) 1024x1024 macOS Big Sur/Sequoia squircle App Icon
// faithfully derived from android-app/app/src/main/res/drawable/ic_launcher_*.xml.

let outputPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/AppIcon-1024.png"

func rgba(_ hex: UInt32, _ alpha: CGFloat = 1.0) -> CGColor {
    let r = CGFloat((hex >> 16) & 0xFF) / 255.0
    let g = CGFloat((hex >> 8) & 0xFF) / 255.0
    let b = CGFloat(hex & 0xFF) / 255.0
    return CGColor(colorSpace: CGColorSpaceCreateDeviceRGB(), components: [r, g, b, alpha])!
}

func makeLinearGradient(_ stops: [(CGFloat, CGColor)]) -> CGGradient {
    let colors = stops.map { $0.1 } as CFArray
    let locs = stops.map { $0.0 }
    return CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: locs)!
}

func makeNotchedSlipPath(x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat, r: CGFloat, notch1Y: CGFloat, notch2Y: CGFloat) -> CGPath {
    let p = CGMutablePath()
    let left = x
    let right = x + w
    let top = y
    let bottom = y + h
    let inset: CGFloat = 1.6
    let halfH: CGFloat = 1.8

    p.move(to: CGPoint(x: left + r, y: top))
    p.addLine(to: CGPoint(x: right - r, y: top))
    p.addArc(tangent1End: CGPoint(x: right, y: top), tangent2End: CGPoint(x: right, y: top + r), radius: r)

    // Right notches
    p.addLine(to: CGPoint(x: right, y: notch1Y - halfH))
    p.addLine(to: CGPoint(x: right - inset, y: notch1Y))
    p.addLine(to: CGPoint(x: right, y: notch1Y + halfH))

    p.addLine(to: CGPoint(x: right, y: notch2Y - halfH))
    p.addLine(to: CGPoint(x: right - inset, y: notch2Y))
    p.addLine(to: CGPoint(x: right, y: notch2Y + halfH))

    p.addLine(to: CGPoint(x: right, y: bottom - r))
    p.addArc(tangent1End: CGPoint(x: right, y: bottom), tangent2End: CGPoint(x: right - r, y: bottom), radius: r)
    p.addLine(to: CGPoint(x: left + r, y: bottom))
    p.addArc(tangent1End: CGPoint(x: left, y: bottom), tangent2End: CGPoint(x: left, y: bottom - r), radius: r)

    // Left notches
    p.addLine(to: CGPoint(x: left, y: notch2Y + halfH))
    p.addLine(to: CGPoint(x: left + inset, y: notch2Y))
    p.addLine(to: CGPoint(x: left, y: notch2Y - halfH))

    p.addLine(to: CGPoint(x: left, y: notch1Y + halfH))
    p.addLine(to: CGPoint(x: left + inset, y: notch1Y))
    p.addLine(to: CGPoint(x: left, y: notch1Y - halfH))

    p.addLine(to: CGPoint(x: left, y: top + r))
    p.addArc(tangent1End: CGPoint(x: left, y: top), tangent2End: CGPoint(x: left + r, y: top), radius: r)
    p.closeSubpath()
    return p
}

func makeFourPointStar(cx: CGFloat, cy: CGFloat, radius: CGFloat) -> CGPath {
    let p = CGMutablePath()
    p.move(to: CGPoint(x: cx, y: cy - radius))
    p.addQuadCurve(to: CGPoint(x: cx + radius, y: cy), control: CGPoint(x: cx, y: cy))
    p.addQuadCurve(to: CGPoint(x: cx, y: cy + radius), control: CGPoint(x: cx, y: cy))
    p.addQuadCurve(to: CGPoint(x: cx - radius, y: cy), control: CGPoint(x: cx, y: cy))
    p.addQuadCurve(to: CGPoint(x: cx, y: cy - radius), control: CGPoint(x: cx, y: cy))
    p.closeSubpath()
    return p
}

let size = 1024
let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: size * 4,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
    fputs("Failed to create CGContext\n", stderr)
    exit(1)
}

ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)
ctx.interpolationQuality = .high

// Flip to top-left origin matching SVG / Android VectorDrawable coordinates
ctx.translateBy(x: 0, y: CGFloat(size))
ctx.scaleBy(x: 1, y: -1)

// macOS Big Sur / Sequoia icon squircle geometry (824x824 centered inside 1024x1024)
let iconInset: CGFloat = 100
let iconSide: CGFloat = 824
let iconRect = CGRect(x: iconInset, y: iconInset, width: iconSide, height: iconSide)
let squircleRadius: CGFloat = 186
let squirclePath = CGPath(roundedRect: iconRect, cornerWidth: squircleRadius, cornerHeight: squircleRadius, transform: nil)

// Outer soft macOS Dock drop shadow
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 32, color: rgba(0x020617, 0.42))
ctx.addPath(squirclePath)
ctx.setFillColor(rgba(0x050D1A, 1.0))
ctx.fillPath()
ctx.restoreGState()

// Clip everything inside the squircle
ctx.saveGState()
ctx.addPath(squirclePath)
ctx.clip()

// Map logical 108x108 coordinate system onto iconRect
ctx.translateBy(x: iconInset, y: iconInset)
let scale = iconSide / 108.0
ctx.scaleBy(x: scale, y: scale)

// 1. Deep Oriental Ink-Jade Background Gradient
let bgGrad = makeLinearGradient([
    (0.0, rgba(0x050D1A, 1.0)),
    (0.5, rgba(0x0A1E2E, 1.0)),
    (1.0, rgba(0x093035, 1.0)),
])
ctx.drawLinearGradient(bgGrad, start: CGPoint(x: 0, y: 0), end: CGPoint(x: 108, y: 108), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])

// 2. Ambient Center Jade-Cyan Radial Glow
let glowGrad = makeLinearGradient([
    (0.0, rgba(0x14B8A6, 0.34)),
    (0.52, rgba(0x0284C7, 0.14)),
    (1.0, rgba(0x050D1A, 0.0)),
])
ctx.drawRadialGradient(glowGrad, startCenter: CGPoint(x: 54, y: 52), startRadius: 0, endCenter: CGPoint(x: 54, y: 52), endRadius: 46, options: [])

// 3. Subtle Near-Field "咫尺" Sonar Rings
ctx.saveGState()
ctx.setLineWidth(0.85)
ctx.setStrokeColor(rgba(0x2DD4BF, 0.16))
ctx.setLineDash(phase: 0, lengths: [3.2, 2.6])
ctx.strokeEllipse(in: CGRect(x: 54 - 38, y: 52 - 38, width: 76, height: 76))
ctx.setLineDash(phase: 0, lengths: [])
ctx.setLineWidth(0.75)
ctx.setStrokeColor(rgba(0x2DD4BF, 0.18))
ctx.strokeEllipse(in: CGRect(x: 54 - 30, y: 52 - 30, width: 60, height: 60))
ctx.setLineWidth(0.8)
ctx.setStrokeColor(rgba(0x38BDF8, 0.22))
ctx.strokeEllipse(in: CGRect(x: 54 - 22, y: 52 - 22, width: 44, height: 44))
ctx.restoreGState()

// Foreground scaled gracefully inside squircle
ctx.saveGState()
ctx.translateBy(x: 54, y: 54)
ctx.scaleBy(x: 0.94, y: 0.94)
ctx.translateBy(x: -54, y: -54)

// 4. Woven Bamboo Cords S-Bridges ("韦编双弦 · 咫尺飞桥")
// Lower S-Bridge
ctx.saveGState()
let lowerBridge = CGMutablePath()
lowerBridge.move(to: CGPoint(x: 24, y: 73))
lowerBridge.addLine(to: CGPoint(x: 45, y: 73))
lowerBridge.addCurve(to: CGPoint(x: 63, y: 61), control1: CGPoint(x: 53, y: 73), control2: CGPoint(x: 55, y: 61))
lowerBridge.addLine(to: CGPoint(x: 84, y: 61))
let lowerStroke = lowerBridge.copy(strokingWithWidth: 2.7, lineCap: .round, lineJoin: .round, miterLimit: 4)
ctx.addPath(lowerStroke)
ctx.clip()
let lowerGrad = makeLinearGradient([
    (0.0, rgba(0x38BDF8, 1.0)),
    (0.5, rgba(0x67E8F9, 1.0)),
    (1.0, rgba(0x2DD4BF, 1.0)),
])
ctx.drawLinearGradient(lowerGrad, start: CGPoint(x: 43, y: 73), end: CGPoint(x: 65, y: 61), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
ctx.restoreGState()

// Upper S-Bridge (golden glow)
ctx.saveGState()
let upperBridge = CGMutablePath()
upperBridge.move(to: CGPoint(x: 24, y: 45))
upperBridge.addLine(to: CGPoint(x: 45, y: 45))
upperBridge.addCurve(to: CGPoint(x: 63, y: 33), control1: CGPoint(x: 53, y: 45), control2: CGPoint(x: 55, y: 33))
upperBridge.addLine(to: CGPoint(x: 84, y: 33))
let upperStroke = upperBridge.copy(strokingWithWidth: 3.1, lineCap: .round, lineJoin: .round, miterLimit: 4)
ctx.addPath(upperStroke)
ctx.clip()
let upperGrad = makeLinearGradient([
    (0.0, rgba(0x38BDF8, 1.0)),
    (0.3, rgba(0xFBBF24, 1.0)),
    (0.7, rgba(0xFEF08A, 1.0)),
    (1.0, rgba(0x2DD4BF, 1.0)),
])
ctx.drawLinearGradient(upperGrad, start: CGPoint(x: 43, y: 45), end: CGPoint(x: 65, y: 33), options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
ctx.restoreGState()

// 5. Left Bamboo Slip (Cyan · 手机端 采撷青简)
let leftShadow = CGPath(roundedRect: CGRect(x: 25, y: 37.5, width: 20, height: 48), cornerWidth: 4.5, cornerHeight: 4.5, transform: nil)
ctx.setFillColor(rgba(0x020617, 0.42))
ctx.addPath(leftShadow)
ctx.fillPath()

let leftSlip = makeNotchedSlipPath(x: 25, y: 35, w: 20, h: 48, r: 4.5, notch1Y: 45, notch2Y: 73)
ctx.saveGState()
ctx.addPath(leftSlip)
ctx.clip()
let leftGrad = makeLinearGradient([
    (0.0, rgba(0x7DD3FC, 1.0)),
    (0.4, rgba(0x38BDF8, 1.0)),
    (1.0, rgba(0x0369A1, 1.0)),
])
ctx.drawLinearGradient(leftGrad, start: CGPoint(x: 25, y: 35), end: CGPoint(x: 45, y: 83), options: [])
ctx.restoreGState()

ctx.addPath(leftSlip)
ctx.setStrokeColor(rgba(0xBAE6FD, 0.78))
ctx.setLineWidth(0.9)
ctx.strokePath()

// Left slip woven straps
ctx.setStrokeColor(rgba(0xE0F2FE, 0.72))
ctx.setLineWidth(1.2)
ctx.move(to: CGPoint(x: 26.2, y: 45))
ctx.addLine(to: CGPoint(x: 43.8, y: 45))
ctx.move(to: CGPoint(x: 26.2, y: 73))
ctx.addLine(to: CGPoint(x: 43.8, y: 73))
ctx.strokePath()

// Left slip top dot
ctx.setFillColor(rgba(0xF0F9FF, 0.92))
ctx.fillEllipse(in: CGRect(x: 35 - 1.35, y: 39.8 - 1.35, width: 2.7, height: 2.7))

// Left slip calligraphy columns
ctx.setStrokeColor(rgba(0xF0F9FF, 0.92))
ctx.setLineWidth(2.05)
ctx.setLineCap(.round)
ctx.move(to: CGPoint(x: 31.8, y: 49.5)); ctx.addLine(to: CGPoint(x: 31.8, y: 59.5))
ctx.move(to: CGPoint(x: 31.8, y: 63.5)); ctx.addLine(to: CGPoint(x: 31.8, y: 68.5))
ctx.move(to: CGPoint(x: 38.2, y: 49.5)); ctx.addLine(to: CGPoint(x: 38.2, y: 55.5))
ctx.move(to: CGPoint(x: 38.2, y: 59.5)); ctx.addLine(to: CGPoint(x: 38.2, y: 68.5))
ctx.strokePath()

// 6. Right Bamboo Slip (Emerald-Jade · Mac AI 智库青简, Stepped UP)
let rightShadow = CGPath(roundedRect: CGRect(x: 63, y: 25.5, width: 20, height: 48), cornerWidth: 4.5, cornerHeight: 4.5, transform: nil)
ctx.setFillColor(rgba(0x020617, 0.42))
ctx.addPath(rightShadow)
ctx.fillPath()

let rightSlip = makeNotchedSlipPath(x: 63, y: 23, w: 20, h: 48, r: 4.5, notch1Y: 33, notch2Y: 61)
ctx.saveGState()
ctx.addPath(rightSlip)
ctx.clip()
let rightGrad = makeLinearGradient([
    (0.0, rgba(0xA7F3D0, 1.0)),
    (0.42, rgba(0x2DD4BF, 1.0)),
    (1.0, rgba(0x0F766E, 1.0)),
])
ctx.drawLinearGradient(rightGrad, start: CGPoint(x: 63, y: 23), end: CGPoint(x: 83, y: 71), options: [])
ctx.restoreGState()

ctx.addPath(rightSlip)
ctx.setStrokeColor(rgba(0xD1FAE5, 0.86))
ctx.setLineWidth(0.95)
ctx.strokePath()

// Right slip woven straps
ctx.setStrokeColor(rgba(0xECFDF5, 0.80))
ctx.setLineWidth(1.2)
ctx.move(to: CGPoint(x: 64.2, y: 33)); ctx.addLine(to: CGPoint(x: 81.8, y: 33))
ctx.move(to: CGPoint(x: 64.2, y: 61)); ctx.addLine(to: CGPoint(x: 81.8, y: 61))
ctx.strokePath()

// Right slip top gold AI halo dot
ctx.setFillColor(rgba(0xFEF08A, 1.0))
ctx.fillEllipse(in: CGRect(x: 73 - 1.45, y: 27.8 - 1.45, width: 2.9, height: 2.9))

// Right slip vertical columns
ctx.setStrokeColor(rgba(0xECFDF5, 0.94))
ctx.setLineWidth(2.05)
ctx.setLineCap(.round)
ctx.move(to: CGPoint(x: 69.8, y: 37.5)); ctx.addLine(to: CGPoint(x: 69.8, y: 56.5))
ctx.move(to: CGPoint(x: 76.2, y: 37.5)); ctx.addLine(to: CGPoint(x: 76.2, y: 45.5))
ctx.move(to: CGPoint(x: 76.2, y: 49.5)); ctx.addLine(to: CGPoint(x: 76.2, y: 56.5))
ctx.strokePath()

// Diagonal AI node connector & gold nodes
ctx.setStrokeColor(rgba(0xFEF08A, 1.0))
ctx.setLineWidth(1.4)
ctx.move(to: CGPoint(x: 69.8, y: 42.0)); ctx.addLine(to: CGPoint(x: 76.2, y: 50.0))
ctx.strokePath()

ctx.setFillColor(rgba(0xFEF08A, 1.0))
ctx.fillEllipse(in: CGRect(x: 69.8 - 1.85, y: 42.0 - 1.85, width: 3.7, height: 3.7))
ctx.fillEllipse(in: CGRect(x: 76.2 - 1.85, y: 50.0 - 1.85, width: 3.7, height: 3.7))

// 7. Center "咫尺灵光" 4-Pointed Star Spark at (54, 52)
let sparkGlow = makeLinearGradient([
    (0.0, rgba(0xFBBF24, 0.45)),
    (0.55, rgba(0xFBBF24, 0.12)),
    (1.0, rgba(0xFBBF24, 0.0)),
])
ctx.drawRadialGradient(sparkGlow, startCenter: CGPoint(x: 54, y: 52), startRadius: 0, endCenter: CGPoint(x: 54, y: 52), endRadius: 14, options: [])

ctx.addPath(makeFourPointStar(cx: 54, cy: 52, radius: 9.8))
ctx.setFillColor(rgba(0xFBBF24, 1.0))
ctx.fillPath()

ctx.addPath(makeFourPointStar(cx: 54, cy: 52, radius: 6.9))
ctx.setFillColor(rgba(0xFEF9C3, 1.0))
ctx.fillPath()

ctx.setFillColor(rgba(0xFFFFFF, 1.0))
ctx.fillEllipse(in: CGRect(x: 54 - 2.25, y: 52 - 2.25, width: 4.5, height: 4.5))

// 8. "咫尺" Caliper Scale Ruler at Bottom
ctx.setStrokeColor(rgba(0x5EEAD4, 0.60))
ctx.setLineWidth(1.4)
ctx.setLineCap(.round)
ctx.move(to: CGPoint(x: 35, y: 89)); ctx.addLine(to: CGPoint(x: 73, y: 89))
ctx.move(to: CGPoint(x: 35, y: 86.6)); ctx.addLine(to: CGPoint(x: 35, y: 91.4))
ctx.move(to: CGPoint(x: 54, y: 87.3)); ctx.addLine(to: CGPoint(x: 54, y: 90.7))
ctx.move(to: CGPoint(x: 73, y: 86.6)); ctx.addLine(to: CGPoint(x: 73, y: 91.4))
ctx.strokePath()

ctx.restoreGState() // end foreground scale
ctx.restoreGState() // end squircle clip

// Subtle macOS inner glass rim border highlight
ctx.saveGState()
let rimRect = iconRect.insetBy(dx: 1.5, dy: 1.5)
let rimPath = CGPath(roundedRect: rimRect, cornerWidth: squircleRadius - 1.5, cornerHeight: squircleRadius - 1.5, transform: nil)
ctx.addPath(rimPath)
ctx.setStrokeColor(rgba(0xFFFFFF, 0.16))
ctx.setLineWidth(3.0)
ctx.strokePath()
ctx.restoreGState()

guard let cgImage = ctx.makeImage() else {
    fputs("Failed to make CGImage\n", stderr)
    exit(1)
}
let rep = NSBitmapImageRep(cgImage: cgImage)
rep.size = NSSize(width: size, height: size)
guard let pngData = rep.representation(using: .png, properties: [:]) else {
    fputs("Failed to encode PNG\n", stderr)
    exit(1)
}
try pngData.write(to: URL(fileURLWithPath: outputPath))
print("ICON_RENDERED:\(outputPath)")

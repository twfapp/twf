// Maakt een Mac-icoon (afgeronde vorm met marge, zoals andere Mac-apps) van een vierkant PNG.
// Gebruik: swift scripts/maak-icoon.swift icon-512.png uit-1024.png
import AppKit

let args = CommandLine.arguments
guard args.count == 3, let src = NSImage(contentsOfFile: args[1]) else { print("gebruik: maak-icoon.swift in.png uit.png"); exit(1) }
let S: CGFloat = 1024, box: CGFloat = 824, off = (S - box) / 2, radius = box * 0.225
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(S), pixelsHigh: Int(S), bitsPerSample: 8, samplesPerPixel: 4,
                           hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
let ctx = NSGraphicsContext(bitmapImageRep: rep)!
NSGraphicsContext.current = ctx
ctx.imageInterpolation = .high
let rect = NSRect(x: off, y: off + 8, width: box, height: box)
let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
// zachte schaduw onder het icoon
NSGraphicsContext.saveGraphicsState()
let sh = NSShadow(); sh.shadowColor = NSColor.black.withAlphaComponent(0.30); sh.shadowBlurRadius = 18; sh.shadowOffset = NSSize(width: 0, height: -8); sh.set()
NSColor(calibratedRed: 0.25, green: 0.40, blue: 0.95, alpha: 1).setFill(); path.fill()
NSGraphicsContext.restoreGraphicsState()
// afbeelding binnen de afgeronde vorm
NSGraphicsContext.saveGraphicsState()
path.addClip()
src.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1)
NSGraphicsContext.restoreGraphicsState()
NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))

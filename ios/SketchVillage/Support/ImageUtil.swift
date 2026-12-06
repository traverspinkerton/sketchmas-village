import CoreGraphics
import Foundation
import ImageIO
import UIKit

/// Straight-alpha RGBA8 pixels, top row first (like canvas getImageData()).
struct RGBAImage {
    var width: Int
    var height: Int
    var pixels: [UInt8]

    init(width: Int, height: Int, pixels: [UInt8]) {
        self.width = width
        self.height = height
        self.pixels = pixels
    }

    init(width: Int, height: Int, fill: UInt8 = 0) {
        self.init(width: width, height: height, pixels: [UInt8](repeating: fill, count: width * height * 4))
    }

    /// Decodes PNG/JPEG data.
    init?(data: Data) {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { return nil }
        self.init(cgImage: img)
    }

    init?(cgImage img: CGImage, maxSize: Int? = nil) {
        var w = img.width, h = img.height
        if let m = maxSize, max(w, h) > m {
            let s = Double(m) / Double(max(w, h))
            w = max(1, Int((Double(w) * s).rounded()))
            h = max(1, Int((Double(h) * s).rounded()))
        }
        // Fast path: already 8-bit straight-alpha RGBA at the right size.
        if w == img.width, h == img.height, img.bitsPerComponent == 8, img.bitsPerPixel == 32,
           img.alphaInfo == .last, img.byteOrderInfo == .orderDefault || img.byteOrderInfo == .order32Big,
           let cs = img.colorSpace, cs.model == .rgb,
           let provider = img.dataProvider, let cf = provider.data {
            let data = cf as Data
            var px = [UInt8](repeating: 0, count: w * h * 4)
            data.withUnsafeBytes { raw in
                for y in 0..<h {
                    let src = raw.baseAddress!.advanced(by: y * img.bytesPerRow)
                    px.withUnsafeMutableBytes { dst in
                        dst.baseAddress!.advanced(by: y * w * 4).copyMemory(from: src, byteCount: w * 4)
                    }
                }
            }
            self.init(width: w, height: h, pixels: px)
            return
        }
        guard let ctx = RGBAImage.context(w, h) else { return nil }
        ctx.interpolationQuality = .high
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        self.init(context: ctx)
    }

    /// Bitmap context in sRGB, premultiplied (CoreGraphics requirement).
    static func context(_ w: Int, _ h: Int) -> CGContext? {
        CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                  space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
    }

    /// Reads a premultiplied context back as straight alpha.
    init(context ctx: CGContext) {
        let w = ctx.width, h = ctx.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        if let data = ctx.data {
            let bpr = ctx.bytesPerRow
            let src = data.assumingMemoryBound(to: UInt8.self)
            for y in 0..<h {
                for x in 0..<w {
                    let s = y * bpr + x * 4, d = (y * w + x) * 4
                    let a = src[s + 3]
                    px[d + 3] = a
                    if a == 0 { continue }
                    if a == 255 {
                        px[d] = src[s]; px[d + 1] = src[s + 1]; px[d + 2] = src[s + 2]
                    } else {
                        let k = 255.0 / Double(a)
                        px[d] = UInt8(min(255, (Double(src[s]) * k).rounded()))
                        px[d + 1] = UInt8(min(255, (Double(src[s + 1]) * k).rounded()))
                        px[d + 2] = UInt8(min(255, (Double(src[s + 2]) * k).rounded()))
                    }
                }
            }
        }
        self.init(width: w, height: h, pixels: px)
    }

    func cgImage() -> CGImage? {
        guard let ctx = RGBAImage.context(width, height), let data = ctx.data else { return nil }
        let dst = data.assumingMemoryBound(to: UInt8.self)
        let bpr = ctx.bytesPerRow
        for y in 0..<height {
            for x in 0..<width {
                let s = (y * width + x) * 4, d = y * bpr + x * 4
                let a = UInt16(pixels[s + 3])
                dst[d] = UInt8((UInt16(pixels[s]) * a + 127) / 255)
                dst[d + 1] = UInt8((UInt16(pixels[s + 1]) * a + 127) / 255)
                dst[d + 2] = UInt8((UInt16(pixels[s + 2]) * a + 127) / 255)
                dst[d + 3] = UInt8(a)
            }
        }
        return ctx.makeImage()
    }

    /// High-quality resample (canvas drawImage with imageSmoothingQuality "high").
    func resized(width w: Int, height h: Int, background: CGColor? = nil) -> RGBAImage {
        guard let img = cgImage(), let ctx = RGBAImage.context(w, h) else { return self }
        if let bg = background {
            ctx.setFillColor(bg)
            ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        }
        ctx.interpolationQuality = .high
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        return RGBAImage(context: ctx)
    }

    /// Scales down so the longest side is at most `maxSize` (scaleCanvas in cutout.ts).
    func scaled(max maxSize: Int, background: CGColor? = nil) -> RGBAImage {
        let s = min(1, Double(maxSize) / Double(max(width, height)))
        let w = max(1, Int((Double(width) * s).rounded())), h = max(1, Int((Double(height) * s).rounded()))
        if w == width && h == height && background == nil { return self }
        return resized(width: w, height: h, background: background)
    }

    func pngData() -> Data? {
        guard let img = cgImage() else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, img, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }

    func jpegData(quality: Double) -> Data? {
        guard let img = cgImage() else { return nil }
        return UIImage(cgImage: img).jpegData(compressionQuality: quality)
    }

    var uiImage: UIImage? { cgImage().map { UIImage(cgImage: $0) } }
}

/// Procedural canvas textures from the web app.
enum ProceduralTextures {
    /// Radial gradient texture (canvas createRadialGradient fill).
    static func radial(size: Int, inner: CGFloat, outer: CGFloat, stops: [(CGFloat, CGColor)]) -> RGBAImage {
        let ctx = RGBAImage.context(size, size)!
        let colors = stops.map { $0.1 } as CFArray
        var locs = stops.map { $0.0 }
        let grad = CGGradient(colorsSpace: CGColorSpace(name: CGColorSpace.sRGB)!, colors: colors, locations: &locs)!
        let c = CGPoint(x: CGFloat(size) / 2, y: CGFloat(size) / 2)
        ctx.drawRadialGradient(grad, startCenter: c, startRadius: inner, endCenter: c, endRadius: outer, options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        return RGBAImage(context: ctx)
    }

    /// world.ts glowTexture(): white radial glow.
    static let glow: RGBAImage = radial(size: 64, inner: 0, outer: 32, stops: [
        (0, CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)),
        (0.25, CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.6)),
        (1, CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0)),
    ])

    /// cartoon.ts makeContactShadowTexture().
    static let contactShadow: RGBAImage = {
        let c = { (a: CGFloat) in CGColor(srgbRed: 28 / 255, green: 25 / 255, blue: 48 / 255, alpha: a) }
        return radial(size: 64, inner: 3, outer: 31, stops: [(0, c(0.5)), (0.52, c(0.24)), (0.82, c(0.07)), (1, c(0))])
    }()
}

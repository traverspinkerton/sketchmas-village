import CoreGraphics
import Foundation
import UIKit

/// Port of src/lift.ts: turns a "lifted" drawing (alone on flat gray) into a
/// clean transparent cutout and moves its rig points along with it.
struct CutoutImage {
    var image: RGBAImage
    var preview: RGBAImage
    var aspect: Float
}

struct Blob2D {
    var area: Int
    var touchesEdge: Bool
    var x0: Int
    var y0: Int
    var x1: Int
    var y1: Int
}

enum Lift {
    private static let maxWork = 896
    private static let maxCutout = 768

    private static func readPixels(_ src: RGBAImage, maxSide: Int) -> RGBAImage {
        let s = min(1.0, Double(maxSide) / Double(max(1, src.width, src.height)))
        let w = max(8, Int((Double(src.width) * s).rounded()))
        let h = max(8, Int((Double(src.height) * s).rounded()))
        if w == src.width && h == src.height { return src }
        return src.resized(width: w, height: h)
    }

    /// Two-pass 3-4 chamfer distance (in pixels) to the nearest pixel where `on` is 1.
    static func distanceTo(_ on: [UInt8], _ w: Int, _ h: Int) -> [Float] {
        let total = w * h
        var d = [Float](repeating: 1e6, count: total)
        let D: Float = 1.4142135623730951
        for i in 0..<total where on[i] != 0 { d[i] = 0 }
        for y in 0..<h {
            let row = y * w
            for x in 0..<w {
                let i = row + x
                var v = d[i]
                if v == 0 { continue }
                if x > 0 { v = min(v, d[i - 1] + 1) }
                if y > 0 {
                    v = min(v, d[i - w] + 1)
                    if x > 0 { v = min(v, d[i - w - 1] + D) }
                    if x + 1 < w { v = min(v, d[i - w + 1] + D) }
                }
                d[i] = v
            }
        }
        var y = h - 1
        while y >= 0 {
            let row = y * w
            var x = w - 1
            while x >= 0 {
                let i = row + x
                var v = d[i]
                if v != 0 {
                    if x + 1 < w { v = min(v, d[i + 1] + 1) }
                    if y + 1 < h {
                        v = min(v, d[i + w] + 1)
                        if x > 0 { v = min(v, d[i + w - 1] + D) }
                        if x + 1 < w { v = min(v, d[i + w + 1] + D) }
                    }
                    d[i] = v
                }
                x -= 1
            }
            y -= 1
        }
        return d
    }

    static func invert(_ m: [UInt8]) -> [UInt8] {
        var out = [UInt8](repeating: 0, count: m.count)
        for i in 0..<m.count { out[i] = m[i] != 0 ? 0 : 1 }
        return out
    }

    /// Grows a mask by `r` pixels.
    static func dilate(_ m: [UInt8], _ w: Int, _ h: Int, _ r: Float) -> [UInt8] {
        let d = distanceTo(m, w, h)
        var out = [UInt8](repeating: 0, count: m.count)
        for i in 0..<m.count { out[i] = d[i] <= r ? 1 : 0 }
        return out
    }

    /// Shrinks a mask by `r` pixels; everything outside the picture counts as outside.
    static func erode(_ m: [UInt8], _ w: Int, _ h: Int, _ r: Float) -> [UInt8] {
        let d = distanceTo(invert(m), w, h)
        var out = [UInt8](repeating: 0, count: m.count)
        let wf = Float(w), hf = Float(h)
        for i in 0..<m.count {
            if m[i] == 0 { continue }
            let x = Float(i % w), y = Float(i / w)
            if d[i] > r && x >= r && y >= r && x < wf - r && y < hf - r { out[i] = 1 }
        }
        return out
    }

    /// Labels 8-connected regions (1-based labels).
    static func components(_ m: [UInt8], _ w: Int, _ h: Int) -> (label: [Int32], blobs: [Blob2D]) {
        let total = w * h
        var label = [Int32](repeating: 0, count: total)
        var blobs: [Blob2D] = []
        var stack = [Int](repeating: 0, count: total)
        for s in 0..<total {
            if m[s] == 0 || label[s] != 0 { continue }
            let id = Int32(blobs.count + 1)
            var b = Blob2D(area: 0, touchesEdge: false, x0: w, y0: h, x1: 0, y1: 0)
            var n = 0
            stack[n] = s; n += 1
            label[s] = id
            while n > 0 {
                n -= 1
                let i = stack[n]
                let x = i % w, y = i / w
                b.area += 1
                if x < b.x0 { b.x0 = x }
                if x > b.x1 { b.x1 = x }
                if y < b.y0 { b.y0 = y }
                if y > b.y1 { b.y1 = y }
                if x == 0 || y == 0 || x == w - 1 || y == h - 1 { b.touchesEdge = true }
                for dy in -1...1 {
                    let ny = y + dy
                    if ny < 0 || ny >= h { continue }
                    for dx in -1...1 {
                        let nx = x + dx
                        if nx < 0 || nx >= w { continue }
                        let j = ny * w + nx
                        if m[j] != 0 && label[j] == 0 {
                            label[j] = id
                            stack[n] = j; n += 1
                        }
                    }
                }
            }
            blobs.append(b)
        }
        return (label, blobs)
    }

    /// Pixels reachable from the picture's edge through `open` pixels.
    static func floodFromEdge(_ open: [UInt8], _ w: Int, _ h: Int) -> [UInt8] {
        let total = w * h
        var out = [UInt8](repeating: 0, count: total)
        var stack = [Int](repeating: 0, count: total)
        var n = 0
        @inline(__always) func push(_ i: Int) {
            if open[i] != 0 && out[i] == 0 {
                out[i] = 1
                stack[n] = i; n += 1
            }
        }
        for x in 0..<w {
            push(x)
            push((h - 1) * w + x)
        }
        for y in 0..<h {
            push(y * w)
            push(y * w + w - 1)
        }
        while n > 0 {
            n -= 1
            let i = stack[n]
            let x = i % w
            if x > 0 { push(i - 1) }
            if x + 1 < w { push(i + 1) }
            if i >= w { push(i - w) }
            if i + w < total { push(i + w) }
        }
        return out
    }

    private static func median(_ xs: [Float]) -> Float {
        guard !xs.isEmpty else { return 128 }
        let s = xs.sorted()
        return s[s.count >> 1]
    }

    /// Fills pixels with low `known` from their surroundings, smoothly, at any distance
    /// (push-pull pyramid). Edits `rgb` (0–255, 3 per pixel) in place.
    static func fillUnknown(_ rgb: inout [Float], _ known: [Float], _ w: Int, _ h: Int) {
        if w < 2 && h < 2 { return }
        let w2 = max(1, w >> 1), h2 = max(1, h >> 1)
        if w2 == w && h2 == h { return }
        var small = [Float](repeating: 0, count: w2 * h2 * 3)
        var smallKnown = [Float](repeating: 0, count: w2 * h2)
        for y in 0..<h {
            let ty = min(h2 - 1, y >> 1)
            let row = y * w
            let trow = ty * w2
            for x in 0..<w {
                let i = row + x
                let k = known[i]
                if k <= 0 { continue }
                let j = trow + min(w2 - 1, x >> 1)
                small[j * 3] += rgb[i * 3] * k
                small[j * 3 + 1] += rgb[i * 3 + 1] * k
                small[j * 3 + 2] += rgb[i * 3 + 2] * k
                smallKnown[j] += k
            }
        }
        for j in 0..<smallKnown.count {
            let k = smallKnown[j]
            if k <= 0 { continue }
            let inv = 1 / k
            small[j * 3] *= inv
            small[j * 3 + 1] *= inv
            small[j * 3 + 2] *= inv
            smallKnown[j] = min(1, k)
        }
        fillUnknown(&small, smallKnown, w2, h2)
        for y in 0..<h {
            let fy = max(0, min(Float(h2 - 1), (Float(y) + 0.5) / 2 - 0.5))
            let y0 = Int(fy), y1 = min(h2 - 1, y0 + 1)
            let ty = fy - Float(y0)
            let row = y * w
            let r0 = y0 * w2, r1 = y1 * w2
            for x in 0..<w {
                let i = row + x
                let k = known[i]
                if k >= 1 { continue }
                let fx = max(0, min(Float(w2 - 1), (Float(x) + 0.5) / 2 - 0.5))
                let x0 = Int(fx), x1 = min(w2 - 1, x0 + 1)
                let tx = fx - Float(x0)
                let i00 = (r0 + x0) * 3, i01 = (r0 + x1) * 3
                let i10 = (r1 + x0) * 3, i11 = (r1 + x1) * 3
                let omk = 1 - k
                for c in 0..<3 {
                    let a = small[i00 + c] * (1 - tx) + small[i01 + c] * tx
                    let b = small[i10 + c] * (1 - tx) + small[i11 + c] * tx
                    rgb[i * 3 + c] = rgb[i * 3 + c] * k + (a * (1 - ty) + b * ty) * omk
                }
            }
        }
    }

    @inline(__always)
    private static func clampByte(_ v: Float) -> UInt8 {
        if v <= 0 { return 0 }
        if v >= 255 { return 255 }
        return UInt8(v.rounded())
    }

    /// Crops to the mask, softens its edge, and packs it as a CutoutImage with the rig moved along.
    private static func pack(_ rgb: [Float], _ mask: [UInt8], _ w: Int, _ h: Int, _ rig: Rig?) -> (cutout: CutoutImage, rig: Rig?)? {
        var x0 = w, y0 = h, x1 = -1, y1 = -1
        for i in 0..<mask.count {
            if mask[i] == 0 { continue }
            let x = i % w, y = i / w
            if x < x0 { x0 = x }
            if x > x1 { x1 = x }
            if y < y0 { y0 = y }
            if y > y1 { y1 = y }
        }
        if x1 - x0 < 8 || y1 - y0 < 8 { return nil }
        let m = 3
        x0 -= m; y0 -= m; x1 += m; y1 += m
        let cw = x1 - x0 + 1, ch = y1 - y0 + 1
        var out = [UInt8](repeating: 0, count: cw * ch * 4)
        for y in 0..<ch {
            let sy = y + y0
            let clY = max(0, min(h - 1, sy))
            for x in 0..<cw {
                let sx = x + x0
                var sum = 0
                for dy in -1...1 {
                    let py = sy + dy
                    if py < 0 || py >= h { continue }
                    let prow = py * w
                    for dx in -1...1 {
                        let px = sx + dx
                        if px >= 0 && px < w && mask[prow + px] != 0 {
                            sum += (dx == 0 && dy == 0) ? 4 : (dx == 0 || dy == 0) ? 2 : 1
                        }
                    }
                }
                let i = clY * w + max(0, min(w - 1, sx))
                let o = (y * cw + x) * 4
                out[o] = clampByte(rgb[i * 3])
                out[o + 1] = clampByte(rgb[i * 3 + 1])
                out[o + 2] = clampByte(rgb[i * 3 + 2])
                out[o + 3] = clampByte((Float(sum) / 16) * 255)
            }
        }
        let full = RGBAImage(width: cw, height: ch, pixels: out)
        let s = min(1.0, Double(maxCutout) / Double(max(cw, ch)))
        let rw = max(1, Int((Double(cw) * s).rounded())), rh = max(1, Int((Double(ch) * s).rounded()))
        let image = (rw == cw && rh == ch) ? full : full.resized(width: rw, height: rh)
        let preview = image.resized(width: image.width, height: image.height, background: UIColor.white.cgColor)

        let wf = Float(w), hf = Float(h), cwf = Float(cw), chf = Float(ch), x0f = Float(x0), y0f = Float(y0)
        func px(_ p: RigPoint) -> RigPoint {
            RigPoint(
                ((((p.x / 1000) * wf - x0f) / cwf) * 1000).rounded(),
                ((((p.y / 1000) * hf - y0f) / chf) * 1000).rounded()
            )
        }
        func bones(_ l: [RigBone]) -> [RigBone] { l.map { RigBone(from: px($0.from), to: px($0.to)) } }
        func spot(_ e: RigSpot) -> RigSpot { RigSpot(c: px(e.c), w: (e.w * wf) / cwf, h: (e.h * hf) / chf) }
        func mouthSpot(_ e: RigMouth) -> RigMouth { RigMouth(c: px(e.c), w: (e.w * wf) / cwf, h: (e.h * hf) / chf, open: e.open) }

        let movedRig = rig.map { r in
            Rig(
                eyes: r.eyes.map(spot),
                mouth: r.mouth.map(mouthSpot),
                neck: r.neck.map(px),
                arms: bones(r.arms),
                legs: bones(r.legs),
                wings: bones(r.wings),
                tails: bones(r.tails),
                floppy: bones(r.floppy)
            )
        }
        return (CutoutImage(image: image, preview: preview, aspect: cwf / chf), movedRig)
    }

    /// Gray-backed picture -> transparent cutout. Nil when there is nothing (or everything) left.
    static func cutoutFromLifted(_ src: RGBAImage, rig: Rig?, alive: Bool = true) -> (cutout: CutoutImage, rig: Rig?)? {
        let img = readPixels(src, maxSide: maxWork)
        let w = img.width, h = img.height, d = img.pixels
        let total = w * h, size = Float(max(w, h))

        // The backdrop's gray, measured along the border.
        var ring0: [Float] = [], ring1: [Float] = [], ring2: [Float] = []
        func sampleAt(_ x: Int, _ y: Int) {
            guard x >= 0 && x < w && y >= 0 && y < h else { return }
            let p = (y * w + x) * 4
            ring0.append(Float(d[p]))
            ring1.append(Float(d[p + 1]))
            ring2.append(Float(d[p + 2]))
        }
        for x in stride(from: 0, to: w, by: 2) {
            for y in [1, 4, h - 5, h - 2] { sampleAt(x, y) }
        }
        for y in stride(from: 0, to: h, by: 2) {
            for x in [1, 4, w - 5, w - 2] { sampleAt(x, y) }
        }
        let bg0 = median(ring0), bg1 = median(ring1), bg2 = median(ring2)
        let bgMax = max(bg0, bg1, bg2)

        var rgb = [Float](repeating: 0, count: total * 3)
        var grayish = [UInt8](repeating: 0, count: total)
        var backdrop = [UInt8](repeating: 0, count: total)
        var white = [UInt8](repeating: 0, count: total)
        for i in 0..<total {
            let r = Float(d[i * 4]), g = Float(d[i * 4 + 1]), b = Float(d[i * 4 + 2])
            rgb[i * 3] = r
            rgb[i * 3 + 1] = g
            rgb[i * 3 + 2] = b
            let off = max(abs(r - bg0), abs(g - bg1), abs(b - bg2))
            if off < 22 { grayish[i] = 1 }
            if off < 11 { backdrop[i] = 1 }
            let mn = min(r, g, b), mx = max(r, g, b)
            if mn > bgMax + 12 && mx - mn < 26 { white[i] = 1 }
        }
        let outside = floodFromEdge(grayish, w, h)

        // Thin white rim is the paper the drawing was "cut" from: peel it off.
        let rim = max(5, size * 0.026)
        let wide = dilate(erode(white, w, h, rim / 2), w, h, rim / 2 + 1.5)
        var peelable = [UInt8](repeating: 0, count: total)
        for i in 0..<total {
            if outside[i] != 0 || (white[i] != 0 && wide[i] == 0) || (grayish[i] != 0 && wide[i] == 0) {
                peelable[i] = 1
            }
        }
        let peeled = floodFromEdge(peelable, w, h)
        let fromGray = distanceTo(outside, w, h)
        var solid = [UInt8](repeating: 0, count: total)
        let rimLimit = rim * 1.3
        for i in 0..<total { solid[i] = (peeled[i] != 0 && fromGray[i] <= rimLimit) ? 0 : 1 }

        // Gray areas closed in by the drawing are real holes (wreath, gap inside a bent arm)...
        var enclosed = [UInt8](repeating: 0, count: total)
        for i in 0..<total where solid[i] != 0 && grayish[i] != 0 && outside[i] == 0 { enclosed[i] = 1 }
        let gaps = components(erode(enclosed, w, h, 1.5), w, h)
        var holes = [UInt8](repeating: 0, count: total)
        var holeArea = 0, solidArea = 0
        let holeMin = Float(total) * 0.0025
        for i in 0..<total {
            if solid[i] != 0 { solidArea += 1 }
            let id = Int(gaps.label[i])
            if id > 0 && Float(gaps.blobs[id - 1].area) > holeMin {
                holes[i] = 1
                holeArea += 1
            }
        }
        if holeArea > 0 {
            let all = dilate(holes, w, h, 2.5)
            // ...unless almost nothing but outline is left: then it was drawn hollow, so it is paper-white inside.
            let lineDrawing = Float(solidArea - holeArea) < Float(solidArea) * 0.34
            for i in 0..<total where all[i] != 0 && enclosed[i] != 0 {
                if lineDrawing {
                    rgb[i * 3] = 252; rgb[i * 3 + 1] = 252; rgb[i * 3 + 2] = 252
                    backdrop[i] = 0
                } else {
                    solid[i] = 0
                }
            }
        }

        // Close hairline gaps between strokes along the edge, then drop crumbs.
        let close = size * 0.007
        let closed = invert(dilate(invert(dilate(solid, w, h, close)), w, h, close))
        for i in 0..<total where closed[i] != 0 && holes[i] == 0 { solid[i] = 1 }
        let parts = components(solid, w, h)
        let largest = parts.blobs.reduce(0) { max($0, $1.area) }
        if Float(largest) < Float(total) * 0.01 || Float(largest) > Float(total) * 0.97 { return nil }
        let keep = parts.blobs.map { b in
            b.area == largest || (Float(b.area) > Float(largest) * 0.006 && !(b.touchesEdge && Float(b.area) < Float(largest) * 0.2))
        }
        for i in 0..<total {
            if solid[i] != 0 {
                let id = Int(parts.label[i])
                solid[i] = (id > 0 && keep[id - 1]) ? 1 : 0
            }
        }

        // A house or box drawn with loose, open lines has no inside yet: give it paper-white walls.
        var hollow = [UInt8](repeating: 0, count: total)
        if !alive {
            let reach = size * 0.1
            let walls = invert(dilate(invert(dilate(solid, w, h, reach)), w, h, reach))
            let body = invert(floodFromEdge(invert(walls), w, h))
            var solidCount = 0, bodyCount = 0
            for i in 0..<total { solidCount += Int(solid[i]); bodyCount += Int(body[i]) }
            if Float(solidCount) < Float(bodyCount) * 0.55 {
                for i in 0..<total {
                    if body[i] == 0 || (solid[i] != 0 && grayish[i] == 0) { continue }
                    hollow[i] = 1; solid[i] = 1
                    rgb[i * 3] = 252; rgb[i * 3 + 1] = 252; rgb[i * 3 + 2] = 252
                }
            }
        }

        // Pixels right at the edge are part gray: repaint them from just inside.
        let depth = distanceTo(invert(solid), w, h)
        var known = [Float](repeating: 0, count: total)
        for i in 0..<total {
            if solid[i] == 0 { continue }
            known[i] = depth[i] > 2.2 ? 1 : depth[i] > 1.2 ? 0.25 : 0.04
            if hollow[i] != 0 {
                known[i] = 1
            } else if outside[i] != 0 || backdrop[i] != 0 || (peeled[i] != 0 && grayish[i] != 0) {
                known[i] = 0
            }
        }
        fillUnknown(&rgb, known, w, h)
        return pack(rgb, solid, w, h, rig)
    }

    /// For wild scribbles: the child's real strokes, cut out of the photo as one soft blob of paper.
    static func cutoutFromScribble(_ src: RGBAImage) -> (cutout: CutoutImage, rig: Rig)? {
        let img = readPixels(src, maxSide: 640)
        let w = img.width, h = img.height, d = img.pixels
        let total = w * h, size = Float(max(w, h))
        let cell = max(8, Int((size / 24).rounded()))
        let gw = (w + cell - 1) / cell, gh = (h + cell - 1) / cell
        var paper = [Float](repeating: 0, count: total * 3)
        var paperKnown = [Float](repeating: 0, count: total)
        for gy in 0..<gh {
            for gx in 0..<gw {
                var px: [(Float, Float, Float, Float)] = []
                let yEnd = min(h, (gy + 1) * cell), xEnd = min(w, (gx + 1) * cell)
                for y in stride(from: gy * cell, to: yEnd, by: 2) {
                    for x in stride(from: gx * cell, to: xEnd, by: 2) {
                        let p = (y * w + x) * 4
                        let r = Float(d[p]), g = Float(d[p + 1]), b = Float(d[p + 2])
                        px.append((r, g, b, r + g + b))
                    }
                }
                guard !px.isEmpty else { continue }
                px.sort { $0.3 > $1.3 }
                let t = px[Int(Float(px.count) * 0.12)]
                let i = min(h - 1, gy * cell + (cell >> 1)) * w + min(w - 1, gx * cell + (cell >> 1))
                paper[i * 3] = t.0; paper[i * 3 + 1] = t.1; paper[i * 3 + 2] = t.2
                paperKnown[i] = 1
            }
        }
        fillUnknown(&paper, paperKnown, w, h)
        var rgb = [Float](repeating: 0, count: total * 3)
        var ink = [UInt8](repeating: 0, count: total)
        for i in 0..<total {
            var mx: Float = 0, mn: Float = 255
            for c in 0..<3 {
                let v = min(255, (Float(d[i * 4 + c]) / max(40, paper[i * 3 + c])) * 250)
                let p = max(0, min(255, 252 - (252 - v) * 1.35))
                rgb[i * 3 + c] = p
                mx = max(mx, p); mn = min(mn, p)
            }
            if mx < 205 || mx - mn > 34 { ink[i] = 1 }
        }
        let grown = dilate(ink, w, h, size * 0.022)
        let blob = erode(grown, w, h, size * 0.012)
        let rounded = dilate(erode(blob, w, h, size * 0.05), w, h, size * 0.055)
        let filled = invert(floodFromEdge(invert(rounded), w, h))
        let parts = components(filled, w, h)
        guard !parts.blobs.isEmpty else { return nil }
        var best = 0
        for i in parts.blobs.indices where parts.blobs[i].area > parts.blobs[best].area { best = i }
        if Float(parts.blobs[best].area) < Float(total) * 0.03 { return nil }
        let bestLabel = Int32(best + 1)
        let wf = Float(w), hf = Float(h)
        var mask = [UInt8](repeating: 0, count: total)
        for i in 0..<total where filled[i] != 0 && parts.label[i] == bestLabel {
            let x = (Float(i % w) / wf) * 2 - 1
            let y = (Float(i / w) / hf) * 2 - 1
            if powf(abs(x), 3.2) + powf(abs(y), 3.2) < 0.97 { mask[i] = 1 }
        }
        guard let packed = pack(rgb, mask, w, h, nil) else { return nil }
        return (packed.cutout, .empty)
    }

    /// Direct ink already has a white background. Preserve disconnected marks, including
    /// those right on the edge, and turn enclosed white regions into solid paper.
    static func cutoutFromSketch(_ src: RGBAImage) -> (cutout: CutoutImage, rig: Rig)? {
        let pad = 12, w = src.width + 24, h = src.height + 24
        var ink = [UInt8](repeating: 0, count: w * h)
        var rgb = [Float](repeating: 255, count: w * h * 3)
        var x0 = w, y0 = h, x1 = -1, y1 = -1
        for i in 0..<(src.width * src.height) {
            let p = 4 * i
            if src.pixels[p + 3] == 0 || min(src.pixels[p], src.pixels[p + 1], src.pixels[p + 2]) >= 235 { continue }
            let x = i % src.width, y = i / src.width, j = (y + pad) * w + x + pad
            x0 = min(x0, x); y0 = min(y0, y); x1 = max(x1, x); y1 = max(y1, y)
            ink[j] = 1
            for c in 0..<3 { rgb[3 * j + c] = Float(src.pixels[p + c]) }
        }
        guard x1 >= 0 else { return nil }
        let rim = max(4, min(10, Float(max(x1 - x0, y1 - y0)) * 0.015))
        let mask = invert(floodFromEdge(invert(dilate(ink, w, h, rim)), w, h))
        guard let cut = pack(rgb, mask, w, h, nil)?.cutout else { return nil }
        return (cut, sketchRig(cut.image))
    }

    /// Match the web's normalized 0–1000 eye, mouth and leg coordinates on the trimmed image.
    private static func sketchRig(_ image: RGBAImage) -> Rig {
        let mini = image.scaled(max: 224)
        let w = mini.width, h = mini.height
        let sx = 1000 / Float(w), sy = 1000 / Float(h)
        var dark = [UInt8](repeating: 0, count: w * h)
        for i in 0..<(w * h) {
            let p = i * 4
            if mini.pixels[p + 3] > 200 && max(mini.pixels[p], mini.pixels[p + 1], mini.pixels[p + 2]) < 116 {
                dark[i] = 1
            }
        }
        var rig = Rig.empty
        let blobs = components(dark, w, h).blobs.filter { $0.area >= 4 && !$0.touchesEdge }
        let marks: [RigSpot] = blobs.sorted { $0.area > $1.area }.prefix(36).map { b in
            let x = Float(b.x0 + b.x1 + 1) * sx / 2
            let y = Float(b.y0 + b.y1 + 1) * sy / 2
            return RigSpot(c: RigPoint(x, y), w: Float(b.x1 - b.x0 + 1) * sx, h: Float(b.y1 - b.y0 + 1) * sy)
        }
        let dots = marks.filter { e in
            e.c.y >= 100 && e.c.y <= 630 && e.c.x >= 90 && e.c.x <= 910 &&
            e.w <= 175 && e.h <= 210 && e.w / e.h >= 0.34 && e.w / e.h <= 2.2
        }
        var best = Float.infinity
        for a in dots {
            for b in dots {
                let dx = b.c.x - a.c.x, dy = abs(b.c.y - a.c.y), ratio = a.w * a.h / (b.w * b.h)
                if dx < 105 || dx > 610 || dy > min(80, dx * 0.25) || ratio < 0.33 || ratio > 3 { continue }
                let score = dy + abs(a.w - b.w) + abs(a.h - b.h) + abs(500 - (a.c.x + b.c.x) / 2) * 0.4
                if score < best { best = score; rig.eyes = [a, b] }
            }
        }
        if rig.eyes.count == 2 {
            let l = rig.eyes[0], r = rig.eyes[1], mid = (l.c.x + r.c.x) / 2, span = r.c.x - l.c.x
            let below = max(l.c.y + l.h / 2, r.c.y + r.h / 2)
            if let s = marks.first(where: { m in
                abs(mid - m.c.x) < span * 0.32 && m.c.y - m.h / 2 > below && m.c.y - below < 245 &&
                m.w >= span * 0.35 && m.w < span * 1.6 && m.h < 190 && m.w > m.h * 1.3
            }) {
                rig.mouth = RigMouth(c: s.c, w: s.w, h: s.h, open: false)
            }
        }
        func runs(_ y: Int) -> [Float] {
            var out = [Float](), x = 0
            while x < w {
                if mini.pixels[(y * w + x) * 4 + 3] < 150 { x += 1; continue }
                let start = x
                while x < w && mini.pixels[(y * w + x) * 4 + 3] >= 150 { x += 1 }
                if x - start >= 3 { out.append(Float(start + x) * sx / 2) }
            }
            return out
        }
        let feet = runs(h * 89 / 100), shins = runs(h * 79 / 100)
        if feet.count == 2 && shins.count == 2 && feet[1] - feet[0] > 120 &&
            (0..<2).allSatisfy({ abs(feet[$0] - shins[$0]) < 125 }) {
            rig.legs = (0..<2).map { RigBone(from: RigPoint(shins[$0], 695), to: RigPoint(feet[$0], 932)) }
        }
        return rig
    }
}

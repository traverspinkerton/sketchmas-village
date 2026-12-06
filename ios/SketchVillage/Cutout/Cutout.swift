import CoreGraphics
import Foundation
import UIKit

/// Port of src/cutout.ts: turns a photo of a drawing on paper into a clean,
/// transparent cutout (paper model → inkiness → threshold → close/fill →
/// keep main shapes → feather → crop).
enum Cutout {
    struct Analysis {
        var w: Int
        var h: Int
        /// Paper-normalized RGB 0...1, 3 floats per pixel.
        var norm: [Float]
        /// Inkiness 0...1 per pixel.
        var ink: [Float]
        var autoThreshold: Float
    }

    struct Result {
        /// Transparent cutout, max 512 px.
        var image: RGBAImage
        /// On white, max 384 px (sent to the namer).
        var preview: RGBAImage
        var aspect: Float
        var coverage: Float
        var crop: (x: Int, y: Int, w: Int, h: Int)
    }

    static let maxAnalysis = 640
    static let maxSource = 1440

    /// Draws a (possibly rotated) camera/photo image upright, at most `maxSize` px.
    static func loadForAnalysis(_ image: UIImage, maxSize: Int = maxSource) -> RGBAImage? {
        let size = image.size
        let s = min(1, CGFloat(maxSize) / max(size.width, size.height))
        let w = max(1, Int((size.width * s).rounded())), h = max(1, Int((size.height * s).rounded()))
        guard let ctx = RGBAImage.context(w, h) else { return nil }
        ctx.interpolationQuality = .high
        UIGraphicsPushContext(ctx)
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        image.draw(in: CGRect(x: 0, y: 0, width: w, height: h))
        UIGraphicsPopContext()
        return RGBAImage(context: ctx)
    }

    // MARK: Paper model

    static func fastBlur(_ src: [Float], _ w: Int, _ h: Int, _ r: Int) -> [Float] {
        var tmp = [Float](repeating: 0, count: w * h)
        var out = [Float](repeating: 0, count: w * h)
        for y in 0..<h {
            let row = y * w
            var s: Float = 0, c: Float = 0
            for x in 0..<min(w, r + 1) { s += src[row + x]; c += 1 }
            for x in 0..<w {
                tmp[row + x] = s / c
                let add = x + r + 1, rem = x - r
                if add < w { s += src[row + add]; c += 1 }
                if rem >= 0 { s -= src[row + rem]; c -= 1 }
            }
        }
        for x in 0..<w {
            var s: Float = 0, c: Float = 0
            for y in 0..<min(h, r + 1) { s += tmp[y * w + x]; c += 1 }
            for y in 0..<h {
                out[y * w + x] = s / c
                let add = y + r + 1, rem = y - r
                if add < h { s += tmp[add * w + x]; c += 1 }
                if rem >= 0 { s -= tmp[rem * w + x]; c -= 1 }
            }
        }
        return out
    }

    struct PaperModel {
        var tw: Int
        var th: Int
        var rgb: [Float]
        var sheet: [UInt8]?
    }

    static func findSheet(_ weight: [Float], _ tw: Int, _ th: Int) -> [UInt8]? {
        let cells = tw * th
        var label = [Int](repeating: -1, count: cells)
        var best = -1, bestSize = 0
        var stack: [Int] = []
        for start in 0..<cells where weight[start] != 0 && label[start] == -1 {
            var size = 0
            label[start] = start
            stack.append(start)
            while let t = stack.popLast() {
                size += 1
                let x = t % tw, y = t / tw
                func visit(_ u: Int) { if weight[u] != 0 && label[u] == -1 { label[u] = start; stack.append(u) } }
                if x > 0 { visit(t - 1) }
                if x < tw - 1 { visit(t + 1) }
                if y > 0 { visit(t - tw) }
                if y < th - 1 { visit(t + tw) }
            }
            if size > bestSize { bestSize = size; best = start }
        }
        if best < 0 || Double(bestSize) < Double(cells) * 0.12 { return nil }
        var sheet = [UInt8](repeating: 0, count: cells)
        for t in 0..<cells where label[t] == best { sheet[t] = 1 }
        var outside = [UInt8](repeating: 0, count: cells)
        func push(_ t: Int) { if outside[t] == 0 && sheet[t] == 0 { outside[t] = 1; stack.append(t) } }
        for x in 0..<tw { push(x); push((th - 1) * tw + x) }
        for y in 0..<th { push(y * tw); push(y * tw + tw - 1) }
        while let t = stack.popLast() {
            let x = t % tw, y = t / tw
            if x > 0 { push(t - 1) }
            if x < tw - 1 { push(t + 1) }
            if y > 0 { push(t - tw) }
            if y < th - 1 { push(t + tw) }
        }
        var inner = [UInt8](repeating: 0, count: cells)
        if th > 2 && tw > 2 {
            for y in 1..<(th - 1) {
                for x in 1..<(tw - 1) {
                    let t = y * tw + x
                    if outside[t] != 0 { continue }
                    if outside[t - 1] != 0 || outside[t + 1] != 0 || outside[t - tw] != 0 || outside[t + tw] != 0 { continue }
                    inner[t] = 1
                }
            }
        }
        return inner
    }

    static func fitPaper(_ img: RGBAImage) -> PaperModel {
        let W = img.width, H = img.height
        let d = img.pixels
        let q = max(1, Int((Double(max(W, H)) / 200).rounded()))
        let tw = (W + q - 1) / q, th = (H + q - 1) / q
        let cells = tw * th
        var cr = [Float](repeating: 0, count: cells), cg = cr, cb = cr
        var cl = [Float](repeating: -1, count: cells)
        for y in 0..<H {
            let ty = (y / q) * tw
            for x in 0..<W {
                let k = (y * W + x) * 4
                let r = Float(d[k]) / 255, g = Float(d[k + 1]) / 255, b = Float(d[k + 2]) / 255
                let l = 0.299 * r + 0.587 * g + 0.114 * b
                let t = ty + x / q
                if l > cl[t] { cl[t] = l; cr[t] = r; cg[t] = g; cb[t] = b }
            }
        }
        let sorted = cl.sorted()
        let bright = sorted[Int(Double(cells) * 0.9)]
        var weight = [Float](repeating: 0, count: cells)
        for t in 0..<cells {
            let mx = max(cr[t], cg[t], cb[t]), mn = min(cr[t], cg[t], cb[t])
            let sat = mx > 0 ? (mx - mn) / mx : 0
            weight[t] = cl[t] > bright * 0.6 && sat < 0.22 ? 1 : 0
        }
        var rgb = [Float](repeating: 0, count: cells * 3)
        let chans = [cr, cg, cb]
        var filled = [UInt8](repeating: 0, count: cells)
        let big = max(tw, th)
        for radius in [max(2, Int((Double(big) * 0.03).rounded())), Int((Double(big) * 0.12).rounded()), big] {
            let wsum = fastBlur(weight, tw, th, radius)
            let sums = chans.map { ch -> [Float] in
                var v = [Float](repeating: 0, count: cells)
                for t in 0..<cells { v[t] = ch[t] * weight[t] }
                return fastBlur(v, tw, th, radius)
            }
            for t in 0..<cells where filled[t] == 0 && wsum[t] >= 0.05 {
                for c in 0..<3 { rgb[t * 3 + c] = sums[c][t] / wsum[t] }
                filled[t] = 1
            }
        }
        for t in 0..<cells where filled[t] == 0 {
            let v = max(0.5, bright)
            rgb[t * 3] = v; rgb[t * 3 + 1] = v; rgb[t * 3 + 2] = v
        }
        for c in 0..<3 {
            var ch = [Float](repeating: 0, count: cells)
            for t in 0..<cells { ch[t] = rgb[t * 3 + c] }
            let sm = fastBlur(ch, tw, th, 2)
            for t in 0..<cells { rgb[t * 3 + c] = max(0.12, sm[t]) }
        }
        return PaperModel(tw: tw, th: th, rgb: rgb, sheet: findSheet(weight, tw, th))
    }

    @inline(__always)
    static func paperAt(_ p: PaperModel, _ fx: Float, _ fy: Float) -> SIMD3<Float> {
        let x = min(Float(p.tw - 1), max(0, fx - 0.5)), y = min(Float(p.th - 1), max(0, fy - 0.5))
        let x0 = Int(x), y0 = Int(y)
        let x1 = min(p.tw - 1, x0 + 1), y1 = min(p.th - 1, y0 + 1)
        let ax = x - Float(x0), ay = y - Float(y0)
        var out = SIMD3<Float>(0, 0, 0)
        for c in 0..<3 {
            let a = p.rgb[(y0 * p.tw + x0) * 3 + c], b = p.rgb[(y0 * p.tw + x1) * 3 + c]
            let d = p.rgb[(y1 * p.tw + x0) * 3 + c], e = p.rgb[(y1 * p.tw + x1) * 3 + c]
            out[c] = (a * (1 - ax) + b * ax) * (1 - ay) + (d * (1 - ax) + e * ax) * ay
        }
        return out
    }

    // MARK: Analysis

    static func otsu(_ values: [Float]) -> Float {
        let bins = 128
        var hist = [Double](repeating: 0, count: bins)
        for v in values { hist[min(bins - 1, max(0, Int((v * Float(bins)).rounded(.down))))] += 1 }
        let total = Double(values.count)
        var sum = 0.0
        for i in 0..<bins { sum += Double(i) * hist[i] }
        var sumB = 0.0, wB = 0.0, best = 0.0, bestT = 0
        for t in 0..<bins {
            wB += hist[t]
            if wB == 0 { continue }
            let wF = total - wB
            if wF == 0 { break }
            sumB += Double(t) * hist[t]
            let mB = sumB / wB, mF = (sum - sumB) / wF
            let between = wB * wF * (mB - mF) * (mB - mF)
            if between > best { best = between; bestT = t }
        }
        return (Float(bestT) + 0.5) / Float(bins)
    }

    static func analyze(_ img: RGBAImage) -> Analysis {
        let W = img.width, H = img.height
        let data = img.pixels
        let paper = fitPaper(img)
        let q = max(Float(W) / Float(paper.tw), Float(H) / Float(paper.th))
        let scale = min(1, Float(maxAnalysis) / Float(max(W, H)))
        let w = max(1, Int((Float(W) * scale).rounded())), h = max(1, Int((Float(H) * scale).rounded()))
        let n = w * h
        var sum = [Float](repeating: 0, count: n * 3)
        var count = [Float](repeating: 0, count: n)
        var dark = [Float](repeating: 0, count: n)
        for y in 0..<H {
            let ay = min(h - 1, (y * h) / H)
            var lastCell = -1
            var bgL: Float = 1
            for x in 0..<W {
                let cell = Int(Float(x) / q)
                if cell != lastCell {
                    let bg = paperAt(paper, (Float(x) + 0.5) / q, (Float(y) + 0.5) / q)
                    bgL = 0.299 * bg.x + 0.587 * bg.y + 0.114 * bg.z
                    lastCell = cell
                }
                let k = (y * W + x) * 4
                let r = Float(data[k]) / 255, g = Float(data[k + 1]) / 255, b = Float(data[k + 2]) / 255
                let i = ay * w + min(w - 1, (x * w) / W)
                sum[i * 3] += r; sum[i * 3 + 1] += g; sum[i * 3 + 2] += b
                count[i] += 1
                let l = 0.299 * r + 0.587 * g + 0.114 * b
                let dd = (bgL - l) / bgL
                if dd > dark[i] { dark[i] = dd }
            }
        }
        var norm = [Float](repeating: 0, count: n * 3)
        var chroma = [Float](repeating: 0, count: n)
        var lumInk = [Float](repeating: 0, count: n)
        let lw: [Float] = [0.299, 0.587, 0.114]
        for y in 0..<h {
            for x in 0..<w {
                let i = y * w + x
                let bg = paperAt(paper, (Float(x) + 0.5) * Float(W) / Float(w) / q, (Float(y) + 0.5) * Float(H) / Float(h) / q)
                var mx: Float = 0, mn: Float = 1, lum: Float = 0
                for c in 0..<3 {
                    let v = min(1, sum[i * 3 + c] / max(1, count[i]) / bg[c])
                    norm[i * 3 + c] = v
                    mx = max(mx, v); mn = min(mn, v)
                    lum += v * lw[c]
                }
                chroma[i] = mx - mn
                lumInk[i] = 1 - lum
            }
        }
        let chromaSm = fastBlur(chroma, w, h, 1)
        var ink = [Float](repeating: 0, count: n)
        for y in 0..<h {
            for x in 0..<w {
                let i = y * w + x
                if let sheet = paper.sheet {
                    let tx = min(paper.tw - 1, Int((Float(x) + 0.5) * Float(W) / Float(w) / q))
                    let ty = min(paper.th - 1, Int((Float(y) + 0.5) * Float(H) / Float(h) / q))
                    if sheet[ty * paper.tw + tx] == 0 { continue }
                }
                ink[i] = min(1, max(0, dark[i] * 0.9, lumInk[i], chromaSm[i] * 1.3))
            }
        }
        let autoThreshold = min(0.32, max(0.14, otsu(ink) * 0.8))
        return Analysis(w: w, h: h, norm: norm, ink: ink, autoThreshold: autoThreshold)
    }

    // MARK: Morphology

    static func morph(_ mask: [UInt8], _ w: Int, _ h: Int, _ r: Int, dilate: Bool) -> [UInt8] {
        var tmp = [UInt8](repeating: 0, count: w * h)
        var out = [UInt8](repeating: 0, count: w * h)
        let hit: UInt8 = dilate ? 1 : 0
        let outsideV: UInt8 = dilate ? 0 : 1
        for y in 0..<h {
            for x in 0..<w {
                var v = outsideV
                for d in -r...r {
                    let xx = x + d
                    let m = xx < 0 || xx >= w ? outsideV : mask[y * w + xx]
                    if m == hit { v = hit; break }
                }
                tmp[y * w + x] = v
            }
        }
        for y in 0..<h {
            for x in 0..<w {
                var v = outsideV
                for d in -r...r {
                    let yy = y + d
                    let m = yy < 0 || yy >= h ? outsideV : tmp[yy * w + x]
                    if m == hit { v = hit; break }
                }
                out[y * w + x] = v
            }
        }
        return out
    }

    static func boxBlur(_ src: [Float], _ w: Int, _ h: Int, _ r: Int) -> [Float] {
        var tmp = [Float](repeating: 0, count: w * h)
        var out = [Float](repeating: 0, count: w * h)
        for y in 0..<h {
            for x in 0..<w {
                var s: Float = 0, c: Float = 0
                for d in -r...r { let xx = x + d; if xx >= 0 && xx < w { s += src[y * w + xx]; c += 1 } }
                tmp[y * w + x] = s / c
            }
        }
        for y in 0..<h {
            for x in 0..<w {
                var s: Float = 0, c: Float = 0
                for d in -r...r { let yy = y + d; if yy >= 0 && yy < h { s += tmp[yy * w + x]; c += 1 } }
                out[y * w + x] = s / c
            }
        }
        return out
    }

    static func fillEnclosed(_ mask: [UInt8], _ w: Int, _ h: Int) -> [UInt8] {
        var outside = [UInt8](repeating: 0, count: w * h)
        var stack: [Int] = []
        func push(_ i: Int) { if outside[i] == 0 && mask[i] == 0 { outside[i] = 1; stack.append(i) } }
        for x in 0..<w { push(x); push((h - 1) * w + x) }
        for y in 0..<h { push(y * w); push(y * w + w - 1) }
        while let i = stack.popLast() {
            let x = i % w, y = i / w
            if x > 0 { push(i - 1) }
            if x < w - 1 { push(i + 1) }
            if y > 0 { push(i - w) }
            if y < h - 1 { push(i + w) }
        }
        return outside.map { $0 != 0 ? 0 : 1 }
    }

    static func keepMainComponents(_ obj: [UInt8], _ w: Int, _ h: Int, minRelative: Float = 0.08) -> (mask: [UInt8], largest: Int) {
        let n = w * h
        var label = [Int](repeating: -1, count: n)
        var sizes: [Int] = []
        var stack: [Int] = []
        for start in 0..<n where obj[start] != 0 && label[start] == -1 {
            let id = sizes.count
            var size = 0
            label[start] = id
            stack.append(start)
            while let i = stack.popLast() {
                size += 1
                let x = i % w, y = i / w
                func visit(_ j: Int) { if obj[j] != 0 && label[j] == -1 { label[j] = id; stack.append(j) } }
                if x > 0 { visit(i - 1) }
                if x < w - 1 { visit(i + 1) }
                if y > 0 { visit(i - w) }
                if y < h - 1 { visit(i + w) }
            }
            sizes.append(size)
        }
        let largest = sizes.max() ?? 0
        let minKeep = max(Float(largest) * minRelative, Float(n) * 0.002)
        var mask = [UInt8](repeating: 0, count: n)
        for i in 0..<n where label[i] >= 0 && Float(sizes[label[i]]) >= minKeep { mask[i] = 1 }
        return (mask, largest)
    }

    static func dropSpecks(_ mask: [UInt8], _ w: Int, _ h: Int, minArea: Int) -> [UInt8] {
        let n = w * h
        var seen = [UInt8](repeating: 0, count: n)
        var out = [UInt8](repeating: 0, count: n)
        var stack: [Int] = []
        var comp: [Int] = []
        for start in 0..<n where mask[start] != 0 && seen[start] == 0 {
            seen[start] = 1
            stack.append(start)
            comp.removeAll(keepingCapacity: true)
            while let i = stack.popLast() {
                comp.append(i)
                let x = i % w, y = i / w
                for dy in -1...1 {
                    let yy = y + dy
                    if yy < 0 || yy >= h { continue }
                    for dx in -1...1 {
                        let xx = x + dx
                        if xx < 0 || xx >= w { continue }
                        let j = yy * w + xx
                        if mask[j] != 0 && seen[j] == 0 { seen[j] = 1; stack.append(j) }
                    }
                }
            }
            if comp.count >= minArea { for i in comp { out[i] = 1 } }
        }
        return out
    }

    static func dropEdgeClutter(_ mask: [UInt8], _ w: Int, _ h: Int) -> [UInt8] {
        let n = w * h
        var label = [Int](repeating: -1, count: n)
        var sizes: [Int] = [], touches: [Bool] = []
        var stack: [Int] = []
        for start in 0..<n where mask[start] != 0 && label[start] == -1 {
            let id = sizes.count
            var size = 0, edge = false
            label[start] = id
            stack.append(start)
            while let i = stack.popLast() {
                size += 1
                let x = i % w, y = i / w
                if x == 0 || y == 0 || x == w - 1 || y == h - 1 { edge = true }
                if x > 0 && mask[i - 1] != 0 && label[i - 1] == -1 { label[i - 1] = id; stack.append(i - 1) }
                if x < w - 1 && mask[i + 1] != 0 && label[i + 1] == -1 { label[i + 1] = id; stack.append(i + 1) }
                if y > 0 && mask[i - w] != 0 && label[i - w] == -1 { label[i - w] = id; stack.append(i - w) }
                if y < h - 1 && mask[i + w] != 0 && label[i + w] == -1 { label[i + w] = id; stack.append(i + w) }
            }
            sizes.append(size)
            touches.append(edge)
        }
        guard let largest = sizes.max() else { return mask }
        var out = [UInt8](repeating: 0, count: n)
        for i in 0..<n {
            let id = label[i]
            if id < 0 { continue }
            if !touches[id] || sizes[id] == largest || Float(sizes[id]) >= Float(largest) * 0.4 { out[i] = 1 }
        }
        return out
    }

    /// buildFilledMask(): closed, speck-filtered, enclosed-filled drawing mask.
    static func buildFilledMask(_ a: Analysis, threshold: Float, erased: [UInt8]? = nil) -> [UInt8] {
        let w = a.w, h = a.h, n = w * h
        var mask = [UInt8](repeating: 0, count: n)
        for i in 0..<n { mask[i] = a.ink[i] > threshold && (erased?[i] ?? 0) == 0 ? 1 : 0 }
        let dim = min(w, h)
        let rSmall = max(1, Int((Float(dim) / 220).rounded()))
        mask = morph(morph(mask, w, h, rSmall, dilate: true), w, h, rSmall, dilate: false)
        mask = dropSpecks(mask, w, h, minArea: max(6, Int((Float(n) * 0.00012).rounded())))
        if let erased { for i in 0..<n where erased[i] != 0 { mask[i] = 0 } }
        mask = dropEdgeClutter(mask, w, h)
        let filledSmall = fillEnclosed(mask, w, h)
        let rBig = max(rSmall + 1, Int((Float(dim) / 70).rounded()))
        let bridged = morph(morph(mask, w, h, rBig, dilate: true), w, h, rBig, dilate: false)
        let filledBig = fillEnclosed(bridged, w, h)
        let interiors = morph(morph(filledBig, w, h, rBig, dilate: false), w, h, rBig, dilate: true)
        var filled = [UInt8](repeating: 0, count: n)
        for i in 0..<n { filled[i] = filledSmall[i] != 0 || (interiors[i] != 0 && filledBig[i] != 0) ? 1 : 0 }
        if let erased { for i in 0..<n where erased[i] != 0 { filled[i] = 0 } }
        return filled
    }

    /// makeCutout()
    static func makeCutout(_ a: Analysis, threshold: Float, erased: [UInt8]? = nil) -> Result? {
        let w = a.w, h = a.h, n = w * h
        let filled = buildFilledMask(a, threshold: threshold, erased: erased)
        let (main, largest) = keepMainComponents(filled, w, h, minRelative: 0.08)
        if Float(largest) < Float(n) * 0.004 { return nil }
        let f = main.map { Float($0) }
        let blurred = boxBlur(boxBlur(f, w, h, 2), w, h, 1)
        var alpha = [Float](repeating: 0, count: n)
        var coverage = 0
        var minX = w, minY = h, maxX = -1, maxY = -1
        for y in 0..<h {
            for x in 0..<w {
                let i = y * w + x
                let t = min(1, max(0, (blurred[i] - 0.3) / 0.4))
                let s = t * t * (3 - 2 * t)
                alpha[i] = s
                if s > 0.5 { coverage += 1 }
                if s > 0.02 { minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y) }
            }
        }
        if maxX < 0 { return nil }
        let pad = 3
        minX = max(0, minX - pad); minY = max(0, minY - pad)
        maxX = min(w - 1, maxX + pad); maxY = min(h - 1, maxY + pad)
        let cw = maxX - minX + 1, ch = maxY - minY + 1
        var px = [UInt8](repeating: 0, count: cw * ch * 4)
        func q(_ v: Float, _ s: Float) -> UInt8 { UInt8((min(1, max(0, v)) * s).rounded()) }
        for y in 0..<ch {
            for x in 0..<cw {
                let i = (y + minY) * w + (x + minX)
                let o = (y * cw + x) * 4
                var rr = powf(a.norm[i * 3], 1.15), gg = powf(a.norm[i * 3 + 1], 1.15), bb = powf(a.norm[i * 3 + 2], 1.15)
                let l = 0.299 * rr + 0.587 * gg + 0.114 * bb
                rr = l + (rr - l) * 1.3; gg = l + (gg - l) * 1.3; bb = l + (bb - l) * 1.3
                px[o] = q(rr, 255); px[o + 1] = q(gg, 252); px[o + 2] = q(bb, 246)
                px[o + 3] = UInt8((alpha[i] * 255).rounded())
            }
        }
        let full = RGBAImage(width: cw, height: ch, pixels: px)
        return Result(image: full.scaled(max: 512), preview: full.scaled(max: 384, background: UIColor.white.cgColor),
                      aspect: Float(cw) / Float(ch), coverage: Float(coverage) / Float(n), crop: (minX, minY, cw, ch))
    }

    /// cutoutFromPolished(): flood-fills the white background of an AI-polished drawing.
    static func fromPolished(_ src: RGBAImage) -> Result? {
        let img = src.scaled(max: 512, background: UIColor.white.cgColor)
        let w = img.width, h = img.height, n = w * h
        let d = img.pixels
        func isPaper(_ i: Int) -> Bool {
            let r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2]
            return min(r, g, b) > 226 && Int(max(r, g, b)) - Int(min(r, g, b)) < 26
        }
        var bg = [UInt8](repeating: 0, count: n)
        var stack: [Int] = []
        func seed(_ i: Int) { if bg[i] == 0 && isPaper(i) { bg[i] = 1; stack.append(i) } }
        for x in 0..<w { seed(x); seed((h - 1) * w + x) }
        for y in 0..<h { seed(y * w); seed(y * w + w - 1) }
        while let i = stack.popLast() {
            let x = i % w, y = i / w
            if x > 0 { seed(i - 1) }
            if x < w - 1 { seed(i + 1) }
            if y > 0 { seed(i - w) }
            if y < h - 1 { seed(i + w) }
        }
        let obj = bg.map { $0 != 0 ? UInt8(0) : 1 }
        let (mask, largest) = keepMainComponents(obj, w, h, minRelative: 0.03)
        if Float(largest) < Float(n) * 0.02 { return nil }
        let blurred = boxBlur(mask.map { Float($0) }, w, h, 1)
        var minX = w, minY = h, maxX = -1, maxY = -1, coverage = 0
        var out = d
        for y in 0..<h {
            for x in 0..<w {
                let i = y * w + x
                let a = min(1, max(0, (blurred[i] - 0.25) / 0.5))
                if a > 0.5 { coverage += 1 }
                if a > 0.02 { minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y) }
                out[i * 4 + 3] = UInt8((a * 255).rounded())
            }
        }
        if maxX < 0 || Float(coverage) > Float(n) * 0.9 { return nil }
        let pad = 3
        minX = max(0, minX - pad); minY = max(0, minY - pad)
        maxX = min(w - 1, maxX + pad); maxY = min(h - 1, maxY + pad)
        let cw = maxX - minX + 1, ch = maxY - minY + 1
        var px = [UInt8](repeating: 0, count: cw * ch * 4)
        for y in 0..<ch {
            let s = ((y + minY) * w + minX) * 4
            px.replaceSubrange((y * cw * 4)..<((y + 1) * cw * 4), with: out[s..<(s + cw * 4)])
        }
        let full = RGBAImage(width: cw, height: ch, pixels: px)
        return Result(image: full.scaled(max: 512), preview: full.scaled(max: 384, background: UIColor.white.cgColor),
                      aspect: Float(cw) / Float(ch), coverage: Float(coverage) / Float(n), crop: (minX, minY, cw, ch))
    }

    /// encodeCutoutBlobs(): PNG + JPEG preview, both under `maxBytes`.
    static func encode(_ cut: Result, maxBytes: Int = 1_500_000) throws -> (image: Data, preview: Data) {
        guard var image = cut.image.pngData() else { throw APIError.transport("Could not encode the drawing.") }
        for dim in [384, 288, 220] where image.count > maxBytes {
            image = cut.image.scaled(max: dim).pngData() ?? image
        }
        if image.count > maxBytes { throw APIError.transport("Drawing image is too large to upload.") }
        var preview = cut.preview.jpegData(quality: 0.85) ?? Data()
        if preview.count > maxBytes { preview = cut.preview.jpegData(quality: 0.65) ?? preview }
        if preview.count > maxBytes { preview = cut.preview.scaled(max: 256, background: UIColor.white.cgColor).jpegData(quality: 0.7) ?? preview }
        if preview.count > maxBytes || preview.isEmpty { throw APIError.transport("Drawing preview is too large to upload.") }
        return (image, preview)
    }
}

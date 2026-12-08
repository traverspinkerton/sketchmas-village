import CoreGraphics
import Foundation
import simd

/// Port of src/puppet.ts: gives a cut-out drawing a soft, rounded body with real joints.
/// Built completely off the main thread; skin() updates positions, quats and outline normals in place.

enum BoneRole: String, Equatable {
    case body, head, arm, leg, wing, tail, floppy
}

final class Bone {
    let role: BoneRole
    let parent: Int
    /// Joint and unit direction/length in body space (height 1, feet at y 0, centred on x).
    let x: Float
    let y: Float
    let dx: Float
    let dy: Float
    let length: Float
    /// 0 = glued along the body, 1 = free to swing.
    var freedom: Float = 1
    /// -1 viewer's left, 1 viewer's right.
    let side: Float
    /// Order among bones of the same role, left to right.
    var order: Int = 0
    /// Smoothed pose angles actually drawn.
    var _turn: Float = 0
    var _fold: Float = 0
    /// 3x4 row-major skinning matrix.
    var m: [Float] = [Float](repeating: 0, count: 12)

    init(role: BoneRole, parent: Int, x: Float, y: Float, dx: Float, dy: Float, length: Float, side: Float) {
        self.role = role
        self.parent = parent
        self.x = x
        self.y = y
        self.dx = dx
        self.dy = dy
        self.length = length
        self.side = side
    }
}

struct FaceWarp {
    var index: [UInt32]
    var shift: [Float]
}

struct PuppetMouth {
    var x: Float
    var y: Float
    var z: Float
    var w: Float
    var h: Float
    var open: Bool
}

struct PuppetFaceSpot {
    var x: Float
    var y: Float
    var z: Float
    var r: Float
}

struct PuppetOptions {
    var facing: String
    /// Grid cells along the longest side.
    var resolution: Int
    var textureSize: Int
}

final class Puppet {
    /// Initial/live vertex streams ready for Filament (re-uploaded on skin()).
    var positions: [Float]
    /// Packed tangent frames (short4 normalized, 4 Int16 per vertex).
    var quats: [Int16]
    /// xyz = normal, w = 0, for the ink outline (custom2).
    var outline: [Float]
    let uvs: [Float]
    let indices: [UInt32]
    let pad: Float
    let texture: RGBAImage
    let hasBack: Bool
    let aspect: Float
    /// Deepest front half-thickness.
    let depth: Float
    let bones: [Bone]
    let rest: [Float]
    let restNormal: [Float]
    let boneA: [UInt8]
    let boneB: [UInt8]
    let weightA: [Float]
    let eyes: FaceWarp?
    let jaw: FaceWarp?
    let mouth: PuppetMouth?
    let faceSpot: PuppetFaceSpot
    let dominant: SIMD3<Float>
    let boxCenter: SIMD3<Float>
    let boxHalfExtent: SIMD3<Float>
    var version: Int = 1

    /// Pose inputs, set by Actor each frame.
    var blink: Float = 0
    var jawOpen: Float = 0
    var bend: Float = 0

    var vertexCount: Int { weightA.count }

    private var localMatrix = [Float](repeating: 0, count: 12)
    private var boneMats = [Float]()

    init(
        positions: [Float], quats: [Int16], outline: [Float], uvs: [Float], indices: [UInt32],
        pad: Float, texture: RGBAImage, hasBack: Bool, aspect: Float, depth: Float,
        bones: [Bone], rest: [Float], restNormal: [Float],
        boneA: [UInt8], boneB: [UInt8], weightA: [Float],
        eyes: FaceWarp?, jaw: FaceWarp?, mouth: PuppetMouth?, faceSpot: PuppetFaceSpot,
        dominant: SIMD3<Float>, boxCenter: SIMD3<Float>, boxHalfExtent: SIMD3<Float>
    ) {
        self.positions = positions
        self.quats = quats
        self.outline = outline
        self.uvs = uvs
        self.indices = indices
        self.pad = pad
        self.texture = texture
        self.hasBack = hasBack
        self.aspect = aspect
        self.depth = depth
        self.bones = bones
        self.rest = rest
        self.restNormal = restNormal
        self.boneA = boneA
        self.boneB = boneB
        self.weightA = weightA
        self.eyes = eyes
        self.jaw = jaw
        self.mouth = mouth
        self.faceSpot = faceSpot
        self.dominant = dominant
        self.boxCenter = boxCenter
        self.boxHalfExtent = boxHalfExtent
    }

    /// Builds initial GeoData for uploading to SVRenderer.
    func initialGeoData(origin: SIMD2<Float>) -> GeoData {
        let n = vertexCount
        let cols = [Float](repeating: 1, count: n * 4)
        var c0 = [Float](repeating: 1, count: n * 4)
        var c1 = [Float](repeating: 0, count: n * 4)
        for i in 0..<n {
            c0[i * 4] = rest[i * 3]
            c0[i * 4 + 1] = rest[i * 3 + 1]
            c0[i * 4 + 2] = rest[i * 3 + 2]
            c1[i * 4] = origin.x
            c1[i * 4 + 1] = origin.y
            c1[i * 4 + 3] = 1
        }
        return GeoData(positions: positions, normals: restNormal, colors: cols, uvs: uvs, c0: c0, c1: c1, c2: outline, indices: indices)
    }

    // -------------------------------------------------------------------------
    // Colour correction tables (DIM / KEEP / undoVillageLight in src/puppet.ts)

    private static let dimTable: [Float] = (0..<256).map { v in
        if v == 0 { return 1 }
        let x = Float(v) / 255
        return 1 - (240 * powf(x, 2.5) * (1 - x)) / Float(v)
    }

    private static let keepTable: [Float] = (0..<256).map { v in
        let x = Float(v) / 255
        return 1 - 0.56 * sqrtf(x * (1 - x))
    }

    @inline(__always)
    static func undoVillageLight(_ r: Float, _ g: Float, _ b: Float) -> (UInt8, UInt8, UInt8) {
        let v = max(0, min(255, Int(max(r, g, b))))
        let dim = dimTable[v], keep = keepTable[v]
        let l = (0.299 * r + 0.587 * g + 0.114 * b) * (1 - keep)
        func clampB(_ x: Float) -> UInt8 {
            if x <= 0 { return 0 }
            if x >= 255 { return 255 }
            return UInt8(x.rounded())
        }
        return (clampB((r * keep + l) * dim), clampB((g * keep + l) * dim), clampB((b * keep + l) * dim))
    }

    // -------------------------------------------------------------------------
    // Build (safe to run off the main thread)

    private static let PAD = 3
    private static let SUB = 4

    @inline(__always)
    private static func clamp(_ v: Float, _ lo: Float, _ hi: Float) -> Float { max(lo, min(hi, v)) }

    private static func readMask(_ image: RGBAImage, gw: Int, gh: Int) -> (mask: [UInt8], W: Int, H: Int) {
        let W = (gw + PAD * 2) * SUB, H = (gh + PAD * 2) * SUB
        let total = W * H
        var raw = [UInt8](repeating: 0, count: total)
        if let cg = image.cgImage(), let ctx = RGBAImage.context(W, H) {
            ctx.interpolationQuality = .high
            // Symmetric padding means bottom-left and top-left drawing align identically.
            ctx.draw(cg, in: CGRect(x: PAD * SUB, y: PAD * SUB, width: gw * SUB, height: gh * SUB))
            let img = RGBAImage(context: ctx)
            for i in 0..<total where img.pixels[i * 4 + 3] > 110 { raw[i] = 1 }
        }
        let core = Lift.dilate(Lift.erode(raw, W, H, Float(SUB) * 1.05), W, H, Float(SUB) * 1.35)
        var thin = [UInt8](repeating: 0, count: total)
        for i in 0..<total where raw[i] != 0 && core[i] == 0 { thin[i] = 1 }
        let parts = Lift.components(thin, W, H)
        let span = Float(max(gw, gh) * SUB)
        let minLimb = span * 0.055
        var limb = [UInt8](repeating: 0, count: total)
        var mask = [UInt8](repeating: 0, count: total)
        for i in 0..<total where raw[i] != 0 {
            let id = Int(parts.label[i])
            if id == 0 {
                mask[i] = 1
                continue
            }
            let b = parts.blobs[id - 1]
            if hypotf(Float(b.x1 - b.x0), Float(b.y1 - b.y0)) > minLimb { limb[i] = 1 }
        }
        let fat = Lift.dilate(limb, W, H, Float(SUB) * 1.15)
        var any = false
        for i in 0..<total {
            if fat[i] != 0 { mask[i] = 1 }
            if mask[i] == 1 { any = true }
        }
        return (any ? mask : raw, W, H)
    }

    private static func convexHull(_ points: [(Float, Float)]) -> [(Float, Float)] {
        let p = points.sorted { $0.0 != $1.0 ? $0.0 < $1.0 : $0.1 < $1.1 }
        func cross(_ o: (Float, Float), _ a: (Float, Float), _ b: (Float, Float)) -> Float {
            (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0)
        }
        func half(_ pts: [(Float, Float)]) -> [(Float, Float)] {
            var out: [(Float, Float)] = []
            for q in pts {
                while out.count >= 2 && cross(out[out.count - 2], out[out.count - 1], q) <= 0 { out.removeLast() }
                out.append(q)
            }
            if !out.isEmpty { out.removeLast() }
            return out
        }
        return half(p) + half(Array(p.reversed()))
    }

    private static func puppetTexture(_ image: RGBAImage, rig: Rig, opts: PuppetOptions) -> (texture: RGBAImage, hasBack: Bool, dominant: SIMD3<Float>) {
        let s = min(1.0, Double(opts.textureSize) / Double(max(1, image.width, image.height)))
        let w = max(4, Int((Double(image.width) * s).rounded()))
        let h = max(4, Int((Double(image.height) * s).rounded()))
        let hasBack = opts.facing == "front" && (!rig.eyes.isEmpty || rig.mouth != nil)
        let resized = (w == image.width && h == image.height) ? image : image.resized(width: w, height: h)
        let d = resized.pixels
        let wh = w * h
        var rgb = [Float](repeating: 0, count: wh * 3)
        var known = [Float](repeating: 0, count: wh)
        var sr: Float = 0, sg: Float = 0, sb: Float = 0, sn: Float = 1e-6
        for i in 0..<wh {
            let r = Float(d[i * 4]), g = Float(d[i * 4 + 1]), b = Float(d[i * 4 + 2]), a = Float(d[i * 4 + 3]) / 255
            rgb[i * 3] = r; rgb[i * 3 + 1] = g; rgb[i * 3 + 2] = b
            known[i] = a > 0.95 ? 1 : a > 0.5 ? 0.15 : 0
            let chroma = a * (max(r, g, b) - min(r, g, b))
            if chroma > 30 {
                sr += r * chroma; sg += g * chroma; sb += b * chroma; sn += chroma
            }
        }
        // Let interior colour run over the drawn outline on chunky parts so seams don't smear black.
        do {
            let q = max(1, Int((Double(max(w, h)) / 210).rounded()))
            let mw = (w + q - 1) / q + 2, mh = (h + q - 1) / q + 2
            let size = Float(max(mw, mh)), band = size * 0.034
            var solid = [UInt8](repeating: 0, count: mw * mh)
            for y in 0..<(mh - 2) {
                let sy = min(h - 1, y * q + (q >> 1))
                for x in 0..<(mw - 2) {
                    let sx = min(w - 1, x * q + (q >> 1))
                    solid[(y + 1) * mw + x + 1] = known[sy * w + sx] > 0 ? 1 : 0
                }
            }
            let depth = Lift.distanceTo(Lift.invert(solid), mw, mh)
            let chunky = Lift.dilate(Lift.erode(solid, mw, mh, size * 0.042), mw, mh, size * 0.047)
            for i in 0..<wh {
                if known[i] == 0 { continue }
                let j = ((i / w) / q + 1) * mw + ((i % w) / q) + 1
                if chunky[j] == 0 || depth[j] > band { continue }
                let r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2]
                let l = 0.299 * r + 0.587 * g + 0.114 * b
                if l < 150 && max(r, g, b) - min(r, g, b) < 70 {
                    known[i] = l < 120 ? 0 : 0.03
                } else if depth[j] < band * 0.45 {
                    known[i] = min(known[i], 0.12)
                }
            }
        }

        var front = rgb
        Lift.fillUnknown(&front, known, w, h)
        let outW = hasBack ? w * 2 : w
        var outPixels = [UInt8](repeating: 255, count: outW * h * 4)

        func writeTile(_ src: [Float], xOffset: Int) {
            for y in 0..<h {
                for x in 0..<w {
                    let i = y * w + x
                    let (rr, gg, bb) = undoVillageLight(src[i * 3], src[i * 3 + 1], src[i * 3 + 2])
                    let o = (y * outW + x + xOffset) * 4
                    outPixels[o] = rr; outPixels[o + 1] = gg; outPixels[o + 2] = bb; outPixels[o + 3] = 255
                }
            }
        }
        writeTile(front, xOffset: 0)

        if hasBack {
            // Paint the back of the head from hair/hat/fur colours around the face + crayon strokes.
            let wf = Float(w), hf = Float(h)
            var spots: [(x: Float, y: Float, rx: Float, ry: Float)] = rig.eyes.map {
                (($0.c.x / 1000) * wf, ($0.c.y / 1000) * hf, max(5, ($0.w / 2000) * wf * 1.75), max(5, ($0.h / 2000) * hf * 1.75))
            }
            if let m = rig.mouth {
                spots.append(((m.c.x / 1000) * wf, (m.c.y / 1000) * hf, max(5, (m.w / 2000) * wf * 1.75), max(5, (m.h / 2000) * hf * 1.75)))
            }
            var pts: [(Float, Float)] = []
            for e in spots {
                for a in 0..<12 {
                    let ang = (Float(a) / 6) * .pi
                    pts.append((e.x + cosf(ang) * e.rx, e.y + sinf(ang) * e.ry))
                }
            }
            let hull = convexHull(pts)
            if !hull.isEmpty {
                let cx = hull.reduce(Float(0)) { $0 + $1.0 } / Float(hull.count)
                let cy = hull.reduce(Float(0)) { $0 + $1.1 } / Float(hull.count)
                func makePath(grow: Float) -> CGPath {
                    let path = CGMutablePath()
                    for (idx, pt) in hull.enumerated() {
                        let p = CGPoint(x: CGFloat(cx + (pt.0 - cx) * grow), y: CGFloat(cy + (pt.1 - cy) * grow))
                        if idx == 0 { path.move(to: p) } else { path.addLine(to: p) }
                    }
                    path.closeSubpath()
                    return path
                }
                var zone = [UInt8](repeating: 0, count: wh * 4)
                if let mctx = RGBAImage.context(w, h) {
                    // Flip to top-left coordinates to match pixel buffer indices.
                    mctx.translateBy(x: 0, y: CGFloat(h))
                    mctx.scaleBy(x: 1, y: -1)
                    mctx.setFillColor(CGColor(srgbRed: 0, green: 1, blue: 0, alpha: 1))
                    mctx.addPath(makePath(grow: 1.36))
                    mctx.fillPath()
                    mctx.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
                    mctx.addPath(makePath(grow: 1))
                    mctx.fillPath()
                    zone = RGBAImage(context: mctx).pixels
                }

                let top = hull.map(\.1).min() ?? 0
                let tall = (hull.map(\.1).max() ?? 0) - top
                let left = hull.map(\.0).min() ?? 0
                let wide = (hull.map(\.0).max() ?? 0) - left

                var bins: [Int: [Int]] = [:]
                func collect(_ inZone: (Float, Float, Int) -> Bool) {
                    for i in stride(from: 0, to: wh, by: 2) {
                        if known[i] < 1 { continue }
                        let r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2]
                        if r + g + b < 170 || !inZone(Float(i % w), Float(i / w), i) { continue }
                        let key = (Int(r) >> 6) * 16 + (Int(g) >> 6) * 4 + (Int(b) >> 6)
                        bins[key, default: []].append(i)
                    }
                }
                collect { x, y, i in
                    zone[i * 4] < 128 && y < top + tall * 0.25 && y > top - max(tall * 0.8, hf * 0.06) && x > left + wide * 0.12 && x < left + wide * 0.88
                }
                if bins.values.reduce(0, { $0 + $1.count }) < 40 {
                    collect { _, _, i in zone[i * 4] < 128 && zone[i * 4 + 1] > 128 }
                }

                var skin: [Int: Int] = [:]
                for i in stride(from: 0, to: wh, by: 3) {
                    if zone[i * 4] < 128 || known[i] < 1 { continue }
                    let key = (Int(rgb[i * 3]) >> 6) * 16 + (Int(rgb[i * 3 + 1]) >> 6) * 4 + (Int(rgb[i * 3 + 2]) >> 6)
                    if key > 5 { skin[key, default: 0] += 1 }
                }
                let skinKey = skin.max(by: { $0.value < $1.value })?.key ?? -1
                let seen = Float(bins.values.reduce(0, { $0 + $1.count }))
                let hasOtherColor = bins.count > 1 && bins.contains { k, o in k != skinKey && k != 63 && Float(o.count) > seen * 0.12 }
                func weight(_ key: Int, _ list: [Int]) -> Float {
                    let mult: Float = key == 63 ? 0.6 : (key == skinKey && hasOtherColor ? 0.1 : 1)
                    return Float(list.count) * mult
                }
                let rule = bins.max(by: { weight($0.key, $0.value) < weight($1.key, $1.value) })?.value ?? []

                var back = rgb
                var backKnown = known
                if !rule.isEmpty {
                    var c0: Float = 0, c1: Float = 0, c2: Float = 0
                    let invN = 1 / Float(rule.count)
                    for i in rule {
                        c0 += rgb[i * 3] * invN
                        c1 += rgb[i * 3 + 1] * invN
                        c2 += rgb[i * 3 + 2] * invN
                    }
                    for i in 0..<wh {
                        let k = min(1, Float(zone[i * 4]) / 255 + Float(zone[i * 4 + 1]) / 255)
                        if k < 0.5 { continue }
                        back[i * 3] = c0; back[i * 3 + 1] = c1; back[i * 3 + 2] = c2
                        backKnown[i] = 1
                    }
                }
                Lift.fillUnknown(&back, backKnown, w, h)

                if !rule.isEmpty, let bctx = RGBAImage.context(w, h) {
                    // Paint back tile into CGContext, then draw 520 crayon strokes clipped to trace(1.36).
                    var backTile = [UInt8](repeating: 255, count: wh * 4)
                    for i in 0..<wh {
                        let (rr, gg, bb) = undoVillageLight(back[i * 3], back[i * 3 + 1], back[i * 3 + 2])
                        backTile[i * 4] = rr; backTile[i * 4 + 1] = gg; backTile[i * 4 + 2] = bb; backTile[i * 4 + 3] = 255
                    }
                    if let tileCG = RGBAImage(width: w, height: h, pixels: backTile).cgImage() {
                        bctx.draw(tileCG, in: CGRect(x: 0, y: 0, width: w, height: h))
                    }
                    bctx.translateBy(x: 0, y: CGFloat(h))
                    bctx.scaleBy(x: 1, y: -1)
                    bctx.addPath(makePath(grow: 1.36))
                    bctx.clip()
                    bctx.setLineWidth(CGFloat(max(1.4, wf / 150)))
                    bctx.setLineCap(.round)
                    let shades = bins.values.sorted { $0.count > $1.count }.prefix(2).flatMap { $0 }
                    let rx = wide * 0.72, ry = tall * 0.72
                    var seed: Int64 = 7
                    func rnd() -> Float {
                        seed = (seed * 16807) % 2147483647
                        return Float(Double(seed) / 2147483647.0)
                    }
                    for _ in 0..<520 {
                        let useRule = rnd() < 0.86 || shades.isEmpty
                        let from = useRule ? rule : shades
                        let i = from[min(from.count - 1, Int(rnd() * Float(from.count)))]
                        let (rr, gg, bb) = undoVillageLight(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])
                        let alpha: CGFloat = useRule ? 0.75 : 0.4
                        bctx.setStrokeColor(CGColor(srgbRed: CGFloat(rr) / 255, green: CGFloat(gg) / 255, blue: CGFloat(bb) / 255, alpha: alpha))
                        let x = cx + (rnd() * 2 - 1) * rx
                        let y = cy + (rnd() * 2 - 1) * ry
                        let len = wf * (0.02 + rnd() * 0.04)
                        let a = -1.3 + rnd() * 0.45
                        let dx = cosf(a) * len, dy = sinf(a) * len
                        bctx.move(to: CGPoint(x: CGFloat(x - dx), y: CGFloat(y - dy)))
                        bctx.addLine(to: CGPoint(x: CGFloat(x + dx), y: CGFloat(y + dy)))
                        bctx.strokePath()
                    }
                    let painted = RGBAImage(context: bctx)
                    for y in 0..<h {
                        let sRow = y * w * 4
                        let dRow = (y * outW + w) * 4
                        outPixels.replaceSubrange(dRow..<(dRow + w * 4), with: painted.pixels[sRow..<(sRow + w * 4)])
                    }
                } else {
                    writeTile(back, xOffset: w)
                }
            } else {
                writeTile(front, xOffset: w)
            }
        }

        return (RGBAImage(width: outW, height: h, pixels: outPixels), hasBack, SIMD3(sr / sn, sg / sn, sb / sn))
    }

    static func build(image: RGBAImage, rig: Rig, options opts: PuppetOptions) -> Puppet {
        let scale = Double(opts.resolution) / Double(max(1, image.width, image.height))
        let gw = max(6, Int((Double(image.width) * scale).rounded()))
        let gh = max(6, Int((Double(image.height) * scale).rounded()))
        let fine = readMask(image, gw: gw, gh: gh)
        let W = gw + PAD * 2, H = gh + PAD * 2, N = W * H

        // Coverage per grid point.
        var cover = [Float](repeating: 0, count: N)
        let sub2 = Float(SUB * SUB)
        for y in 0..<H {
            for x in 0..<W {
                var n = 0
                for sy in 0..<SUB {
                    let row = (y * SUB + sy) * fine.W + x * SUB
                    for sx in 0..<SUB { n += Int(fine.mask[row + sx]) }
                }
                cover[y * W + x] = Float(n) / sub2
            }
        }
        var field = [Float](repeating: 0, count: N)
        for y in 1..<(H - 1) {
            for x in 1..<(W - 1) {
                let i = y * W + x
                field[i] = (cover[i] * 4 + (cover[i - 1] + cover[i + 1] + cover[i - W] + cover[i + W]) * 2
                            + cover[i - W - 1] + cover[i - W + 1] + cover[i + W - 1] + cover[i + W + 1]) / 16
            }
        }
        var inside = [UInt8](repeating: 0, count: N)
        var count = 0
        for i in 0..<N where field[i] > 0.46 {
            inside[i] = 1
            count += 1
        }
        if count < 9 {
            for dy in -2...2 {
                for dx in -2...2 {
                    let i = ((H >> 1) + dy) * W + (W >> 1) + dx
                    if inside[i] == 0 { count += 1 }
                    inside[i] = 1
                }
            }
        }
        var edge = [UInt8](repeating: 0, count: N)
        var interior: [Int] = []
        var rim: [Int] = []
        interior.reserveCapacity(count)
        for i in 0..<N where inside[i] != 0 {
            if i >= W && i + W < N && i % W > 0 && i % W < W - 1 &&
                inside[i - 1] != 0 && inside[i + 1] != 0 && inside[i - W] != 0 && inside[i + W] != 0 {
                interior.append(i)
            } else {
                edge[i] = 1
                rim.append(i)
            }
        }

        // Puff: solve a soap film over the silhouette; its square root makes tubes and balls.
        var film = [Float](repeating: 0, count: N)
        let sweeps = Int((Float(opts.resolution) * 1.4).rounded())
        for _ in 0..<sweeps {
            for i in interior {
                let v = (film[i - 1] + film[i + 1] + film[i - W] + film[i + W] + 4) * 0.25
                film[i] += (v - film[i]) * 1.86
            }
        }
        let maxH = Float(max(gw, gh)) * 0.2
        var puff = [Float](repeating: 0, count: N)
        for i in interior {
            let ball = sqrtf(max(0, film[i])) * 0.92
            puff[i] = maxH * (1 - expf(-ball / maxH)) + 0.25
        }
        for _ in 0..<2 {
            for i in interior {
                puff[i] = puff[i] * 0.5 + (puff[i - 1] + puff[i + 1] + puff[i - W] + puff[i + W]) * 0.125
            }
        }

        // Slide the rim onto the true outline so the grid's staircase disappears.
        var px = [Float](repeating: 0, count: N), py = [Float](repeating: 0, count: N)
        for i in 0..<N {
            px[i] = Float(i % W)
            py[i] = Float(i / W)
        }
        for i in rim where i >= W && i + W < N && i % W > 0 && i % W < W - 1 {
            let gx = (field[i + 1] - field[i - 1]) * 0.5
            let gy = (field[i + W] - field[i - W]) * 0.5
            let k = (0.42 - field[i]) / max(0.03, gx * gx + gy * gy)
            px[i] += clamp(gx * k, -0.75, 0.75)
            py[i] += clamp(gy * k, -0.75, 0.75)
        }
        func relax(_ weight: Float) {
            var nx = [(Float, Float)]()
            nx.reserveCapacity(rim.count)
            for i in rim {
                var sx: Float = 0, sy: Float = 0, c: Float = 0
                let nbrs = [i - W - 1, i - W, i - W + 1, i - 1, i + 1, i + W - 1, i + W, i + W + 1]
                for j in nbrs where j >= 0 && j < N && edge[j] != 0 {
                    sx += px[j]; sy += py[j]; c += 1
                }
                if c < 2 { nx.append((px[i], py[i])) }
                else { nx.append((px[i] + (sx / c - px[i]) * weight, py[i] + (sy / c - py[i]) * weight)) }
            }
            for (k, i) in rim.enumerated() {
                px[i] = nx[k].0; py[i] = nx[k].1
            }
        }
        for _ in 0..<3 { relax(0.45); relax(-0.3) }

        // Grid -> body space.
        var minX = Float.infinity, maxX = -Float.infinity, minY = Float.infinity, maxY = -Float.infinity, top: Float = 0
        for i in 0..<N where inside[i] != 0 {
            minX = min(minX, px[i]); maxX = max(maxX, px[i])
            minY = min(minY, py[i]); maxY = max(maxY, py[i])
            top = max(top, puff[i])
        }
        let unit = 1 / max(1e-6, maxY - minY)
        let midX = (minX + maxX) * 0.5
        @inline(__always) func toX(_ x: Float) -> Float { (x - midX) * unit }
        @inline(__always) func toY(_ y: Float) -> Float { (maxY - y) * unit }

        let (bones, owner) = buildBones(rig: rig, inside: inside, W: W, H: H, N: N, gw: gw, gh: gh, toX: toX, toY: toY, unit: unit)
        let (waA, waB, waW) = boneWeights(owner: owner, count: bones.count, inside: inside, W: W, N: N, resolution: opts.resolution)

        let tex = puppetTexture(image, rig: rig, opts: opts)
        let uScale: Float = tex.hasBack ? 0.5 : 1
        let total = count * 2
        var rest = [Float](repeating: 0, count: total * 3)
        var uv = [Float](repeating: 0, count: total * 2)
        var boneA = [UInt8](repeating: 0, count: total)
        var boneB = [UInt8](repeating: 0, count: total)
        var weightA = [Float](repeating: 1, count: total)
        var vert = [Int32](repeating: -1, count: N)
        var n = 0
        let fPAD = Float(PAD), fgw = Float(gw), fgh = Float(gh)
        for i in 0..<N where inside[i] != 0 {
            let k = n; n += 1
            vert[i] = Int32(k)
            let x = toX(px[i]), y = toY(py[i]), z = puff[i] * unit
            rest[k * 3] = x; rest[k * 3 + 1] = y; rest[k * 3 + 2] = z
            let kb = k + count
            rest[kb * 3] = x; rest[kb * 3 + 1] = y; rest[kb * 3 + 2] = -z
            let u = clamp((px[i] - fPAD + 0.5) / fgw, 0.002, 0.998)
            let v = 1 - clamp((py[i] - fPAD + 0.5) / fgh, 0.002, 0.998)
            uv[k * 2] = u * uScale; uv[k * 2 + 1] = v
            uv[kb * 2] = u * uScale + (tex.hasBack ? 0.5 : 0); uv[kb * 2 + 1] = v
            boneA[k] = waA[i]; boneA[kb] = waA[i]
            boneB[k] = waB[i]; boneB[kb] = waB[i]
            weightA[k] = waW[i]; weightA[kb] = waW[i]
        }

        var idx: [UInt32] = []
        idx.reserveCapacity(count * 12)
        let cU32 = UInt32(count)
        @inline(__always) func tri(_ p: Int32, _ q: Int32, _ r: Int32) {
            let up = UInt32(p), uq = UInt32(q), ur = UInt32(r)
            idx.append(up); idx.append(uq); idx.append(ur)
            idx.append(ur + cU32); idx.append(uq + cU32); idx.append(up + cU32)
        }
        for y in 0..<(H - 1) {
            for x in 0..<(W - 1) {
                let i = y * W + x
                let A = vert[i], B = vert[i + 1], C = vert[i + W], D = vert[i + W + 1]
                if A >= 0 && B >= 0 && C >= 0 && D >= 0 {
                    tri(A, C, B); tri(B, C, D)
                } else if A < 0 && B >= 0 && C >= 0 && D >= 0 {
                    tri(B, C, D)
                } else if B < 0 && A >= 0 && C >= 0 && D >= 0 {
                    tri(A, C, D)
                } else if C < 0 && A >= 0 && B >= 0 && D >= 0 {
                    tri(A, D, B)
                } else if D < 0 && A >= 0 && B >= 0 && C >= 0 {
                    tri(A, C, B)
                }
            }
        }

        var normal = MeshGeometry.vertexNormals(positions: rest, indices: idx)
        // One shared normal around the rim, so the ink outline has no seam.
        for i in rim {
            let f = Int(vert[i]) * 3, k = f + count * 3
            var x = normal[f] + normal[k], y = normal[f + 1] + normal[k + 1]
            let l = hypotf(x, y)
            if l < 1e-4 { continue }
            x /= l; y /= l
            normal[f] = x; normal[f + 1] = y; normal[f + 2] = 0
            normal[k] = x; normal[k + 1] = y; normal[k + 2] = 0
        }

        let pad = bones.reduce(Float(0.2)) { max($0, $1.length * 0.8) }
        var bMin = SIMD3<Float>(repeating: .infinity), bMax = SIMD3<Float>(repeating: -.infinity)
        for k in 0..<total {
            let p = SIMD3(rest[k * 3], rest[k * 3 + 1], rest[k * 3 + 2])
            bMin = simd_min(bMin, p)
            bMax = simd_max(bMax, p)
        }
        bMin -= SIMD3(repeating: pad)
        bMax += SIMD3(repeating: pad)
        let boxCenter = (bMin + bMax) * 0.5
        let boxHalfExtent = (bMax - bMin) * 0.5

        func depthAt(_ gx: Float, _ gy: Float) -> Float {
            let x = Int(clamp(gx.rounded(), 1, Float(W - 2)))
            let y = Int(clamp(gy.rounded(), 1, Float(H - 2)))
            return puff[y * W + x] * unit
        }
        func gridX(_ p: RigPoint) -> Float { (p.x / 1000) * fgw + fPAD - 0.5 }
        func gridY(_ p: RigPoint) -> Float { (p.y / 1000) * fgh + fPAD - 0.5 }

        func warp(_ spots: [RigSpot], amount: Float) -> FaceWarp? {
            var index: [UInt32] = [], shift: [Float] = []
            for e in spots {
                let cx = toX(gridX(e.c)), cy = toY(gridY(e.c))
                let rx = ((e.w / 2000) * fgw) * unit, ry = ((e.h / 2000) * fgh) * unit
                if ry < unit * 0.8 || rx <= 1e-6 { continue }
                for k in 0..<total {
                    let x = rest[k * 3] - cx, y = rest[k * 3 + 1] - cy
                    let r = hypotf(x / (rx * 1.05), y / (ry * 1.05))
                    if r >= 1.9 { continue }
                    index.append(UInt32(k))
                    shift.append(-y * amount * (1 - smoothstep(0.95, 1.9, r)))
                }
            }
            return index.isEmpty ? nil : FaceWarp(index: index, shift: shift)
        }

        // Googly eyes go on the widest part of the upper body.
        var spotI = interior.first ?? 0, spotV: Float = -1
        for i in interior {
            let y = toY(py[i])
            let v = puff[i] * (y > 0.45 && y < 0.88 ? 1 : 0.55)
            if v > spotV { spotV = v; spotI = i }
        }
        let mouthRaw = (rig.mouth != nil && rig.mouth!.w > 18) ? rig.mouth : nil
        let mouth: PuppetMouth? = mouthRaw.map { m in
            PuppetMouth(
                x: toX(gridX(m.c)),
                y: toY(gridY(m.c)),
                z: depthAt(gridX(m.c), gridY(m.c)),
                w: (m.w / 1000) * fgw * unit,
                h: (m.h / 1000) * fgh * unit,
                open: m.open
            )
        }
        let faceSpot = PuppetFaceSpot(
            x: toX(px[spotI]),
            y: toY(py[spotI]),
            z: puff[spotI] * unit,
            r: clamp(sqrtf(max(0, film[spotI])) * unit * 0.3, 0.045, 0.1)
        )

        let puppet = Puppet(
            positions: rest,
            quats: [Int16](repeating: 0, count: total * 4),
            outline: [Float](repeating: 0, count: total * 4),
            uvs: uv,
            indices: idx,
            pad: pad,
            texture: tex.texture,
            hasBack: tex.hasBack,
            aspect: (maxX - minX) * unit,
            depth: top * unit,
            bones: bones,
            rest: rest,
            restNormal: normal,
            boneA: boneA,
            boneB: boneB,
            weightA: weightA,
            eyes: warp(rig.eyes, amount: 0.9),
            jaw: (mouthRaw?.open == true) ? warp([mouthRaw!.asSpot], amount: 0.6) : nil,
            mouth: mouth,
            faceSpot: faceSpot,
            dominant: tex.dominant,
            boxCenter: boxCenter,
            boxHalfExtent: boxHalfExtent
        )
        puppet.skin()
        return puppet
    }

    // -------------------------------------------------------------------------
    // Skeleton

    private static func buildBones(
        rig: Rig, inside: [UInt8], W: Int, H: Int, N: Int, gw: Int, gh: Int,
        toX: (Float) -> Float, toY: (Float) -> Float, unit: Float
    ) -> (bones: [Bone], owner: [UInt8]) {
        let radius = Lift.distanceTo(Lift.invert(inside), W, H)
        let fPAD = Float(PAD), fgw = Float(gw), fgh = Float(gh)
        func gx(_ p: RigPoint) -> Float { clamp((p.x / 1000) * fgw + fPAD - 0.5, 1, Float(W - 2)) }
        func gy(_ p: RigPoint) -> Float { clamp((p.y / 1000) * fgh + fPAD - 0.5, 1, Float(H - 2)) }
        typealias P = (Float, Float)
        func at(_ p: RigPoint) -> P { (gx(p), gy(p)) }

        func snap(_ p: P) -> Int {
            var best = -1, bd = Float.infinity
            for i in 0..<N where inside[i] != 0 {
                let dx = Float(i % W) - p.0, dy = Float(i / W) - p.1
                let d = dx * dx + dy * dy
                if d < bd { bd = d; best = i }
            }
            return best
        }

        func line(_ a: P, _ b: P, t0: Float = 0, t1: Float = 1) -> [Int] {
            var out = Set<Int>()
            let steps = max(2, Int(ceilf(hypotf(b.0 - a.0, b.1 - a.1) * 1.5)))
            for s in 0...steps {
                let t = t0 + ((t1 - t0) * Float(s)) / Float(steps)
                let ix = Int((a.0 + (b.0 - a.0) * t).rounded())
                let iy = Int((a.1 + (b.1 - a.1) * t).rounded())
                if ix >= 0 && ix < W && iy >= 0 && iy < H {
                    let i = iy * W + ix
                    if inside[i] != 0 { out.insert(i) }
                }
            }
            return Array(out)
        }

        func claim(_ seeds: [[Int]]) -> [UInt8] {
            var own = [UInt8](repeating: 255, count: N)
            var dist = [Float](repeating: .infinity, count: N)
            var buckets: [[Int]] = []
            let OFFSET: Float = 60, RES: Float = 4
            func put(_ i: Int, _ d: Float, _ who: UInt8) {
                if d >= dist[i] { return }
                dist[i] = d
                own[i] = who
                let q = max(0, Int(((d + OFFSET) * RES).rounded()))
                if q >= buckets.count { buckets.append(contentsOf: repeatElement([], count: q - buckets.count + 1)) }
                buckets[q].append(i)
            }
            for (who, list) in seeds.enumerated() {
                for i in list where i >= 0 && i < N {
                    put(i, -min(OFFSET - 1, radius[i] * 0.9), UInt8(who))
                }
            }
            let dirs: [(Int, Float)] = [(-1, 1), (1, 1), (-W, 1), (W, 1), (-W - 1, 1.414), (-W + 1, 1.414), (W - 1, 1.414), (W + 1, 1.414)]
            var q = 0
            while q < buckets.count {
                let bucket = buckets[q]
                for i in bucket {
                    let d = dist[i]
                    if max(0, Int(((d + OFFSET) * RES).rounded())) != q { continue }
                    let who = own[i]
                    for (off, step) in dirs {
                        let j = i + off
                        if j >= 0 && j < N && inside[j] != 0 { put(j, d + step, who) }
                    }
                }
                q += 1
            }
            for i in 0..<N where inside[i] != 0 && own[i] == 255 { own[i] = 0 }
            return own
        }

        let joints = (rig.arms + rig.legs + rig.wings + rig.tails).map { at($0.from) }
        let eyes = rig.eyes.map { at($0.c) }
        func mean(_ ps: [P]) -> P {
            let n = Float(ps.count)
            return (ps.reduce(0) { $0 + $1.0 } / n, ps.reduce(0) { $0 + $1.1 } / n)
        }
        let face: P? = !eyes.isEmpty ? mean(eyes) : rig.mouth.map { at($0.c) }
        var neck: P? = (rig.neck != nil && face != nil) ? at(rig.neck!) : nil
        if let n = neck, let f = face, hypotf(n.0 - f.0, n.1 - f.1) < 3 { neck = nil }
        var thickest = 0
        for i in 0..<N where inside[i] != 0 && radius[i] > radius[thickest] { thickest = i }
        let core: P = (Float(thickest % W), Float(thickest / W))

        var bodySeeds: [Int] = []
        var headSeeds: [Int] = []
        if let n = neck, let f = face {
            let ux = n.0 - f.0, uy = n.1 - f.1
            let ul = hypotf(ux, uy)
            var sx: Float = 0, sy: Float = 0, sn = 0
            for i in 0..<N where inside[i] != 0 {
                let x = Float(i % W) - n.0, y = Float(i / W) - n.1
                if (x * ux + y * uy) / ul > 1 {
                    sx += Float(i % W); sy += Float(i / W); sn += 1
                }
            }
            if sn < 12 {
                neck = nil
            } else {
                let trunk: P = (sx / Float(sn), sy / Float(sn))
                let from: P = (n.0 + (ux / ul) * 1.5, n.1 + (uy / ul) * 1.5)
                bodySeeds += line(from, trunk)
                bodySeeds.append(snap(trunk))
                for j in joints where ((j.0 - n.0) * ux + (j.1 - n.1) * uy) / ul > -2 {
                    bodySeeds += line(trunk, j)
                }
                let crown: P = (f.0 - ux * 0.5, f.1 - uy * 0.5)
                headSeeds += line((n.0 - (ux / ul) * 2, n.1 - (uy / ul) * 2), crown)
                headSeeds += eyes.map(snap)
            }
        }
        if neck == nil {
            bodySeeds.append(thickest)
            for j in joints { bodySeeds += line(core, j) }
            for e in eyes { bodySeeds.append(snap(e)) }
        }

        func makeBone(_ role: BoneRole, _ from: P, _ to: P, parent: Int) -> Bone {
            let dx = (to.0 - from.0) * unit, dy = -(to.1 - from.1) * unit
            let len = hypotf(dx, dy)
            let length = len > 0 ? len : 1e-3
            return Bone(role: role, parent: parent, x: toX(from.0), y: toY(from.1),
                        dx: dx / length, dy: dy / length, length: length, side: to.0 < from.0 ? -1 : 1)
        }

        var bones: [Bone] = [makeBone(.body, core, (core.0, core.1 - 1), parent: 0)]
        var seeds: [[Int]] = [bodySeeds.isEmpty ? [thickest] : bodySeeds]
        if let n = neck, let f = face {
            bones.append(makeBone(.head, n, f, parent: 0))
            seeds.append(headSeeds.filter { $0 >= 0 })
        }
        let trunkOwner = claim(seeds)

        func add(_ role: BoneRole, _ list: [RigBone], start: Float) {
            for b in list {
                var from = at(b.from)
                var to = at(b.to)
                let tip = snap(to)
                if tip < 0 || bones.count >= 24 { continue }
                to = (Float(tip % W), Float(tip / W))
                if hypotf(to.0 - from.0, to.1 - from.1) < 3 { continue }
                var cells = line(from, to, t0: start, t1: 1)
                cells.append(tip)
                let base = snap(from)
                guard base >= 0 else { continue }
                if role == .floppy && hypotf(to.0 - from.0, to.1 - from.1) < 4 {
                    from = (Float(base % W), Float(base / W))
                }
                bones.append(makeBone(role, from, to, parent: Int(trunkOwner[base])))
                seeds.append(cells)
            }
        }
        add(.arm, rig.arms, start: 0.3)
        add(.leg, rig.legs, start: 0.3)
        add(.wing, rig.wings, start: 0.3)
        add(.tail, rig.tails, start: 0.3)
        add(.floppy, rig.floppy, start: 0.35)

        for role: BoneRole in [.arm, .leg, .wing, .tail, .floppy] {
            let matching = bones.filter { $0.role == role }
                .sorted { ($0.x + $0.dx * $0.length * 0.5) < ($1.x + $1.dx * $1.length * 0.5) }
            for (idx, b) in matching.enumerated() { b.order = idx }
        }
        let owner = claim(seeds)

        // A limb drawn pressed against the body can only wiggle; one with air around it can swing.
        for (k, b) in bones.enumerated() {
            if k == 0 || b.role == .head { continue }
            let ku = UInt8(k)
            let jx = b.x, jy = b.y
            var touch: Float = 0
            for i in 0..<N where owner[i] == ku && inside[i] != 0 {
                let x = toX(Float(i % W)) - jx, y = toY(Float(i / W)) - jy
                if x * b.dx + y * b.dy < b.length * 0.38 { continue }
                let nbrs = [i - 1, i + 1, i - W, i + W]
                for j in nbrs where j >= 0 && j < N && inside[j] != 0 && owner[j] != ku {
                    touch += unit
                    break
                }
            }
            b.freedom = clamp(1 - (touch / max(0.02, b.length * 0.62)) * 0.7, 0.12, 1)
        }
        return (bones, owner)
    }

    private static func boneWeights(owner: [UInt8], count: Int, inside: [UInt8], W: Int, N: Int, resolution: Int) -> (a: [UInt8], b: [UInt8], wa: [Float]) {
        var a = [UInt8](repeating: 0, count: N)
        var b = [UInt8](repeating: 0, count: N)
        var wa = [Float](repeating: 1, count: N)
        if count < 2 { return (a, b, wa) }
        var cells: [Int] = []
        cells.reserveCapacity(N / 2)
        for i in 0..<N where inside[i] != 0 { cells.append(i) }
        var best = [Float](repeating: -1, count: N)
        var second = [Float](repeating: -1, count: N)
        var cur = [Float](repeating: 0, count: N)
        var next = [Float](repeating: 0, count: N)
        let passes = Int((Float(resolution) / 9).rounded())
        for k in 0..<count {
            let ku = UInt8(k)
            for i in cells { cur[i] = owner[i] == ku ? 1 : 0 }
            for _ in 0..<passes {
                for i in cells {
                    var s = cur[i] * 2
                    var n: Float = 2
                    if i > 0 && inside[i - 1] != 0 { s += cur[i - 1]; n += 1 }
                    if i + 1 < N && inside[i + 1] != 0 { s += cur[i + 1]; n += 1 }
                    if i >= W && inside[i - W] != 0 { s += cur[i - W]; n += 1 }
                    if i + W < N && inside[i + W] != 0 { s += cur[i + W]; n += 1 }
                    next[i] = s / n
                }
                swap(&cur, &next)
            }
            for i in cells {
                let v = cur[i]
                if v > best[i] {
                    second[i] = best[i]; b[i] = a[i]
                    best[i] = v; a[i] = ku
                } else if v > second[i] {
                    second[i] = v; b[i] = ku
                }
            }
        }
        for i in cells {
            wa[i] = second[i] <= 0.002 ? 1 : best[i] / (best[i] + second[i])
        }
        return (a, b, wa)
    }

    // -------------------------------------------------------------------------
    // Skinning

    private static func multiply(_ p: [Float], _ l: [Float], into out: inout [Float]) {
        for r in 0..<3 {
            let ro = r * 4
            let a = p[ro], b = p[ro + 1], c = p[ro + 2], t = p[ro + 3]
            out[ro] = a * l[0] + b * l[4] + c * l[8]
            out[ro + 1] = a * l[1] + b * l[5] + c * l[9]
            out[ro + 2] = a * l[2] + b * l[6] + c * l[10]
            out[ro + 3] = a * l[3] + b * l[7] + c * l[11] + t
        }
    }

    private func computeBoneMatrix(_ b: Bone, parent: [Float]?) {
        let cf = cosf(b._fold), sf = sinf(b._fold), ct = cosf(b._turn), st = sinf(b._turn)
        let ax = b.dy, ay = -b.dx, k = 1 - cf
        let f00 = cf + ax * ax * k, f01 = ax * ay * k, f02 = ay * sf
        let f10 = f01, f11 = cf + ay * ay * k, f12 = -ax * sf
        let f20 = -ay * sf, f21 = ax * sf, f22 = cf

        let m0 = ct * f00 - st * f10, m1 = ct * f01 - st * f11, m2 = ct * f02 - st * f12
        let m4 = st * f00 + ct * f10, m5 = st * f01 + ct * f11, m6 = st * f02 + ct * f12
        let m3 = b.x - (m0 * b.x + m1 * b.y)
        let m7 = b.y - (m4 * b.x + m5 * b.y)
        let m11 = -(f20 * b.x + f21 * b.y)

        if let p = parent {
            localMatrix[0] = m0; localMatrix[1] = m1; localMatrix[2] = m2; localMatrix[3] = m3
            localMatrix[4] = m4; localMatrix[5] = m5; localMatrix[6] = m6; localMatrix[7] = m7
            localMatrix[8] = f20; localMatrix[9] = f21; localMatrix[10] = f22; localMatrix[11] = m11
            Puppet.multiply(p, localMatrix, into: &b.m)
        } else {
            b.m[0] = m0; b.m[1] = m1; b.m[2] = m2; b.m[3] = m3
            b.m[4] = m4; b.m[5] = m5; b.m[6] = m6; b.m[7] = m7
            b.m[8] = f20; b.m[9] = f21; b.m[10] = f22; b.m[11] = m11
        }
    }

    /// Applies the current pose to the mesh arrays in place.
    func skin() {
        let bCount = bones.count
        if boneMats.count != bCount * 12 { boneMats = [Float](repeating: 0, count: bCount * 12) }
        for i in 0..<bCount {
            let b = bones[i]
            computeBoneMatrix(b, parent: i == 0 ? nil : bones[b.parent].m)
            let off = i * 12
            for k in 0..<12 { boneMats[off + k] = b.m[k] }
        }

        let hasWarp = (blink > 0.01 && eyes != nil) || (abs(jawOpen) > 0.01 && jaw != nil)
        if hasWarp {
            positions = rest
            if let eyes, blink > 0.01 {
                for k in 0..<eyes.index.count {
                    positions[Int(eyes.index[k]) * 3 + 1] += eyes.shift[k] * blink
                }
            }
            if let jaw {
                for k in 0..<jaw.index.count {
                    positions[Int(jaw.index[k]) * 3 + 1] -= jaw.shift[k] * jawOpen
                }
            }
        }

        let n = weightA.count
        let bendVal = bend
        positions.withUnsafeMutableBufferPointer { pos in
            quats.withUnsafeMutableBufferPointer { qbuf in
                outline.withUnsafeMutableBufferPointer { obuf in
                    rest.withUnsafeBufferPointer { rbuf in
                        restNormal.withUnsafeBufferPointer { nbuf in
                            boneMats.withUnsafeBufferPointer { bm in
                                boneA.withUnsafeBufferPointer { bA in
                                    boneB.withUnsafeBufferPointer { bB in
                                        weightA.withUnsafeBufferPointer { wA in
                                            let pBase = pos.baseAddress!
                                            let qBase = qbuf.baseAddress!
                                            let oBase = obuf.baseAddress!
                                            let rBase = rbuf.baseAddress!
                                            let nBase = nbuf.baseAddress!
                                            let mBase = bm.baseAddress!
                                            let baBase = bA.baseAddress!
                                            let bbBase = bB.baseAddress!
                                            let waBase = wA.baseAddress!
                                            let srcBase = hasWarp ? UnsafePointer(pBase) : rBase
                                            for i in 0..<n {
                                                let i3 = i * 3, i4 = i * 4
                                                let x = srcBase[i3], y = srcBase[i3 + 1], z = srcBase[i3 + 2]
                                                let nx = nBase[i3], ny = nBase[i3 + 1], nz = nBase[i3 + 2]
                                                let aOff = Int(baBase[i]) * 12
                                                let w = waBase[i]
                                                var X = mBase[aOff] * x + mBase[aOff + 1] * y + mBase[aOff + 2] * z + mBase[aOff + 3]
                                                var Y = mBase[aOff + 4] * x + mBase[aOff + 5] * y + mBase[aOff + 6] * z + mBase[aOff + 7]
                                                var Z = mBase[aOff + 8] * x + mBase[aOff + 9] * y + mBase[aOff + 10] * z + mBase[aOff + 11]
                                                var U = mBase[aOff] * nx + mBase[aOff + 1] * ny + mBase[aOff + 2] * nz
                                                var V = mBase[aOff + 4] * nx + mBase[aOff + 5] * ny + mBase[aOff + 6] * nz
                                                var T = mBase[aOff + 8] * nx + mBase[aOff + 9] * ny + mBase[aOff + 10] * nz
                                                if w < 0.998 {
                                                    let bOff = Int(bbBase[i]) * 12
                                                    let q = 1 - w
                                                    X = X * w + (mBase[bOff] * x + mBase[bOff + 1] * y + mBase[bOff + 2] * z + mBase[bOff + 3]) * q
                                                    Y = Y * w + (mBase[bOff + 4] * x + mBase[bOff + 5] * y + mBase[bOff + 6] * z + mBase[bOff + 7]) * q
                                                    Z = Z * w + (mBase[bOff + 8] * x + mBase[bOff + 9] * y + mBase[bOff + 10] * z + mBase[bOff + 11]) * q
                                                    U = U * w + (mBase[bOff] * nx + mBase[bOff + 1] * ny + mBase[bOff + 2] * nz) * q
                                                    V = V * w + (mBase[bOff + 4] * nx + mBase[bOff + 5] * ny + mBase[bOff + 6] * nz) * q
                                                    T = T * w + (mBase[bOff + 8] * nx + mBase[bOff + 9] * ny + mBase[bOff + 10] * nz) * q
                                                    let l = sqrtf(U * U + V * V + T * T)
                                                    if l > 0 { U /= l; V /= l; T /= l }
                                                }
                                                if bendVal != 0 { X += bendVal * Y * Y }
                                                pBase[i3] = X; pBase[i3 + 1] = Y; pBase[i3 + 2] = Z
                                                oBase[i4] = U; oBase[i4 + 1] = V; oBase[i4 + 2] = T; oBase[i4 + 3] = 0
                                                var qw = 1 + T, qx = -V, qy = U
                                                if qw < 1e-3 {
                                                    qw = 1e-3; qx = 1; qy = 0
                                                }
                                                let s = 32767 / sqrtf(qx * qx + qy * qy + qw * qw)
                                                qBase[i4] = Int16(max(-32767, min(32767, qx * s)))
                                                qBase[i4 + 1] = Int16(max(-32767, min(32767, qy * s)))
                                                qBase[i4 + 2] = 0
                                                qBase[i4 + 3] = Int16(max(1, min(32767, qw * s)))
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        version += 1
    }
}

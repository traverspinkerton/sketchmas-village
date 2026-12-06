import CoreGraphics
import Foundation
import simd

/// Port of src/inflate.ts: turns a transparent cutout into a puffy plush mesh
/// (height from the distance transform, smoothed outline, mirrored back side,
/// welded seam normals) plus the anatomy landmarks for eyes, feet, wings, wheels.
struct Point3 { var x: Float, y: Float, z: Float }

struct BodyAnatomy {
    var width: Float
    var maxZ: Float
    var frontEyes: (left: Point3, right: Point3, radius: Float)
    var sideEyeLeft: (p: Point3, radius: Float)
    var sideEyeRight: (p: Point3, radius: Float)
    var bottom: (minX: Float, maxX: Float, centerX: Float, width: Float, z: Float)
    var mid: (minX: Float, maxX: Float, centerX: Float, y: Float, z: Float)
    var dominantRgb: SIMD3<Float>
}

struct Inflated {
    var geometry: MeshGeometry
    var aspect: Float
    var anatomy: BodyAnatomy
}

enum Inflate {
    private static let INF = 1e20

    private static func edt1d(_ f: [Double], _ n: Int, _ d: inout [Double], _ v: inout [Int], _ z: inout [Double]) {
        var k = 0
        v[0] = 0
        z[0] = -INF
        z[1] = INF
        if n > 1 {
            for q in 1..<n {
                var s = (f[q] + Double(q * q) - (f[v[k]] + Double(v[k] * v[k]))) / Double(2 * q - 2 * v[k])
                while s <= z[k] {
                    k -= 1
                    s = (f[q] + Double(q * q) - (f[v[k]] + Double(v[k] * v[k]))) / Double(2 * q - 2 * v[k])
                }
                k += 1
                v[k] = q
                z[k] = s
                z[k + 1] = INF
            }
        }
        k = 0
        for q in 0..<n {
            while z[k + 1] < Double(q) { k += 1 }
            d[q] = Double((q - v[k]) * (q - v[k])) + f[v[k]]
        }
    }

    /// Exact Euclidean distance from each inside pixel to the nearest outside pixel.
    static func distanceTransform(_ inside: [UInt8], _ W: Int, _ H: Int) -> [Float] {
        var grid = [Double](repeating: 0, count: W * H)
        for i in 0..<(W * H) { grid[i] = inside[i] != 0 ? INF : 0 }
        let n = max(W, H)
        var f = [Double](repeating: 0, count: n), d = [Double](repeating: 0, count: n)
        var v = [Int](repeating: 0, count: n), z = [Double](repeating: 0, count: n + 1)
        for x in 0..<W {
            for y in 0..<H { f[y] = grid[y * W + x] }
            edt1d(f, H, &d, &v, &z)
            for y in 0..<H { grid[y * W + x] = d[y] }
        }
        for y in 0..<H {
            for x in 0..<W { f[x] = grid[y * W + x] }
            edt1d(f, W, &d, &v, &z)
            for x in 0..<W { grid[y * W + x] = d[x] }
        }
        return grid.map { Float($0.squareRoot()) }
    }

    private static func clamp(_ v: Float, _ lo: Float, _ hi: Float) -> Float { max(lo, min(hi, v)) }

    static func inflate(_ image: RGBAImage, resolution: Int = 52, puff: Float = 0.56) -> Inflated {
        let iw = image.width, ih = image.height
        let s = Double(resolution) / Double(max(iw, ih))
        let gw = max(6, Int((Double(iw) * s).rounded())), gh = max(6, Int((Double(ih) * s).rounded()))
        let data = image.resized(width: gw, height: gh).pixels

        let PAD = 2
        let W = gw + PAD * 2, H = gh + PAD * 2
        var rawAlpha = [Float](repeating: 0, count: W * H)
        for y in 0..<gh { for x in 0..<gw { rawAlpha[(y + PAD) * W + (x + PAD)] = Float(data[(y * gw + x) * 4 + 3]) / 255 } }

        var blurred = [Float](repeating: 0, count: W * H)
        for y in 1..<(H - 1) {
            for x in 1..<(W - 1) {
                let i = y * W + x
                let a = rawAlpha[i] * 4
                let b = (rawAlpha[i - 1] + rawAlpha[i + 1] + rawAlpha[i - W] + rawAlpha[i + W]) * 2
                let c = rawAlpha[i - W - 1] + rawAlpha[i - W + 1] + rawAlpha[i + W - 1] + rawAlpha[i + W + 1]
                blurred[i] = (a + b + c) / 16
            }
        }

        var inside = [UInt8](repeating: 0, count: W * H)
        var insideCount = 0
        for y in 1..<(H - 1) {
            for x in 1..<(W - 1) {
                let i = y * W + x
                if blurred[i] > 0.42 || rawAlpha[i] > 0.5 { inside[i] = 1; insideCount += 1 }
            }
        }
        if insideCount < 9 {
            let cx = W / 2, cy = H / 2
            for dy in -2...2 { for dx in -2...2 { inside[(cy + dy) * W + (cx + dx)] = 1 } }
        }

        let dist = distanceTransform(inside, W, H)
        var boundary = [UInt8](repeating: 0, count: W * H)
        for y in 1..<(H - 1) {
            for x in 1..<(W - 1) {
                let i = y * W + x
                if inside[i] != 0 && (inside[i - 1] == 0 || inside[i + 1] == 0 || inside[i - W] == 0 || inside[i + W] == 0) { boundary[i] = 1 }
            }
        }

        var dmax: Float = 1
        for i in 0..<(W * H) where inside[i] != 0 { dmax = max(dmax, dist[i] - 1) }

        let maxDim = Float(max(gw, gh))
        let targetPeak = clamp(puff * dmax, maxDim * 0.085, maxDim * 0.21)
        var height = [Float](repeating: 0, count: W * H)
        for i in 0..<(W * H) {
            if inside[i] == 0 || boundary[i] != 0 { continue }
            let t = clamp((dist[i] - 1) / max(1, dmax), 0, 1)
            let dome = max(0, 2 * t - t * t).squareRoot()
            let soft = pow(t, 0.55)
            height[i] = targetPeak * (dome * 0.65 + soft * 0.35) + 0.3
        }

        var heightB = height
        for _ in 0..<10 {
            heightB = height
            for y in 1..<(H - 1) {
                for x in 1..<(W - 1) {
                    let i = y * W + x
                    if inside[i] == 0 || boundary[i] != 0 { continue }
                    let avg = (height[i - 1] + height[i + 1] + height[i - W] + height[i + W]) * 0.2 +
                        (height[i - W - 1] + height[i - W + 1] + height[i + W - 1] + height[i + W + 1]) * 0.05
                    heightB[i] = height[i] * 0.35 + avg * 0.65
                }
            }
            swap(&height, &heightB)
        }

        var px = [Float](repeating: 0, count: W * H), py = [Float](repeating: 0, count: W * H)
        for y in 0..<H { for x in 0..<W { px[y * W + x] = Float(x); py[y * W + x] = Float(y) } }
        var nxBuf = px, nyBuf = py
        func smoothBoundary(_ weight: Float) {
            nxBuf = px; nyBuf = py
            for y in 1..<(H - 1) {
                for x in 1..<(W - 1) {
                    let i = y * W + x
                    if boundary[i] == 0 { continue }
                    var sx: Float = 0, sy: Float = 0, c: Float = 0
                    for dy in -1...1 { for dx in -1...1 {
                        let j = i + dy * W + dx
                        if boundary[j] != 0 { sx += px[j]; sy += py[j]; c += 1 }
                    } }
                    if c > 0 {
                        nxBuf[i] = px[i] + (sx / c - px[i]) * weight
                        nyBuf[i] = py[i] + (sy / c - py[i]) * weight
                    }
                }
            }
            px = nxBuf; py = nyBuf
        }
        for _ in 0..<5 { smoothBoundary(0.5); smoothBoundary(-0.32) }
        do {
            nxBuf = px; nyBuf = py
            for y in 1..<(H - 1) {
                for x in 1..<(W - 1) {
                    let i = y * W + x
                    if inside[i] == 0 || boundary[i] != 0 { continue }
                    if boundary[i - 1] != 0 || boundary[i + 1] != 0 || boundary[i - W] != 0 || boundary[i + W] != 0 {
                        nxBuf[i] = (px[i] * 2 + px[i - 1] + px[i + 1] + px[i - W] + px[i + W]) / 6
                        nyBuf[i] = (py[i] * 2 + py[i - 1] + py[i + 1] + py[i - W] + py[i + W]) / 6
                    }
                }
            }
            px = nxBuf; py = nyBuf
        }

        var index = [Int32](repeating: -1, count: W * H)
        var isBoundaryVertex = [Bool]()
        var positions = [Float](), uvs = [Float]()
        var count: Int32 = 0
        for i in 0..<(W * H) where inside[i] != 0 {
            index[i] = count
            count += 1
            isBoundaryVertex.append(boundary[i] == 1)
            let u = clamp((px[i] - Float(PAD) + 0.5) / Float(gw), 0, 1)
            let v = clamp((py[i] - Float(PAD) + 0.5) / Float(gh), 0, 1)
            positions += [px[i] - Float(PAD) + 0.5, Float(gh) - (py[i] - Float(PAD) + 0.5), height[i]]
            uvs += [u, 1 - v]
        }
        let frontCount = Int(count)
        for k in 0..<frontCount {
            positions += [positions[k * 3], positions[k * 3 + 1], -positions[k * 3 + 2]]
            uvs += [uvs[k * 2], uvs[k * 2 + 1]]
        }

        var indices = [UInt32]()
        let fc = UInt32(frontCount)
        func tri(_ a: Int32, _ b: Int32, _ c: Int32) {
            indices += [UInt32(a), UInt32(b), UInt32(c)]
            indices += [UInt32(c) + fc, UInt32(b) + fc, UInt32(a) + fc]
        }
        for y in 0..<(H - 1) {
            for x in 0..<(W - 1) {
                let a = index[y * W + x], b = index[y * W + x + 1]
                let c = index[(y + 1) * W + x], d = index[(y + 1) * W + x + 1]
                let n = (a >= 0 ? 1 : 0) + (b >= 0 ? 1 : 0) + (c >= 0 ? 1 : 0) + (d >= 0 ? 1 : 0)
                if n == 4 { tri(a, c, b); tri(b, c, d) } else if n == 3 {
                    if a < 0 { tri(b, c, d) } else if b < 0 { tri(a, c, d) } else if c < 0 { tri(a, d, b) } else { tri(a, c, b) }
                }
            }
        }

        var minX = Float.infinity, maxX = -Float.infinity, minY = Float.infinity, maxY = -Float.infinity, maxZ: Float = 0
        var k = 0
        while k < positions.count {
            minX = min(minX, positions[k]); maxX = max(maxX, positions[k])
            minY = min(minY, positions[k + 1]); maxY = max(maxY, positions[k + 1])
            maxZ = max(maxZ, abs(positions[k + 2]))
            k += 3
        }
        let scale = 1 / max(1e-6, maxY - minY)
        let cx = (minX + maxX) / 2
        k = 0
        while k < positions.count {
            positions[k] = (positions[k] - cx) * scale
            positions[k + 1] = (positions[k + 1] - minY) * scale
            positions[k + 2] = positions[k + 2] * scale
            k += 3
        }
        let normMaxZ = maxZ * scale
        let aspect = (maxX - minX) * scale

        var normals = MeshGeometry.vertexNormals(positions: positions, indices: indices)
        for k in 0..<frontCount where isBoundaryVertex[k] {
            let kb = k + frontCount
            var nx = normals[k * 3] + normals[kb * 3]
            var ny = normals[k * 3 + 1] + normals[kb * 3 + 1]
            let len = hypotf(nx, ny)
            if len > 1e-4 {
                nx /= len; ny /= len
                normals[k * 3] = nx; normals[k * 3 + 1] = ny; normals[k * 3 + 2] = 0
                normals[kb * 3] = nx; normals[kb * 3 + 1] = ny; normals[kb * 3 + 2] = 0
            }
        }

        let anatomy = extractAnatomy(W: W, H: H, PAD: PAD, gw: gw, gh: gh, inside: inside, dist: dist, dmax: dmax,
                                     height: height, data: data, scale: scale, cx: cx, minY: minY, aspect: aspect, normMaxZ: normMaxZ)
        return Inflated(geometry: MeshGeometry(positions: positions, normals: normals, uvs: uvs, colors: nil, indices: indices),
                        aspect: aspect, anatomy: anatomy)
    }

    private static func extractAnatomy(W: Int, H: Int, PAD: Int, gw: Int, gh: Int, inside: [UInt8], dist: [Float], dmax: Float,
                                       height: [Float], data: [UInt8], scale: Float, cx: Float, minY: Float, aspect: Float, normMaxZ: Float) -> BodyAnatomy {
        let fPAD = Float(PAD)
        func gridToNormX(_ gx: Float) -> Float { (gx - fPAD + 0.5 - cx) * scale }
        func gridToNormY(_ gy: Float) -> Float { (Float(gh) - (gy - fPAD + 0.5) - minY) * scale }
        func normToGridX(_ nx: Float) -> Float { nx / scale + cx + fPAD - 0.5 }
        func normToGridY(_ ny: Float) -> Float { Float(gh) - (ny / scale + minY) + fPAD - 0.5 }
        func sampleSurfaceZ(_ nx: Float, _ ny: Float) -> Float {
            let gx = clamp(normToGridX(nx), 0, Float(W - 2))
            let gy = clamp(normToGridY(ny), 0, Float(H - 2))
            let x0 = Int(gx.rounded(.down)), y0 = Int(gy.rounded(.down))
            let fx = gx - Float(x0), fy = gy - Float(y0)
            let h00 = height[y0 * W + x0], h10 = height[y0 * W + x0 + 1]
            let h01 = height[(y0 + 1) * W + x0], h11 = height[(y0 + 1) * W + x0 + 1]
            let h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy
            return h * scale
        }

        var rowSpanW = [Float](repeating: 0, count: W * H)
        var rowSpanCenterX = [Float](repeating: 0, count: W * H)
        var maxRowSpan: Float = 1e-4
        for y in 1..<(H - 1) {
            var x = 1
            while x < W - 1 {
                if inside[y * W + x] == 0 { x += 1; continue }
                let start = x
                while x < W - 1 && inside[y * W + x] != 0 { x += 1 }
                let end = x - 1
                let wNorm = Float(end - start + 1) * scale
                let cNorm = gridToNormX(Float(start + end) * 0.5)
                if wNorm > maxRowSpan { maxRowSpan = wNorm }
                for k in start...end { rowSpanW[y * W + k] = wNorm; rowSpanCenterX[y * W + k] = cNorm }
            }
        }

        var bestFrontScore: Float = -1
        var frontHeadX: Float = 0, frontHeadY: Float = 0.66, frontHeadSpanW: Float = aspect * 0.6
        func searchFront(_ minSpanFrac: Float) {
            for y in 1..<(H - 1) {
                let ny = gridToNormY(Float(y))
                if ny < 0.44 || ny > 0.88 { continue }
                let yPref = exp(-pow((ny - 0.70) / 0.19, 2))
                for x in 1..<(W - 1) {
                    let i = y * W + x
                    if inside[i] == 0 { continue }
                    let sw = rowSpanW[i]
                    if sw < maxRowSpan * minSpanFrac { continue }
                    let nx = gridToNormX(Float(x))
                    let thickness = dist[i] / max(1, dmax)
                    let centerBias = 1 - 0.45 * clamp(abs(nx) / max(0.1, aspect * 0.5), 0, 1)
                    let spanCenter = rowSpanCenterX[i]
                    let spanCenterBonus = 1 - 0.55 * clamp(abs(nx - spanCenter) / (sw * 0.5 + 1e-4), 0, 1)
                    let score = (0.28 + 0.72 * thickness) * yPref * centerBias * spanCenterBonus
                    if score > bestFrontScore {
                        bestFrontScore = score
                        frontHeadX = spanCenter
                        frontHeadY = ny
                        frontHeadSpanW = sw
                    }
                }
            }
        }
        searchFront(0.24)
        if bestFrontScore < 0 { searchFront(0.1) }

        let eyeRadius = clamp(frontHeadSpanW * 0.135, 0.044, 0.070)
        var eyeSep = clamp(frontHeadSpanW * 0.195, eyeRadius * 1.18, min(0.138, frontHeadSpanW * 0.32))
        while eyeSep > eyeRadius * 0.85 {
            let zl = sampleSurfaceZ(frontHeadX - eyeSep, frontHeadY)
            let zr = sampleSurfaceZ(frontHeadX + eyeSep, frontHeadY)
            if zl > normMaxZ * 0.22 && zr > normMaxZ * 0.22 { break }
            eyeSep *= 0.85
        }
        let frontLeftZ = max(normMaxZ * 0.3, sampleSurfaceZ(frontHeadX - eyeSep, frontHeadY))
        let frontRightZ = max(normMaxZ * 0.3, sampleSurfaceZ(frontHeadX + eyeSep, frontHeadY))

        func findSideEye(_ dir: Float) -> (p: Point3, radius: Float) {
            var bestScore: Float = -1
            var bx = dir * aspect * 0.2, by: Float = 0.68, bSpan = aspect * 0.5
            for y in 1..<(H - 1) {
                let ny = gridToNormY(Float(y))
                if ny < 0.42 || ny > 0.89 { continue }
                let yPref = exp(-pow((ny - 0.69) / 0.21, 2))
                for x in 1..<(W - 1) {
                    let i = y * W + x
                    if inside[i] == 0 { continue }
                    let thickness = dist[i] / max(1, dmax)
                    if thickness < 0.22 { continue }
                    let nx = gridToNormX(Float(x))
                    let sideNorm = clamp(((nx / max(0.1, aspect * 0.5)) * dir + 1) * 0.5, 0, 1)
                    let sidePref = 0.2 + 0.8 * pow(sideNorm, 1.35)
                    let score = (0.3 + 0.7 * thickness) * yPref * sidePref
                    if score > bestScore { bestScore = score; bx = nx; by = ny; bSpan = rowSpanW[i] }
                }
            }
            let nudge = dir * clamp(bSpan * 0.08, 0.015, 0.055)
            if sampleSurfaceZ(bx + nudge, by) > normMaxZ * 0.35 { bx += nudge }
            let bz = max(normMaxZ * 0.32, sampleSurfaceZ(bx, by))
            let r = clamp(min(bSpan, 0.55) * 0.145, 0.045, 0.074)
            return (Point3(x: bx, y: by, z: bz), r)
        }

        var botMinX = Float.infinity, botMaxX = -Float.infinity, botZ: Float = 0
        var midMinX = Float.infinity, midMaxX = -Float.infinity, midZ: Float = 0
        for y in 1..<(H - 1) {
            let ny = gridToNormY(Float(y))
            for x in 1..<(W - 1) {
                let i = y * W + x
                if inside[i] == 0 { continue }
                let nx = gridToNormX(Float(x))
                let nz = height[i] * scale
                if ny >= 0.02 && ny <= 0.20 { botMinX = min(botMinX, nx); botMaxX = max(botMaxX, nx); botZ = max(botZ, nz) }
                if ny >= 0.44 && ny <= 0.64 { midMinX = min(midMinX, nx); midMaxX = max(midMaxX, nx); midZ = max(midZ, nz) }
            }
        }
        if !botMinX.isFinite { botMinX = -aspect * 0.3; botMaxX = aspect * 0.3; botZ = normMaxZ * 0.6 }
        if !midMinX.isFinite { midMinX = -aspect * 0.4; midMaxX = aspect * 0.4; midZ = normMaxZ * 0.8 }

        var rSum: Float = 0, gSum: Float = 0, bSum: Float = 0, wSum: Float = 0
        for p in stride(from: 0, to: gw * gh * 4, by: 4) {
            if data[p + 3] < 160 { continue }
            let r = Float(data[p]), g = Float(data[p + 1]), b = Float(data[p + 2])
            let maxC = max(r, g, b), minC = min(r, g, b)
            let sat = (maxC - minC) / max(1, maxC)
            let w = 0.15 + sat * 2.5
            rSum += r * w; gSum += g * w; bSum += b * w; wSum += w
        }
        let dominant = wSum > 0 ? SIMD3((rSum / wSum).rounded(), (gSum / wSum).rounded(), (bSum / wSum).rounded()) : SIMD3<Float>(235, 145, 95)

        return BodyAnatomy(
            width: aspect,
            maxZ: normMaxZ,
            frontEyes: (Point3(x: frontHeadX - eyeSep, y: frontHeadY, z: frontLeftZ), Point3(x: frontHeadX + eyeSep, y: frontHeadY, z: frontRightZ), eyeRadius),
            sideEyeLeft: findSideEye(-1),
            sideEyeRight: findSideEye(1),
            bottom: (botMinX, botMaxX, (botMinX + botMaxX) * 0.5, max(0.1, botMaxX - botMinX), max(normMaxZ * 0.35, botZ)),
            mid: (midMinX, midMaxX, (midMinX + midMaxX) * 0.5, 0.54, max(normMaxZ * 0.45, midZ)),
            dominantRgb: dominant
        )
    }

    /// Port of cutoutTexture(): downscale, bleed colours past the edge, ink pop, opaque.
    static func cutoutTexture(_ image: RGBAImage, maxSize: Int = 384, bleedPasses: Int = 6) -> RGBAImage {
        let scale = min(1, Double(maxSize) / Double(max(1, image.width, image.height)))
        let w = max(2, Int((Double(image.width) * scale).rounded()))
        let h = max(2, Int((Double(image.height) * scale).rounded()))
        var img = image.resized(width: w, height: h)
        let total = w * h
        var state = [UInt8](repeating: 0, count: total)
        img.pixels.withUnsafeMutableBufferPointer { d in
            for i in 0..<total where d[i * 4 + 3] >= 128 { state[i] = 2 }
            var frontier = [Int]()
            for y in 0..<h {
                for x in 0..<w {
                    let i = y * w + x
                    if state[i] != 2 { continue }
                    for dy in -1...1 {
                        let yy = y + dy
                        if yy < 0 || yy >= h { continue }
                        for dx in -1...1 {
                            let xx = x + dx
                            if xx < 0 || xx >= w { continue }
                            let j = yy * w + xx
                            if state[j] == 0 { state[j] = 1; frontier.append(j) }
                        }
                    }
                }
            }
            var pass = 0
            while pass < bleedPasses && !frontier.isEmpty {
                let filled = frontier
                var next = [Int]()
                for i in filled {
                    let x = i % w, y = i / w
                    var r = 0, g = 0, b = 0, c = 0
                    for dy in -1...1 {
                        let yy = y + dy
                        if yy < 0 || yy >= h { continue }
                        for dx in -1...1 {
                            let xx = x + dx
                            if xx < 0 || xx >= w { continue }
                            let j = yy * w + xx
                            if state[j] != 2 { continue }
                            r += Int(d[j * 4]); g += Int(d[j * 4 + 1]); b += Int(d[j * 4 + 2]); c += 1
                        }
                    }
                    if c > 0 { d[i * 4] = UInt8(r / c); d[i * 4 + 1] = UInt8(g / c); d[i * 4 + 2] = UInt8(b / c) }
                }
                for i in filled {
                    state[i] = 2
                    if pass + 1 >= bleedPasses { continue }
                    let x = i % w, y = i / w
                    for dy in -1...1 {
                        let yy = y + dy
                        if yy < 0 || yy >= h { continue }
                        for dx in -1...1 {
                            let xx = x + dx
                            if xx < 0 || xx >= w { continue }
                            let j = yy * w + xx
                            if state[j] == 0 { state[j] = 1; next.append(j) }
                        }
                    }
                }
                frontier = next
                pass += 1
            }
            for i in 0..<total {
                let p = i * 4
                let r = Float(d[p]) / 255, g = Float(d[p + 1]) / 255, b = Float(d[p + 2]) / 255
                let l = 0.299 * r + 0.587 * g + 0.114 * b
                if l < 0.62 {
                    let chroma = max(r, g, b) - min(r, g, b)
                    let grey = max(0, 1 - chroma * 3.2)
                    let k = 1 - grey * 0.5 * (1 - l / 0.62)
                    d[p] = UInt8(min(255, max(0, (r * k * 255).rounded())))
                    d[p + 1] = UInt8(min(255, max(0, (g * k * 255).rounded())))
                    d[p + 2] = UInt8(min(255, max(0, (b * k * 255).rounded())))
                }
                d[p + 3] = 255
            }
        }
        return img
    }
}

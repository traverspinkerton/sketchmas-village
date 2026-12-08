import Foundation
import simd

/// A tiny BufferGeometry: what cartoon.ts builds with three.js primitives.
struct MeshGeometry {
    var positions: [Float]
    var normals: [Float]
    var uvs: [Float]
    var colors: [Float]?      // rgb (linear), 3 per vertex
    var indices: [UInt32]?

    var vertexCount: Int { positions.count / 3 }

    /// BufferGeometry.toNonIndexed()
    func nonIndexed() -> MeshGeometry {
        guard let idx = indices else { return self }
        var p = [Float](), n = [Float](), u = [Float](), c: [Float]? = colors == nil ? nil : []
        p.reserveCapacity(idx.count * 3)
        for i in idx {
            let k = Int(i)
            p += positions[(k * 3)..<(k * 3 + 3)]
            n += normals[(k * 3)..<(k * 3 + 3)]
            u += uvs[(k * 2)..<(k * 2 + 2)]
            if let cols = colors { c! += cols[(k * 3)..<(k * 3 + 3)] }
        }
        return MeshGeometry(positions: p, normals: n, uvs: u, colors: c, indices: nil)
    }

    /// BufferGeometry.applyMatrix4 (normals through the normal matrix, renormalized).
    func applying(_ m: float4x4) -> MeshGeometry {
        var g = self
        let nm = M.normalMatrix(m)
        for i in 0..<vertexCount {
            let p = M.transformPoint(m, SIMD3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]))
            g.positions[i * 3] = p.x; g.positions[i * 3 + 1] = p.y; g.positions[i * 3 + 2] = p.z
            var n = nm * SIMD3(normals[i * 3], normals[i * 3 + 1], normals[i * 3 + 2])
            let l = simd_length(n)
            if l > 0 { n /= l }
            g.normals[i * 3] = n.x; g.normals[i * 3 + 1] = n.y; g.normals[i * 3 + 2] = n.z
        }
        return g
    }

    /// cartoon.ts paintGeoPart(): non-indexed, transformed, flat vertex colour, no uv.
    func painted(_ hex: String, position: SIMD3<Float> = .zero, scale: SIMD3<Float> = .one) -> MeshGeometry {
        var g = nonIndexed().applying(M.compose(position: position, scale: scale))
        let c = SVColor.linear(hex)
        g.colors = [Float](repeating: 0, count: g.vertexCount * 3)
        for i in 0..<g.vertexCount { g.colors![i * 3] = c.x; g.colors![i * 3 + 1] = c.y; g.colors![i * 3 + 2] = c.z }
        g.uvs = [Float](repeating: 0, count: g.vertexCount * 2)
        return g
    }

    /// mergeGeometries() of non-indexed parts.
    static func merged(_ parts: [MeshGeometry]) -> MeshGeometry {
        var out = MeshGeometry(positions: [], normals: [], uvs: [], colors: [], indices: nil)
        for p in parts {
            out.positions += p.positions
            out.normals += p.normals
            out.uvs += p.uvs
            out.colors! += p.colors ?? [Float](repeating: 1, count: p.vertexCount * 3)
        }
        return out
    }

    /// Streams for sv_clay / sv_unlit exactly like meshGeoData(mesh, flat=false):
    /// c0 = position, c1 = (originX, originZ, 0, 1), c2 = normal, colours only with vertexColors.
    func geoData(vertexColors: Bool, origin: SIMD2<Float> = .zero) -> GeoData {
        let n = vertexCount
        var cols = [Float](repeating: 1, count: n * 4)
        if vertexColors, let c = colors {
            for i in 0..<n { cols[i * 4] = c[i * 3]; cols[i * 4 + 1] = c[i * 3 + 1]; cols[i * 4 + 2] = c[i * 3 + 2] }
        }
        var c0 = [Float](repeating: 1, count: n * 4)
        var c1 = [Float](repeating: 0, count: n * 4)
        var c2 = [Float](repeating: 0, count: n * 4)
        for i in 0..<n {
            c0[i * 4] = positions[i * 3]; c0[i * 4 + 1] = positions[i * 3 + 1]; c0[i * 4 + 2] = positions[i * 3 + 2]
            c1[i * 4] = origin.x; c1[i * 4 + 1] = origin.y; c1[i * 4 + 3] = 1
            c2[i * 4] = normals[i * 3]; c2[i * 4 + 1] = normals[i * 3 + 1]; c2[i * 4 + 2] = normals[i * 3 + 2]
        }
        let idx = indices ?? (0..<UInt32(n)).map { $0 }
        return GeoData(positions: positions, normals: normals, colors: cols, uvs: uvs, c0: c0, c1: c1, c2: c2, indices: idx)
    }

    /// BufferGeometry.computeVertexNormals() for indexed geometry.
    static func vertexNormals(positions: [Float], indices: [UInt32]) -> [Float] {
        var n = [Float](repeating: 0, count: positions.count)
        func p(_ i: Int) -> SIMD3<Float> { SIMD3(positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]) }
        var t = 0
        while t + 2 < indices.count {
            let a = Int(indices[t]), b = Int(indices[t + 1]), c = Int(indices[t + 2])
            let cb = simd_cross(p(c) - p(b), p(a) - p(b))
            for v in [a, b, c] { n[v * 3] += cb.x; n[v * 3 + 1] += cb.y; n[v * 3 + 2] += cb.z }
            t += 3
        }
        for i in 0..<(positions.count / 3) {
            let v = SIMD3(n[i * 3], n[i * 3 + 1], n[i * 3 + 2])
            let l = simd_length(v)
            if l > 0 { n[i * 3] = v.x / l; n[i * 3 + 1] = v.y / l; n[i * 3 + 2] = v.z / l }
        }
        return n
    }
}

/// Ports of three.js primitive geometries (same vertex order and winding).
enum Primitives {
    static func sphere(radius r: Float = 1, widthSegments ws: Int, heightSegments hs: Int) -> MeshGeometry {
        var pos = [Float](), nrm = [Float](), uv = [Float](), idx = [UInt32]()
        var grid = [[UInt32]]()
        var index: UInt32 = 0
        for iy in 0...hs {
            var row = [UInt32]()
            let v = Float(iy) / Float(hs)
            var uOffset: Float = 0
            if iy == 0 { uOffset = 0.5 / Float(ws) } else if iy == hs { uOffset = -0.5 / Float(ws) }
            for ix in 0...ws {
                let u = Float(ix) / Float(ws)
                let x = -r * cos(u * 2 * .pi) * sin(v * .pi)
                let y = r * cos(v * .pi)
                let z = r * sin(u * 2 * .pi) * sin(v * .pi)
                pos += [x, y, z]
                let n = simd_normalize(SIMD3(x, y, z) + SIMD3(0, 1e-12, 0))
                nrm += [n.x, n.y, n.z]
                uv += [u + uOffset, 1 - v]
                row.append(index)
                index += 1
            }
            grid.append(row)
        }
        for iy in 0..<hs {
            for ix in 0..<ws {
                let a = grid[iy][ix + 1], b = grid[iy][ix], c = grid[iy + 1][ix], d = grid[iy + 1][ix + 1]
                if iy != 0 { idx += [a, b, d] }
                if iy != hs - 1 { idx += [b, c, d] }
            }
        }
        return MeshGeometry(positions: pos, normals: nrm, uvs: uv, colors: nil, indices: idx)
    }

    static func cylinder(radiusTop rt: Float, radiusBottom rb: Float, height h: Float, radialSegments rs: Int) -> MeshGeometry {
        var pos = [Float](), nrm = [Float](), uv = [Float](), idx = [UInt32]()
        var index: UInt32 = 0
        let half = h / 2
        let slope = (rb - rt) / h
        var rows = [[UInt32]]()
        for y in 0...1 {
            var row = [UInt32]()
            let v = Float(y)
            let radius = v * (rb - rt) + rt
            for x in 0...rs {
                let u = Float(x) / Float(rs)
                let theta = u * 2 * .pi
                let s = sin(theta), c = cos(theta)
                pos += [radius * s, -v * h + half, radius * c]
                let n = simd_normalize(SIMD3(s, slope, c))
                nrm += [n.x, n.y, n.z]
                uv += [u, 1 - v]
                row.append(index)
                index += 1
            }
            rows.append(row)
        }
        for x in 0..<rs {
            let a = rows[0][x], b = rows[1][x], c = rows[1][x + 1], d = rows[0][x + 1]
            idx += [a, b, d, b, c, d]
        }
        for top in [true, false] {
            let sign: Float = top ? 1 : -1
            let radius = top ? rt : rb
            let centerStart = index
            for _ in 1...rs {
                pos += [0, half * sign, 0]; nrm += [0, sign, 0]; uv += [0.5, 0.5]
                index += 1
            }
            let centerEnd = index
            for x in 0...rs {
                let u = Float(x) / Float(rs)
                let theta = u * 2 * .pi
                let c = cos(theta), s = sin(theta)
                pos += [radius * s, half * sign, radius * c]; nrm += [0, sign, 0]
                uv += [c * 0.5 + 0.5, s * 0.5 * sign + 0.5]
                index += 1
            }
            for x in 0..<rs {
                let c = centerStart + UInt32(x), i = centerEnd + UInt32(x)
                if top { idx += [i, i + 1, c] } else { idx += [i + 1, i, c] }
            }
        }
        return MeshGeometry(positions: pos, normals: nrm, uvs: uv, colors: nil, indices: idx)
    }

    static func box(width: Float, height: Float, depth: Float) -> MeshGeometry {
        var pos = [Float](), nrm = [Float](), uv = [Float](), idx = [UInt32]()
        var nv: UInt32 = 0
        func plane(_ u: Int, _ v: Int, _ w: Int, _ udir: Float, _ vdir: Float, _ pw: Float, _ ph: Float, _ pd: Float) {
            for iy in 0...1 {
                let y = Float(iy) * ph - ph / 2
                for ix in 0...1 {
                    let x = Float(ix) * pw - pw / 2
                    var vec = [Float](repeating: 0, count: 3)
                    vec[u] = x * udir; vec[v] = y * vdir; vec[w] = pd / 2
                    pos += vec
                    var n = [Float](repeating: 0, count: 3)
                    n[w] = pd > 0 ? 1 : -1
                    nrm += n
                    uv += [Float(ix), 1 - Float(iy)]
                }
            }
            let a = nv, b = nv + 2, c = nv + 3, d = nv + 1
            idx += [a, b, d, b, c, d]
            nv += 4
        }
        plane(2, 1, 0, -1, -1, depth, height, width)
        plane(2, 1, 0, 1, -1, depth, height, -width)
        plane(0, 2, 1, 1, 1, width, depth, height)
        plane(0, 2, 1, 1, -1, width, depth, -height)
        plane(0, 1, 2, 1, -1, width, height, depth)
        plane(0, 1, 2, -1, -1, width, height, -depth)
        return MeshGeometry(positions: pos, normals: nrm, uvs: uv, colors: nil, indices: idx)
    }

    /// PlaneGeometry(1, 1) rotated -90° about X (lies flat, faces +Y).
    static func groundPlane() -> MeshGeometry {
        // (x, -y, 0) rotated by -90° about X becomes (x, 0, y).
        let pos: [Float] = [-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5]
        let nrm: [Float] = [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]
        let uv: [Float] = [0, 1, 1, 1, 0, 0, 1, 0]
        return MeshGeometry(positions: pos, normals: nrm, uvs: uv, colors: nil, indices: [0, 2, 1, 2, 3, 1])
    }

    /// Upright PlaneGeometry(1, 1) facing +Z (used for paper arrival).
    static func uprightPlane() -> MeshGeometry {
        let pos: [Float] = [-0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 0]
        let nrm: [Float] = [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]
        let uv: [Float] = [0, 1, 1, 1, 0, 0, 1, 0]
        return MeshGeometry(positions: pos, normals: nrm, uvs: uv, colors: nil, indices: [0, 2, 1, 2, 3, 1])
    }
}

/// bridge.ts quadGeoData(): points/sprites expanded into camera-facing quads for sv_billboard.
func quadGeoData(centers: [Float], colors: [Float]?, phase: [Float]? = nil, speed: [Float]? = nil) -> GeoData {
    let count = centers.count / 3
    let vc = count * 4
    var positions = [Float](repeating: 0, count: vc * 3)
    var cols = [Float](repeating: 1, count: vc * 4)
    var uvs = [Float](repeating: 0, count: vc * 2)
    var c0 = [Float](repeating: 0, count: vc * 4)
    var indices = [UInt32](repeating: 0, count: count * 6)
    let corners: [Float] = [0, 0, 1, 0, 1, 1, 0, 1]
    for i in 0..<count {
        for c in 0..<4 {
            let v = i * 4 + c
            positions[v * 3] = centers[i * 3]; positions[v * 3 + 1] = centers[i * 3 + 1]; positions[v * 3 + 2] = centers[i * 3 + 2]
            uvs[v * 2] = corners[c * 2]; uvs[v * 2 + 1] = corners[c * 2 + 1]
            if let colors {
                cols[v * 4] = colors[i * 3]; cols[v * 4 + 1] = colors[i * 3 + 1]; cols[v * 4 + 2] = colors[i * 3 + 2]
            }
            c0[v * 4] = phase?[i] ?? 0
            c0[v * 4 + 1] = speed?[i] ?? 0
        }
        let b = UInt32(i * 4), o = i * 6
        indices[o] = b; indices[o + 1] = b + 1; indices[o + 2] = b + 2
        indices[o + 3] = b; indices[o + 4] = b + 2; indices[o + 5] = b + 3
    }
    return GeoData(positions: positions, normals: nil, colors: cols, uvs: uvs, c0: c0, indices: indices)
}

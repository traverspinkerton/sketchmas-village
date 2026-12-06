import Foundation
import simd

/// Minimal glTF 2.0 binary reader for the "sketch-village-filament-1" files in
/// shared/assets (see shared/README.md). Only what those files use.
struct GLB {
    let json: [String: Any]
    let bin: Data

    enum LoadError: Error { case notGLB, badChunk }

    init(url: URL) throws {
        try self.init(data: try Data(contentsOf: url, options: .mappedIfSafe))
    }

    init(data: Data) throws {
        func u32(_ o: Int) -> UInt32 {
            data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: o, as: UInt32.self) }
        }
        guard data.count >= 20, u32(0) == 0x46546C67 else { throw LoadError.notGLB }
        var offset = 12
        var json: [String: Any]?
        var bin = Data()
        while offset + 8 <= data.count {
            let len = Int(u32(offset))
            let type = u32(offset + 4)
            let start = offset + 8
            guard start + len <= data.count else { throw LoadError.badChunk }
            let chunk = data.subdata(in: start..<(start + len))
            if type == 0x4E4F534A { // JSON
                json = try JSONSerialization.jsonObject(with: chunk) as? [String: Any]
            } else if type == 0x004E4942 { // BIN
                bin = chunk
            }
            offset = start + ((len + 3) & ~3)
        }
        guard let j = json else { throw LoadError.badChunk }
        self.json = j
        self.bin = bin
    }

    var nodes: [[String: Any]] { json["nodes"] as? [[String: Any]] ?? [] }
    var meshes: [[String: Any]] { json["meshes"] as? [[String: Any]] ?? [] }
    var materials: [[String: Any]] { json["materials"] as? [[String: Any]] ?? [] }
    var extras: [String: Any] { json["extras"] as? [String: Any] ?? [:] }

    /// Component count of an accessor type.
    static func components(_ type: String) -> Int {
        switch type {
        case "SCALAR": return 1
        case "VEC2": return 2
        case "VEC3": return 3
        case "VEC4": return 4
        case "MAT4": return 16
        default: return 1
        }
    }

    /// Reads an accessor as floats (normalized integer types are mapped to 0...1).
    /// Returns (values, componentCount, elementCount).
    func floats(accessor index: Int) -> (values: [Float], comps: Int, count: Int) {
        guard let accessors = json["accessors"] as? [[String: Any]], index >= 0, index < accessors.count else { return ([], 0, 0) }
        let a = accessors[index]
        let count = (a["count"] as? Int) ?? 0
        let comps = GLB.components(a["type"] as? String ?? "SCALAR")
        let ctype = (a["componentType"] as? Int) ?? 5126
        let normalized = (a["normalized"] as? Bool) ?? false
        guard let bvIndex = a["bufferView"] as? Int,
              let views = json["bufferViews"] as? [[String: Any]], bvIndex < views.count else {
            return ([Float](repeating: 0, count: count * comps), comps, count)
        }
        let bv = views[bvIndex]
        let base = ((bv["byteOffset"] as? Int) ?? 0) + ((a["byteOffset"] as? Int) ?? 0)
        let csize: Int
        switch ctype {
        case 5120, 5121: csize = 1
        case 5122, 5123: csize = 2
        default: csize = 4
        }
        let stride = (bv["byteStride"] as? Int) ?? (csize * comps)
        var out = [Float](repeating: 0, count: count * comps)
        bin.withUnsafeBytes { raw in
            for i in 0..<count {
                let rowStart = base + i * stride
                for k in 0..<comps {
                    let o = rowStart + k * csize
                    let v: Float
                    switch ctype {
                    case 5126: v = raw.loadUnaligned(fromByteOffset: o, as: Float.self)
                    case 5121:
                        let b = raw.loadUnaligned(fromByteOffset: o, as: UInt8.self)
                        v = normalized ? Float(b) / 255 : Float(b)
                    case 5120:
                        let b = raw.loadUnaligned(fromByteOffset: o, as: Int8.self)
                        v = normalized ? max(Float(b) / 127, -1) : Float(b)
                    case 5123:
                        let s = raw.loadUnaligned(fromByteOffset: o, as: UInt16.self)
                        v = normalized ? Float(s) / 65535 : Float(s)
                    case 5122:
                        let s = raw.loadUnaligned(fromByteOffset: o, as: Int16.self)
                        v = normalized ? max(Float(s) / 32767, -1) : Float(s)
                    case 5125: v = Float(raw.loadUnaligned(fromByteOffset: o, as: UInt32.self))
                    default: v = 0
                    }
                    out[i * comps + k] = v
                }
            }
        }
        return (out, comps, count)
    }

    /// Reads an index accessor (u8/u16/u32) as UInt32.
    func indices(accessor index: Int) -> [UInt32] {
        guard let accessors = json["accessors"] as? [[String: Any]], index >= 0, index < accessors.count,
              let bvIndex = accessors[index]["bufferView"] as? Int,
              let views = json["bufferViews"] as? [[String: Any]], bvIndex < views.count else { return [] }
        let a = accessors[index]
        let count = (a["count"] as? Int) ?? 0
        let ctype = (a["componentType"] as? Int) ?? 5123
        let base = ((views[bvIndex]["byteOffset"] as? Int) ?? 0) + ((a["byteOffset"] as? Int) ?? 0)
        var out = [UInt32](repeating: 0, count: count)
        bin.withUnsafeBytes { raw in
            for i in 0..<count {
                switch ctype {
                case 5121: out[i] = UInt32(raw.loadUnaligned(fromByteOffset: base + i, as: UInt8.self))
                case 5125: out[i] = raw.loadUnaligned(fromByteOffset: base + i * 4, as: UInt32.self)
                default: out[i] = UInt32(raw.loadUnaligned(fromByteOffset: base + i * 2, as: UInt16.self))
                }
            }
        }
        return out
    }

    /// Raw bytes of an image (PNG) referenced by a glTF texture index.
    func imageData(texture index: Int) -> Data? {
        guard let textures = json["textures"] as? [[String: Any]], index >= 0, index < textures.count,
              let source = textures[index]["source"] as? Int,
              let images = json["images"] as? [[String: Any]], source < images.count,
              let bvIndex = images[source]["bufferView"] as? Int,
              let views = json["bufferViews"] as? [[String: Any]], bvIndex < views.count else { return nil }
        let bv = views[bvIndex]
        let start = (bv["byteOffset"] as? Int) ?? 0
        let len = (bv["byteLength"] as? Int) ?? 0
        guard start + len <= bin.count else { return nil }
        return bin.subdata(in: start..<(start + len))
    }
}

// MARK: - Geometry streams

/// Flat vertex streams, exactly what the web bridge uploads (GeoData in bridge.ts).
struct GeoData {
    var positions: [Float]
    var normals: [Float]?
    var colors: [Float]
    var uvs: [Float]
    var c0: [Float]
    var c1: [Float]
    var c2: [Float]
    var indices: [UInt32]

    var vertexCount: Int { positions.count / 3 }

    init(positions: [Float], normals: [Float]?, colors: [Float]? = nil, uvs: [Float]? = nil,
         c0: [Float]? = nil, c1: [Float]? = nil, c2: [Float]? = nil, indices: [UInt32]) {
        let n = positions.count / 3
        self.positions = positions
        self.normals = normals
        self.colors = colors ?? [Float](repeating: 1, count: n * 4)
        self.uvs = uvs ?? [Float](repeating: 0, count: n * 2)
        self.c0 = c0 ?? [Float](repeating: 0, count: n * 4)
        self.c1 = c1 ?? [Float](repeating: 0, count: n * 4)
        self.c2 = c2 ?? [Float](repeating: 0, count: n * 4)
        self.indices = indices
    }

    func bounds() -> (min: SIMD3<Float>, max: SIMD3<Float>) {
        var lo = SIMD3<Float>(repeating: .infinity), hi = SIMD3<Float>(repeating: -.infinity)
        var i = 0
        while i + 2 < positions.count {
            let p = SIMD3(positions[i], positions[i + 1], positions[i + 2])
            lo = simd_min(lo, p)
            hi = simd_max(hi, p)
            i += 3
        }
        return (lo, hi)
    }

    /// Bridge.boxOf(): padded local AABB (0.25 for sv_clay sway, 0.15 otherwise).
    func box(pad: Float) -> (center: SIMD3<Float>, half: SIMD3<Float>) {
        let b = bounds()
        if b.min.x == .infinity { return (.zero, SIMD3(repeating: 1e4)) }
        return ((b.min + b.max) * 0.5, (b.max - b.min) * 0.5 + SIMD3(repeating: pad))
    }

    /// Expands an instanced primitive on the CPU (shared/README.md "instances",
    /// meshGeoData() in bridge.ts). `matrices` are column-major mat4s, `colors`
    /// linear RGB per instance or nil, `world` the node's world matrix.
    static func expandInstances(base: GeoData, matrices: [Float], colors: [Float]?, world: float4x4) -> GeoData {
        let count = matrices.count / 16
        let vc = base.vertexCount
        let total = vc * count
        var positions = [Float](repeating: 0, count: total * 3)
        var normals = [Float](repeating: 0, count: total * 3)
        var cols = [Float](repeating: 1, count: total * 4)
        var uvs = [Float](repeating: 0, count: total * 2)
        var c0 = [Float](repeating: 0, count: total * 4)
        var c1 = [Float](repeating: 0, count: total * 4)
        let c2 = [Float](repeating: 0, count: total * 4)
        var indices = [UInt32](repeating: 0, count: base.indices.count * count)
        let baseNormals = base.normals ?? [Float](repeating: 0, count: vc * 3)
        for k in 0..<count {
            let m = M.fromArray(Array(matrices[(k * 16)..<(k * 16 + 16)]))
            let nm = M.normalMatrix(m)
            let e = m
            let originX = e.columns.3.x + world.columns.3.x
            let originZ = e.columns.3.z + world.columns.3.z
            let yaw = atan2(e.columns.2.x, e.columns.0.x)
            let scale = sqrt(e.columns.0.x * e.columns.0.x + e.columns.0.y * e.columns.0.y + e.columns.0.z * e.columns.0.z)
            var ir: Float = 1, ig: Float = 1, ib: Float = 1
            if let c = colors, c.count >= k * 3 + 3 { ir = c[k * 3]; ig = c[k * 3 + 1]; ib = c[k * 3 + 2] }
            let vBase = k * vc
            for i in 0..<vc {
                let s3 = i * 3, d = vBase + i
                let bp = SIMD3(base.positions[s3], base.positions[s3 + 1], base.positions[s3 + 2])
                let bn = SIMD3(baseNormals[s3], baseNormals[s3 + 1], baseNormals[s3 + 2])
                c0[d * 4] = bp.x; c0[d * 4 + 1] = bp.y; c0[d * 4 + 2] = bp.z; c0[d * 4 + 3] = 1
                let p = M.transformPoint(m, bp)
                var n = nm * bn
                let len = simd_length(n)
                if len > 0 { n /= len }
                positions[d * 3] = p.x; positions[d * 3 + 1] = p.y; positions[d * 3 + 2] = p.z
                normals[d * 3] = n.x; normals[d * 3 + 1] = n.y; normals[d * 3 + 2] = n.z
                c1[d * 4] = originX; c1[d * 4 + 1] = originZ; c1[d * 4 + 2] = yaw; c1[d * 4 + 3] = scale
                cols[d * 4] = base.colors[i * 4] * ir
                cols[d * 4 + 1] = base.colors[i * 4 + 1] * ig
                cols[d * 4 + 2] = base.colors[i * 4 + 2] * ib
                cols[d * 4 + 3] = base.colors[i * 4 + 3]
                uvs[d * 2] = base.uvs[i * 2]; uvs[d * 2 + 1] = base.uvs[i * 2 + 1]
            }
            let iBase = k * base.indices.count
            for (j, idx) in base.indices.enumerated() { indices[iBase + j] = idx + UInt32(vBase) }
        }
        return GeoData(positions: positions, normals: base.normals == nil ? nil : normals, colors: cols, uvs: uvs,
                       c0: c0, c1: c1, c2: c2, indices: indices)
    }
}

import Foundation
import simd

/// One material parameter from `material.extras.params`.
enum MaterialParam {
    case float(Float)
    case float2(SIMD2<Float>)
    case float3(SIMD3<Float>)
    case float4(SIMD4<Float>)
    case texture(index: Int?, srgb: Bool)
}

struct RasterState {
    var culling: SVCulling?
    var depthWrite: Bool?
    var depthCulling: Bool?
    var polygonOffset: SIMD2<Float>?
}

struct MaterialSpec {
    var name: String
    var params: [String: MaterialParam]
    var raster: RasterState
}

struct PrimitiveSpec {
    var geo: GeoData
    var material: Int
    var lit: Bool
    var castShadows: Bool
    var receiveShadows: Bool
    var culling: Bool
    var priority: Int
    var boxCenter: SIMD3<Float>
    var boxHalf: SIMD3<Float>
}

struct NodeSpec {
    var name: String
    var matrix: float4x4
    var children: [Int]
    var primitive: Int? // index into PreparedModel.primitives
}

/// A parsed "sketch-village-filament-1" glb, ready to upload (built off the main thread).
struct PreparedModel {
    var nodes: [NodeSpec] = []
    var primitives: [PrimitiveSpec] = []
    var materials: [MaterialSpec] = []
    var textures: [Int: (RGBAImage, Bool)] = [:] // glTF texture index -> (pixels, srgb)
    var extras: [String: Any] = [:]

    /// Parses the glb. `scarfLinear` recolours vertices whose `_SCARF` > 0 (characters);
    /// `lighting` overrides the theme constants of every sv_clay material (characters).
    static func load(url: URL, scarfLinear: SIMD3<Float>? = nil, lighting: [String: SIMD3<Float>]? = nil) throws -> PreparedModel {
        let glb = try GLB(url: url)
        var model = PreparedModel()
        model.extras = glb.extras

        // Materials
        for m in glb.materials {
            let ex = m["extras"] as? [String: Any] ?? [:]
            let name = ex["svMaterial"] as? String ?? "sv_unlit_opaque"
            var params: [String: MaterialParam] = [:]
            for (k, v) in ex["params"] as? [String: Any] ?? [:] {
                guard let p = v as? [String: Any], let type = p["type"] as? String else { continue }
                let vals = (p["value"] as? [NSNumber])?.map { $0.floatValue } ?? []
                switch type {
                case "float": params[k] = .float((p["value"] as? NSNumber)?.floatValue ?? 0)
                case "float2" where vals.count >= 2: params[k] = .float2(SIMD2(vals[0], vals[1]))
                case "float3" where vals.count >= 3: params[k] = .float3(SIMD3(vals[0], vals[1], vals[2]))
                case "float4" where vals.count >= 4: params[k] = .float4(SIMD4(vals[0], vals[1], vals[2], vals[3]))
                case "texture": params[k] = .texture(index: p["texture"] as? Int, srgb: (p["srgb"] as? Bool) ?? false)
                default: break
                }
            }
            if name == "sv_clay", let lighting {
                for key in ThemeAsset.clayThemeParams { if let v = lighting[key] { params[key] = .float3(v) } }
            }
            let r = ex["raster"] as? [String: Any] ?? [:]
            var raster = RasterState()
            switch r["culling"] as? String {
            case "none": raster.culling = SVCulling.none
            case "front": raster.culling = .front
            case "back": raster.culling = .back
            default: break
            }
            raster.depthWrite = r["depthWrite"] as? Bool
            raster.depthCulling = r["depthCulling"] as? Bool
            if let po = r["polygonOffset"] as? [NSNumber], po.count == 2 { raster.polygonOffset = SIMD2(po[0].floatValue, po[1].floatValue) }
            model.materials.append(MaterialSpec(name: name, params: params, raster: raster))
            for case .texture(let idx?, let srgb) in params.values where model.textures[idx] == nil {
                if let data = glb.imageData(texture: idx), let img = RGBAImage(data: data) { model.textures[idx] = (img, srgb) }
            }
        }

        // Nodes (world matrices are needed for the instance sway origin).
        let gnodes = glb.nodes
        var worlds = [float4x4](repeating: M.identity, count: gnodes.count)
        var parents = [Int](repeating: -1, count: gnodes.count)
        for (i, n) in gnodes.enumerated() {
            for c in n["children"] as? [Int] ?? [] where c < gnodes.count { parents[c] = i }
        }
        func local(_ i: Int) -> float4x4 {
            if let a = gnodes[i]["matrix"] as? [NSNumber] { return M.fromArray(a.map { $0.floatValue }) }
            return M.identity
        }
        func world(_ i: Int) -> float4x4 { parents[i] < 0 ? local(i) : world(parents[i]) * local(i) }
        for i in gnodes.indices { worlds[i] = world(i) }

        for (i, n) in gnodes.enumerated() {
            var spec = NodeSpec(name: n["name"] as? String ?? "", matrix: i == 0 ? M.identity : local(i),
                                children: n["children"] as? [Int] ?? [], primitive: nil)
            if let meshIndex = n["mesh"] as? Int, meshIndex < glb.meshes.count,
               let prim = (glb.meshes[meshIndex]["primitives"] as? [[String: Any]])?.first,
               let prepared = buildPrimitive(glb: glb, prim: prim, materials: model.materials, world: worlds[i], scarf: scarfLinear) {
                spec.primitive = model.primitives.count
                model.primitives.append(prepared)
            }
            model.nodes.append(spec)
        }
        return model
    }

    private static func buildPrimitive(glb: GLB, prim: [String: Any], materials: [MaterialSpec], world: float4x4, scarf: SIMD3<Float>?) -> PrimitiveSpec? {
        let attrs = prim["attributes"] as? [String: Int] ?? [:]
        let ex = prim["extras"] as? [String: Any] ?? [:]
        guard let posIdx = attrs["POSITION"], let idxIdx = prim["indices"] as? Int else { return nil }
        let matIndex = prim["material"] as? Int ?? 0
        let matName = matIndex < materials.count ? materials[matIndex].name : "sv_unlit_opaque"
        let lit = (ex["lit"] as? Bool) ?? (matName == "sv_clay")
        let positions = glb.floats(accessor: posIdx).values
        let n = positions.count / 3
        let normals: [Float]? = lit ? attrs["NORMAL"].map { glb.floats(accessor: $0).values } : nil

        var colors = [Float](repeating: 1, count: n * 4)
        if let ci = attrs["COLOR_0"] {
            let c = glb.floats(accessor: ci)
            for i in 0..<min(n, c.count) {
                for k in 0..<min(4, c.comps) { colors[i * 4 + k] = c.values[i * c.comps + k] }
            }
        }
        if let si = attrs["_SCARF"], let scarf {
            let s = glb.floats(accessor: si).values
            for i in 0..<min(n, s.count) where s[i] > 0 {
                colors[i * 4] = s[i] * scarf.x
                colors[i * 4 + 1] = s[i] * scarf.y
                colors[i * 4 + 2] = s[i] * scarf.z
            }
        }
        func vec(_ key: String, comps: Int, fill: (Int) -> [Float]) -> [Float] {
            if let a = attrs[key] {
                let f = glb.floats(accessor: a)
                if f.comps == comps { return f.values }
                var out = [Float](repeating: 0, count: n * comps)
                for i in 0..<min(n, f.count) { for k in 0..<min(comps, f.comps) { out[i * comps + k] = f.values[i * f.comps + k] } }
                return out
            }
            var out = [Float](); out.reserveCapacity(n * comps)
            for i in 0..<n { out.append(contentsOf: fill(i)) }
            return out
        }
        let uvs = vec("TEXCOORD_0", comps: 2) { _ in [0, 0] }
        let c0 = vec("_CUSTOM0", comps: 4) { i in
            matName == "sv_clay" ? [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2], 1] : [0, 0, 0, 0]
        }
        let custom1 = (ex["custom1"] as? [NSNumber])?.map { $0.floatValue } ?? [0, 0, 0, 0]
        let c1 = vec("_CUSTOM1", comps: 4) { _ in custom1.count == 4 ? custom1 : [0, 0, 0, 0] }
        let c2 = vec("_CUSTOM2", comps: 4) { _ in [0, 0, 0, 0] }
        var geo = GeoData(positions: positions, normals: normals, colors: colors, uvs: uvs, c0: c0, c1: c1, c2: c2,
                          indices: glb.indices(accessor: idxIdx))

        if let inst = ex["instances"] as? [String: Any], let mAcc = inst["matrices"] as? Int {
            let mats = glb.floats(accessor: mAcc).values
            let cols = (inst["colors"] as? Int).map { glb.floats(accessor: $0).values }
            geo = GeoData.expandInstances(base: geo, matrices: mats, colors: cols, world: world)
        }

        var center = SIMD3<Float>(0, 0, 0), half = SIMD3<Float>(repeating: 1e4)
        if let bb = ex["boundingBox"] as? [String: Any],
           let c = (bb["center"] as? [NSNumber])?.map({ $0.floatValue }), c.count == 3,
           let h = (bb["halfExtent"] as? [NSNumber])?.map({ $0.floatValue }), h.count == 3 {
            center = SIMD3(c[0], c[1], c[2]); half = SIMD3(h[0], h[1], h[2])
        } else {
            let b = geo.box(pad: matName == "sv_clay" ? 0.25 : 0.15)
            center = b.center; half = b.half
        }
        return PrimitiveSpec(geo: geo, material: matIndex, lit: lit,
                             castShadows: (ex["castShadows"] as? Bool) ?? false,
                             receiveShadows: (ex["receiveShadows"] as? Bool) ?? false,
                             culling: (ex["culling"] as? Bool) ?? true,
                             priority: (ex["priority"] as? Int) ?? 4,
                             boxCenter: center, boxHalf: half)
    }
}

/// GPU resources of a PreparedModel (shared by every instance of it).
final class UploadedModel {
    let prepared: PreparedModel
    private(set) var meshes: [Int32] = []        // per primitive
    private(set) var instances: [Int32] = []     // per material
    private(set) var textures: [Int32] = []
    private weak var renderer: SVRenderer?

    init(_ model: PreparedModel, renderer: SVRenderer) {
        self.prepared = model
        self.renderer = renderer
        var texIds: [Int: Int32] = [:]
        for (idx, (img, srgb)) in model.textures {
            let id = img.pixels.withUnsafeBufferPointer { renderer.createTexture(withRGBA: $0.baseAddress!, width: Int32(img.width), height: Int32(img.height), srgb: srgb) }
            texIds[idx] = id
            textures.append(id)
        }
        for spec in model.materials {
            let mi = renderer.createMaterialInstance(spec.name)
            MaterialUtil.apply(spec, to: mi, renderer: renderer, textures: texIds)
            instances.append(mi)
        }
        for p in model.primitives { meshes.append(MeshUtil.upload(p.geo, lit: p.lit, renderer: renderer)) }
    }

    /// Creates the node tree under `parent`; returns renderer node ids indexed like the glTF nodes.
    func instantiate(parent: Int32) -> [Int32] {
        guard let r = renderer else { return [] }
        var ids = [Int32](repeating: -1, count: prepared.nodes.count)
        func build(_ i: Int, _ parent: Int32) {
            let spec = prepared.nodes[i]
            let id = r.createNode(withParent: parent)
            ids[i] = id
            r.setNode(id, localTransform: spec.matrix)
            if let pi = spec.primitive {
                let p = prepared.primitives[pi]
                r.attachRenderable(toNode: id, mesh: meshes[pi], material: instances[p.material], castShadows: p.castShadows,
                                   receiveShadows: p.receiveShadows, culling: p.culling, priority: Int32(p.priority),
                                   boxCenter: p.boxCenter, boxHalfExtent: p.boxHalf)
            }
            for c in spec.children where c < prepared.nodes.count { build(c, id) }
        }
        if !prepared.nodes.isEmpty { build(0, parent) }
        return ids
    }

    func destroy() {
        guard let r = renderer else { return }
        meshes.forEach { r.destroyMesh($0) }
        instances.forEach { r.destroyMaterialInstance($0) }
        textures.forEach { r.destroyTexture($0) }
        meshes = []; instances = []; textures = []
    }
}

enum MeshUtil {
    static func upload(_ g: GeoData, lit: Bool, renderer r: SVRenderer) -> Int32 {
        let n = Int32(g.vertexCount)
        return g.positions.withUnsafeBufferPointer { pos in
            g.colors.withUnsafeBufferPointer { col in
                g.uvs.withUnsafeBufferPointer { uv in
                    g.c0.withUnsafeBufferPointer { c0 in
                        g.c1.withUnsafeBufferPointer { c1 in
                            g.c2.withUnsafeBufferPointer { c2 in
                                g.indices.withUnsafeBufferPointer { idx in
                                    if let normals = g.normals {
                                        return normals.withUnsafeBufferPointer { nrm in
                                            r.createMesh(withVertexCount: n, positions: pos.baseAddress!, normals: nrm.baseAddress, colors: col.baseAddress!,
                                                         uvs: uv.baseAddress!, custom0: c0.baseAddress!, custom1: c1.baseAddress!, custom2: c2.baseAddress!,
                                                         indices: idx.baseAddress!, indexCount: Int32(g.indices.count), lit: lit)
                                        }
                                    }
                                    return r.createMesh(withVertexCount: n, positions: pos.baseAddress!, normals: nil, colors: col.baseAddress!,
                                                        uvs: uv.baseAddress!, custom0: c0.baseAddress!, custom1: c1.baseAddress!, custom2: c2.baseAddress!,
                                                        indices: idx.baseAddress!, indexCount: Int32(g.indices.count), lit: lit)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

enum MaterialUtil {
    static func apply(_ spec: MaterialSpec, to mi: Int32, renderer r: SVRenderer, textures: [Int: Int32] = [:]) {
        for (name, p) in spec.params {
            switch p {
            case .float(let v): r.material(mi, setFloat: v, forName: name)
            case .float2(let v): r.material(mi, setFloat2: v, forName: name)
            case .float3(let v): r.material(mi, setFloat3: v, forName: name)
            case .float4(let v): r.material(mi, setFloat4: v, forName: name)
            case .texture(let idx, _): r.material(mi, setTexture: idx.flatMap { textures[$0] } ?? -1, forName: name)
            }
        }
        if let c = spec.raster.culling { r.material(mi, setCulling: c) }
        if let d = spec.raster.depthWrite { r.material(mi, setDepthWrite: d) }
        if let d = spec.raster.depthCulling { r.material(mi, setDepthCulling: d) }
        if let po = spec.raster.polygonOffset { r.material(mi, setPolygonOffsetFactor: po.x, units: po.y) }
    }
}

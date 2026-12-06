import Foundation
import simd

/// The static village for one theme (shared/assets/world/<theme>.glb) plus the
/// handful of things world.ts animates every frame.
final class WorldScene {
    let theme: ThemeAsset
    private let model: UploadedModel
    private let renderer: SVRenderer
    let nodeIds: [Int32]
    private var skyNode: Int32 = -1
    private var starNode: Int32 = -1
    private var starBase: (t: SIMD3<Float>, s: SIMD3<Float>) = (.zero, .one)
    private var glowMaterial: Int32 = -1
    private var glowTint = SIMD4<Float>(1, 1, 1, 1)
    /// Falling particles (sv_billboard kind 3): material instance + node + full index count.
    private var particles: [(mi: Int32, node: Int32, indexCount: Int)] = []

    static func prepare(theme: ThemeAsset) throws -> PreparedModel {
        try PreparedModel.load(url: AssetPaths.assets.appendingPathComponent(theme.worldFile))
    }

    init(theme: ThemeAsset, prepared: PreparedModel, renderer: SVRenderer) {
        self.theme = theme
        self.renderer = renderer
        model = UploadedModel(prepared, renderer: renderer)
        nodeIds = model.instantiate(parent: -1)
        for (i, spec) in prepared.nodes.enumerated() {
            switch spec.name {
            case "sky": skyNode = nodeIds[i]
            case "treeStar":
                starNode = nodeIds[i]
                let m = spec.matrix
                starBase = (m.columns.3.xyz, SIMD3(simd_length(m.columns.0.xyz), simd_length(m.columns.1.xyz), simd_length(m.columns.2.xyz)))
            case "treeStarGlow":
                if let pi = spec.primitive {
                    let matIndex = prepared.primitives[pi].material
                    glowMaterial = model.instances[matIndex]
                    if case .float4(let t)? = prepared.materials[matIndex].params["tint"] { glowTint = t }
                }
            default: break
            }
            if let pi = spec.primitive {
                let p = prepared.primitives[pi]
                let mat = prepared.materials[p.material]
                if mat.name.hasPrefix("sv_billboard"), case .float(let kind)? = mat.params["kind"], Int(kind + 0.5) == 3 {
                    particles.append((model.instances[p.material], nodeIds[i], p.geo.indices.count))
                }
            }
        }
    }

    /// env.update(t, dt, focus)
    func update(time t: Float, focus: SIMD3<Float>) {
        if skyNode >= 0 { renderer.setNode(skyNode, localTransform: M.translation(focus)) }
        if starNode >= 0 {
            renderer.setNode(starNode, localTransform: M.compose(position: starBase.t, rotation: SIMD3(0, t * 0.8, 0), scale: starBase.s))
        }
        if glowMaterial >= 0 {
            renderer.material(glowMaterial, setFloat4: SIMD4(glowTint.x, glowTint.y, glowTint.z, 0.58 + sin(t * 2.2) * 0.14), forName: "tint")
        }
        for p in particles { renderer.material(p.mi, setFloat3: focus, forName: "focus") }
    }

    /// env.setParticleRatio(): draw a fraction of the falling particles (min 16).
    func setParticleRatio(_ ratio: Float) {
        for p in particles {
            let count = p.indexCount / 6
            let keep = max(16, Int((Float(count) * min(1, max(0.1, ratio))).rounded()))
            renderer.setNode(p.node, indexCount: Int32(min(count, keep) * 6))
        }
    }

    func destroy() {
        if let root = nodeIds.first { renderer.destroyNode(root) }
        model.destroy()
    }
}

import Foundation
import simd

/// The static village for one theme (shared/assets/world/<theme>.glb) plus the
/// handful of things world.ts animates every frame.
final class WorldScene {
    let theme: ThemeAsset
    private let model: UploadedModel
    private let renderer: SVRenderer
    let nodeIds: [Int32]
    private var sails: (id: Int32, center: SIMD3<Float>)?
    private var glider: Int32 = -1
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
            case "Paintbox windmill sails": sails = (nodeIds[i], spec.matrix.columns.3.xyz)
            case "Paper glider": glider = nodeIds[i]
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
        if let sails {
            let angle = 0.38 - t * 0.43 - 0.16 * sin(t * 0.7)
            renderer.setNode(sails.id, localTransform: M.compose(position: sails.center, rotation: SIMD3(0, atan2(19, 29), angle)))
        }
        if glider >= 0 {
            let a = t * 0.32 - 2.4
            let height = 6.4 + 1.55 * sin(3 * a)
            let center = SIMD3<Float>(cos(a) * 10, height, sin(a) * 10)
            let pitch = -atan(0.465 * cos(3 * a))
            let bank = -0.34 + 0.15 * cos(2 * a)
            let turn = M.rotationY(-a) * M.rotationX(pitch) * M.rotationZ(bank)
            renderer.setNode(glider, localTransform: M.translation(center) * turn)
        }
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

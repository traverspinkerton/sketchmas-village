import Foundation
import simd

struct CharacterMeta: Identifiable, Hashable {
    let id: String
    let label: String
    let emoji: String
    let swatch: String
    let danceToast: String

    static let all: [CharacterMeta] = [
        CharacterMeta(id: "penguin", label: "Penguin", emoji: "🐧", swatch: "#dbe9ff", danceToast: "🐧 Happy penguin dance!"),
        CharacterMeta(id: "bunny", label: "Bunny", emoji: "🐰", swatch: "#ffe4ee", danceToast: "🐰 Happy bunny hop!"),
        CharacterMeta(id: "bear", label: "Bear", emoji: "🐻", swatch: "#f7e5cf", danceToast: "🐻 Cozy bear wiggle!"),
        CharacterMeta(id: "fox", label: "Fox", emoji: "🦊", swatch: "#ffe5d1", danceToast: "🦊 Playful fox spin!"),
        CharacterMeta(id: "cat", label: "Cat", emoji: "🐱", swatch: "#e6e8fb", danceToast: "🐱 Purr-fect kitty dance!"),
        CharacterMeta(id: "frog", label: "Frog", emoji: "🐸", swatch: "#ddf6df", danceToast: "🐸 Ribbit boogie!"),
    ]

    static func of(_ id: String) -> CharacterMeta { all.first { $0.id == id } ?? all[0] }
    static func sanitize(_ id: String?) -> String { all.contains { $0.id == id } ? id! : "penguin" }
}

/// Uploads each (character, hat, scarf) glb once; instances share meshes and materials.
final class CharacterLibrary {
    private let renderer: SVRenderer
    private var theme: ThemeAsset
    private var cache: [String: UploadedModel] = [:]

    init(renderer: SVRenderer, theme: ThemeAsset) {
        self.renderer = renderer
        self.theme = theme
    }

    func model(character: String, scarf: String) -> UploadedModel? {
        let file = theme.characterFile(CharacterMeta.sanitize(character))
        let key = "\(file)|\(scarf.lowercased())"
        if let m = cache[key] { return m }
        // The theme values inside a character file come from whichever theme last
        // exported that hat, so the current theme's lighting is applied (shared/README.md).
        guard let prepared = try? PreparedModel.load(url: AssetPaths.assets.appendingPathComponent(file),
                                                     scarfLinear: SVColor.linear(scarf), lighting: theme.lighting) else { return nil }
        let m = UploadedModel(prepared, renderer: renderer)
        cache[key] = m
        return m
    }

    func destroyAll() {
        cache.values.forEach { $0.destroy() }
        cache = [:]
    }
}

/// A placed character: root → body → bodyMesh/armL/armR, plus footL/footR (waddle() in characters.ts).
final class CharacterInstance {
    let character: String
    let scarf: String
    private let renderer: SVRenderer
    let root: Int32
    private var body: Int32 = -1
    private var arms: [(id: Int32, pos: SIMD3<Float>)] = []
    private var feet: [(id: Int32, pos: SIMD3<Float>)] = []

    private typealias Joint = (id: Int32, pos: SIMD3<Float>)
    private var head, eyes, fringe, tail: Joint?
    private var last: Float = 0, phase: Float = 0, air: Float = 0, landing: Float = 0, greeting: Float = 0
    private let seed = Float.random(in: 0..<30)
    var isWaving: Bool { greeting > 0 }
    func greet() { greeting = 1 }
    private var gait: SIMD3<Float> {
        switch character {
        case "bunny": return SIMD3(14, 0.04, 0.21)
        case "frog": return SIMD3(12, 0.06, 0.27)
        case "bear": return SIMD3(10, 0.09, 0.055)
        case "fox": return SIMD3(13, 0.055, 0.09)
        case "cat": return SIMD3(14, 0.07, 0.085)
        default: return SIMD3(12, 0.13, 0.07)
        }
    }

    init?(library: CharacterLibrary, renderer: SVRenderer, character: String, scarf: String) {
        guard let model = library.model(character: character, scarf: scarf) else { return nil }
        self.character = CharacterMeta.sanitize(character)
        self.scarf = scarf
        self.renderer = renderer
        let ids = model.instantiate(parent: -1)
        guard let r = ids.first else { return nil }
        root = r
        let nodes = model.prepared.nodes
        // Nodes 0 ("root") and its first child with children ("body") are unnamed in the export.
        for c in nodes[0].children where !nodes[c].children.isEmpty { body = ids[c]; break }
        func find(_ name: String) -> (Int32, SIMD3<Float>)? {
            guard let i = nodes.firstIndex(where: { $0.name == name }) else { return nil }
            return (ids[i], nodes[i].matrix.columns.3.xyz)
        }
        head = find("head")
        eyes = find("eyes")
        fringe = find("scarfEnd")
        tail = find("tail")
        for n in ["armL", "armR"] { if let a = find(n) { arms.append((a.0, a.1)) } }
        for n in ["footL", "footR"] { if let f = find(n) { feet.append((f.0, f.1)) } }
    }

    func place(position: SIMD3<Float>, heading: Float) {
        renderer.setNode(root, localTransform: M.compose(position: position, rotation: SIMD3(0, heading, 0)))
    }

    private func pose(_ joint: Joint?, _ rotation: SIMD3<Float>, scale: SIMD3<Float> = .one) {
        guard let joint else { return }
        renderer.setNode(joint.id, localTransform: M.compose(position: joint.pos, rotation: rotation, scale: scale))
    }

    func waddle(t: Float, moving: Float, airborne: Bool, dance: Float = 0) {
        let dt = max(0, min(0.1, t - last))
        last = t
        let stride = max(0, min(1, moving))
        let hop = character == "bunny" || character == "frog"
        let g = gait
        if !airborne && stride > 0.04 { phase += dt * g.x * sqrt(moving) }
        if airborne { air += dt } else if air > 0 { air = 0; landing = 1 }
        let land = sin((1 - landing) * 2 * Float.pi) * landing
        landing = max(0, landing - dt * 3.2)
        let fly = min(1, air * 9)
        let leap = sin(min(1, air / 0.72) * Float.pi)
        let step = stride * (1 - fly)
        let swing = sin(phase) * step
        let bounce = (hop ? 0.5 - 0.5 * cos(phase) : abs(sin(phase))) * step
        let idle = (1 - stride) * (1 - fly)
        let clock = t + seed
        let breath = sin(t * 2.6 + seed)
        let hello = sin(greeting * Float.pi)
        greeting = max(0, greeting - dt / 1.45)
        let stretch = 0.022 * breath * idle + bounce * 0.045
        let squash = 1 + stretch + leap * 0.065 - land * 0.24
        let width = 1 / sqrt(squash)
        let roll = swing * g.y + idle * sin(t * 1.6 + seed) * 0.025 + sin(t * 20) * 0.26 * dance
        if body >= 0 {
            let y = bounce * g.z + abs(sin(t * 14)) * 0.22 * dance
            let pitch = 0.065 * step - leap * 0.08 + hello * 0.065
            renderer.setNode(body, localTransform: M.compose(position: SIMD3(0, y, 0),
                rotation: SIMD3(pitch, swing * 0.095, roll), scale: SIMD3(width, squash, width)))
        }
        let look = max(0, sin(clock * 1.3))
        let glance = look * look * look * idle
        let blink = max(0, 1 - abs(clock.truncatingRemainder(dividingBy: 3.64) - 1.5) / 0.095)
        pose(eyes, .zero, scale: SIMD3(1, 1 - blink * 0.93, 1))
        let tilt = -0.1 - breath * idle * 0.025 + land * 0.14 - leap * 0.11
        let turn = sin(clock * 0.63) * glance * 0.48
        pose(head, SIMD3(tilt, turn, -roll * 0.58 + 0.1 * glance + hello * 0.16),
             scale: SIMD3(repeating: character == "frog" ? 1.2 : 1.26))
        let flutter = sin(t * 15) * stride * 0.14 - land * 0.38
        pose(fringe, SIMD3(0.7 + stride * 0.6 + leap * 0.58 + flutter, -0.51 + sin(t * 4.8 + seed) * 0.19, 0))
        let wag = sin(clock * (hello > 0 ? 12 : 4.5)) * (0.56 + hello * 0.34)
        pose(tail, SIMD3(0.15 + sin(clock * 3) * 0.18 + leap * 0.24 - swing * 0.22, wag, 0))
        guard arms.count == 2 && feet.count == 2 else { return }
        for i in 0..<2 {
            let side: Float = i == 0 ? -1 : 1
            let flap = bounce * (character == "penguin" ? 0.35 : 0.12)
            let wave = i == 0 ? hello * (1.6 + sin(greeting * 23) * 0.4) : 0
            let raise = wave + (1.45 - side * sin(t * 20) * 0.45) * dance
            let rz = side * (0.35 + 0.06 * breath + flap + fly * 1.08 + raise)
            pose(arms[i], SIMD3(hop ? -bounce * 0.8 : side * swing * 0.57, 0, rz))
            let up = hop ? bounce : max(0, side * swing)
            var p = feet[i].pos
            p.y += up * (hop ? g.z + 0.04 : 0.12) + leap * (0.12 + side * 0.055)
            p.z += (hop ? 0.16 * bounce : -cos(phase) * side * 0.195 * step) + leap * side * 0.18
            let rotation = SIMD3<Float>(-0.34 * up - leap * side * 0.52, side * (0.16 + leap * 0.25), 0)
            renderer.setNode(feet[i].id, localTransform: M.compose(position: p, rotation: rotation, scale: SIMD3(1, 1.23, 1)))
        }
    }

    func destroy() { renderer.destroyNode(root) }
}

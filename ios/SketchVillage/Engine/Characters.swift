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
        for n in ["armL", "armR"] { if let a = find(n) { arms.append((a.0, a.1)) } }
        for n in ["footL", "footR"] { if let f = find(n) { feet.append((f.0, f.1)) } }
    }

    func place(position: SIMD3<Float>, heading: Float) {
        renderer.setNode(root, localTransform: M.compose(position: position, rotation: SIMD3(0, heading, 0)))
    }

    /// characters.ts waddle(), plus PenguinDance.apply() (kids.ts) when `dance` > 0 (its envelope).
    func waddle(t: Float, moving: Float, airborne: Bool, dance: Float = 0) {
        let s = sin(t * 11)
        let bouncy = character == "bunny" || character == "frog"
        let wave = sin(t * 20)
        if body >= 0 {
            let rz = s * (bouncy ? 0.08 : 0.13) * moving + wave * 0.26 * dance
            let y = abs(s) * (bouncy ? 0.11 : 0.06) * moving + abs(sin(t * 14)) * 0.22 * dance
            renderer.setNode(body, localTransform: M.compose(position: SIMD3(0, y, 0), rotation: SIMD3(0, 0, rz)))
        }
        if dance > 0, arms.count == 2 {
            renderer.setNode(arms[0].id, localTransform: M.compose(position: arms[0].pos, rotation: SIMD3(0, 0, -0.30 - (1.45 + wave * 0.45) * dance)))
            renderer.setNode(arms[1].id, localTransform: M.compose(position: arms[1].pos, rotation: SIMD3(0, 0, 0.30 + (1.45 - wave * 0.45) * dance)))
            waddleFeet(s: s, moving: moving)
            return
        }
        if arms.count == 2 {
            var rz0: Float, rz1: Float, rx0: Float = 0, rx1: Float = 0
            if airborne {
                rz0 = -0.30 - 1.15; rz1 = 0.30 + 1.15
            } else if character == "penguin" {
                let flap = s * 0.36 * moving
                rz0 = -0.30 - flap; rz1 = 0.30 + flap
            } else {
                rz0 = -0.30 - abs(s) * 0.14 * moving
                rz1 = 0.30 + abs(s) * 0.14 * moving
                rx0 = -s * 0.42 * moving
                rx1 = s * 0.42 * moving
            }
            renderer.setNode(arms[0].id, localTransform: M.compose(position: arms[0].pos, rotation: SIMD3(rx0, 0, rz0)))
            renderer.setNode(arms[1].id, localTransform: M.compose(position: arms[1].pos, rotation: SIMD3(rx1, 0, rz1)))
        }
        waddleFeet(s: s, moving: moving)
    }

    private func waddleFeet(s: Float, moving: Float) {
        if feet.count == 2 {
            var p0 = feet[0].pos, p1 = feet[1].pos
            p0.z = 0.12 + s * 0.12 * moving
            p1.z = 0.12 - s * 0.12 * moving
            renderer.setNode(feet[0].id, localTransform: M.translation(p0))
            renderer.setNode(feet[1].id, localTransform: M.translation(p1))
        }
    }

    func destroy() { renderer.destroyNode(root) }
}

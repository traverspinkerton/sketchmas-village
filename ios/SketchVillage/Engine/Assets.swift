import Foundation
import simd

/// Locations of the shared assets bundled from ../shared (see project.yml).
enum AssetPaths {
    static var assets: URL { Bundle.main.resourceURL!.appendingPathComponent("assets") }
    /// shared/materials/ios is a folder reference, so it lands in the bundle as "ios".
    static var materials: URL { Bundle.main.resourceURL!.appendingPathComponent("ios") }
}

enum GraphicsStyle: String, CaseIterable, Identifiable {
    case storybook, diorama, plush, classic
    var id: String { rawValue }
    var label: String {
        switch self {
        case .storybook: return "📖 Storybook"
        case .diorama: return "✨ Diorama"
        case .plush: return "🧸 Plush Clay"
        case .classic: return "❄️ Classic"
        }
    }
}

enum QualityTier: String, CaseIterable, Identifiable {
    case low, medium, high
    var id: String { rawValue }
}

/// `manifest.presets[style]` (same fields as StylePreset in src/graphics.ts).
struct StylePreset {
    var styleAmount: Float = 0, rimStrength: Float = 0, grainStrength: Float = 0, aoStrength: Float = 0
    var wrapStrength: Float = 0, windStrength: Float = 0, gouacheStrength: Float = 0, hatchStrength: Float = 0
    var envIntensity: Float = 0, exposure: Float = 1, usePost = false
    var bloomStrength: Float = 0, bloomRadius: Float = 0, bloomThreshold: Float = 2
    var inkStrength: Float = 0, inkThickness: Float = 1, inkDetailStrength: Float = 0
    var tiltShiftStrength: Float = 0, tiltShiftFocusY: Float = 0.5, tiltShiftBand: Float = 0.5
    var vignetteStrength: Float = 0, paperGrain: Float = 0, saturation: Float = 1, warmth: Float = 0, shadowLift: Float = 0

    init() {}

    init(_ d: [String: Any]) {
        func f(_ k: String, _ def: Float) -> Float { (d[k] as? NSNumber)?.floatValue ?? def }
        styleAmount = f("styleAmount", 0); rimStrength = f("rimStrength", 0); grainStrength = f("grainStrength", 0)
        aoStrength = f("aoStrength", 0); wrapStrength = f("wrapStrength", 0); windStrength = f("windStrength", 0)
        gouacheStrength = f("gouacheStrength", 0); hatchStrength = f("hatchStrength", 0); envIntensity = f("envIntensity", 0)
        exposure = f("exposure", 1); usePost = (d["usePost"] as? Bool) ?? false
        bloomStrength = f("bloomStrength", 0); bloomRadius = f("bloomRadius", 0); bloomThreshold = f("bloomThreshold", 2)
        inkStrength = f("inkStrength", 0); inkThickness = f("inkThickness", 1); inkDetailStrength = f("inkDetailStrength", 0)
        tiltShiftStrength = f("tiltShiftStrength", 0); tiltShiftFocusY = f("tiltShiftFocusY", 0.5); tiltShiftBand = f("tiltShiftBand", 0.5)
        vignetteStrength = f("vignetteStrength", 0); paperGrain = f("paperGrain", 0); saturation = f("saturation", 1)
        warmth = f("warmth", 0); shadowLift = f("shadowLift", 0)
    }
}

struct ScarfSwatch: Identifiable, Hashable {
    let hex: String
    let label: String
    var id: String { hex }
}

/// shared/assets/manifest.json
struct Manifest {
    let filamentVersion: String
    let characters: [String]
    let scarfSwatches: [ScarfSwatch]
    let presets: [GraphicsStyle: StylePreset]

    static let shared: Manifest = load()

    private static func load() -> Manifest {
        let url = AssetPaths.assets.appendingPathComponent("manifest.json")
        let json = (try? Data(contentsOf: url)).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any] ?? [:]
        let swatches = (json["scarfSwatches"] as? [[String: Any]] ?? []).compactMap { d -> ScarfSwatch? in
            guard let hex = d["hex"] as? String else { return nil }
            return ScarfSwatch(hex: hex.lowercased(), label: d["label"] as? String ?? hex)
        }
        var presets: [GraphicsStyle: StylePreset] = [:]
        for (k, v) in json["presets"] as? [String: Any] ?? [:] {
            if let style = GraphicsStyle(rawValue: k), let d = v as? [String: Any] { presets[style] = StylePreset(d) }
        }
        return Manifest(
            filamentVersion: json["filamentVersion"] as? String ?? "?",
            characters: json["characters"] as? [String] ?? ["penguin"],
            scarfSwatches: swatches,
            presets: presets
        )
    }
}

struct Collider {
    var x: Float, z: Float, r: Float
}

/// shared/assets/themes/<theme>.json
struct ThemeAsset {
    let id: String
    let hat: String
    let worldFile: String
    let characterFiles: [String: String]
    let clearColor: String
    /// Theme-wide sv_clay values: rimColor, shadowTint, inkColor, fogColor, hemiSky, ...
    let lighting: [String: SIMD3<Float>]
    let fogNear: Float
    let fogFar: Float
    let colliders: [Collider]
    let worldRadius: Float
    let pond: Collider
    // From the full theme object
    let label: String
    let holiday: String
    let tagline: String
    let skyTop: String
    let skyHorizon: String
    let fog: String
    let ground: String
    let accents: [String]
    let snowCaps: Bool
    let music: String

    static let ids = ["christmas", "winter", "spring", "summer", "autumn", "halloween"]
    private static var cache: [String: ThemeAsset] = [:]

    static func load(_ id: String) -> ThemeAsset {
        let key = ids.contains(id) ? id : "christmas"
        if let t = cache[key] { return t }
        let url = AssetPaths.assets.appendingPathComponent("themes/\(key).json")
        let data = (try? Data(contentsOf: url)) ?? Data()
        let t = ThemeAsset(json: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:], fallbackId: key)
        cache[key] = t
        return t
    }

    init(json: [String: Any], fallbackId: String) {
        id = json["id"] as? String ?? fallbackId
        hat = json["hat"] as? String ?? "santa"
        worldFile = json["world"] as? String ?? "world/\(fallbackId).glb"
        characterFiles = json["characters"] as? [String: String] ?? [:]
        clearColor = json["clearColor"] as? String ?? "#f1dbe8"
        var light: [String: SIMD3<Float>] = [:]
        let l = json["lighting"] as? [String: Any] ?? [:]
        for (k, v) in l {
            if let a = v as? [NSNumber], a.count == 3 { light[k] = SIMD3(a[0].floatValue, a[1].floatValue, a[2].floatValue) }
        }
        lighting = light
        fogNear = (l["fogNear"] as? NSNumber)?.floatValue ?? 1e6
        fogFar = (l["fogFar"] as? NSNumber)?.floatValue ?? 2e6
        colliders = (json["colliders"] as? [[String: Any]] ?? []).map {
            Collider(x: ($0["x"] as? NSNumber)?.floatValue ?? 0, z: ($0["z"] as? NSNumber)?.floatValue ?? 0, r: ($0["r"] as? NSNumber)?.floatValue ?? 0)
        }
        worldRadius = (json["worldRadius"] as? NSNumber)?.floatValue ?? 46
        let p = json["pond"] as? [String: Any] ?? [:]
        pond = Collider(x: (p["x"] as? NSNumber)?.floatValue ?? -26, z: (p["z"] as? NSNumber)?.floatValue ?? 9, r: (p["r"] as? NSNumber)?.floatValue ?? 5.5)
        let t = json["theme"] as? [String: Any] ?? [:]
        label = t["label"] as? String ?? fallbackId.capitalized
        holiday = t["holiday"] as? String ?? "Christmas"
        tagline = t["tagline"] as? String ?? ""
        let sky = t["sky"] as? [String: Any] ?? [:]
        skyTop = sky["top"] as? String ?? "#6f8fd8"
        skyHorizon = sky["horizon"] as? String ?? "#f6c9d9"
        fog = t["fog"] as? String ?? clearColor
        ground = t["ground"] as? String ?? "#f7f9ff"
        accents = t["accents"] as? [String] ?? ["#e63946"]
        snowCaps = t["snowCaps"] as? Bool ?? false
        music = t["music"] as? String ?? "jingle"
    }

    func characterFile(_ character: String) -> String {
        characterFiles[character] ?? "characters/\(character)-\(hat).glb"
    }

    /// The 13 theme constants every natively-built sv_clay / sv_unlit instance gets.
    static let clayThemeParams = ["rimColor", "shadowTint", "inkColor", "fogColor", "hemiSky", "hemiGround", "sunRadiance",
                                  "sunDir", "bounceRadiance", "bounceDir", "envTop", "envHorizon", "envGround"]
}

/// Static village layout (src/world.ts constants) and the ground height field.
enum WorldLayout {
    static let worldRadius: Float = 46
    static let ringRadius: Float = 17
    static let pond = Collider(x: -26, z: 9, r: 5.5)

    /// Port of `groundHeight()` in src/world.ts.
    static func groundHeight(_ x: Float, _ z: Float) -> Float {
        let r = hypotf(x, z)
        let hills = sin(x * 0.15) * cos(z * 0.13) * 0.55 + sin((x + z) * 0.07) * 0.45
        let pondK = smoothstep(pond.r + 1, pond.r + 5, hypotf(x - pond.x, z - pond.z))
        let rim = smoothstep(44, 70, r) * (r - 44) * 0.55
        return hills * smoothstep(20, 30, r) * pondK + rim
    }
}

import Foundation

/// A point on the cutout image, 0–1000 of its width and height from the top left (RigPoint in src/shared.ts).
struct RigPoint: Equatable, Hashable {
    var x: Float
    var y: Float

    init(_ x: Float, _ y: Float) {
        self.x = x
        self.y = y
    }
}

extension RigPoint: Codable {
    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        let x = try c.decode(Float.self)
        let y = try c.decode(Float.self)
        guard x.isFinite, y.isFinite else {
            throw DecodingError.dataCorruptedError(in: c, debugDescription: "Non-finite RigPoint")
        }
        self.x = max(0, min(1000, x)).rounded()
        self.y = max(0, min(1000, y)).rounded()
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(Int(max(0, min(1000, x)).rounded()))
        try c.encode(Int(max(0, min(1000, y)).rounded()))
    }
}

struct RigBone: Codable, Equatable {
    var from: RigPoint
    var to: RigPoint
}

struct RigSpot: Codable, Equatable {
    var c: RigPoint
    var w: Float
    var h: Float
}

struct RigMouth: Codable, Equatable {
    var c: RigPoint
    var w: Float
    var h: Float
    var open: Bool

    var asSpot: RigSpot { RigSpot(c: c, w: w, h: h) }
}

/// Where the moving parts of a drawing are, so it can walk, wave, blink and talk (Rig in src/shared.ts).
struct Rig: Equatable {
    var eyes: [RigSpot]
    var mouth: RigMouth?
    var neck: RigPoint?
    var arms: [RigBone]
    var legs: [RigBone]
    var wings: [RigBone]
    var tails: [RigBone]
    var floppy: [RigBone]

    static let empty = Rig(eyes: [], mouth: nil, neck: nil, arms: [], legs: [], wings: [], tails: [], floppy: [])

    /// Mirrors sanitizeRig() in src/shared.ts: keeps only well-formed, bounded rig data. Never throws.
    static func sanitize(json raw: Any?) -> Rig? {
        guard let r = raw as? [String: Any] else { return nil }
        func rigNum(_ v: Any?, maxVal: Double = 1000) -> Float? {
            guard !(v is Bool) else { return nil }
            let d: Double
            if let n = v as? NSNumber { d = n.doubleValue }
            else if let s = v as? String, let parsed = Double(s.trimmingCharacters(in: .whitespaces)) { d = parsed }
            else { return nil }
            guard d.isFinite else { return nil }
            return Float(max(0, min(maxVal, d)).rounded())
        }
        func rigPoint(_ v: Any?) -> RigPoint? {
            guard let arr = v as? [Any], arr.count >= 2,
                  let x = rigNum(arr[0]), let y = rigNum(arr[1]) else { return nil }
            return RigPoint(x, y)
        }
        func rigSpot(_ v: Any?) -> RigSpot? {
            guard let d = v as? [String: Any],
                  let c = rigPoint(d["c"]),
                  let w = rigNum(d["w"]), w > 0,
                  let h = rigNum(d["h"]), h > 0 else { return nil }
            return RigSpot(c: c, w: w, h: h)
        }
        func rigBones(_ v: Any?, limit: Int) -> [RigBone] {
            guard let arr = v as? [Any] else { return [] }
            var out: [RigBone] = []
            for item in arr {
                guard let d = item as? [String: Any],
                      let from = rigPoint(d["from"]),
                      let to = rigPoint(d["to"]) else { continue }
                if hypotf(to.x - from.x, to.y - from.y) > 12 {
                    out.append(RigBone(from: from, to: to))
                    if out.count >= limit { break }
                }
            }
            return out
        }

        let eyesRaw = (r["eyes"] as? [Any]) ?? []
        let eyes = eyesRaw.prefix(6).compactMap { rigSpot($0) }
        let mouthSpot = rigSpot(r["mouth"])
        let mouthOpen = ((r["mouth"] as? [String: Any])?["open"] as? Bool) == true
        let mouth = mouthSpot.map { RigMouth(c: $0.c, w: $0.w, h: $0.h, open: mouthOpen) }
        return Rig(
            eyes: eyes,
            mouth: mouth,
            neck: rigPoint(r["neck"]),
            arms: rigBones(r["arms"], limit: 6),
            legs: rigBones(r["legs"], limit: 8),
            wings: rigBones(r["wings"], limit: 4),
            tails: rigBones(r["tails"], limit: 3),
            floppy: rigBones(r["floppy"], limit: 8)
        )
    }
}

private struct AnyJSON: Decodable {
    let value: Any

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { value = NSNull() }
        else if let b = try? c.decode(Bool.self) { value = b }
        else if let i = try? c.decode(Int.self) { value = NSNumber(value: i) }
        else if let d = try? c.decode(Double.self) { value = NSNumber(value: d) }
        else if let s = try? c.decode(String.self) { value = s }
        else if let a = try? c.decode([AnyJSON].self) { value = a.map(\.value) }
        else if let o = try? c.decode([String: AnyJSON].self) { value = o.mapValues(\.value) }
        else { value = NSNull() }
    }
}

extension Rig: Codable {
    private enum CodingKeys: String, CodingKey {
        case eyes, mouth, neck, arms, legs, wings, tails, floppy
    }

    init(from decoder: Decoder) throws {
        let raw = try AnyJSON(from: decoder).value
        guard let sanitized = Rig.sanitize(json: raw) else {
            throw DecodingError.dataCorrupted(DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Invalid Rig object"))
        }
        self = sanitized
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(eyes, forKey: .eyes)
        try c.encode(mouth, forKey: .mouth)
        try c.encode(neck, forKey: .neck)
        try c.encode(arms, forKey: .arms)
        try c.encode(legs, forKey: .legs)
        try c.encode(wings, forKey: .wings)
        try c.encode(tails, forKey: .tails)
        try c.encode(floppy, forKey: .floppy)
    }
}

/// Mirrors src/shared.ts (the Worker's JSON shapes).
struct Creation: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var kind: String
    var behavior: String   // walker | hopper | flyer | still | vehicle
    var facing: String     // left | right | front
    var size: Float
    var greeting: String
    var artist: String?
    var x: Float
    var z: Float
    var aspect: Float
    var createdAt: Double
    var googlyEyes: Bool?
    var rig: Rig?

    private enum CodingKeys: String, CodingKey {
        case id, name, kind, behavior, facing, size, greeting, artist, x, z, aspect, createdAt, googlyEyes, rig
    }

    init(id: String, name: String, kind: String, behavior: String, facing: String, size: Float, greeting: String,
         artist: String? = nil, x: Float, z: Float, aspect: Float, createdAt: Double, googlyEyes: Bool? = nil, rig: Rig? = nil) {
        self.id = id
        self.name = name
        self.kind = kind
        self.behavior = behavior
        self.facing = facing
        self.size = size
        self.greeting = greeting
        self.artist = artist
        self.x = x
        self.z = z
        self.aspect = aspect
        self.createdAt = createdAt
        self.googlyEyes = googlyEyes
        self.rig = rig
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        kind = try c.decode(String.self, forKey: .kind)
        behavior = try c.decode(String.self, forKey: .behavior)
        facing = try c.decode(String.self, forKey: .facing)
        size = try c.decode(Float.self, forKey: .size)
        greeting = try c.decode(String.self, forKey: .greeting)
        artist = try c.decodeIfPresent(String.self, forKey: .artist)
        x = try c.decode(Float.self, forKey: .x)
        z = try c.decode(Float.self, forKey: .z)
        aspect = try c.decode(Float.self, forKey: .aspect)
        createdAt = try c.decode(Double.self, forKey: .createdAt)
        googlyEyes = try c.decodeIfPresent(Bool.self, forKey: .googlyEyes)
        if c.contains(.rig) {
            // Malformed or null rig falls back safely to nil (cartoon path).
            if let raw = try? c.decode(AnyJSON.self, forKey: .rig) {
                rig = Rig.sanitize(json: raw.value)
            } else {
                rig = nil
            }
        } else {
            rig = nil
        }
    }
}

/// Someone (or something) the server spotted in a photo of a drawing (Subject in src/net.ts).
struct Subject: Codable, Equatable {
    var kind: String
    var role: String // "star" | "friend"
    /// [x0, y0, x1, y1] in 0–1000 of the photo.
    var box: [Float]
    var look: String
    var hidden: String
    var name: String
    var greeting: String
    var behavior: String
    var size: Float
    var alive: Bool
    var scribble: Bool

    private enum CodingKeys: String, CodingKey {
        case kind, role, box, look, hidden, name, greeting, behavior, size, alive, scribble
    }

    init(kind: String, role: String = "star", box: [Float] = [0, 0, 1000, 1000], look: String = "",
         hidden: String = "", name: String = "Doodle", greeting: String = "Hi!", behavior: String = "walker",
         size: Float = 1.6, alive: Bool = true, scribble: Bool = false) {
        self.kind = kind
        self.role = role
        self.box = box
        self.look = look
        self.hidden = hidden
        self.name = name
        self.greeting = greeting
        self.behavior = behavior
        self.size = size
        self.alive = alive
        self.scribble = scribble
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)) ?? "doodle"
        role = (try? c.decode(String.self, forKey: .role)) ?? "star"
        let rawBox = (try? c.decode([Float].self, forKey: .box)) ?? [0, 0, 1000, 1000]
        box = rawBox.count >= 4 ? Array(rawBox.prefix(4)) : [0, 0, 1000, 1000]
        look = (try? c.decode(String.self, forKey: .look)) ?? kind
        hidden = (try? c.decode(String.self, forKey: .hidden)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? "Doodle"
        greeting = (try? c.decode(String.self, forKey: .greeting)) ?? "Hi!"
        behavior = (try? c.decode(String.self, forKey: .behavior)) ?? "walker"
        size = (try? c.decode(Float.self, forKey: .size)) ?? 1.6
        alive = (try? c.decode(Bool.self, forKey: .alive)) ?? true
        scribble = (try? c.decode(Bool.self, forKey: .scribble)) ?? false
    }
}

/// Response from POST /api/worlds/:id/lift (Lifted in src/net.ts).
struct Lifted: Equatable {
    var image: String
    var faithful: Float?
    var facing: String
    var rig: Rig?
}

extension Lifted: Decodable {
    private enum CodingKeys: String, CodingKey { case image, faithful, facing, rig }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        image = try c.decode(String.self, forKey: .image)
        faithful = try? c.decodeIfPresent(Float.self, forKey: .faithful)
        facing = (try? c.decode(String.self, forKey: .facing)) ?? "front"
        if c.contains(.rig), let raw = try? c.decode(AnyJSON.self, forKey: .rig) {
            rig = Rig.sanitize(json: raw.value)
        } else {
            rig = nil
        }
    }
}

/// Identity payload sent in POST /api/worlds/:id/creations `identity` form field.
struct UploadIdentity: Encodable, Equatable {
    var kind: String
    var name: String
    var greeting: String
    var behavior: String
    var size: Float
    var alive: Bool
    var facing: String
    var hasEyes: Bool
}

struct ThemeSettings: Codable, Equatable {
    var preset: String
    var skyTop: String?
    var ground: String?
    var accent: String?
    var particles: String?

    static let `default` = ThemeSettings(preset: "christmas")
}

struct WorldInfo: Codable, Equatable {
    var id: String
    var name: String
    var theme: ThemeSettings
    var locked: Bool
    var exists: Bool
    var createdAt: Double?
}

struct PlayerState: Codable, Equatable {
    var id: String
    var color: String
    var character: String?
    var x: Float
    var z: Float
    var ry: Float
    var moving: Bool
}

struct VisitorGesture: Decodable {
    enum Action: String, Decodable { case jump, wave, rally, star, greet }
    let action: Action
    let drawing: String?
}

enum ServerMessage {
    case gesture(id: String, gesture: VisitorGesture)
    case hello(you: String, color: String, players: [PlayerState])
    case creation(Creation)
    case removed(id: String)
    case player(PlayerState)
    case left(id: String)
    case settings(name: String, theme: ThemeSettings, locked: Bool, themeChanged: Bool, authChanged: Bool)

    static func decode(_ data: Data) -> ServerMessage? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = obj["t"] as? String else { return nil }
        let dec = JSONDecoder()
        func sub<T: Decodable>(_ key: String, _ type: T.Type) -> T? {
            guard let v = obj[key], let d = try? JSONSerialization.data(withJSONObject: v) else { return nil }
            return try? dec.decode(T.self, from: d)
        }
        switch t {
        case "hello":
            return .hello(you: obj["you"] as? String ?? "", color: obj["color"] as? String ?? "#e63946", players: sub("players", [PlayerState].self) ?? [])
        case "creation":
            return sub("creation", Creation.self).map { .creation($0) }
        case "removed":
            return (obj["id"] as? String).map { .removed(id: $0) }
        case "gesture":
            guard let id = obj["id"] as? String, let gesture = sub("gesture", VisitorGesture.self),
                  gesture.action != .greet || gesture.drawing != nil else { return nil }
            return .gesture(id: id, gesture: gesture)
        case "player":
            return sub("p", PlayerState.self).map { .player($0) }
        case "left":
            return (obj["id"] as? String).map { .left(id: $0) }
        case "settings":
            return .settings(name: obj["name"] as? String ?? "", theme: sub("theme", ThemeSettings.self) ?? .default,
                             locked: obj["locked"] as? Bool ?? false, themeChanged: obj["themeChanged"] as? Bool ?? false,
                             authChanged: obj["authChanged"] as? Bool ?? false)
        default:
            return nil
        }
    }
}

enum VillageCode {
    static let regex = try! NSRegularExpression(pattern: "^[a-z0-9][a-z0-9-]{2,39}$")
    private static let chars = Array("abcdefghjkmnpqrstuvwxyz23456789")

    static func isValid(_ s: String) -> Bool {
        regex.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    /// extractVillageCode() in village-ui.ts: a bare code or a /w/<code> link.
    static func extract(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        var candidate = trimmed
        if let r = trimmed.range(of: #"/w/([a-zA-Z0-9-]+)"#, options: .regularExpression) {
            candidate = String(trimmed[r].dropFirst(3))
        }
        candidate = candidate.lowercased()
        return isValid(candidate) ? candidate : nil
    }

    /// makeVillageCode() in shared.ts.
    static func make(from name: String) -> String {
        var slug = name.lowercased().folding(options: .diacriticInsensitive, locale: .init(identifier: "en_US_POSIX"))
        slug = slug.replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
        slug = slug.replacingOccurrences(of: "^-+|-+$", with: "", options: .regularExpression)
        slug = String(slug.prefix(28)).replacingOccurrences(of: "-+$", with: "", options: .regularExpression)
        let base = slug.count >= 2 ? slug : "village"
        var suffix = ""
        for _ in 0..<4 { suffix.append(chars[Int(UInt8.random(in: 0...255)) % chars.count]) }
        return "\(base)-\(suffix)"
    }

    /// cleanName() in shared.ts.
    static func cleanName(_ raw: String, max: Int = 24) -> String {
        var s = raw.replacingOccurrences(of: "[\\u0000-\\u001f<>{}\"`\\\\]", with: "", options: .regularExpression)
        s = s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        return String(s.prefix(max))
    }
}

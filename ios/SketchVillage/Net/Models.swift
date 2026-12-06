import Foundation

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

enum ServerMessage {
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

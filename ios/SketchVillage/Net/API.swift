import Foundation

/// Port of src/net.ts: the Worker's REST API plus per-village tokens.
enum APIError: LocalizedError {
    case locked(String)
    case http(Int, String, code: String?)
    case transport(String)

    var errorDescription: String? {
        switch self {
        case .locked(let m): return m
        case .http(_, let m, _): return m
        case .transport(let m): return m
        }
    }
    var isAuth: Bool { if case .locked = self { return true } else { return false } }
}

final class API {
    static let shared = API()
    private static let overrideKey = "sv.apiBaseOverride"

    /// Info.plist SVAPIBaseURL (Debug: http://localhost:1337, Release: production)
    /// unless overridden from the debug menu.
    static var defaultBaseURL: String {
        (Bundle.main.object(forInfoDictionaryKey: "SVAPIBaseURL") as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "http://localhost:1337"
    }

    var baseURL: URL {
        let s = UserDefaults.standard.string(forKey: API.overrideKey).flatMap { $0.isEmpty ? nil : $0 } ?? API.defaultBaseURL
        return URL(string: s) ?? URL(string: "http://localhost:1337")!
    }

    func setBaseOverride(_ s: String?) {
        UserDefaults.standard.set(s?.trimmingCharacters(in: .whitespaces), forKey: API.overrideKey)
    }
    var baseOverride: String? { UserDefaults.standard.string(forKey: API.overrideKey) }

    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 30
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    // MARK: Tokens (village-token:<world> in localStorage on the web)

    func token(_ world: String) -> String? { UserDefaults.standard.string(forKey: "village-token:\(world)") }
    func setToken(_ world: String, _ token: String?) {
        if let token, !token.isEmpty { UserDefaults.standard.set(token, forKey: "village-token:\(world)") }
        else { UserDefaults.standard.removeObject(forKey: "village-token:\(world)") }
    }

    // MARK: URLs

    func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        var c = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { c.queryItems = query }
        return c.url!
    }

    func imageURL(world: String, id: String) -> URL {
        url("/api/worlds/\(world)/images/\(id).png", query: token(world).map { [URLQueryItem(name: "key", value: $0)] } ?? [])
    }

    func webSocketURL(world: String) -> URL {
        var c = URLComponents(url: url("/api/worlds/\(world)/ws"), resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        if let t = token(world) { c.queryItems = [URLQueryItem(name: "key", value: t)] }
        return c.url!
    }

    /// The web link people share (/w/<code>).
    func villageLink(_ world: String) -> URL { url("/w/\(world)") }

    // MARK: Requests

    private func send(_ req: URLRequest, fallback: String) async throws -> Data {
        let data: Data, resp: URLResponse
        do { (data, resp) = try await session.data(for: req) } catch { throw APIError.transport(error.localizedDescription) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            var msg = fallback, code: String?
            if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let e = obj["error"] as? String { msg = e }
                code = obj["code"] as? String
            }
            if status == 401 { throw APIError.locked(msg) }
            throw APIError.http(status, msg, code: code)
        }
        return data
    }

    private func request(_ path: String, method: String = "GET", world: String? = nil, json: Any? = nil) -> URLRequest {
        var r = URLRequest(url: url(path))
        r.httpMethod = method
        if let world, let t = token(world) { r.setValue("Bearer \(t)", forHTTPHeaderField: "Authorization") }
        if let json {
            r.setValue("application/json", forHTTPHeaderField: "content-type")
            r.httpBody = try? JSONSerialization.data(withJSONObject: json)
        }
        return r
    }

    private func decode<T: Decodable>(_ t: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw APIError.transport("Unexpected response: \(error)") }
    }

    private struct WorldResponse: Decodable { var world: WorldInfo; var token: String? }

    func getWorldInfo(_ world: String) async throws -> WorldInfo {
        try decode(WorldInfo.self, try await send(request("/api/worlds/\(world)"), fallback: "Failed to load village"))
    }

    func createWorld(_ world: String, name: String, theme: ThemeSettings, password: String?) async throws -> (WorldInfo, String?) {
        var body: [String: Any] = ["name": name, "theme": ["preset": theme.preset]]
        if let password, !password.isEmpty { body["password"] = password }
        let r = try decode(WorldResponse.self, try await send(request("/api/worlds/\(world)", method: "POST", json: body), fallback: "Could not create village."))
        if let t = r.token { setToken(world, t) }
        return (r.world, r.token)
    }

    /// Creates a village with a fresh code, retrying on 409 like the web home screen.
    func createVillage(name: String, theme: ThemeSettings, password: String?) async throws -> WorldInfo {
        var lastError: Error = APIError.transport("Could not create village.")
        for _ in 0..<3 {
            let code = VillageCode.make(from: name)
            do { return try await createWorld(code, name: name, theme: theme, password: password).0 } catch let e as APIError {
                if case .http(409, _, _) = e { lastError = e; continue }
                throw e
            }
        }
        throw lastError
    }

    func unlock(_ world: String, password: String) async throws -> WorldInfo {
        let r = try decode(WorldResponse.self, try await send(request("/api/worlds/\(world)/unlock", method: "POST", json: ["password": password]), fallback: "Wrong password."))
        if let t = r.token { setToken(world, t) }
        return r.world
    }

    func updateSettings(_ world: String, name: String?, theme: ThemeSettings?, password: String??) async throws -> WorldInfo {
        var body: [String: Any] = [:]
        if let name { body["name"] = name }
        if let theme { body["theme"] = ["preset": theme.preset] }
        if let password { body["password"] = password ?? NSNull() }
        let r = try decode(WorldResponse.self, try await send(request("/api/worlds/\(world)/settings", method: "PATCH", world: world, json: body), fallback: "Could not save settings."))
        if let t = r.token { setToken(world, t) }
        return r.world
    }

    private struct CreationsResponse: Decodable { var creations: [Creation] }
    func listCreations(_ world: String) async throws -> [Creation] {
        try decode(CreationsResponse.self, try await send(request("/api/worlds/\(world)/creations", world: world), fallback: "Could not load drawings")).creations
    }

    struct Upload {
        var image: Data       // PNG cutout
        var preview: Data     // JPEG on white
        var hint: String
        var artist: String
        var holiday: String
        var x: Float
        var z: Float
        var aspect: Float
        var eyes: Bool
    }

    private struct UploadResponse: Decodable { var creation: Creation }
    func uploadCreation(_ world: String, _ u: Upload) async throws -> Creation {
        let boundary = "sv-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".data(using: .utf8)!)
        }
        func file(_ name: String, _ filename: String, _ type: String, _ data: Data) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"; filename=\"\(filename)\"\r\nContent-Type: \(type)\r\n\r\n".data(using: .utf8)!)
            body.append(data)
            body.append("\r\n".data(using: .utf8)!)
        }
        file("image", "drawing.png", "image/png", u.image)
        file("preview", "preview.jpg", "image/jpeg", u.preview)
        field("hint", u.hint)
        field("artist", u.artist)
        field("holiday", u.holiday)
        field("x", String(u.x))
        field("z", String(u.z))
        field("aspect", String(u.aspect))
        field("eyes", u.eyes ? "auto" : "off")
        body.append("--\(boundary)--\r\n".data(using: .utf8)!)
        var r = request("/api/worlds/\(world)/creations", method: "POST", world: world)
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "content-type")
        r.httpBody = body
        r.timeoutInterval = 90
        return try decode(UploadResponse.self, try await send(r, fallback: "Upload failed")).creation
    }

    /// polishDrawing(): the server redraws the drawing; nil when the model is unavailable.
    func polish(_ world: String, preview: Data, hint: String, holiday: String, aspect: Float) async throws -> RGBAImage? {
        let boundary = "sv-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) {
            body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".data(using: .utf8)!)
        }
        body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"preview\"; filename=\"preview.jpg\"\r\nContent-Type: image/jpeg\r\n\r\n".data(using: .utf8)!)
        body.append(preview)
        body.append("\r\n".data(using: .utf8)!)
        field("hint", hint)
        field("holiday", holiday)
        field("aspect", String(aspect))
        field("seed", String(Int.random(in: 0..<Int(Int32.max))))
        body.append("--\(boundary)--\r\n".data(using: .utf8)!)
        var r = request("/api/worlds/\(world)/polish", method: "POST", world: world)
        r.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "content-type")
        r.httpBody = body
        r.timeoutInterval = 30
        let data = try await send(r, fallback: "Polish failed")
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let s = obj["image"] as? String, let comma = s.firstIndex(of: ","),
              let bytes = Data(base64Encoded: String(s[s.index(after: comma)...])) else { return nil }
        return RGBAImage(data: bytes)
    }

    func deleteCreation(_ world: String, id: String) async throws {
        do { _ = try await send(request("/api/worlds/\(world)/creations/\(id)", method: "DELETE", world: world), fallback: "Delete failed") }
        catch APIError.http(404, _, _) {}
    }

    func image(world: String, id: String) async -> RGBAImage? {
        guard let (data, resp) = try? await session.data(from: imageURL(world: world, id: id)),
              (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return RGBAImage(data: data)
    }
}

/// Recent villages (the web keeps the last one in localStorage "world").
enum RecentVillages {
    struct Entry: Codable, Identifiable, Equatable { var id: String; var name: String; var preset: String; var visitedAt: Double }
    private static let key = "sv.recentVillages"

    static func all() -> [Entry] {
        guard let d = UserDefaults.standard.data(forKey: key), let list = try? JSONDecoder().decode([Entry].self, from: d) else { return [] }
        return list.sorted { $0.visitedAt > $1.visitedAt }
    }

    static func remember(_ info: WorldInfo) {
        var list = all().filter { $0.id != info.id }
        list.insert(Entry(id: info.id, name: info.name, preset: info.theme.preset, visitedAt: Date().timeIntervalSince1970), at: 0)
        if let d = try? JSONEncoder().encode(Array(list.prefix(8))) { UserDefaults.standard.set(d, forKey: key) }
    }

    static func forget(_ id: String) {
        let list = all().filter { $0.id != id }
        if let d = try? JSONEncoder().encode(list) { UserDefaults.standard.set(d, forKey: key) }
    }
}

/// Live in net.ts: WebSocket with exponential-backoff reconnects; close 4001 = needs a password.
final class LiveSocket: NSObject, URLSessionWebSocketDelegate {
    private let world: String
    private let onMessage: (ServerMessage) -> Void
    private let onAuthError: () -> Void
    private var task: URLSessionWebSocketTask?
    private var session: URLSession!
    private var retry: Double = 0.5
    private var closed = false
    private var open = false

    init(world: String, onMessage: @escaping (ServerMessage) -> Void, onAuthError: @escaping () -> Void) {
        self.world = world
        self.onMessage = onMessage
        self.onAuthError = onAuthError
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: .main)
        connect()
    }

    private func connect() {
        guard !closed else { return }
        let t = session.webSocketTask(with: API.shared.webSocketURL(world: world))
        task = t
        t.resume()
        receive(t)
    }

    private func receive(_ t: URLSessionWebSocketTask) {
        t.receive { [weak self] result in
            guard let self, self.task === t else { return }
            switch result {
            case .success(let msg):
                var data: Data?
                switch msg {
                case .string(let s): data = s.data(using: .utf8)
                case .data(let d): data = d
                @unknown default: break
                }
                if let data, let m = ServerMessage.decode(data) { DispatchQueue.main.async { self.onMessage(m) } }
                self.receive(t)
            case .failure:
                DispatchQueue.main.async { self.dropped(t, code: t.closeCode.rawValue) }
            }
        }
    }

    private func dropped(_ t: URLSessionWebSocketTask, code: Int) {
        guard task === t else { return }
        task = nil
        open = false
        if closed { return }
        if code == 4001 { onAuthError(); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + retry) { [weak self] in self?.connect() }
        retry = min(10, retry * 2)
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        if webSocketTask === task { retry = 0.5; open = true }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        dropped(webSocketTask, code: closeCode.rawValue)
    }

    /// Reconnect with the current token (after unlocking or a password change).
    func reconnect() {
        let prev = task
        task = nil
        prev?.cancel(with: .normalClosure, reason: nil)
        retry = 0.5
        connect()
    }

    func send(_ obj: [String: Any]) {
        guard open, let t = task, let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) else { return }
        t.send(.string(s)) { _ in }
    }

    func close() {
        closed = true
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        session.invalidateAndCancel()
    }
}

import Foundation
import SwiftUI
import UIKit

/// App state: which screen is up, the current village, live updates and the
/// HUD's view of the engine. The bootHome()/bootVillage() glue of src/main.ts.
@MainActor
final class AppModel: ObservableObject {
    enum Screen: Equatable { case home, loading(String), village }

    @Published var screen: Screen = .home
    @Published var info: WorldInfo?
    @Published var creations: [Creation] = []
    @Published var labels: [ScreenLabel] = []
    @Published var toast: String?
    @Published var celebration: Creation?
    @Published var needsUnlock = false
    @Published var unlockMessage: String?
    @Published var joystick: (origin: CGPoint, knob: CGSize)?
    @Published var stats = EngineStats()
    @Published var character = "penguin"
    @Published var scarf = "#e63946"
    @Published var visitors = 0
    @Published var engineError: String?
    @Published var showWelcome = false
    @Published var sheetOpen = false { didSet { syncInput() } }
    @Published var findFriendId: String?

    private(set) var engine: GameEngine?
    private weak var view: GameUIView?
    private var live: LiveSocket?
    private var toastTask: Task<Void, Never>?
    private var homeTheme = ThemeAsset.load("christmas")
    private var worldReady = false

    var theme: ThemeAsset { engine?.theme ?? homeTheme }

    // MARK: Engine

    func attach(view v: GameUIView) {
        view = v
        do {
            let e = try GameEngine(layer: v.metalLayer, theme: homeTheme)
            engine = e
            v.engine = e
            character = e.character
            scarf = e.scarf
            e.onLabels = { [weak self] l in self?.labels = l }
            e.onStats = { [weak self] s in self?.stats = s }
            e.onGreet = { _ in }
            e.onMove = { [weak self] m in self?.live?.send(m) }
            v.onTap = { [weak self] p in self?.handleTap(p) }
            v.onJoystick = { [weak self] o, k in self?.joystick = o.map { ($0, k) } }
            Task {
                do {
                    try await e.loadWorld(theme: homeTheme)
                    worldReady = true
                    if let pending = pendingVillage { pendingVillage = nil; await open(pending) }
                } catch { engineError = "Could not load the village: \(error.localizedDescription)" }
            }
        } catch {
            engineError = error.localizedDescription
        }
    }

    private var pendingVillage: String?

    private func syncInput() {
        engine?.inputEnabled = screen == .village && !sheetOpen && !needsUnlock && !showWelcome
    }

    // MARK: Navigation

    /// Enter a village by code (bootVillage).
    func open(_ code: String) async {
        guard let engine, worldReady else { pendingVillage = code; screen = .loading(code); return }
        screen = .loading(code)
        live?.close()
        live = nil
        var w: WorldInfo
        do { w = try await API.shared.getWorldInfo(code) } catch {
            w = WorldInfo(id: code, name: code, theme: .default, locked: false, exists: false, createdAt: nil)
            flash("🐧 Couldn't reach the village server.")
        }
        info = w
        let t = ThemeAsset.load(w.theme.preset)
        if t.id != engine.theme.id {
            do { try await engine.loadWorld(theme: t) } catch { engineError = error.localizedDescription }
        }
        engine.enterVillage(code)
        creations = []
        RecentVillages.remember(w)
        UserDefaults.standard.set(code, forKey: "world")
        screen = .village
        if w.locked && API.shared.token(code) == nil {
            promptUnlock(nil)
        } else {
            // Automation (`-autoplay YES`) skips the welcome card.
            showWelcome = !UserDefaults.standard.bool(forKey: "autoplay")
            await loadCreations()
        }
        syncInput()
    }

    func goHome() {
        live?.close()
        live = nil
        engine?.enterHome()
        info = nil
        creations = []
        labels = []
        showWelcome = false
        needsUnlock = false
        screen = .home
        if let engine, engine.theme.id != homeTheme.id {
            Task { try? await engine.loadWorld(theme: homeTheme) }
        }
        syncInput()
    }

    func startPlaying() {
        showWelcome = false
        syncInput()
    }

    private func loadCreations() async {
        guard let code = info?.id else { return }
        do {
            let list = try await API.shared.listCreations(code)
            for c in list { add(c, celebrate: false) }
            startLive()
        } catch let e as APIError where e.isAuth {
            promptUnlock(nil)
        } catch {
            flash("🐧 Oops! The village is taking a quick nap. Try again soon!")
            startLive()
        }
    }

    private func startLive() {
        guard let code = info?.id else { return }
        live?.close()
        live = LiveSocket(world: code, onMessage: { [weak self] m in self?.handle(m) },
                          onAuthError: { [weak self] in self?.promptUnlock("The village password was updated. Enter the new password to continue.") })
    }

    private func handle(_ m: ServerMessage) {
        guard let engine else { return }
        switch m {
        case .hello(_, _, let players):
            players.forEach { engine.upsertVisitor($0) }
            visitors = engine.visitorCount
            engine.forceSendPosition()
        case .creation(let c):
            let isNew = !creations.contains { $0.id == c.id }
            add(c, celebrate: true)
            if isNew && !sheetOpen { flash("\(c.name) just arrived\(c.artist.map { ", drawn by \($0)" } ?? "")!") }
        case .removed(let id):
            remove(id)
        case .player(let p):
            engine.upsertVisitor(p)
            visitors = engine.visitorCount
        case .left(let id):
            engine.removeVisitor(id)
            visitors = engine.visitorCount
        case .settings(let name, let theme, let locked, let themeChanged, let authChanged):
            let prev = info
            info = WorldInfo(id: prev?.id ?? "", name: name, theme: theme, locked: locked, exists: true, createdAt: prev?.createdAt)
            if authChanged {
                promptUnlock("The village password was updated. Enter the new password to continue.")
            } else if themeChanged, let id = info?.id {
                flash("This village’s theme was updated! Reloading…")
                Task { await open(id) }
            } else if name != prev?.name {
                flash("Village renamed to \(name)!")
            }
        }
    }

    // MARK: Drawings

    func add(_ c: Creation, celebrate: Bool, image: RGBAImage? = nil) {
        guard !creations.contains(where: { $0.id == c.id }) else { return }
        creations.append(c)
        creations.sort { $0.createdAt > $1.createdAt }
        let now = CACurrentMediaTime()
        engine?.creatures?.add(c, celebrate: celebrate, faceToward: celebrate ? engine?.player.pos : nil, image: image, now: now)
        if celebrate { celebration = c; Task { try? await Task.sleep(nanoseconds: 3_200_000_000); if celebration?.id == c.id { celebration = nil } } }
        if celebrate || findFriendId == nil { findFriendId = c.id }
    }

    func remove(_ id: String) {
        creations.removeAll { $0.id == id }
        engine?.creatures?.remove(id)
        if findFriendId == id { findFriendId = creations.first?.id }
    }

    func delete(_ c: Creation) async {
        guard let code = info?.id else { return }
        do {
            try await API.shared.deleteCreation(code, id: c.id)
            remove(c.id)
            flash("Said goodbye to \(c.name).")
        } catch let e as APIError where e.isAuth {
            promptUnlock("Please unlock this village to continue.")
        } catch {
            flash("🐧 Couldn't remove that one. Try again?")
        }
    }

    func visit(_ c: Creation) {
        engine?.visit(c.id)
        findFriendId = c.id
        flash("🧭 Saying hello to \(c.name)!")
    }

    private func handleTap(_ p: CGPoint) {
        guard let c = engine?.tap(at: p) else { return }
        flash("\(c.name): “\(c.greeting)”")
    }

    /// submitDrawing(): optional magic polish, encode, upload, then celebrate.
    func submit(_ cut: Cutout.Result, hint: String, artist: String, eyes: Bool, polish: Bool) async throws -> Creation {
        guard let code = info?.id, let engine else { throw APIError.transport("Not in a village") }
        var cut = cut
        if polish, let jpeg = cut.preview.jpegData(quality: 0.9) {
            if let img = try? await API.shared.polish(code, preview: jpeg, hint: hint, holiday: engine.theme.holiday, aspect: cut.aspect),
               let polished = Cutout.fromPolished(img) {
                cut = polished
            }
        }
        let blobs = try Cutout.encode(cut)
        let spot = engine.spawnSpot()
        let c = try await API.shared.uploadCreation(code, .init(image: blobs.image, preview: blobs.preview, hint: hint, artist: artist,
                                                               holiday: engine.theme.holiday, x: spot.x, z: spot.z, aspect: cut.aspect, eyes: eyes))
        add(c, celebrate: true, image: cut.image)
        engine.showcase(c)
        return c
    }

    // MARK: Player

    func setCharacter(_ id: String) {
        engine?.setAppearance(character: id, scarf: scarf)
        engine?.dance()
        character = engine?.character ?? id
    }

    func setScarf(_ hex: String) {
        engine?.setAppearance(character: character, scarf: hex)
        scarf = engine?.scarf ?? hex
    }

    func jump() { engine?.controls.jumpRequested = true }

    func wave() {
        let n = engine?.waveAtFriends() ?? 0
        flash(n > 0 ? "👋 Yay! Your friends waved back!" : CharacterMeta.of(character).danceToast)
    }

    // MARK: Unlock

    func promptUnlock(_ message: String?) {
        if let id = info?.id { API.shared.setToken(id, nil) }
        live?.close()
        live = nil
        unlockMessage = message
        needsUnlock = true
        syncInput()
    }

    func unlock(password: String) async -> String? {
        guard let code = info?.id else { return "No village" }
        do {
            info = try await API.shared.unlock(code, password: password)
            needsUnlock = false
            showWelcome = true
            syncInput()
            await loadCreations()
            return nil
        } catch {
            return (error as? APIError)?.errorDescription ?? "Wrong password."
        }
    }

    // MARK: Settings

    func saveSettings(name: String?, password: String??) async -> String? {
        guard let code = info?.id else { return nil }
        do {
            info = try await API.shared.updateSettings(code, name: name, theme: nil, password: password)
            if password != nil { live?.reconnect() }
            flash("Village settings saved!")
            return nil
        } catch let e as APIError where e.isAuth {
            promptUnlock("Please unlock this village to change its settings.")
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    // MARK: Toast

    func flash(_ s: String, seconds: Double = 3.5) {
        toast = s
        toastTask?.cancel()
        toastTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
            if !Task.isCancelled { self?.toast = nil }
        }
    }

    // MARK: Debug

    func setStyle(_ s: GraphicsStyle) { engine?.setStyle(s); objectWillChange.send() }
    func lockTier(_ t: QualityTier?) { engine?.lockTier(t); objectWillChange.send() }
}

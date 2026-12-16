import Combine
import simd
import Foundation
import SwiftUI
import UIKit

/// App state: which screen is up, the current village, live updates, magic queue
/// and the HUD's view of the engine. The bootHome()/bootVillage() glue of src/main.ts.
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
    @Published var meetInvitation: String?
    private var meetExpiry: Task<Void, Never>?
    private var destination: SIMD2<Float>?
    @Published var engineError: String?
    @Published var showWelcome = false
    @Published var sheetOpen = false { didSet { syncInput() } }
    @Published var drawSheetOpen = false { didSet { syncInput() } }
    @Published var drawSheetStep: DrawStep = .camera
    @Published var drawSelectedJobId: Int?
    @Published var magicAdded: Int = 0
    @Published var findFriendId: String?

    enum DrawStep: Equatable { case camera, magic }

    private(set) var engine: GameEngine?
    private(set) var magicQueue: MagicQueue?
    private var magicCancellable: AnyCancellable?
    private weak var view: GameUIView?
    private var live: LiveSocket?
    private var receivedHello = false
    private var toastTask: Task<Void, Never>?
    private var homeTheme = ThemeAsset.load("christmas")

    // Upload / entrance serialization (matching saving / ownIds / entrance in src/main.ts).
    private var ownIds = Set<String>()
    private var inFlightUploads = 0
    private var entranceTail: Task<Void, Never> = Task {}

    var theme: ThemeAsset { engine?.theme ?? homeTheme }

    // UI hint only. The Worker verifies the signed role for each change.
    var isVillageOwner: Bool {
        guard let code = info?.id else { return false }
        return API.shared.token(code)?.hasPrefix("owner-") == true
    }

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
            e.onJump = { [weak self] in
                self?.gesture(.jump)
                VillageAudio.cue("jump")
            }
            e.onStar = { [weak self] message in
                self?.gesture(.star)
                VillageAudio.cue("star")
                UINotificationFeedbackGenerator().notificationOccurred(.success)
                self?.flash(message, seconds: 2.2)
            }
            e.onMove = { [weak self] m in self?.live?.send(m) }
            v.onTap = { [weak self] p in self?.handleTap(p) }
            v.onJoystick = { [weak self] o, k in self?.joystick = o.map { ($0, k) } }
            if let pending = pendingVillage {
                pendingVillage = nil
                Task { await open(pending) }
            }
        } catch {
            engineError = error.localizedDescription
        }
    }

    private var pendingVillage: String?

    private func syncInput() {
        let active = screen == .village && !sheetOpen && !drawSheetOpen && !needsUnlock && !showWelcome
        engine?.inputEnabled = active
        if !active {
            view?.resetTouches()
        } else if let destination {
            engine?.player.setWalkTarget(x: destination.x, z: destination.y)
            self.destination = nil
        }
    }

    // MARK: Navigation

    /// Enter a village by code (bootVillage).
    func open(_ code: String) async {
        guard let engine else { pendingVillage = code; screen = .loading(code); return }
        screen = .loading(code)
        live?.close()
        live = nil
        destination = nil
        meetInvitation = nil
        visitors = 0
        resetMagicQueue()
        var w: WorldInfo
        do { w = try await API.shared.getWorldInfo(code) } catch {
            w = WorldInfo(id: code, name: code, theme: .default, locked: false, exists: false, createdAt: nil)
            flash("🐧 Couldn't reach the village server.")
        }
        info = w
        let t = ThemeAsset.load(w.theme.preset)
        do {
            try await engine.loadWorld(theme: t)
            engineError = nil
        } catch {
            screen = .home
            engineError = error.localizedDescription
            return
        }
        engine.enterVillage(code)
        creations = []
        ownIds.removeAll()
        setupMagicQueue(world: code)
        RecentVillages.remember(w)
        UserDefaults.standard.set(code, forKey: "world")
        screen = .village
        if w.locked && API.shared.token(code) == nil {
            promptUnlock(nil)
        } else {
            // Automation (`-autoplay YES`) skips the welcome card.
            showWelcome = !UserDefaults.standard.bool(forKey: "autoplay")
            await loadCreations()
            handleAutomationArgs()
        }
        syncInput()
    }

    func goHome() {
        live?.close()
        live = nil
        destination = nil
        meetInvitation = nil
        visitors = 0
        resetMagicQueue()
        drawSheetOpen = false
        engine?.enterHome()
        info = nil
        creations = []
        labels = []
        showWelcome = false
        needsUnlock = false
        screen = .home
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

    private func handleAutomationArgs() {
        // Automation: `-sv.visit <id-or-index>` moves the player to inspect a drawing up close.
        if let visitArg = UserDefaults.standard.string(forKey: "sv.visit"), !visitArg.isEmpty {
            Task { [weak self] in
                guard let self else { return }
                let target: Creation?
                if let idx = Int(visitArg), idx >= 0, idx < self.creations.count {
                    target = self.creations[idx]
                } else {
                    target = self.creations.first { $0.id == visitArg || $0.name.lowercased() == visitArg.lowercased() }
                }
                guard let target else { return }
                for _ in 0..<120 {
                    if self.engine?.creatures?.list[target.id]?.hasBody == true { break }
                    try? await Task.sleep(nanoseconds: 250_000_000)
                }
                NSLog("SV visit: %@ (%@)", target.name, target.id)
                self.visit(target)
            }
        }
        // Automation: `-sv.ingestPhoto <path>` feeds a local photo through the full capture/magic flow.
        if let path = UserDefaults.standard.string(forKey: "sv.ingestPhoto"), !path.isEmpty,
           let img = UIImage(contentsOfFile: path) {
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                guard let self else { return }
                self.showWelcome = false
                self.openDraw(camera: true)
                guard let photo = await PackedPhoto.pack({ img }) else { return }
                // `-sv.ingestCopies <n>` queues the same photo n times.
                self.ingestPhotos(Array(repeating: photo, count: max(1, UserDefaults.standard.integer(forKey: "sv.ingestCopies"))))
            }
        }
    }

    private func startLive() {
        guard let code = info?.id else { return }
        live?.close()
        receivedHello = false
        live = LiveSocket(world: code, onMessage: { [weak self] m in self?.handle(m) },
                          onAuthError: { [weak self] in self?.promptUnlock("The village password was updated. Enter the new password to continue.") })
    }

    private func handle(_ m: ServerMessage) {
        guard let engine else { return }
        switch m {
        case .gesture(let id, let gesture):
            guard let visitor = engine.visitors[id] else { return }
            engine.receiveGesture(id: id, gesture: gesture)
            if gesture.action == .rally {
                meetInvitation = id
                meetExpiry?.cancel()
                meetExpiry = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(10))
                    if !Task.isCancelled { self?.meetInvitation = nil }
                }
            } else if gesture.action == .wave, simd_distance(visitor.pos, engine.player.pos) < 10 {
                flash("\(CharacterMeta.of(visitor.character).emoji) waved hello!", seconds: 1.5)
            }
        case .hello(_, _, let players):
            // Reconnection only includes players. Catch up on missed archive swaps too.
            if receivedHello, let code = info?.id {
                Task { await refreshActiveDrawings(world: code) }
            }
            receivedHello = true
            engine.removeAllVisitors()
            meetInvitation = nil
            players.forEach { engine.upsertVisitor($0) }
            visitors = engine.visitorCount
            engine.forceSendPosition()
        case .creation(let c):
            Task { [weak self] in
                guard let self else { return }
                // Let any in-flight local upload register its ownId first.
                while self.inFlightUploads > 0 { try? await Task.sleep(nanoseconds: 50_000_000) }
                guard !self.ownIds.contains(c.id), !self.creations.contains(where: { $0.id == c.id }) else { return }
                self.add(c, celebrate: true)
                if !self.sheetOpen && !self.drawSheetOpen {
                    self.flash("\(c.name) just arrived\(c.artist.map { ", drawn by \($0)" } ?? "")!")
                }
            }
        case .removed(let id):
            remove(id)
        case .player(let p):
            engine.upsertVisitor(p)
            visitors = engine.visitorCount
        case .left(let id):
            if id == meetInvitation { meetInvitation = nil }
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

    // MARK: Magic queue & Capture

    private func resetMagicQueue() {
        magicCancellable?.cancel()
        magicCancellable = nil
        magicQueue?.cancelAll()
        magicQueue = nil
        magicAdded = 0
        drawSelectedJobId = nil
    }

    private func setupMagicQueue(world code: String) {
        let q = MagicQueue(world: code, holiday: { [weak self] in self?.theme.holiday ?? "Christmas" }) { [weak self] newcomer in
            guard let self else { return }
            try await self.welcome(newcomer)
        }
        magicQueue = q
        magicCancellable = q.objectWillChange.sink { [weak self] _ in
            self?.objectWillChange.send()
        }
    }

    func openDraw(camera: Bool? = nil) {
        let wantCamera = camera ?? !(magicQueue?.busy ?? false)
        if wantCamera {
            drawSheetStep = .camera
        } else {
            let jobs = magicQueue?.jobs ?? []
            if let next = jobs.first(where: { $0.state == .lifting || $0.state == .looking }) ?? jobs.last {
                drawSelectedJobId = next.id
                drawSheetStep = .magic
            } else {
                drawSheetStep = .camera
            }
        }
        drawSheetOpen = true
    }

    func openMagic(jobId: Int? = nil) {
        let jobs = magicQueue?.jobs ?? []
        if let jobId, jobs.contains(where: { $0.id == jobId }) {
            drawSelectedJobId = jobId
            drawSheetStep = .magic
            drawSheetOpen = true
        } else if let next = jobs.first(where: { $0.state == .lifting || $0.state == .looking }) ?? jobs.last {
            drawSelectedJobId = next.id
            drawSheetStep = .magic
            drawSheetOpen = true
        } else {
            openDraw(camera: true)
        }
    }

    func closeDraw() {
        drawSheetOpen = false
    }

    /// A drawing just stepped into the village: close the magic sheet so the child can watch.
    func revealDrawSheet() {
        if drawSheetOpen && drawSheetStep == .magic {
            drawSheetOpen = false
        }
    }

    func ingestPhotos(_ photos: [PackedPhoto], unreadable: Int = 0) {
        guard let queue = magicQueue else { return }
        if unreadable > 0 {
            flash(photos.isEmpty ? "That photo wouldn’t open. Try another one!" : "One of those photos wouldn’t open, so I skipped it.")
        }
        guard !photos.isEmpty else { return }
        if !queue.busy { magicAdded = 0 }
        queue.tidy()
        magicAdded += photos.count
        let jobs = photos.map { queue.add(photo: $0, artist: "") }
        drawSelectedJobId = jobs.first?.id
        drawSheetStep = .magic
        drawSheetOpen = true
    }

    /// Saves a finished drawing, then lets it step out of its paper in front of the player (welcome() in src/main.ts).
    func welcome(_ n: Newcomer) async throws {
        guard let code = info?.id, let engine else { throw APIError.transport("Not in a village") }
        let blobs = try await Task.detached(priority: .userInitiated) {
            try Cutout.encode(image: n.cutout.image, preview: n.cutout.preview)
        }.value

        // Serialize entrances so each newcomer gets its moment.
        let prev = entranceTail
        var releaseEntrance: (() -> Void)?
        entranceTail = Task {
            await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
                releaseEntrance = { c.resume() }
            }
        }
        await prev.value

        var scheduledRelease = false
        defer { if !scheduledRelease { releaseEntrance?() } }

        let spot = engine.spawnSpot(forFriend: n.friend)
        inFlightUploads += 1
        let creation: Creation
        do {
            let result = try await API.shared.uploadCreation(code, .init(
                image: blobs.image,
                preview: blobs.preview,
                hint: "",
                artist: n.artist,
                holiday: engine.theme.holiday,
                x: spot.x,
                z: spot.z,
                aspect: n.cutout.aspect,
                identity: n.identity,
                rig: n.rig
            ))
            guard info?.id == code else { throw CancellationError() }
            creation = result.creation
            if let archived = result.archivedId {
                remove(archived)
                flash("A friend moved to Saved drawings to make room.")
            }
            ownIds.insert(creation.id)
            inFlightUploads -= 1
        } catch {
            inFlightUploads -= 1
            if (error as? APIError)?.isAuth == true {
                drawSheetOpen = false
                promptUnlock("Please unlock this village to add drawings.")
            }
            throw error
        }

        revealDrawSheet()
        add(creation, celebrate: true, image: n.cutout.image, paper: n.paper)
        engine.showcase(creation, beside: spot.beside)

        scheduledRelease = true
        let delayNs: UInt64 = spot.beside ? 1_800_000_000 : 3_600_000_000
        Task {
            try? await Task.sleep(nanoseconds: delayNs)
            releaseEntrance?()
        }
    }

    // MARK: Drawings

    func add(_ c: Creation, celebrate: Bool, image: RGBAImage? = nil, paper: RGBAImage? = nil) {
        guard !creations.contains(where: { $0.id == c.id }) else { return }
        creations.append(c)
        creations.sort { $0.createdAt > $1.createdAt }
        let now = CACurrentMediaTime()
        engine?.creatures?.add(c, celebrate: celebrate, faceToward: celebrate ? engine?.player.pos : nil,
                               image: image, paper: paper, now: now)
        if celebrate {
            let delayNs: UInt64 = paper != nil ? 1_450_000_000 : 0
            Task { [weak self] in
                if delayNs > 0 { try? await Task.sleep(nanoseconds: delayNs) }
                guard let self else { return }
                self.celebration = c
                try? await Task.sleep(nanoseconds: 3_200_000_000)
                if self.celebration?.id == c.id { self.celebration = nil }
            }
        }
        if celebrate || findFriendId == nil { findFriendId = c.id }
    }

    func remove(_ id: String) {
        // If a previously uploaded friend is restored later, accept the socket event.
        ownIds.remove(id)
        creations.removeAll { $0.id == id }
        engine?.creatures?.remove(id)
        if findFriendId == id { findFriendId = creations.first?.id }
    }

    func refreshActiveDrawings(world: String) async {
        guard info?.id == world else { return }
        let previous = Set(creations.map(\.id))
        guard let list = try? await API.shared.listCreations(world),
              info?.id == world, !needsUnlock,
              previous == Set(creations.map(\.id)) else { return }
        let active = Set(list.map(\.id))
        for id in previous.subtracting(active) { remove(id) }
        for c in list where !previous.contains(c.id) { add(c, celebrate: false) }
    }

    /// Apply the REST result even when the WebSocket is offline. Both add and remove
    /// are idempotent so a socket update arriving first is harmless.
    func restoreSaved(_ c: Creation, world: String) async throws -> Bool {
        guard isVillageOwner, info?.id == world else { throw CancellationError() }
        let result = try await API.shared.restore(world, id: c.id)
        guard info?.id == world else { throw CancellationError() }
        if let archived = result.archivedId { remove(archived) }
        add(result.creation, celebrate: false)
        return result.archivedId != nil
    }

    func delete(_ c: Creation) async {
        guard isVillageOwner, let code = info?.id else { return }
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
        gesture(.greet, drawing: c.id)
        findFriendId = c.id
        flash("🧭 Saying hello to \(c.name)!")
    }

    private func handleTap(_ p: CGPoint) {
        guard let c = engine?.tap(at: p) else { return }
        gesture(.greet, drawing: c.id)
        flash("\(c.name): “\(c.greeting)”")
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

    private func gesture(_ action: VisitorGesture.Action, drawing: String? = nil) {
        var body = ["action": action.rawValue]
        body["drawing"] = drawing
        live?.send(["t": "gesture", "gesture": body])
    }

    func rally() {
        engine?.forceSendPosition()
        gesture(.rally)
        engine?.dance()
        flash("📍 Invited everyone to meet here!")
    }

    func guide(to point: SIMD2<Float>) {
        destination = point
        meetInvitation = nil
        syncInput()
    }

    func jump() { engine?.controls.jumpRequested = true }

    func wave() {
        gesture(.wave)
        VillageAudio.cue("wave")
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
            let unlocked = try await API.shared.unlock(code, password: password)
            // Before unlock the server only provides a generic theme and title.
            if unlocked.theme.preset != info?.theme.preset, let engine {
                try await engine.loadWorld(theme: ThemeAsset.load(unlocked.theme.preset))
                engine.enterVillage(code)
                creations = []
            }
            info = unlocked
            RecentVillages.remember(unlocked)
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

    func saveSettings(name: String?, password: String?) async -> String? {
        guard isVillageOwner, let code = info?.id else { return "Use the device that created this village." }
        do {
            info = try await API.shared.updateSettings(code, name: name, theme: nil, password: password)
            // Only guest credentials change when the owner updates the password.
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

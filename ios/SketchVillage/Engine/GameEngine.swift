import Foundation
import QuartzCore
import simd
import UIKit

/// A screen-space label for the SwiftUI overlay (CSS2DRenderer on the web).
struct ScreenLabel: Identifiable, Equatable {
    let id: String
    let name: String
    let artist: String?
    let greeting: String
    let point: CGPoint
    let talking: Bool
    let near: Bool
    let depth: Float
}

struct EngineStats: Equatable {
    var fps: Double = 0
    var frameMs: Double = 0
    var tier: QualityTier = .medium
    var renderables: Int = 0
    var drawableSize: CGSize = .zero
}

/// Owns the renderer and everything in the 3D scene: world, player, visitors,
/// drawings and the camera. Mirrors createSceneBase()/bootHome()/bootVillage()
/// from src/main.ts. All calls happen on the main thread.
final class GameEngine {
    enum Mode { case home, village }

    struct Visitor {
        var instance: CharacterInstance
        var character: String
        var color: String
        var target: PlayerState
        var pos: SIMD3<Float>
        var heading: Float
        var jumping: Float = 0
        var waving: Float = 0
    }

    let renderer: SVRenderer
    private(set) var theme: ThemeAsset
    var graphics = GraphicsSettings()
    let controls = Controls()
    let player = Player()
    private(set) var mode: Mode = .home
    /// False while a sheet/overlay is up (the camera gently orbits instead).
    var inputEnabled = false

    private var world: WorldScene?
    private var library: CharacterLibrary
    private var me: CharacterInstance?
    private(set) var character: String
    private(set) var scarf: String
    private(set) var visitors: [String: Visitor] = [:]
    private(set) var trail: StarTrail?
    private var waveTime: Float = 0
    var onStar: ((String) -> Void)?
    var onJump: (() -> Void)?
    private var cartoon: CartoonResources?
    private(set) var creatures: Creatures?
    private var worldId: String?

    private var viewSize = CGSize(width: 1, height: 1)
    private var nativeScale: CGFloat = 2
    private var projection = M.identity
    private var cameraWorld = M.identity
    private let near: Float = 0.1, far: Float = 280

    private var lastNow: CFTimeInterval = 0
    private var elapsed: Float = 0
    private var adaptive = AdaptiveQuality()
    private var fpsFrames = 0
    private var fpsStart: CFTimeInterval = 0
    private(set) var stats = EngineStats()
    private var danceTimer: Float = 0
    /// Automation: `-sv.cycleTiers YES` steps through the quality tiers every 3 s.
    private let debugCycleTiers = UserDefaults.standard.bool(forKey: "sv.cycleTiers")
    private let debugLogStats = UserDefaults.standard.bool(forKey: "sv.logStats")
    private var lastCycle: CFTimeInterval = 0

    var onLabels: (([ScreenLabel]) -> Void)?
    var onStats: ((EngineStats) -> Void)?
    var onGreet: ((Creation) -> Void)?
    var onTierChange: ((QualityTier) -> Void)?
    /// Throttled `{t:"move", ...}` messages for the live socket.
    var onMove: (([String: Any]) -> Void)?
    private var lastSent: (x: Float, z: Float, ry: Float, moving: Bool, character: String, color: String, at: Double) = (0, 0, 0, false, "", "", 0)

    private weak var layer: CAMetalLayer?

    init(layer: CAMetalLayer, theme: ThemeAsset) throws {
        self.layer = layer
        let r = try SVRenderer(layer: layer, materialsDirectory: AssetPaths.materials.path)
        renderer = r
        self.theme = theme
        library = CharacterLibrary(renderer: r, theme: theme)
        character = CharacterMeta.sanitize(UserDefaults.standard.string(forKey: "character"))
        scarf = (UserDefaults.standard.string(forKey: "scarf") ?? theme.accents.first ?? "#e63946").lowercased()
        // Touch devices start on "medium" (lowEnd = coarse pointer on the web).
        graphics.tier = .medium
        if let s = UserDefaults.standard.string(forKey: "sv.style"), let st = GraphicsStyle(rawValue: s) { graphics.style = st }
        if let s = UserDefaults.standard.string(forKey: "sv.tier"), let t = QualityTier(rawValue: s) {
            graphics.tier = t
            adaptive.locked = true
        }
        stats.tier = graphics.tier
        controls.yaw = 0
        player.cameraPos = SIMD3(0, 4, 20)
    }

    // MARK: Scene setup

    /// Loads the theme's village (parsing off the main thread) and the player's character.
    func loadWorld(theme newTheme: ThemeAsset) async throws {
        if newTheme.id == theme.id && world != nil { return }
        let prepared = try await Task.detached(priority: .userInitiated) { try WorldScene.prepare(theme: newTheme) }.value
        if newTheme.id != theme.id || world == nil {
            clearScene()
            theme = newTheme
            library = CharacterLibrary(renderer: renderer, theme: newTheme)
        }
        world?.destroy()
        world = WorldScene(theme: newTheme, prepared: prepared, renderer: renderer)
        renderer.setSunDirection(-(newTheme.lighting["sunDir"] ?? SIMD3(0.48, 0.8, 0.37)))
        cartoon = CartoonResources(renderer: renderer, theme: newTheme)
        applyQuality(graphics.tier)
        rebuildMe()
    }

    private func clearScene() {
        creatures?.destroy()
        creatures = nil
        cartoon?.destroy()
        cartoon = nil
        visitors.values.forEach { $0.instance.destroy() }
        visitors = [:]
        me?.destroy()
        me = nil
        library.destroyAll()
        world?.destroy()
        world = nil
    }

    func enterHome() {
        mode = .home
        inputEnabled = false
        worldId = nil
        trail = nil
        player.routes = nil
        creatures?.destroy()
        creatures = nil
        visitors.values.forEach { $0.instance.destroy() }
        visitors = [:]
        player.pos = SIMD3(0, 0, 11)
        controls.pitch = 0.32
        controls.distance = 8
        onLabels?([])
    }

    func enterVillage(_ id: String) {
        mode = .village
        worldId = id
        removeAllVisitors()
        player.routes = WalkRoutes(props: theme.colliders)
        trail = StarTrail(world: id, props: theme.colliders)
        resetPlayer()
        guard let cartoon else { return }
        creatures?.destroy()
        let c = Creatures(renderer: renderer, resources: cartoon, colliders: theme.colliders) { data in
            await API.shared.image(world: id, id: data.id)
        }
        c.tier = graphics.tier
        c.onGreet = { [weak self] data in self?.onGreet?(data) }
        creatures = c
        player.pos = SIMD3(0, 0, 11)
        player.heading = .pi
        controls.yaw = 0
    }

    // MARK: Player appearance

    func setAppearance(character: String, scarf: String) {
        let ch = CharacterMeta.sanitize(character)
        let sc = scarf.lowercased()
        guard ch != self.character || sc != self.scarf || me == nil else { return }
        self.character = ch
        self.scarf = sc
        UserDefaults.standard.set(ch, forKey: "character")
        UserDefaults.standard.set(sc, forKey: "scarf")
        rebuildMe()
        player.heading = controls.yaw
        sendPosition(now: CACurrentMediaTime(), force: true)
    }

    private func rebuildMe() {
        me?.destroy()
        me = CharacterInstance(library: library, renderer: renderer, character: character, scarf: scarf)
        me?.place(position: player.pos, heading: player.heading)
    }

    func dance() { danceTimer = 1.7 }

    func resetPlayer() {
        controls.reset()
        controls.jumpRequested = false
        controls.yaw = 0
        player.reset()
        waveTime = 0
        danceTimer = 0
    }

    func receiveGesture(id: String, gesture: VisitorGesture) {
        guard var visitor = visitors[id] else { return }
        switch gesture.action {
        case .jump: visitor.jumping = 0.62
        case .greet:
            if let drawing = gesture.drawing { creatures?.react(drawing, now: CACurrentMediaTime()) }
        case .star:
            visitor.jumping = 0.62
            visitor.waving = 1.7
        case .wave: visitor.instance.greet()
        case .rally: visitor.waving = 1.7
        }
        visitors[id] = visitor
    }

    /// Convert world space to the full-screen overlay, in points.
    func trailPoint(_ point: SIMD3<Float>) -> (CGPoint, Float)? { project(point) }

    // MARK: Visitors

    func upsertVisitor(_ p: PlayerState) {
        let ch = CharacterMeta.sanitize(p.character)
        if var v = visitors[p.id] {
            if v.character != ch || v.color.lowercased() != p.color.lowercased() {
                v.instance.destroy()
                guard let inst = CharacterInstance(library: library, renderer: renderer, character: ch, scarf: p.color) else { return }
                inst.place(position: v.pos, heading: v.heading)
                v.instance = inst
                v.character = ch
                v.color = p.color
            }
            v.target = p
            visitors[p.id] = v
        } else {
            guard let inst = CharacterInstance(library: library, renderer: renderer, character: ch, scarf: p.color) else { return }
            let pos = SIMD3(p.x, WorldLayout.groundHeight(p.x, p.z), p.z)
            inst.place(position: pos, heading: p.ry)
            visitors[p.id] = Visitor(instance: inst, character: ch, color: p.color, target: p, pos: pos, heading: p.ry)
        }
    }

    func removeVisitor(_ id: String) {
        visitors.removeValue(forKey: id)?.instance.destroy()
    }

    func removeAllVisitors() {
        visitors.values.forEach { $0.instance.destroy() }
        visitors = [:]
    }

    var visitorCount: Int { visitors.count }

    // MARK: Quality

    func setStyle(_ s: GraphicsStyle) {
        graphics.style = s
        UserDefaults.standard.set(s.rawValue, forKey: "sv.style")
    }

    /// Debug menu: nil = adaptive.
    func lockTier(_ t: QualityTier?) {
        if let t {
            adaptive.locked = true
            UserDefaults.standard.set(t.rawValue, forKey: "sv.tier")
            applyQuality(t)
        } else {
            adaptive.locked = false
            UserDefaults.standard.removeObject(forKey: "sv.tier")
        }
    }

    var tierLocked: Bool { adaptive.locked }

    /// The iOS Simulator's GPU has no depth-compare sampling ("sample comparison
    /// not supported by this GPU"), so Filament's shadow lookups come back fully
    /// shadowed. Shadows stay on for real devices; `-sv.simShadows YES` forces them.
    static var shadowsSupported: Bool {
        #if targetEnvironment(simulator)
        return UserDefaults.standard.bool(forKey: "sv.simShadows")
        #else
        return true
        #endif
    }

    private func applyQuality(_ tier: QualityTier) {
        graphics.tier = tier
        let spec = QualitySpec.of(tier)
        renderer.setShadowsEnabled(spec.shadows && GameEngine.shadowsSupported)
        world?.setParticleRatio(spec.particleRatio)
        creatures?.tier = tier
        stats.tier = tier
        resizeDrawable()
        onTierChange?(tier)
    }

    // MARK: View

    func resize(size: CGSize, nativeScale: CGFloat) {
        viewSize = CGSize(width: max(1, size.width), height: max(1, size.height))
        self.nativeScale = nativeScale
        resizeDrawable()
    }

    private func resizeDrawable() {
        let dpr = min(Float(nativeScale), QualitySpec.of(graphics.tier).maxDpr)
        let w = max(1, Int((Float(viewSize.width) * dpr).rounded(.down)))
        let h = max(1, Int((Float(viewSize.height) * dpr).rounded(.down)))
        stats.drawableSize = CGSize(width: w, height: h)
        // The swap chain renders at the tier's pixel ratio; the layer scales it to the view.
        layer?.drawableSize = CGSize(width: w, height: h)
        renderer.resize(withPixelWidth: Int32(w), pixelHeight: Int32(h), dpr: dpr)
    }

    private var fov: Float { viewSize.width < viewSize.height ? 68 : 55 }

    /// Camera ray through a point in view coordinates (points).
    func ray(at p: CGPoint) -> (origin: SIMD3<Float>, dir: SIMD3<Float>) {
        let ndc = SIMD2(Float(p.x / viewSize.width) * 2 - 1, -(Float(p.y / viewSize.height) * 2 - 1))
        let v = projection.inverse * SIMD4(ndc.x, ndc.y, 0.5, 1)
        let viewP = SIMD3(v.x, v.y, v.z) / v.w
        let d4 = cameraWorld * SIMD4(viewP, 0)
        return (cameraWorld.columns.3.xyz, simd_normalize(SIMD3(d4.x, d4.y, d4.z)))
    }

    private func project(_ w: SIMD3<Float>) -> (CGPoint, Float)? {
        let clip = projection * cameraWorld.inverse * SIMD4(w, 1)
        guard clip.w > 0.05 else { return nil }
        let ndc = SIMD3(clip.x, clip.y, clip.z) / clip.w
        guard abs(ndc.x) < 1.3, abs(ndc.y) < 1.3 else { return nil }
        return (CGPoint(x: CGFloat((ndc.x + 1) * 0.5) * viewSize.width, y: CGFloat((1 - ndc.y) * 0.5) * viewSize.height), clip.w)
    }

    /// pointerup on the canvas: tap a drawing to make it hop, otherwise walk there.
    @discardableResult
    func tap(at p: CGPoint) -> Creation? {
        guard mode == .village, inputEnabled else { return nil }
        let r = ray(at: p)
        if let id = creatures?.pick(origin: r.origin, direction: r.dir), let c = creatures?.list[id] {
            player.clearWalkTarget()
            creatures?.react(id, now: CACurrentMediaTime())
            creatures?.inviteAlong(id)
            return c.data
        }
        if let g = raycastGround(origin: r.origin, direction: r.dir) { player.setWalkTarget(x: g.x, z: g.y) }
        return nil
    }

    /// visitCreation(): walk up to a drawing and say hello.
    func visit(_ id: String) {
        guard let cr = creatures?.list[id] else { return }
        let at = cr.pos
        let len = hypotf(at.x, at.z)
        let dx = len > 0.1 ? at.x / len : 0, dz = len > 0.1 ? at.z / len : -1
        let px = at.x - dx * 3.5, pz = at.z - dz * 3.5
        player.pos = SIMD3(px, WorldLayout.groundHeight(px, pz), pz)
        player.heading = atan2(at.x - px, at.z - pz)
        controls.yaw = atan2(player.pos.x - at.x, player.pos.z - at.z) + 0.42
        controls.pitch = 0.18
        player.showcase = (SIMD3(at.x, WorldLayout.groundHeight(at.x, at.z), at.z), cr.data.size, CACurrentMediaTime() + 4.0)
        creatures?.react(id, now: CACurrentMediaTime())
    }

    /// After uploading: look at the newcomer over the shoulder (or extend for a friend from the same page).
    func showcase(_ c: Creation, beside: Bool = false) {
        if beside, let existing = player.showcase {
            player.showcase = (existing.target, existing.height, CACurrentMediaTime() + 5.0)
            return
        }
        let toward = atan2(c.x - player.pos.x, c.z - player.pos.z)
        player.heading = toward
        controls.yaw = toward + .pi + 0.55
        controls.pitch = 0.16
        player.showcase = (SIMD3(c.x, WorldLayout.groundHeight(c.x, c.z), c.z), c.size, CACurrentMediaTime() + 7.0)
    }

    /// allocateSpawnSpots() from src/spawn.ts, avoiding props and other creatures.
    func spawnSpot(forFriend: Bool = false) -> (x: Float, z: Float, beside: Bool) {
        let beside = forFriend ? player.showcase?.target : nil
        let cols = theme.colliders + (creatures?.footprints() ?? [])
        let spot = SpawnSpots.allocate(
            playerX: beside?.x ?? player.pos.x,
            playerZ: beside?.z ?? player.pos.z,
            yaw: beside != nil ? controls.yaw - .pi / 2 : controls.yaw,
            colliders: cols,
            count: 1,
            reach: beside != nil ? 0.45 : 1
        )[0]
        return (spot.x, spot.z, beside != nil)
    }

    func waveAtFriends() -> Int {
        waveTime = 1.7
        me?.greet()
        guard let creatures else { return 0 }
        var n = 0
        let now = CACurrentMediaTime()
        for (id, c) in creatures.list where simd_distance(c.pos, player.pos) < 7.5 {
            creatures.react(id, now: now)
            n += 1
        }
        return n
    }

    // MARK: Frame

    func frame(now: CFTimeInterval) {
        guard world != nil else { return }
        if lastNow > 0 {
            let frameMs = (now - lastNow) * 1000
            if let next = adaptive.sample(frameMs: frameMs, now: now, tier: graphics.tier) { applyQuality(next) }
        } else {
            adaptive.reset(now: now)
        }
        let dt = Float(lastNow > 0 ? min(0.05, now - lastNow) : 1.0 / 60)
        lastNow = now
        elapsed += dt
        let t = elapsed

        if debugCycleTiers, now - lastCycle > 3 {
            lastCycle = now
            let order: [QualityTier] = [.high, .medium, .low]
            applyQuality(order[((order.firstIndex(of: graphics.tier) ?? 0) + 1) % 3])
            NSLog("SV debug: tier -> %@", graphics.tier.rawValue)
        }
        let interactive = mode == .village && inputEnabled
        if !interactive { controls.yaw += dt * 0.08 }
        let wasAirborne = player.airborne
        player.update(dt: dt, t: t, now: now, controls: controls, colliders: theme.colliders, allowInput: interactive)

        waveTime = max(0, waveTime - dt)
        if interactive {
            if !wasAirborne && player.airborne { onJump?() }
            if let message = trail?.collect(pos: player.pos, jumping: player.airborne, waving: waveTime > 0, now: now) {
                onStar?(message)
            }
        }
        if let me {
            me.place(position: player.pos, heading: player.heading)
            var danceEnv: Float = 0
            if danceTimer > 0 {
                danceTimer = max(0, danceTimer - dt)
                danceEnv = sin((1 - danceTimer / 1.7) * .pi)
            }
            me.waddle(t: t, moving: min(1, player.speed / 4), airborne: player.airborne, dance: danceEnv)
        }
        let k = 1 - exp(-dt * 8)
        for (id, var v) in visitors {
            v.pos.x += (v.target.x - v.pos.x) * k
            v.pos.z += (v.target.z - v.pos.z) * k
            v.jumping = max(0, v.jumping - dt)
            v.waving = max(0, v.waving - dt)
            v.pos.y = WorldLayout.groundHeight(v.pos.x, v.pos.z) + 10.5 * v.jumping * (0.62 - v.jumping)
            v.heading = angleLerp(v.heading, v.target.ry, k)
            v.instance.place(position: v.pos, heading: v.heading)
            v.instance.waddle(t: t, moving: v.target.moving ? 1 : 0, airborne: v.jumping > 0, dance: sin(v.waving / 1.7 * .pi))
            visitors[id] = v
        }
        let camFwd = simd_normalize(player.cameraLook - player.cameraPos)
        creatures?.update(dt: dt, t: t, now: now, player: player.pos, cameraPos: player.cameraPos,
                          cameraForward: camFwd, focus: player.showcase?.target ?? player.pos)
        world?.update(time: t, focus: player.pos)

        // Camera (three.js PerspectiveCamera + lookAt).
        let aspect = Float(viewSize.width / viewSize.height)
        projection = M.perspective(fovDegrees: fov, aspect: aspect, near: near, far: far)
        cameraWorld = M.lookAt(eye: player.cameraPos, target: player.cameraLook)
        renderer.setCameraProjection(projection, near: Double(near), far: Double(far), cameraWorld: cameraWorld)
        let g = graphics.globals(time: t, theme: theme)
        renderer.setMaterialGlobals(g.0, g1: g.1, g2: g.2, g3: g.3)
        renderer.setPostParams(graphics.postParams(near: near, far: far, theme: theme))
        renderer.renderFrame()

        if mode == .village { publishLabels(now: now) }
        sendPosition(now: now)

        fpsFrames += 1
        if fpsStart == 0 { fpsStart = now }
        if now - fpsStart >= 1 {
            stats.fps = Double(fpsFrames) / (now - fpsStart)
            stats.frameMs = adaptive.avgFrameMs
            stats.renderables = Int(renderer.renderableCount)
            fpsFrames = 0
            fpsStart = now
            if debugLogStats {
                NSLog("SV stats: fps=%.1f avgMs=%.1f tier=%@ renderables=%d", stats.fps, stats.frameMs, stats.tier.rawValue, stats.renderables)
            }
            onStats?(stats)
        }
    }

    /// App went to the background: forget the frame clock so dt doesn't jump.
    func pause() {
        lastNow = 0
        controls.reset()
    }

    private var labelsHadAny = false
    private func publishLabels(now: Double) {
        guard let creatures else { return }
        var out: [ScreenLabel] = []
        for l in creatures.labels(player: player.pos, now: now) where l.visible {
            guard let (pt, depth) = project(l.world) else { continue }
            out.append(ScreenLabel(id: l.id, name: l.name, artist: l.artist, greeting: l.greeting, point: pt, talking: l.talking, near: l.near, depth: depth))
        }
        out.sort { $0.depth > $1.depth }
        if !out.isEmpty || labelsHadAny { onLabels?(out) }
        labelsHadAny = !out.isEmpty
    }

    private func sendPosition(now: Double, force: Bool = false) {
        guard mode == .village, let onMove, force || now - lastSent.at >= 0.1 else { return }
        let moving = player.speed > 0.3
        let changed = force || abs(player.pos.x - lastSent.x) > 0.05 || abs(player.pos.z - lastSent.z) > 0.05 ||
            abs(player.heading - lastSent.ry) > 0.05 || moving != lastSent.moving || character != lastSent.character || scarf != lastSent.color
        guard changed else { return }
        lastSent = (player.pos.x, player.pos.z, player.heading, moving, character, scarf, now)
        func r2(_ v: Float) -> Double { (Double(v) * 100).rounded() / 100 }
        onMove(["t": "move", "x": r2(player.pos.x), "z": r2(player.pos.z), "ry": r2(player.heading), "moving": moving, "character": character, "color": scarf])
    }

    func forceSendPosition() { sendPosition(now: CACurrentMediaTime(), force: true) }

    deinit { clearScene() }
}

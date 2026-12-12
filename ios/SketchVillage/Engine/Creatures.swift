import Foundation
import simd

struct CreatureTierConfig {
    let inflateRes: Int
    let texMaxSize: Int
    let puppetRes: Int
    let puppetTex: Int
    let bleedPasses: Int
    let outlineDistSq: Float
    let faceDistSq: Float
    let limbDistSq: Float
    let shadowCastDistSq: Float

    /// TIER_CONFIG in creatures.ts, with the coarse-pointer (touch) caps applied.
    static func of(_ tier: QualityTier) -> CreatureTierConfig {
        switch tier {
        case .high:
            return .init(inflateRes: 48, texMaxSize: 384, puppetRes: 64, puppetTex: 512, bleedPasses: 6,
                         outlineDistSq: 900, faceDistSq: 576, limbDistSq: 784, shadowCastDistSq: 576)
        case .medium:
            return .init(inflateRes: 48, texMaxSize: 384, puppetRes: 64, puppetTex: 512, bleedPasses: 6,
                         outlineDistSq: 324, faceDistSq: 256, limbDistSq: 400, shadowCastDistSq: 256)
        case .low:
            return .init(inflateRes: 46, texMaxSize: 320, puppetRes: 56, puppetTex: 384, bleedPasses: 5,
                         outlineDistSq: 121, faceDistSq: 144, limbDistSq: 196, shadowCastDistSq: 0)
        }
    }
}

/// What the label overlay needs for one creature each frame.
struct CreatureLabel {
    let id: String
    let name: String
    let artist: String?
    let greeting: String
    let world: SIMD3<Float>
    let visible: Bool
    let near: Bool
    let talking: Bool
}

/// Limits concurrent background Puppet builds so loading a busy village stays smooth.
private actor BuildLimiter {
    private var active = 0
    private let maxConcurrent: Int
    private var waiters: [CheckedContinuation<Void, Never>] = []

    init(maxConcurrent: Int = 2) { self.maxConcurrent = maxConcurrent }

    func acquire() async {
        if active < maxConcurrent {
            active += 1
            return
        }
        await withCheckedContinuation { c in waiters.append(c) }
    }

    func release() {
        if !waiters.isEmpty {
            let next = waiters.removeFirst()
            next.resume()
        } else {
            active = max(0, active - 1)
        }
    }
}

/// Port of Creatures in src/creatures.ts.
final class Creatures {
    struct Arrival {
        let paperNode: Int32
        let paperMat: Int32
        let paperTex: Int32
        let paperW: Float
        let paperH: Float
        var t: Float = 0
        let yaw: Float
        var popped: Bool = false
    }

    final class Creature {
        var data: Creation
        let root: Int32
        let pivot: Int32
        var rig: CartoonRig?
        var actor: Actor?
        var arrival: Arrival?
        var bodyGeo: MeshGeometry?
        var bodyMesh: Int32 = -1
        var bodyTex: Int32 = -1
        var bodyMat: Int32 = -1
        var hasBody: Bool { actor != nil || rig != nil }

        var pos: SIMD3<Float>
        var home: SIMD3<Float>
        var target: SIMD3<Float>
        var heading: Float
        var rootYaw: Float
        var lastYaw: Float = 0
        var lookAt: Double = 0
        var duck: Float = 0
        var wait: Float
        var phase: Float
        var spawnT: Float
        var hopT: Float = 0
        var landT: Float = 0
        var reactT: Float = 0
        var greetT: Float = 0
        var greetedAt: Double
        var bubbleUntil: Double
        var speed: Float
        var orbit: Float
        var side: Float
        var walked: Float = 0
        var groundY: Float
        var pivotVisible: Bool = true
        // Last frame's transforms (for picking and eye tracking).
        var rootMatrix = M.identity
        var pivotMatrix = M.identity
        var tagY: Float = 1
        var labelVisible = false

        init(data: Creation, root: Int32, pivot: Int32, home: SIMD3<Float>, celebrate: Bool, now: Double) {
            self.data = data
            self.root = root
            self.pivot = pivot
            self.home = home
            let gy = WorldLayout.groundHeight(home.x, home.z)
            self.groundY = gy
            self.pos = SIMD3(home.x, gy, home.z)
            self.target = self.pos
            self.heading = data.behavior == "still" ? atan2(-home.x, -home.z) : Float.random(in: 0..<(2 * .pi))
            self.rootYaw = self.heading + (Creatures.forwardOffset[data.facing] ?? 0)
            self.lastYaw = self.rootYaw
            self.wait = Float.random(in: 0.5..<2)
            self.phase = Float.random(in: 0..<10)
            self.spawnT = celebrate ? 0 : 1
            self.greetedAt = celebrate ? now : -1e9
            self.bubbleUntil = celebrate ? now + 6 : 0
            self.speed = Float.random(in: 0.8..<1.3)
            self.orbit = atan2(home.z, home.x)
            self.side = Bool.random() ? 1 : -1
            self.labelVisible = celebrate
        }
    }

    private static let hopDuration: Float = 0.56
    private static let greetDistSq: Float = 3.4 * 3.4
    private static let nearDistSq: Float = 14 * 14
    private static let bubbleFadeSec: Double = 0.4
    private static let paperIn: Float = 0.55
    private static let paperRustle: Float = 1.35
    private static let stepOut: Float = 2.15
    private static let paperGone: Float = 2.9
    private static let stepBack: Float = 0.95
    private static let forwardOffset: [String: Float] = ["front": 0, "right": -.pi / 2, "left": .pi / 2]
    private static let aroundTurns: [Float] = [0, 0.5, 1, 1.5, 2, -0.5, -1, -1.5]
    private static let sparklePalette = ["#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff"].map { SVColor.linear($0) }

    private(set) var list: [String: Creature] = [:]
    private var newcomers: [Creature] = []
    private var quietUntil: Double = 0
    private let renderer: SVRenderer
    private let res: CartoonResources
    private let colliders: [Collider]
    private let buildLimiter = BuildLimiter(maxConcurrent: 4)
    var tier: QualityTier = .high
    var onGreet: ((Creation) -> Void)?
    private var sparkles: [(node: Int32, mesh: Int32, mat: Int32, pos: [Float], vel: [Float], life: Float)] = []
    private let imageLoader: (Creation) async -> RGBAImage?

    init(renderer: SVRenderer, resources: CartoonResources, colliders: [Collider], imageLoader: @escaping (Creation) async -> RGBAImage?) {
        self.renderer = renderer
        self.res = resources
        self.colliders = colliders
        self.imageLoader = imageLoader
    }

    // MARK: Helpers (flatteringYaw, hash, homeOf)

    /// Turns a character slightly toward the camera so you rarely see it edge-on.
    static func flatteringYaw(_ yaw: Float, toCamera: Float, facing: String, resting: Bool) -> Float {
        var off = atan2f(sinf(yaw - toCamera), cosf(yaw - toCamera))
        var base = toCamera
        if facing != "front" && abs(off) > .pi / 2 {
            base += .pi
            off = atan2f(sinf(yaw - base), cosf(yaw - base))
        }
        let a = abs(off)
        if resting { return base + 0.6 * sinf(off) }
        let limit: Float = facing == "front" ? 1.95 : .pi / 2
        let most: Float = 0.95
        let squeezed = a < limit
            ? most * sinf((a / limit) * (.pi / 2))
            : most + ((a - limit) / (.pi - limit)) * (.pi - most)
        let sign: Float = off > 0 ? 1 : off < 0 ? -1 : 0
        return base + sign * squeezed
    }

    /// Steady pseudo-random number from an id, the same on every visit and device.
    static func deterministicHash(_ id: String, salt: UInt32) -> Float {
        var h: UInt32 = 2166136261 ^ salt
        for unit in id.utf16 {
            h = (h ^ UInt32(unit)) &* 16777619
        }
        return Float(h % 10007) / 10007
    }

    private static func isBlocked(_ x: Float, _ z: Float, colliders: [Collider]) -> Bool {
        let lim = WorldLayout.worldRadius - 2
        if x * x + z * z > lim * lim { return true }
        let p = WorldLayout.pond
        if (x - p.x) * (x - p.x) + (z - p.z) * (z - p.z) < p.r * p.r { return true }
        for c in colliders {
            let dx = c.x - x, dz = c.z - z, m = c.r + 0.8
            if dx * dx + dz * dz < m * m { return true }
        }
        return false
    }

    /// Gives each returning rigged drawing its own patch of the village.
    static func homeOf(_ d: Creation, colliders: [Collider], crowd: Int) -> SIMD3<Float> {
        let home = SIMD3<Float>(d.x, 0, d.z)
        if d.rig == nil || d.behavior == "still" || d.behavior == "vehicle" { return home }
        for i in 0..<12 {
            let a = deterministicHash(d.id, salt: UInt32(i * 2 + 1)) * Float.pi * 2
            let r = 2 + sqrtf(deterministicHash(d.id, salt: UInt32(i * 2 + 2))) * min(17, 4 + Float(crowd) * 0.5)
            let x = d.x + cosf(a) * r, z = d.z + sinf(a) * r
            if !isBlocked(x, z, colliders: colliders) { return SIMD3(x, 0, z) }
        }
        return home
    }

    // MARK: Lifecycle

    func add(_ data: Creation, celebrate: Bool = false, faceToward: SIMD3<Float>? = nil,
             image: RGBAImage? = nil, paper: RGBAImage? = nil, now: Double) {
        guard list[data.id] == nil else { return }
        let root = renderer.createNode(withParent: -1)
        let pivot = renderer.createNode(withParent: root)
        let home = celebrate ? SIMD3<Float>(data.x, 0, data.z) : Creatures.homeOf(data, colliders: colliders, crowd: list.count)
        let c = Creature(data: data, root: root, pivot: pivot, home: home, celebrate: celebrate, now: now)
        if let f = faceToward {
            let toward = atan2f(f.x - home.x, f.z - home.z)
            c.heading = toward - (Creatures.forwardOffset[data.facing] ?? 0)
            c.rootYaw = toward
            c.lastYaw = toward
            c.wait = (data.behavior == "walker" || data.behavior == "hopper") ? 5 : 0
        }
        renderer.setNode(root, localTransform: M.compose(position: c.pos, rotation: SIMD3(0, c.rootYaw, 0)))
        renderer.setNode(pivot, localTransform: M.scale(SIMD3(repeating: celebrate && paper == nil ? 0.001 : 1)))
        list[data.id] = c
        if celebrate {
            newcomers.append(c)
            if newcomers.count > 4 {
                let settled = newcomers.removeFirst()
                if settled.data.behavior != "flyer" {
                    settled.home = Creatures.homeOf(settled.data, colliders: colliders, crowd: list.count)
                }
            }
        }
        let cfg = CreatureTierConfig.of(tier)
        if let rig = data.rig {
            Task.detached(priority: celebrate ? .userInitiated : .utility) { [weak self] in
                guard let self else { return }
                let img: RGBAImage?
                if let image { img = image } else { img = await self.imageLoader(data) }
                guard let img else { return }
                if !celebrate { await self.buildLimiter.acquire() }
                let puppet = Puppet.build(image: img, rig: rig, options: PuppetOptions(
                    facing: data.facing, resolution: cfg.puppetRes, textureSize: cfg.puppetTex
                ))
                if !celebrate { await self.buildLimiter.release() }
                await MainActor.run {
                    self.finishActor(id: data.id, puppet: puppet, rig: rig, celebrate: celebrate, paper: paper)
                }
            }
        } else {
            Task.detached(priority: .userInitiated) { [weak self] in
                guard let self else { return }
                let img: RGBAImage?
                if let image { img = image } else { img = await self.imageLoader(data) }
                guard let img else { return }
                let inflated = Inflate.inflate(img, resolution: cfg.inflateRes)
                let tex = Inflate.cutoutTexture(img, maxSize: cfg.texMaxSize, bleedPasses: cfg.bleedPasses)
                await MainActor.run { self.finishCartoon(id: data.id, inflated: inflated, texture: tex, celebrate: celebrate) }
            }
        }
    }

    private func finishActor(id: String, puppet: Puppet, rig: Rig, celebrate: Bool, paper: RGBAImage?) {
        guard let c = list[id] else { return }
        let now = CACurrentMediaTimeSafe()
        let actor = Actor(data: c.data, puppet: puppet, rig: rig, res: res, pivot: c.pivot, root: c.root,
                          origin: SIMD2(c.pos.x, c.pos.z), now: now)
        c.actor = actor
        c.data.aspect = puppet.aspect
        if let paper {
            startArrival(c, photo: paper, now: now)
        } else if celebrate {
            c.greetT = 1
            burst(at: c.pos + SIMD3(0, c.data.size / 2, 0))
        }
    }

    private func finishCartoon(id: String, inflated: Inflated, texture: RGBAImage, celebrate: Bool) {
        guard let c = list[id] else { return }
        let geo = inflated.geometry.geoData(vertexColors: false, origin: SIMD2(c.pos.x, c.pos.z))
        c.bodyMesh = MeshUtil.upload(geo, lit: true, renderer: renderer)
        c.bodyTex = texture.pixels.withUnsafeBufferPointer {
            renderer.createTexture(withRGBA: $0.baseAddress!, width: Int32(texture.width), height: Int32(texture.height), srgb: true)
        }
        c.bodyMat = CartoonResources.clay(renderer, res.theme, kind: 3, color: SIMD3(1, 1, 1), emissive: .zero, texture: c.bodyTex)
        let b = geo.bounds()
        c.rig = CartoonRig(data: c.data, res: res, bodyMeshId: c.bodyMesh, bodyMat: c.bodyMat,
                           bodyBox: ((b.min + b.max) * 0.5, (b.max - b.min) * 0.5), anatomy: inflated.anatomy,
                           pivot: c.pivot, root: c.root, now: CACurrentMediaTimeSafe())
        c.bodyGeo = inflated.geometry
        c.data.aspect = inflated.aspect
        if celebrate { burst(at: c.pos + SIMD3(0, c.data.size / 2, 0)) }
    }

    func remove(_ id: String) {
        guard let c = list.removeValue(forKey: id) else { return }
        newcomers.removeAll { $0 === c }
        if c.arrival != nil { dropPaper(c) }
        renderer.destroyNode(c.root)
        if let actor = c.actor {
            actor.destroy()
        } else {
            if c.bodyMesh >= 0 { renderer.destroyMesh(c.bodyMesh) }
            if c.bodyMat >= 0 { renderer.destroyMaterialInstance(c.bodyMat) }
            if c.bodyTex >= 0 { renderer.destroyTexture(c.bodyTex) }
        }
    }

    func removeAll() { for id in Array(list.keys) { remove(id) } }

    /// Where everyone is standing, so newcomers don't land on a friend.
    func footprints() -> [Collider] {
        list.values.map { Collider(x: $0.pos.x, z: $0.pos.z, r: $0.data.size * 0.35) }
    }

    private var walkingFriend: String?
    private var remaining: Float = 0

    func inviteAlong(_ id: String) {
        guard let behavior = list[id]?.data.behavior, behavior == "walker" || behavior == "hopper" else { return }
        if let previous = walkingFriend { list[previous]?.wait = 0.5 }
        walkingFriend = id
        remaining = 15
    }

    func react(_ id: String, now: Double) {
        guard let c = list[id] else { return }
        c.reactT = 1
        c.bubbleUntil = now + 4
        if c.actor != nil {
            // Stay put and look at whoever said hello.
            c.wait = max(c.wait, 4)
            c.lookAt = now + 4
        }
        burst(at: c.pos + SIMD3(0, c.data.size * 0.8, 0), count: 30)
    }

    // MARK: Paper arrival

    private func startArrival(_ c: Creature, photo: RGBAImage, now: Double) {
        let tex = photo.pixels.withUnsafeBufferPointer {
            renderer.createTexture(withRGBA: $0.baseAddress!, width: Int32(photo.width), height: Int32(photo.height), srgb: true)
        }
        let mat = CartoonResources.unlit(renderer, res.theme, blend: "opaque", outlineMode: 0,
                                         tint: SIMD4(1, 1, 1, 1), culling: .none, texture: tex, depthWrite: true, useFog: false)
        let h = c.data.size * 1.3
        let w = h * Float(photo.width) / Float(max(1, photo.height))
        let node = renderer.createNode(withParent: -1)
        renderer.attachRenderable(toNode: node, mesh: res.paperPlane, material: mat, castShadows: false, receiveShadows: false,
                                  culling: false, priority: 4, boxCenter: .zero, boxHalfExtent: SIMD3(w * 0.6, h * 0.6, 0.5))
        let yaw = c.heading + (Creatures.forwardOffset[c.data.facing] ?? 0)
        c.arrival = Arrival(paperNode: node, paperMat: mat, paperTex: tex, paperW: w, paperH: h, t: 0, yaw: yaw, popped: false)
        c.spawnT = 1
        c.wait = max(c.wait, Creatures.paperGone + 4)
        c.bubbleUntil = 0
        c.greetedAt = now + 60 // no greeting while still on the paper
        quietUntil = now + 8   // let the newcomer have its moment
        c.pivotVisible = false
        renderer.setNode(c.pivot, visible: false)
    }

    private func dropPaper(_ c: Creature) {
        guard let a = c.arrival else { return }
        renderer.destroyNode(a.paperNode)
        renderer.destroyMaterialInstance(a.paperMat)
        renderer.destroyTexture(a.paperTex)
        c.arrival = nil
        if !c.pivotVisible {
            c.pivotVisible = true
            renderer.setNode(c.pivot, visible: true)
        }
    }

    private func updateArrival(_ c: Creature, dt: Float, now: Double, pp: inout SIMD3<Float>, pr: inout SIMD3<Float>, scale: inout SIMD3<Float>) {
        guard var a = c.arrival else { return }
        a.t += dt
        let t = a.t, size = c.data.size
        let fx = sinf(a.yaw), fz = cosf(a.yaw)
        func ease(_ from: Float, _ to: Float) -> Float {
            let k = max(0, min(1, (t - from) / (to - from)))
            return k * k * (3 - 2 * k)
        }
        let land = ease(0, Creatures.paperIn)
        let gone = ease(Creatures.stepOut, Creatures.paperGone)
        let out = ease(Creatures.paperRustle, Creatures.stepOut)
        let rustle: Float = (t > Creatures.paperIn && t < Creatures.paperRustle)
            ? sinf(t * 42) * 0.05 * ((t - Creatures.paperIn) / (Creatures.paperRustle - Creatures.paperIn))
            : 0
        let back = size * Creatures.stepBack
        let paperPos = SIMD3<Float>(
            c.pos.x - fx * back,
            c.groundY + size * 0.6 + (1 - land) * 5 + gone * gone * 7,
            c.pos.z - fz * back
        )
        let paperRot = SIMD3<Float>(0, a.yaw + (1 - land) * 4 + gone * 9, rustle + (1 - land) * 0.6)
        let ps = max(0.01, 1 - gone)
        renderer.setNode(a.paperNode, localTransform: M.compose(position: paperPos, rotation: paperRot, scale: SIMD3(a.paperW * ps, a.paperH * ps, ps)))

        let puffed: Float = out <= 0 ? 0.02 : 1 - powf(2, -9 * out) * cosf(out * .pi * 3.5)
        let shown = t > Creatures.paperIn * 0.98
        if shown != c.pivotVisible {
            c.pivotVisible = shown
            renderer.setNode(c.pivot, visible: shown)
        }
        pp = SIMD3(0, pp.y + (1 - out) * size * 0.16 + sinf(out * .pi) * size * 0.45, -(1 - out) * (back - 0.06))
        pr.z += rustle
        scale.x *= 0.86 + out * 0.14
        scale.y *= 0.86 + out * 0.14
        scale.z *= max(0.02, puffed)

        if !a.popped && out > 0.12 {
            a.popped = true
            burst(at: SIMD3(c.pos.x - fx * back * 0.6, c.groundY + size * 0.6, c.pos.z - fz * back * 0.6), count: 110)
        }
        if out >= 1 && c.bubbleUntil == 0 {
            c.bubbleUntil = now + 6.5
            c.greetT = 1
            c.greetedAt = now
            onGreet?(c.data)
        }
        c.arrival = a
        if gone >= 1 { dropPaper(c) }
    }

    // MARK: Picking

    /// Ray vs. the plush/puppet bodies (raycaster.intersectObjects(creatures.meshes())).
    func pick(origin: SIMD3<Float>, direction: SIMD3<Float>) -> String? {
        var best: (String, Float)?
        for (id, c) in list {
            let positions: [Float]
            let indices: [UInt32]
            let bodyLift: Float
            if let actor = c.actor {
                positions = actor.puppet.positions
                indices = actor.puppet.indices
                bodyLift = 0
            } else if let geo = c.bodyGeo, let rig = c.rig, let idx = geo.indices {
                positions = geo.positions
                indices = idx
                bodyLift = rig.bodyLift
            } else {
                continue
            }
            let world = c.rootMatrix * c.pivotMatrix * M.scale(SIMD3(repeating: c.data.size)) * M.translation(SIMD3(0, bodyLift, 0))
            let inv = world.inverse
            let o = M.transformPoint(inv, origin)
            let d4 = inv * SIMD4(direction, 0)
            let d = SIMD3(d4.x, d4.y, d4.z)
            var t = 0
            while t + 2 < indices.count {
                let a = Int(indices[t]) * 3, b = Int(indices[t + 1]) * 3, cc = Int(indices[t + 2]) * 3
                if let hit = rayTriangle(o, d,
                                         SIMD3(positions[a], positions[a + 1], positions[a + 2]),
                                         SIMD3(positions[b], positions[b + 1], positions[b + 2]),
                                         SIMD3(positions[cc], positions[cc + 1], positions[cc + 2])) {
                    let wp = M.transformPoint(world, o + d * hit)
                    let dist = simd_distance(wp, origin)
                    if best == nil || dist < best!.1 { best = (id, dist) }
                }
                t += 3
            }
        }
        return best?.0
    }

    private func rayTriangle(_ o: SIMD3<Float>, _ d: SIMD3<Float>, _ a: SIMD3<Float>, _ b: SIMD3<Float>, _ c: SIMD3<Float>) -> Float? {
        let e1 = b - a, e2 = c - a
        let p = simd_cross(d, e2)
        let det = simd_dot(e1, p)
        if abs(det) < 1e-9 { return nil }
        let inv = 1 / det
        let s = o - a
        let u = simd_dot(s, p) * inv
        if u < 0 || u > 1 { return nil }
        let q = simd_cross(s, e1)
        let v = simd_dot(d, q) * inv
        if v < 0 || u + v > 1 { return nil }
        let t = simd_dot(e2, q) * inv
        return t > 0 ? t : nil
    }

    // MARK: Sparkles

    private func burst(at p: SIMD3<Float>, count n: Int = 70) {
        var pos = [Float](), col = [Float](), vel = [Float]()
        for i in 0..<n {
            pos += [p.x, p.y, p.z]
            let a = Float.random(in: 0..<(2 * .pi)), e = Float.random(in: 0..<1) * .pi - .pi / 2
            let s = Float.random(in: 2..<5)
            vel += [cos(a) * cos(e) * s, abs(sin(e)) * s + 2, sin(a) * cos(e) * s]
            let c = Creatures.sparklePalette[i % Creatures.sparklePalette.count]
            col += [c.x, c.y, c.z]
        }
        let geo = quadGeoData(centers: pos, colors: col)
        let mesh = MeshUtil.upload(geo, lit: false, renderer: renderer)
        let mi = renderer.createMaterialInstance("sv_billboard_add")
        renderer.material(mi, setFloat: 5, forName: "kind")
        renderer.material(mi, setTexture: res.glowTexture, forName: "map")
        renderer.material(mi, setFloat: 1, forName: "useFog")
        renderer.material(mi, setFloat3: res.theme.lighting["fogColor"] ?? .zero, forName: "fogColor")
        renderer.material(mi, setFloat3: .zero, forName: "focus")
        renderer.material(mi, setFloat2: SIMD2(1, 1), forName: "boxSize")
        renderer.material(mi, setFloat: 0, forName: "fall")
        renderer.material(mi, setFloat: 0, forName: "glowy")
        renderer.material(mi, setFloat: 0.45, forName: "size")
        renderer.material(mi, setFloat4: SIMD4(1, 1, 1, 1), forName: "tint")
        let node = renderer.createNode(withParent: -1)
        renderer.attachRenderable(toNode: node, mesh: mesh, material: mi, castShadows: false, receiveShadows: false, culling: false,
                                  priority: 4, boxCenter: .zero, boxHalfExtent: SIMD3(repeating: 1e4))
        sparkles.append((node, mesh, mi, pos, vel, 1.4))
    }

    private func updateSparkles(dt: Float) {
        var i = sparkles.count - 1
        while i >= 0 {
            var s = sparkles[i]
            s.life -= dt
            var k = 0
            while k < s.pos.count {
                s.vel[k + 1] -= 6 * dt
                s.pos[k] += s.vel[k] * dt
                s.pos[k + 1] += s.vel[k + 1] * dt
                s.pos[k + 2] += s.vel[k + 2] * dt
                k += 3
            }
            if s.life <= 0 {
                renderer.destroyNode(s.node)
                renderer.destroyMesh(s.mesh)
                renderer.destroyMaterialInstance(s.mat)
                sparkles.remove(at: i)
            } else {
                var quad = [Float](repeating: 0, count: s.pos.count * 4)
                for p in 0..<(s.pos.count / 3) {
                    for c in 0..<4 {
                        quad[(p * 4 + c) * 3] = s.pos[p * 3]
                        quad[(p * 4 + c) * 3 + 1] = s.pos[p * 3 + 1]
                        quad[(p * 4 + c) * 3 + 2] = s.pos[p * 3 + 2]
                    }
                }
                quad.withUnsafeBufferPointer { renderer.updateMesh(s.mesh, positions: $0.baseAddress!, vertexCount: Int32(quad.count / 3)) }
                renderer.material(s.mat, setFloat4: SIMD4(1, 1, 1, max(0, s.life / 1.4)), forName: "tint")
                sparkles[i] = s
            }
            i -= 1
        }
    }

    // MARK: Behaviour

    private func blocked(_ x: Float, _ z: Float) -> Bool {
        Creatures.isBlocked(x, z, colliders: colliders)
    }

    private func pickTarget(_ c: Creature) {
        for _ in 0..<12 {
            let a = Float.random(in: 0..<(2 * .pi)), r = Float.random(in: 2..<7)
            let x = c.home.x + cos(a) * r, z = c.home.z + sin(a) * r
            if !blocked(x, z) { c.target = SIMD3(x, 0, z); return }
        }
        c.target = SIMD3(c.home.x, 0, c.home.z)
    }

    private func nudge(_ c: Creature, dx: Float, dz: Float) {
        let x = c.pos.x + dx, z = c.pos.z + dz
        if blocked(x, z) { return }
        c.pos.x = x
        c.pos.z = z
        c.groundY = WorldLayout.groundHeight(x, z)
        c.pos.y = c.groundY
    }

    private func blocksView(_ c: Creature, eye: SIMD3<Float>, focus: SIMD3<Float>) -> Bool {
        let fx = focus.x - eye.x, fz = focus.z - eye.z
        let len = max(1e-6, hypotf(fx, fz))
        let dx = c.pos.x - eye.x, dz = c.pos.z - eye.z
        let along = (dx * fx + dz * fz) / len
        let aside = abs(dx * fz - dz * fx) / len
        let half = c.data.size * min(0.6, 0.15 + c.data.aspect * 0.35)
        if along < -half || along > len - 0.7 - half * 0.5 { return false }
        if c.pos.y - c.groundY > eye.y + 0.4 { return false }
        return aside < half + 0.35 + max(0, 1.6 - along) * 0.3
    }

    private func giveSpace(dt: Float, player: SIMD3<Float>, cameraPos: SIMD3<Float>, focus: SIMD3<Float>) {
        var all: [Creature] = []
        all.reserveCapacity(list.count)
        for c in list.values where c.hasBody && c.data.behavior != "flyer" && c.data.behavior != "vehicle" {
            all.append(c)
        }
        let k = min(1, dt * 3)
        func roams(_ c: Creature) -> Bool {
            c.arrival == nil && (c.data.behavior == "walker" || c.data.behavior == "hopper")
        }
        for i in 0..<all.count {
            let a = all[i]
            if roams(a) {
                for (p, gap) in [(player, Float(0.75)), (cameraPos, Float(2.8))] {
                    let dx = a.pos.x - p.x, dz = a.pos.z - p.z
                    let d = hypotf(dx, dz), minD = gap + a.data.size * 0.35
                    if d < minD && d > 0.01 {
                        nudge(a, dx: (dx / d) * (minD - d) * k, dz: (dz / d) * (minD - d) * k)
                    }
                }
                if blocksView(a, eye: cameraPos, focus: focus) {
                    let fx = focus.x - cameraPos.x, fz = focus.z - cameraPos.z
                    let len = max(1e-6, hypotf(fx, fz))
                    let side: Float = ((a.pos.x - cameraPos.x) * fz - (a.pos.z - cameraPos.z) * fx) > 0 ? 1 : -1
                    nudge(a, dx: (fz / len) * side * dt * 1.6, dz: (-fx / len) * side * dt * 1.6)
                }
            }
            let ra = a.data.size * min(0.6, 0.18 + a.data.aspect * 0.3) + (a.arrival != nil ? 1.6 : 0)
            if i + 1 < all.count {
                for j in (i + 1)..<all.count {
                    let b = all[j]
                    let dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z
                    let minD = ra + b.data.size * min(0.6, 0.18 + b.data.aspect * 0.3) + (b.arrival != nil ? 1.6 : 0)
                    let d2 = dx * dx + dz * dz
                    if d2 >= minD * minD { continue }
                    let moveA = roams(a) ? 1 : 0, moveB = roams(b) ? 1 : 0
                    if moveA + moveB == 0 { continue }
                    let d = d2.squareRoot()
                    let push = ((minD - d) * k) / Float(moveA + moveB)
                    let nx = d > 0.01 ? dx / d : cosf(Float(i))
                    let nz = d > 0.01 ? dz / d : sinf(Float(i))
                    if moveA != 0 { nudge(a, dx: -nx * push, dz: -nz * push) }
                    if moveB != 0 { nudge(b, dx: nx * push, dz: nz * push) }
                }
            }
        }
    }

    func update(dt: Float, t: Float, now: Double, player: SIMD3<Float>, cameraPos: SIMD3<Float>, cameraForward: SIMD3<Float>, focus: SIMD3<Float>) {
        let cfg = CreatureTierConfig.of(tier)
        remaining -= dt
        if remaining <= 0, let previous = walkingFriend {
            list[previous]?.wait = 0.5
            walkingFriend = nil
        }
        giveSpace(dt: dt, player: player, cameraPos: cameraPos, focus: focus)
        for c in list.values {
            let d = c.data
            var moving: Float = 0
            var wheelSpeed: Float = 0
            let hops = d.behavior == "hopper" || (d.behavior == "walker" && c.actor != nil && !c.actor!.hasLegs)
            var groundY = c.groundY

            switch d.behavior {
            case "walker", "hopper":
                let following = d.id == walkingFriend
                if following {
                    c.target = player
                    c.wait = 0
                    c.walked = 0
                }
                if c.wait > 0 {
                    c.wait -= dt
                    if c.wait <= 0 { pickTarget(c) }
                } else {
                    let dx = c.target.x - c.pos.x, dz = c.target.z - c.pos.z
                    let dist = hypotf(dx, dz)
                    c.walked += dt
                    if dist < (following ? 2.1 : 0.3) || c.walked > 25 {
                        c.walked = 0
                        c.wait = Float.random(in: 1..<4)
                    } else {
                        let hopping = hops
                        let sp = following ? min(7, dist * 1.45) : c.speed * (hopping ? 1.6 : 1) * max(0.7, min(1.6, d.size))
                        let step = hopping ? (c.hopT > 0 ? sp * dt : 0) : sp * dt
                        var toward = atan2f(dx, dz)
                        if (following || c.actor != nil) && !blocked(c.pos.x, c.pos.z) {
                            for turn in Creatures.aroundTurns {
                                let a = toward + turn * c.side
                                if blocked(c.pos.x + sinf(a) * 0.4, c.pos.z + cosf(a) * 0.4) { continue }
                                toward = a
                                break
                            }
                        }
                        if step > 0 {
                            c.pos.x += sinf(toward) * step
                            c.pos.z += cosf(toward) * step
                            groundY = WorldLayout.groundHeight(c.pos.x, c.pos.z)
                            c.groundY = groundY
                            c.pos.y = groundY
                        }
                        c.heading = angleLerp(c.heading, toward, min(1, dt * 4))
                        moving = 1
                        if hopping && c.hopT <= 0 && c.landT <= 0.15 { c.hopT = Creatures.hopDuration }
                    }
                }
            case "flyer":
                c.orbit += dt * 0.35 * c.speed
                let r = 4 + sin(c.phase) * 1.5
                let x = c.home.x + cos(c.orbit) * r, z = c.home.z + sin(c.orbit) * r
                let fly = min(1, c.spawnT * 1.2)
                groundY = WorldLayout.groundHeight(x, z)
                c.groundY = groundY
                c.pos = SIMD3(x, groundY + fly * (2.6 + sin(t * 1.5 + c.phase) * 0.65), z)
                c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                moving = 1
            case "vehicle":
                let lane = WorldLayout.ringRadius + (c.phase.truncatingRemainder(dividingBy: 1) > 0.5 ? 0.6 : -0.6)
                wheelSpeed = 3.2 * c.speed
                c.orbit += dt * wheelSpeed / lane
                let x = cos(c.orbit) * lane, z = sin(c.orbit) * lane
                groundY = WorldLayout.groundHeight(x, z)
                c.groundY = groundY
                c.pos = SIMD3(x, groundY + abs(sin(t * 11 + c.phase)) * 0.035, z)
                c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                moving = 1
            default:
                break
            }

            var pp = SIMD3<Float>(0, 0, 0)
            var pr = SIMD3<Float>(0, 0, 0)
            var sx: Float = 1, sy: Float = 1, sz: Float = 1
            var hoppingNow = false
            var hopFrac: Float = 0
            let breathAmp: Float = d.behavior == "vehicle" ? 0.015 : 0.032
            let breath = sin(t * 2.6 + c.phase) * breathAmp
            sy *= 1 + breath
            let bxz = 1 / (1 + breath).squareRoot()
            sx *= bxz; sz *= bxz

            if d.behavior == "walker" && !hops {
                let wp = t * 9.5 + c.phase
                if moving > 0 {
                    pr.z = sin(wp) * 0.11
                    pp.y = abs(sin(wp)) * 0.095
                    let sq = cos(wp * 2) * 0.045
                    sy *= 1 - sq; sx *= 1 + sq * 0.55; sz *= 1 + sq * 0.55
                } else {
                    pr.z = sin(t * 1.4 + c.phase) * 0.035
                }
            } else if hops {
                if c.hopT > 0 {
                    c.hopT -= dt
                    if c.hopT <= 0 {
                        c.hopT = 0
                        c.landT = 1
                    } else {
                        hoppingNow = true
                        hopFrac = 1 - c.hopT / Creatures.hopDuration
                        pp.y = sin(hopFrac * .pi) * (d.behavior == "hopper" ? 0.6 : 0.34) * max(0.65, min(1.8, d.size))
                        let edge = abs(hopFrac - 0.5) * 2
                        let stretch = edge * 0.20 - 0.03
                        sy *= 1 + stretch
                        let xz = 1 / (1 + stretch).squareRoot()
                        sx *= xz; sz *= xz
                    }
                }
                if c.landT > 0 {
                    c.landT = max(0, c.landT - dt * 3.8)
                    let rebound = sin(c.landT * .pi * 1.5) * c.landT * 0.22
                    sy *= 1 - rebound
                    let xz = 1 / max(0.65, 1 - rebound).squareRoot()
                    sx *= xz; sz *= xz
                }
            } else if d.behavior == "flyer" {
                pr.z = sin(t * 2.2 + c.phase) * 0.16 + 0.08
                pr.x = cos(t * 1.5 + c.phase) * 0.08
                let bob = sin(t * 15.5 + c.phase) * 0.03
                sy *= 1 + bob; sx *= 1 - bob * 0.5
            } else if d.behavior == "vehicle" {
                let chug = sin(t * 11 + c.phase) * 0.035
                sy *= 1 + chug; sx *= 1 - chug * 0.45; sz *= 1 - chug * 0.45
                pr.z = sin(t * 5.5 + c.phase) * 0.025
            } else {
                pr.z = sin(t * 1.2 + c.phase) * 0.035
            }

            if c.greetT > 0 {
                c.greetT = max(0, c.greetT - dt * 1.35)
                let k = 1 - c.greetT
                let ghops = abs(sin(k * .pi * 2))
                let env = 1 - k * 0.35
                pp.y += ghops * 0.34 * env
                let gs = (ghops - 0.35) * 0.14 * env
                sy *= 1 + gs
                let gxz = 1 / max(0.7, 1 + gs).squareRoot()
                sx *= gxz; sz *= gxz
                pr.z += sin(k * .pi * 4) * 0.14 * (1 - k)
            }
            if c.reactT > 0 {
                c.reactT = max(0, c.reactT - dt * 1.25)
                let k = 1 - c.reactT
                let decay = 1 - k
                pp.y += sin(k * .pi) * 1.05
                pr.y += k * k * (3 - 2 * k) * .pi * 2
                pr.z += sin(k * .pi * 4) * decay * 0.24
                let wobble = sin(k * .pi * 5) * decay * 0.22
                sy *= 1 + wobble; sx *= 1 - wobble * 0.7; sz *= 1 - wobble * 0.7
            }

            // Standing between the camera and the action? Duck!
            let inTheWay = c.arrival == nil && blocksView(c, eye: cameraPos, focus: focus)
            c.duck += ((inTheWay ? 1 : 0) - c.duck) * min(1, dt * 9)
            if c.duck > 0.01 {
                sx *= 1 - c.duck * 0.45
                sy *= 1 - c.duck * 0.75
                sz *= 1 - c.duck * 0.45
            }

            var scale = SIMD3(sx, sy, sz)
            if c.arrival != nil {
                updateArrival(c, dt: dt, now: now, pp: &pp, pr: &pr, scale: &scale)
            }
            if c.spawnT < 1 {
                c.spawnT = min(1, c.spawnT + dt * 0.9)
                let s = c.spawnT
                let e = s == 1 ? 1 : 1 - pow(2, -10 * s) * cos(s * .pi * 4.5)
                scale *= max(0.001, e)
                pr.y += (1 - s) * .pi * 3
            }

            let yaw = c.heading + (Creatures.forwardOffset[d.facing] ?? 0)
            if let arr = c.arrival {
                c.rootYaw = arr.yaw
            } else if c.actor != nil {
                let toCam = atan2f(cameraPos.x - c.pos.x, cameraPos.z - c.pos.z)
                let want = Creatures.flatteringYaw(yaw, toCamera: toCam, facing: d.facing, resting: moving == 0)
                c.rootYaw = angleLerp(c.rootYaw, want, min(1, dt * 7))
            } else {
                c.rootYaw = yaw
            }

            c.pivotMatrix = M.compose(position: pp, rotation: pr, scale: scale)
            c.rootMatrix = M.compose(position: c.pos, rotation: SIMD3(0, c.rootYaw, 0))
            renderer.setNode(c.root, localTransform: c.rootMatrix)
            renderer.setNode(c.pivot, localTransform: c.pivotMatrix)

            let distSq = simd_distance_squared(c.pos, player)
            if c.hasBody && distSq < Creatures.greetDistSq && now - c.greetedAt > 20 && now > quietUntil {
                quietUntil = now + 2.6
                c.greetedAt = now
                c.bubbleUntil = now + 5
                c.greetT = 1
                if c.actor != nil && (d.behavior == "walker" || d.behavior == "hopper") {
                    c.wait = max(c.wait, 4.5)
                    c.lookAt = now + 4.5
                }
                onGreet?(d)
            }
            if c.actor != nil && now < c.lookAt && c.arrival == nil {
                let toward = atan2f(player.x - c.pos.x, player.z - c.pos.z)
                c.heading = angleLerp(c.heading, toward - (Creatures.forwardOffset[d.facing] ?? 0), min(1, dt * 5))
            }

            if let actor = c.actor {
                actor.applyLod(distSq: distSq, lod: cfg)
                let ry = c.rootYaw
                let spin = dt > 0 ? atan2f(sinf(ry - c.lastYaw), cosf(ry - c.lastYaw)) / max(dt, 1.0 / 120) : 0
                c.lastYaw = ry
                let dx = player.x - c.pos.x, dz = player.z - c.pos.z
                let cosY = cosf(ry), sinY = sinf(ry)
                let seen = distSq < 25 || ((c.pos.x - cameraPos.x) * cameraForward.x + (c.pos.z - cameraPos.z) * cameraForward.z) > -d.size * 2
                actor.update(ActorInput(
                    dt: dt, t: t, now: now,
                    moving: (hops || d.behavior == "flyer" || d.behavior == "vehicle") ? 0 : moving,
                    air: hoppingNow ? sinf(hopFrac * .pi) : 0,
                    flying: d.behavior == "flyer",
                    talking: now < c.bubbleUntil - 2.6,
                    wave: c.greetT,
                    joy: c.reactT,
                    spin: max(-4, min(4, spin)),
                    distSq: distSq,
                    seen: seen,
                    playerX: (dx * cosY - dz * sinY) / max(0.01, d.size),
                    playerY: (player.y + 1.1 - c.pos.y) / max(0.01, d.size),
                    playerZ: (dx * sinY + dz * cosY) / max(0.01, d.size)
                ))
                let altitude = max(0, c.pos.y - groundY + pp.y)
                let shrink = (c.spawnT < 1 ? min(1, c.spawnT * 1.5) : 1) / (1 + altitude * 0.35)
                actor.setShadowVisible(c.arrival == nil)
                renderer.setNode(actor.shadowNode, localTransform: M.compose(
                    position: SIMD3(0, groundY - c.pos.y + 0.028, 0),
                    scale: SIMD3(actor.shadowX * shrink, 1, actor.shadowZ * shrink)
                ))
            }

            if let rig = c.rig {
                rig.applyLod(distSq: distSq, lod: cfg)
                let rigWorld = c.rootMatrix * c.pivotMatrix * M.scale(SIMD3(repeating: d.size))
                rig.animate(dt: dt, t: t, now: now, phase: c.phase, moving: moving, hopping: hoppingNow, hopFrac: hopFrac,
                            player: player, distToPlayerSq: distSq, size: d.size, wheelSpeed: wheelSpeed, rigWorld: rigWorld)
                let altitude = max(0, c.pos.y - groundY + pp.y)
                let shrink = 1 / (1 + altitude * 0.35)
                let spawnScale: Float = c.spawnT < 1 ? min(1, c.spawnT * 1.5) : 1
                renderer.setNode(rig.shadow, localTransform: M.compose(position: SIMD3(0, groundY - c.pos.y + 0.028, 0),
                                                                        scale: SIMD3(rig.shadowBaseScale.x * shrink * spawnScale, 1, rig.shadowBaseScale.y * shrink * spawnScale)))
            }

            let showLabel = now < c.bubbleUntil + Creatures.bubbleFadeSec
            c.labelVisible = showLabel
            if showLabel {
                let lift = c.rig?.bodyLift ?? 0
                c.tagY = (c.hasBody ? d.size * (1 + lift) : 1) + 0.3 + max(0, pp.y)
            }
        }
        updateSparkles(dt: dt)
    }

    func labels(player: SIMD3<Float>, now: Double) -> [CreatureLabel] {
        list.values.compactMap { c in
            guard c.labelVisible else { return nil }
            let distSq = simd_distance_squared(c.pos, player)
            return CreatureLabel(id: c.data.id, name: c.data.name, artist: c.data.artist, greeting: c.data.greeting,
                                 world: c.pos + SIMD3(0, c.tagY, 0), visible: c.labelVisible,
                                 near: distSq < Creatures.nearDistSq, talking: now < c.bubbleUntil)
        }
    }

    func destroy() {
        removeAll()
        for s in sparkles {
            renderer.destroyNode(s.node)
            renderer.destroyMesh(s.mesh)
            renderer.destroyMaterialInstance(s.mat)
        }
        sparkles = []
    }
}

/// Seconds on the media clock (performance.now()/1000 equivalent).
func CACurrentMediaTimeSafe() -> Double { ProcessInfo.processInfo.systemUptime }

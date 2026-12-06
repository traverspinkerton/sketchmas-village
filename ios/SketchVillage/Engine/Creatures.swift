import Foundation
import simd

struct CreatureTierConfig {
    let inflateRes: Int
    let texMaxSize: Int
    let bleedPasses: Int
    let outlineDistSq: Float
    let faceDistSq: Float
    let limbDistSq: Float
    let shadowCastDistSq: Float
    let labelDistSq: Float

    /// TIER_CONFIG in creatures.ts, with the coarse-pointer (touch) caps applied.
    static func of(_ tier: QualityTier) -> CreatureTierConfig {
        switch tier {
        case .high: return .init(inflateRes: 48, texMaxSize: 384, bleedPasses: 6, outlineDistSq: 900, faceDistSq: 576, limbDistSq: 784, shadowCastDistSq: 576, labelDistSq: 576)
        case .medium: return .init(inflateRes: 48, texMaxSize: 384, bleedPasses: 6, outlineDistSq: 324, faceDistSq: 256, limbDistSq: 400, shadowCastDistSq: 256, labelDistSq: 484)
        case .low: return .init(inflateRes: 46, texMaxSize: 320, bleedPasses: 5, outlineDistSq: 121, faceDistSq: 144, limbDistSq: 196, shadowCastDistSq: 0, labelDistSq: 324)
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

/// Port of Creatures in src/creatures.ts.
final class Creatures {
    final class Creature {
        var data: Creation
        let root: Int32
        let pivot: Int32
        var rig: CartoonRig?
        var bodyGeo: MeshGeometry?
        var bodyMesh: Int32 = -1
        var bodyTex: Int32 = -1
        var bodyMat: Int32 = -1
        var pos: SIMD3<Float>
        var home: SIMD3<Float>
        var target: SIMD3<Float>
        var heading: Float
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
        // Last frame's transforms (for picking and eye tracking).
        var rootMatrix = M.identity
        var pivotMatrix = M.identity
        var tagY: Float = 1
        var labelVisible = true

        init(data: Creation, root: Int32, pivot: Int32, celebrate: Bool, now: Double) {
            self.data = data
            self.root = root
            self.pivot = pivot
            pos = SIMD3(data.x, WorldLayout.groundHeight(data.x, data.z), data.z)
            home = pos
            target = pos
            heading = Float.random(in: 0..<(2 * .pi))
            wait = Float.random(in: 0.5..<2)
            phase = Float.random(in: 0..<10)
            spawnT = celebrate ? 0 : 1
            greetedAt = celebrate ? now : -1e9
            bubbleUntil = celebrate ? now + 6 : 0
            speed = Float.random(in: 0.8..<1.3)
            orbit = atan2(data.z, data.x)
        }
    }

    private static let hopDuration: Float = 0.56
    private static let greetDistSq: Float = 3.4 * 3.4
    private static let nearDistSq: Float = 14 * 14
    private static let forwardOffset: [String: Float] = ["front": 0, "right": -.pi / 2, "left": .pi / 2]
    private static let sparklePalette = ["#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff"].map { SVColor.linear($0) }

    private(set) var list: [String: Creature] = [:]
    private let renderer: SVRenderer
    private let res: CartoonResources
    private let colliders: [Collider]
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

    func add(_ data: Creation, celebrate: Bool = false, faceToward: SIMD3<Float>? = nil, image: RGBAImage? = nil, now: Double) {
        guard list[data.id] == nil else { return }
        let root = renderer.createNode(withParent: -1)
        let pivot = renderer.createNode(withParent: root)
        let c = Creature(data: data, root: root, pivot: pivot, celebrate: celebrate, now: now)
        if let f = faceToward {
            let toward = atan2(f.x - data.x, f.z - data.z)
            c.heading = toward - (Creatures.forwardOffset[data.facing] ?? 0)
            c.wait = (data.behavior == "walker" || data.behavior == "hopper") ? 5 : 0
        }
        renderer.setNode(root, localTransform: M.compose(position: c.pos, rotation: SIMD3(0, c.heading, 0)))
        renderer.setNode(pivot, localTransform: M.scale(SIMD3(repeating: celebrate ? 0.001 : 1)))
        list[data.id] = c
        let cfg = CreatureTierConfig.of(tier)
        Task.detached(priority: .userInitiated) { [weak self] in
            guard let self else { return }
            let img: RGBAImage?
            if let image { img = image } else { img = await self.imageLoader(data) }
            guard let img else { return }
            let inflated = Inflate.inflate(img, resolution: cfg.inflateRes)
            let tex = Inflate.cutoutTexture(img, maxSize: cfg.texMaxSize, bleedPasses: cfg.bleedPasses)
            await MainActor.run { self.finish(id: data.id, inflated: inflated, texture: tex, celebrate: celebrate) }
        }
    }

    private func finish(id: String, inflated: Inflated, texture: RGBAImage, celebrate: Bool) {
        guard let c = list[id] else { return }
        let geo = inflated.geometry.geoData(vertexColors: false, origin: SIMD2(c.pos.x, c.pos.z))
        c.bodyMesh = MeshUtil.upload(geo, lit: true, renderer: renderer)
        c.bodyTex = texture.pixels.withUnsafeBufferPointer {
            renderer.createTexture(withRGBA: $0.baseAddress!, width: Int32(texture.width), height: Int32(texture.height), srgb: true)
        }
        // createCartoonBodyMaterial(): MeshToon with the cutout map, "sketch-cartoon-body-plush" → sv_clay kind 3.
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
        renderer.destroyNode(c.root)
        if c.bodyMesh >= 0 { renderer.destroyMesh(c.bodyMesh) }
        if c.bodyMat >= 0 { renderer.destroyMaterialInstance(c.bodyMat) }
        if c.bodyTex >= 0 { renderer.destroyTexture(c.bodyTex) }
    }

    func removeAll() { for id in Array(list.keys) { remove(id) } }

    func react(_ id: String, now: Double) {
        guard let c = list[id] else { return }
        c.reactT = 1
        c.bubbleUntil = now + 4
        burst(at: c.pos + SIMD3(0, c.data.size * 0.8, 0), count: 30)
    }

    /// Ray vs. the plush bodies (raycaster.intersectObjects(creatures.meshes())).
    func pick(origin: SIMD3<Float>, direction: SIMD3<Float>) -> String? {
        var best: (String, Float)?
        for (id, c) in list {
            guard let geo = c.bodyGeo, let rig = c.rig else { continue }
            let world = c.rootMatrix * c.pivotMatrix * M.scale(SIMD3(repeating: c.data.size)) * M.translation(SIMD3(0, rig.bodyLift, 0))
            let inv = world.inverse
            let o = M.transformPoint(inv, origin)
            let d4 = inv * SIMD4(direction, 0)
            let d = SIMD3(d4.x, d4.y, d4.z)
            guard let idx = geo.indices else { continue }
            let p = geo.positions
            var t = 0
            while t + 2 < idx.count {
                let a = Int(idx[t]) * 3, b = Int(idx[t + 1]) * 3, cc = Int(idx[t + 2]) * 3
                if let hit = rayTriangle(o, d, SIMD3(p[a], p[a + 1], p[a + 2]), SIMD3(p[b], p[b + 1], p[b + 2]), SIMD3(p[cc], p[cc + 1], p[cc + 2])) {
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

    // MARK: Sparkles (PointsMaterial additive → sv_billboard_add kind 5)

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

    private func pickTarget(_ c: Creature) {
        for _ in 0..<12 {
            let a = Float.random(in: 0..<(2 * .pi)), r = Float.random(in: 2..<7)
            let x = c.home.x + cos(a) * r, z = c.home.z + sin(a) * r
            if !blocked(x, z) { c.target = SIMD3(x, 0, z); return }
        }
        c.target = SIMD3(c.home.x, 0, c.home.z)
    }

    func update(dt: Float, t: Float, now: Double, player: SIMD3<Float>) {
        let cfg = CreatureTierConfig.of(tier)
        for c in list.values {
            let d = c.data
            var moving: Float = 0
            var wheelSpeed: Float = 0
            var groundY = WorldLayout.groundHeight(c.pos.x, c.pos.z)
            switch d.behavior {
            case "walker", "hopper":
                if c.wait > 0 {
                    c.wait -= dt
                    if c.wait <= 0 { pickTarget(c) }
                } else {
                    let dx = c.target.x - c.pos.x, dz = c.target.z - c.pos.z
                    let dist = hypotf(dx, dz)
                    if dist < 0.3 {
                        c.wait = Float.random(in: 1..<4)
                    } else {
                        let hopping = d.behavior == "hopper"
                        let sp = c.speed * (hopping ? 1.6 : 1) * max(0.7, min(1.6, d.size))
                        let step = hopping ? (c.hopT > 0 ? sp * dt : 0) : sp * dt
                        c.pos.x += dx / dist * step
                        c.pos.z += dz / dist * step
                        c.heading = angleLerp(c.heading, atan2(dx, dz), min(1, dt * 4))
                        moving = 1
                        if hopping && c.hopT <= 0 && c.landT <= 0.15 { c.hopT = Creatures.hopDuration }
                    }
                }
                groundY = WorldLayout.groundHeight(c.pos.x, c.pos.z)
                c.pos.y = groundY
            case "flyer":
                c.orbit += dt * 0.35 * c.speed
                let r = 4 + sin(c.phase) * 1.5
                let x = c.home.x + cos(c.orbit) * r, z = c.home.z + sin(c.orbit) * r
                let fly = min(1, c.spawnT * 1.2)
                groundY = WorldLayout.groundHeight(x, z)
                c.pos = SIMD3(x, groundY + fly * (2.6 + sin(t * 1.5 + c.phase) * 0.65), z)
                c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                moving = 1
            case "vehicle":
                let lane = WorldLayout.ringRadius + (c.phase.truncatingRemainder(dividingBy: 1) > 0.5 ? 0.6 : -0.6)
                wheelSpeed = 3.2 * c.speed
                c.orbit += dt * wheelSpeed / lane
                let x = cos(c.orbit) * lane, z = sin(c.orbit) * lane
                groundY = WorldLayout.groundHeight(x, z)
                c.pos = SIMD3(x, groundY + abs(sin(t * 11 + c.phase)) * 0.035, z)
                c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                moving = 1
            default:
                c.heading = atan2(-c.pos.x, -c.pos.z)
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

            switch d.behavior {
            case "walker":
                let wp = t * 9.5 + c.phase
                if moving > 0 {
                    pr.z = sin(wp) * 0.11
                    pp.y = abs(sin(wp)) * 0.095
                    let sq = cos(wp * 2) * 0.045
                    sy *= 1 - sq; sx *= 1 + sq * 0.55; sz *= 1 + sq * 0.55
                } else {
                    pr.z = sin(t * 1.4 + c.phase) * 0.035
                }
            case "hopper":
                if c.hopT > 0 {
                    c.hopT -= dt
                    if c.hopT <= 0 {
                        c.hopT = 0
                        c.landT = 1
                    } else {
                        hoppingNow = true
                        hopFrac = 1 - c.hopT / Creatures.hopDuration
                        pp.y = sin(hopFrac * .pi) * 0.78 * max(0.65, d.size)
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
            case "flyer":
                pr.z = sin(t * 2.2 + c.phase) * 0.16 + 0.08
                pr.x = cos(t * 1.5 + c.phase) * 0.08
                let bob = sin(t * 15.5 + c.phase) * 0.03
                sy *= 1 + bob; sx *= 1 - bob * 0.5
            case "vehicle":
                let chug = sin(t * 11 + c.phase) * 0.035
                sy *= 1 + chug; sx *= 1 - chug * 0.45; sz *= 1 - chug * 0.45
                pr.z = sin(t * 5.5 + c.phase) * 0.025
            default:
                pr.z = sin(t * 1.2 + c.phase) * 0.035
            }

            if c.greetT > 0 {
                c.greetT = max(0, c.greetT - dt * 1.35)
                let k = 1 - c.greetT
                let hops = abs(sin(k * .pi * 2))
                let env = 1 - k * 0.35
                pp.y += hops * 0.34 * env
                let gs = (hops - 0.35) * 0.14 * env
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
            var scale = SIMD3(sx, sy, sz)
            if c.spawnT < 1 {
                c.spawnT = min(1, c.spawnT + dt * 0.9)
                let s = c.spawnT
                let e = s == 1 ? 1 : 1 - pow(2, -10 * s) * cos(s * .pi * 4.5)
                scale *= max(0.001, e)
                pr.y += (1 - s) * .pi * 3
            }
            c.pivotMatrix = M.compose(position: pp, rotation: pr, scale: scale)
            c.rootMatrix = M.compose(position: c.pos, rotation: SIMD3(0, c.heading + (Creatures.forwardOffset[d.facing] ?? 0), 0))
            renderer.setNode(c.root, localTransform: c.rootMatrix)
            renderer.setNode(c.pivot, localTransform: c.pivotMatrix)

            let distSq = simd_distance_squared(c.pos, player)
            if distSq < Creatures.greetDistSq && now - c.greetedAt > 20 {
                c.greetedAt = now
                c.bubbleUntil = now + 5
                c.greetT = 1
                onGreet?(d)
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
            let talking = now < c.bubbleUntil
            c.labelVisible = talking || distSq < cfg.labelDistSq
            let lift = c.rig?.bodyLift ?? 0
            c.tagY = (c.rig != nil ? d.size * (1 + lift) : 1) + 0.3 + max(0, pp.y)
        }
        updateSparkles(dt: dt)
    }

    func labels(player: SIMD3<Float>, now: Double) -> [CreatureLabel] {
        list.values.map { c in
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

import Foundation
import simd

/// Port of src/actor.ts: acting for drawings with a puppet body (walking, waving,
/// flapping, blinking, talking and trailing floppy parts).
struct ActorInput {
    var dt: Float
    var t: Float
    var now: Double
    /// 0 standing, 1 walking.
    var moving: Float
    /// 0 on the ground, 1 at the top of a hop.
    var air: Float
    var flying: Bool
    var talking: Bool
    /// 1 -> 0 while waving hello.
    var wave: Float
    /// 1 -> 0 while jumping for joy.
    var joy: Float
    /// Turning speed, so loose parts swing outward.
    var spin: Float
    var distSq: Float
    /// False when far off-screen: the pose is kept as it is.
    var seen: Bool
    /// Player's head in the actor's own space (height 1).
    var playerX: Float
    var playerY: Float
    var playerZ: Float
}

final class Actor {
    struct GooglyEye {
        var group: Int32
        var pupil: Int32
        var pos: SIMD3<Float>
        var rotY: Float
        var radius: Float
        var anchor: SIMD3<Float>
        var right: SIMD3<Float>
        var pupilXY = SIMD2<Float>(0, 0)
    }

    let group: Int32
    let bodyMeshNode: Int32
    let outlineNode: Int32
    let shadowNode: Int32
    let shadowX: Float
    let shadowZ: Float
    let puppet: Puppet
    /// Has legs to walk on; everyone else hops along.
    let hasLegs: Bool

    private let r: SVRenderer
    private let data: Creation
    private let meshId: Int32
    private let texId: Int32
    private let bodyMatId: Int32
    private let faceNode: Int32
    private var googly: [GooglyEye] = []
    private var mouthNode: Int32 = -1
    private var mouthVisible = false
    private let head: Bone
    private let waver: Bone?
    private let waveTurn: Float

    private var outlineVisible = true
    private var faceVisible = true
    private var castShadowOn = true
    private var shadowVisible = true

    private var nextBlink: Double
    private var blinkT: Float = 0
    private var talk: Float = 0
    private var frame: Int
    private let phase: Float
    private var lag: Float = 0
    private var lagV: Float = 0

    init(data: Creation, puppet p: Puppet, rig: Rig, res: CartoonResources, pivot: Int32, root: Int32, origin: SIMD2<Float>, now: Double) {
        let r = res.renderer
        self.r = r
        self.data = data
        self.puppet = p

        // Upload mesh + sRGB puppet texture + sv_clay kind 3 material.
        let geo = p.initialGeoData(origin: origin)
        let mId = MeshUtil.upload(geo, lit: true, renderer: r)
        meshId = mId
        // Upload live tangent quats immediately so initial frame matches skin().
        p.positions.withUnsafeBufferPointer { pos in
            p.quats.withUnsafeBufferPointer { q in
                p.outline.withUnsafeBufferPointer { c2 in
                    r.updateMesh(mId, positions: pos.baseAddress!, quats: q.baseAddress!, custom2: c2.baseAddress!, vertexCount: Int32(p.vertexCount))
                }
            }
        }
        texId = p.texture.pixels.withUnsafeBufferPointer {
            r.createTexture(withRGBA: $0.baseAddress!, width: Int32(p.texture.width), height: Int32(p.texture.height), srgb: true)
        }
        bodyMatId = CartoonResources.clay(r, res.theme, kind: 3, color: SIMD3(1, 1, 1), emissive: .zero, texture: texId)

        group = r.createNode(withParent: pivot)
        r.setNode(group, localTransform: M.scale(SIMD3(repeating: data.size)))

        bodyMeshNode = r.createNode(withParent: group)
        r.attachRenderable(toNode: bodyMeshNode, mesh: meshId, material: bodyMatId, castShadows: true, receiveShadows: false,
                           culling: true, priority: 4, boxCenter: p.boxCenter, boxHalfExtent: p.boxHalfExtent + SIMD3(repeating: 0.25))
        outlineNode = r.createNode(withParent: group)
        r.attachRenderable(toNode: outlineNode, mesh: meshId, material: res.bodyOutlineMat, castShadows: false, receiveShadows: false,
                           culling: true, priority: 4, boxCenter: p.boxCenter, boxHalfExtent: p.boxHalfExtent + SIMD3(repeating: 0.15))
        faceNode = r.createNode(withParent: group)

        hasLegs = p.bones.contains { $0.role == .leg }
        head = p.bones.first(where: { $0.role == .head }) ?? p.bones[0]

        let hands = p.bones.filter { ($0.role == .arm || $0.role == .wing) && $0.freedom > 0.3 }
            .sorted { $0.freedom != $1.freedom ? $0.freedom > $1.freedom : $0.side > $1.side }
        waver = hands.first
        if let w = waver {
            let cur = atan2f(w.dy, w.dx)
            let up: Float = w.side > 0 ? 0.95 : .pi - 0.95
            let diff = atan2f(sinf(up - cur), cosf(up - cur))
            waveTurn = max(-2, min(2, diff)) * min(1, 0.35 + w.freedom * 0.65)
        } else {
            waveTurn = 0
        }

        nextBlink = now + 1.5 + Double.random(in: 0..<3.0)
        frame = Int.random(in: 0..<8)
        phase = Float.random(in: 0..<10)

        func attachSub(_ parent: Int32, _ mesh: Int32, _ mat: Int32, _ m: float4x4) -> Int32 {
            let n = r.createNode(withParent: parent)
            r.setNode(n, localTransform: m)
            r.attachRenderable(toNode: n, mesh: mesh, material: mat, castShadows: false, receiveShadows: false,
                               culling: true, priority: 4, boxCenter: .zero, boxHalfExtent: SIMD3(repeating: 1.5))
            return n
        }

        if data.googlyEyes == true && rig.eyes.isEmpty {
            let s = p.faceSpot
            let sides: [Float] = data.facing == "front" ? [1] : [1, -1]
            for z in sides {
                let rotY: Float = z > 0 ? 0 : .pi
                let c = cosf(rotY), sn = sinf(rotY)
                for x: Float in [-1, 1] {
                    let pos = SIMD3(s.x + x * s.r * 1.08, s.y, (s.z + s.r * 0.1) * z)
                    let g = r.createNode(withParent: faceNode)
                    r.setNode(g, localTransform: M.compose(position: pos, rotation: SIMD3(0, rotY, 0), scale: SIMD3(repeating: s.r)))
                    _ = attachSub(g, res.eyeBase, res.vertexBasicMat, M.identity)
                    let pp = r.createNode(withParent: g)
                    _ = attachSub(pp, res.eyePupil, res.vertexBasicMat, M.identity)
                    googly.append(GooglyEye(group: g, pupil: pp, pos: pos, rotY: rotY, radius: s.r,
                                            anchor: pos, right: SIMD3(c, 0, -sn)))
                }
            }
        }

        if let m = p.mouth, !m.open, data.facing == "front", m.w > 0.035 {
            mouthNode = attachSub(faceNode, res.mouthMesh, res.vertexBasicMat, M.compose(position: SIMD3(m.x, m.y, m.z), scale: SIMD3(repeating: 0.01)))
            r.setNode(mouthNode, visible: false)
            mouthVisible = false
        }

        shadowNode = r.createNode(withParent: root)
        r.attachRenderable(toNode: shadowNode, mesh: res.shadowPlane, material: data.behavior == "flyer" ? res.flyerShadowMat : res.shadowMat,
                           castShadows: false, receiveShadows: false, culling: true, priority: 4,
                           boxCenter: .zero, boxHalfExtent: SIMD3(0.65, 0.15, 0.65))
        shadowX = max(0.6, p.aspect * 1.1) * data.size
        shadowZ = max(0.55, p.depth * 3.4) * data.size
        r.setNode(shadowNode, localTransform: M.compose(position: SIMD3(0, 0.028, 0), scale: SIMD3(shadowX, 1, shadowZ)))

        applyFaceMatrix()
    }

    func destroy() {
        r.destroyMesh(meshId)
        r.destroyMaterialInstance(bodyMatId)
        r.destroyTexture(texId)
    }

    func setShadowVisible(_ visible: Bool) {
        if visible != shadowVisible {
            shadowVisible = visible
            r.setNode(shadowNode, visible: visible)
        }
    }

    func applyLod(distSq: Float, lod: CreatureTierConfig) {
        let showOutline = distSq < lod.outlineDistSq
        if showOutline != outlineVisible {
            outlineVisible = showOutline
            r.setNode(outlineNode, visible: showOutline)
        }
        let showFace = distSq < lod.faceDistSq
        if showFace != faceVisible {
            faceVisible = showFace
            r.setNode(faceNode, visible: showFace)
        }
        let cast = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq
        if cast != castShadowOn {
            castShadowOn = cast
            r.setNode(bodyMeshNode, castShadows: cast)
        }
    }

    @inline(__always)
    private static func damp(_ from: Float, _ to: Float, _ rate: Float, _ dt: Float) -> Float {
        from + (to - from) * (1 - expf(-rate * dt))
    }

    func update(_ i: ActorInput) {
        let p = puppet
        let dt = i.dt, t = i.t, f = phase
        let side = data.facing != "front"

        // Blink: the child's own eyes squeeze shut.
        if blinkT > 0 {
            blinkT = max(0, blinkT - dt * 6)
        } else if i.now >= nextBlink {
            blinkT = 1
            nextBlink = i.now + (Float.random(in: 0..<1) < 0.2 ? 0.35 : 2.2 + Double.random(in: 0..<3.6))
        }
        p.blink = blinkT > 0 ? min(1, sinf(blinkT * .pi) * 1.35) : (i.joy > 0.25 && i.joy < 0.85 ? 0.8 : 0)

        // Talk: syllables, not a metronome.
        talk = Self.damp(talk, i.talking ? 1 : 0, 12, dt)
        let syllable = max(0, sinf(t * 17 + f) * 0.6 + sinf(t * 10.3 + f * 2) * 0.5)
        p.jawOpen = talk * (syllable * 1.1 - 0.45) + i.joy * 0.3
        if mouthNode >= 0, let m = p.mouth {
            let open = max(talk * syllable, i.joy > 0.2 ? 0.8 : 0)
            let vis = open > 0.08
            if vis != mouthVisible {
                mouthVisible = vis
                r.setNode(mouthNode, visible: vis)
            }
            if vis {
                let w = min(0.09, m.w * 0.42)
                r.setNode(mouthNode, localTransform: M.compose(
                    position: SIMD3(m.x, m.y, m.z),
                    scale: SIMD3(w * (1 - open * 0.15), w * (0.18 + open * 0.75), w)
                ))
            }
        }

        // Loose parts trail behind whatever the body does.
        let pull = i.spin * 0.35 + (i.moving > 0 ? sinf(t * 9.5 + f) * 0.16 : 0) - i.air * 0.25
        lagV += ((pull - lag) * 90 - lagV * 9) * dt
        lag = max(-0.7, min(0.7, lag + lagV * dt))

        let step = t * 9.5 + f
        let breathe = sinf(t * 2.2 + f)
        for b in p.bones {
            let free = b.freedom
            var turn: Float = 0, fold: Float = 0
            switch b.role {
            case .head:
                turn = sinf(t * 0.9 + f) * 0.06 + talk * sinf(t * 7 + f) * 0.05 + i.wave * 0.13 * (waver?.side ?? 1)
                if i.moving > 0 { turn += sinf(step) * 0.055 }
                fold = talk * (syllable - 0.4) * 0.1 - i.joy * 0.12
            case .leg:
                let gait = sinf(step + ((b.order % 4 == 1 || b.order % 4 == 2) ? .pi : 0))
                let amp = 0.45 + free * 0.4
                if side {
                    turn = gait * 0.55 * (0.4 + free * 0.6) * i.moving
                } else {
                    fold = gait * amp * i.moving
                    turn = b.side * 0.05 * i.moving
                }
                if i.air > 0 {
                    fold -= i.air * 0.5
                    turn += b.side * i.air * 0.22 * free
                }
                if i.flying {
                    turn += sinf(t * 3 + f + Float(b.order)) * 0.14
                    fold -= 0.3
                }
            case .arm:
                let swing = sinf(step + (b.order % 2 != 0 ? 0 : .pi))
                turn = b.side * breathe * 0.07 * free
                if side { turn += swing * 0.4 * free * i.moving }
                else { fold = swing * (0.25 + free * 0.45) * i.moving }
                turn += b.side * (i.air * 0.6 + i.joy * 1.15 * abs(sinf(i.joy * 12))) * free
                if i.flying { turn += b.side * sinf(t * 2.6 + f) * 0.22 * free }
                if talk > 0.05 && i.wave <= 0 { turn += b.side * sinf(t * 5 + Float(b.order) * 2) * 0.2 * free * talk }
            case .wing:
                let busy = i.flying || i.joy > 0 || i.air > 0
                let flap = sinf(t * (busy ? 13 : 2.4) + f)
                if side {
                    turn = flap * (busy ? 0.5 : 0.08) * b.side
                } else {
                    fold = flap * (busy ? 0.75 : 0.12) * (0.45 + free * 0.55) - (busy ? 0.15 : 0.05)
                    turn = -b.side * flap * (busy ? 0.16 : 0.03)
                }
            case .tail:
                turn = sinf(t * ((i.moving > 0 || i.wave > 0 || i.joy > 0) ? 7 : 3.2) + f) * (0.12 + free * 0.2) + lag * 0.4
                fold = cosf(t * 2.6 + f) * 0.18 * free
            case .floppy:
                turn = (lag * 0.85 + sinf(t * 1.7 + f + Float(b.order) * 1.3) * 0.07) * (0.35 + free * 0.65)
                fold = sinf(t * 2.1 + Float(b.order)) * 0.07 * free - i.air * 0.2
            case .body:
                break
            }
            if b === waver && i.wave > 0 {
                let up = min(1, min(1 - i.wave, i.wave) * 6)
                let wiggle = sinf(t * 13) * 0.34 * up
                turn = waveTurn * up + wiggle
                fold = 0.25 * up
            }
            let rate: Float = (b.role == .wing || b.role == .leg) ? 40 : 14
            b._turn = Self.damp(b._turn, turn, rate, dt)
            b._fold = Self.damp(b._fold, fold, rate, dt)
        }

        let stiff: Float = p.bones.count < 2 ? 1 : 0.25
        p.bend = (sinf(t * 1.7 + f) * 0.05 + lag * 0.18 + talk * sinf(t * 8 + f) * 0.06 + i.joy * sinf(t * 16) * 0.12) * stiff

        if faceVisible && !googly.isEmpty {
            let eyeScaleY = 1 - min(0.92, p.blink)
            for idx in googly.indices {
                var e = googly[idx]
                r.setNode(e.group, localTransform: M.compose(position: e.pos, rotation: SIMD3(0, e.rotY, 0),
                                                             scale: SIMD3(e.radius, e.radius * eyeScaleY, e.radius)))
                let dx = i.playerX - e.anchor.x, dy = i.playerY - e.anchor.y, dz = i.playerZ - e.anchor.z
                let l = max(1e-6, sqrtf(dx * dx + dy * dy + dz * dz))
                let tx = max(-0.26, min(0.26, ((dx * e.right.x + dz * e.right.z) / l) * 0.36))
                let ty = max(-0.22, min(0.22, (dy / l) * 0.3))
                e.pupilXY.x = Self.damp(e.pupilXY.x, tx, 8, dt)
                e.pupilXY.y = Self.damp(e.pupilXY.y, ty, 8, dt)
                r.setNode(e.pupil, localTransform: M.translation(SIMD3(e.pupilXY.x, e.pupilXY.y, 0)))
                googly[idx] = e
            }
        }

        // Far-away friends are drawn with fewer poses per second.
        frame += 1
        let every = i.distSq < 144 ? 1 : i.distSq < 500 ? 2 : i.distSq < 1200 ? 4 : 9
        guard i.seen, frame % every == 0 else { return }
        p.skin()
        p.positions.withUnsafeBufferPointer { pos in
            p.quats.withUnsafeBufferPointer { q in
                p.outline.withUnsafeBufferPointer { c2 in
                    r.updateMesh(meshId, positions: pos.baseAddress!, quats: q.baseAddress!, custom2: c2.baseAddress!, vertexCount: Int32(p.vertexCount))
                }
            }
        }
        applyFaceMatrix()
    }

    private func applyFaceMatrix() {
        let m = head.m
        let mat = float4x4(columns: (
            SIMD4(m[0], m[4], m[8], 0),
            SIMD4(m[1], m[5], m[9], 0),
            SIMD4(m[2], m[6], m[10], 0),
            SIMD4(m[3], m[7], m[11], 1)
        ))
        r.setNode(faceNode, localTransform: mat)
    }
}

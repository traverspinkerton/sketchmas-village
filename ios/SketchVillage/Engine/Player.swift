import Foundation
import simd

/// Input state shared by the touch view and the player (Controls in player.ts).
final class Controls {
    var joy = SIMD2<Float>(0, 0)
    var joyActive = false
    var yaw: Float = 0
    var pitch: Float = 0.32
    var distance: Float = 8
    var jumpRequested = false

    /// Movement intent in camera space: x = right, y = forward.
    func intent() -> SIMD2<Float> {
        var v = SIMD2<Float>(0, 0)
        if joyActive { v.x += joy.x; v.y -= joy.y }
        let len = simd_length(v)
        if len > 1 { v /= len }
        return v
    }

    func look(dx: Float, dy: Float) {
        yaw -= dx * 0.0072
        pitch = min(1.2, max(0.05, pitch + dy * 0.0042))
    }

    func zoom(by factor: Float) {
        distance = min(16, max(3.5, distance * factor))
    }

    func reset() {
        joy = .zero
        joyActive = false
    }
}

/// Port of Player in src/player.ts: movement, collisions, jump, waddle and the
/// third-person orbit camera.
final class Player {
    var pos = SIMD3<Float>(0, 0, 11)
    var vel = SIMD3<Float>(0, 0, 0)
    var heading: Float = .pi
    var speed: Float = 0
    private var vy: Float = 0
    private(set) var airborne = false
    private var route = ArraySlice<SIMD2<Float>>()
    private var walkTarget: SIMD2<Float>? { route.first }
    var routes: WalkRoutes?
    private var walkStuckTime: Float = 0
    var showcase: (target: SIMD3<Float>, height: Float, until: Double)?

    var cameraPos = SIMD3<Float>(0, 4, 20)
    var cameraLook = SIMD3<Float>(0, 1.1, 11)

    func reset() {
        clearWalkTarget()
        pos = SIMD3(0, 0, 11)
        vel = .zero
        vy = 0
        speed = 0
        airborne = false
        heading = .pi
        showcase = nil
    }

    func setWalkTarget(x: Float, z: Float) {
        var x = x, z = z
        let r = hypotf(x, z), maxR = WorldLayout.worldRadius - 1
        if r > maxR { x = x / r * maxR; z = z / r * maxR }
        let goal = SIMD2(x, z)
        route = ArraySlice(routes?.path(from: SIMD2(pos.x, pos.z), to: goal) ?? [goal])
        showcase = nil
        walkStuckTime = 0
    }

    func clearWalkTarget() {
        route = []
        walkStuckTime = 0
    }

    func update(dt: Float, t: Float, now: Double, controls: Controls, colliders: [Collider], allowInput: Bool) {
        var ix: Float = 0, iy: Float = 0
        if allowInput {
            let intent = controls.intent()
            ix = intent.x
            iy = intent.y
            if ix * ix + iy * iy > 0.0025 { clearWalkTarget() }
        } else if walkTarget != nil {
            clearWalkTarget()
        }
        let maxSpeed: Float = 4.6
        let sinY = sin(controls.yaw), cosY = cos(controls.yaw)
        let fwdX = -sinY, fwdZ = -cosY
        let rightX = -fwdZ, rightZ = fwdX
        var targetX = (fwdX * iy + rightX * ix) * maxSpeed
        var targetZ = (fwdZ * iy + rightZ * ix) * maxSpeed

        if allowInput, let wt = walkTarget {
            let dx = wt.x - pos.x, dz = wt.y - pos.z
            let dist = hypotf(dx, dz)
            if dist < (route.count == 1 ? 0.65 : 0.24) {
                route.removeFirst()
                walkStuckTime = 0
            } else {
                let sp = min(maxSpeed, max(2.2, dist * 2.2))
                targetX = dx / dist * sp
                targetZ = dz / dist * sp
            }
        }

        let prevX = pos.x, prevZ = pos.z
        let blend = min(1, dt * 10)
        vel.x += (targetX - vel.x) * blend
        vel.z += (targetZ - vel.z) * blend
        pos.x += vel.x * dt
        pos.z += vel.z * dt
        speed = hypotf(vel.x, vel.z)
        if speed > 0.3 { heading = angleLerp(heading, atan2(vel.x, vel.z), min(1, dt * 12)) }

        for c in colliders {
            let dx = pos.x - c.x, dz = pos.z - c.z
            let minD = c.r + 0.45
            let d2 = dx * dx + dz * dz
            if d2 < minD * minD && d2 > 1e-8 {
                let inv = minD / d2.squareRoot()
                pos.x = c.x + dx * inv
                pos.z = c.z + dz * inv
            }
        }
        let R = WorldLayout.worldRadius
        let r2 = pos.x * pos.x + pos.z * pos.z
        if r2 > R * R {
            let s = R / r2.squareRoot()
            pos.x *= s
            pos.z *= s
        }

        if walkTarget != nil {
            let moved = hypotf(pos.x - prevX, pos.z - prevZ)
            if moved < dt * 0.6 {
                walkStuckTime += dt
                if walkStuckTime > 0.6 { clearWalkTarget() }
            } else {
                walkStuckTime = 0
            }
        }

        let floor = WorldLayout.groundHeight(pos.x, pos.z)
        if allowInput && controls.jumpRequested && !airborne {
            vy = 6.5
            airborne = true
        }
        if allowInput { controls.jumpRequested = false }
        vy -= 18 * dt
        pos.y += vy * dt
        if pos.y <= floor {
            pos.y = floor
            vy = 0
            airborne = false
        }

        // Third-person orbit camera.
        var look = SIMD3(pos.x, pos.y + 1.1, pos.z)
        var d = controls.distance
        if let s = showcase, now < s.until, speed < 0.5 {
            let target = SIMD3(s.target.x, s.target.y + s.height * 0.55, s.target.z)
            look += (target - look) * 0.9
            d = 2.1 + s.height * 1.65
        } else {
            showcase = nil
        }
        let cosP = cos(controls.pitch), sinP = sin(controls.pitch)
        let dir = SIMD3(sinY * cosP, sinP, cosY * cosP)
        let camD = min(d, occlusionDistance(from: look, dir: dir, maxDist: d, colliders: colliders))
        var desired = look + dir * camD
        desired.y = max(desired.y, WorldLayout.groundHeight(desired.x, desired.z) + 0.6)
        cameraPos += (desired - cameraPos) * (1 - exp(-dt * 10))
        cameraLook = look
    }

    /// Pulls the camera in when a prop is in the way. The web raycasts the
    /// occluder meshes (trees, houses); natively we use the same colliders as
    /// short cylinders (6 m tall), which covers those props.
    private func occlusionDistance(from o: SIMD3<Float>, dir: SIMD3<Float>, maxDist: Float, colliders: [Collider]) -> Float {
        var best = maxDist
        let dx = dir.x, dz = dir.z
        let a = dx * dx + dz * dz
        guard a > 1e-6 else { return maxDist }
        for c in colliders where c.r >= 0.9 {
            let ox = o.x - c.x, oz = o.z - c.z
            let b = 2 * (ox * dx + oz * dz)
            let cc = ox * ox + oz * oz - c.r * c.r
            if cc < 0 { continue } // already inside
            let disc = b * b - 4 * a * cc
            if disc < 0 { continue }
            let t = (-b - disc.squareRoot()) / (2 * a)
            if t > 0 && t < best {
                let y = o.y + dir.y * t
                if y < WorldLayout.groundHeight(c.x, c.z) + 6 { best = t }
            }
        }
        return best < maxDist ? max(1.6, best - 0.4) : maxDist
    }
}

/// raycastGround() in player.ts: camera ray vs the terrain heightfield (tap-to-walk).
func raycastGround(origin: SIMD3<Float>, direction: SIMD3<Float>, maxDist: Float = 55) -> SIMD2<Float>? {
    if direction.y >= -0.02 { return nil }
    func at(_ t: Float) -> SIMD3<Float> { origin + direction * t }
    var prevT: Float = 0.5
    var prevDiff = at(prevT).y - WorldLayout.groundHeight(at(prevT).x, at(prevT).z)
    var t: Float = 1.25
    while t <= maxDist {
        let p = at(t)
        let diff = p.y - WorldLayout.groundHeight(p.x, p.z)
        if diff <= 0 && prevDiff > 0 {
            var lo = prevT, hi = t
            for _ in 0..<6 {
                let mid = (lo + hi) * 0.5
                let m = at(mid)
                if m.y - WorldLayout.groundHeight(m.x, m.z) > 0 { lo = mid } else { hi = mid }
            }
            let h = at((lo + hi) * 0.5)
            let R = WorldLayout.worldRadius + 4
            if h.x * h.x + h.z * h.z > R * R { return nil }
            return SIMD2(h.x, h.z)
        }
        prevT = t
        prevDiff = diff
        t += 1.25
    }
    return nil
}

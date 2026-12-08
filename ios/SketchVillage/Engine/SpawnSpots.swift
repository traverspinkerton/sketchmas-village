import Foundation

/// Port of allocateSpawnSpots() in src/spawn.ts: clear ground for new arrivals in front of the player.
enum SpawnSpots {
    static func allocate(playerX: Float, playerZ: Float, yaw: Float, colliders: [Collider], count: Int,
                         reach: Float = 1, worldRadius: Float = WorldLayout.worldRadius, pond: Collider = WorldLayout.pond) -> [(x: Float, z: Float)] {
        let fx = -sin(yaw), fz = -cos(yaw)
        var spots: [(x: Float, z: Float)] = []
        let worldLimitSq = (worldRadius - 2) * (worldRadius - 2)
        let pondClearSq = (pond.r + 0.6) * (pond.r + 0.6)

        func isStaticClear(_ x: Float, _ z: Float) -> Bool {
            if x * x + z * z >= worldLimitSq { return false }
            let pdx = x - pond.x, pdz = z - pond.z
            if pdx * pdx + pdz * pdz <= pondClearSq { return false }
            for c in colliders {
                let dx = c.x - x, dz = c.z - z
                let minD = c.r + 1
                if dx * dx + dz * dz < minD * minD { return false }
            }
            return true
        }

        func isSpotFree(_ x: Float, _ z: Float, _ minGapSq: Float) -> Bool {
            for s in spots {
                let dx = s.x - x, dz = s.z - z
                if dx * dx + dz * dz < minGapSq { return false }
            }
            return true
        }

        if count <= 1 {
            for dist: Float in [4.2, 5.2, 6.5, 8, 10, 12] {
                for side: Float in [0, 1.5, -1.5, 3, -3, 5, -5] {
                    let d = dist * reach
                    let x = playerX + fx * d + fz * side
                    let z = playerZ + fz * d - fx * side
                    if isStaticClear(x, z) { return [(x, z)] }
                }
            }
            return [(playerX + fx * 3, playerZ + fz * 3)]
        }

        var candidates: [(x: Float, z: Float)] = []
        let baseAngle = atan2(fx, fz)
        let rings: [(r: Float, maxDeg: Float, spacing: Float)] = [
            (5.4, 62, 2.3), (7.8, 78, 2.4), (10.2, 95, 2.5), (12.6, 115, 2.5), (15.0, 140, 2.5), (4.0, 55, 2.1),
        ]
        for ring in rings {
            let step = ring.spacing / ring.r
            let maxRad = ring.maxDeg * .pi / 180
            let half = Int((maxRad / step).rounded(.down))
            for k in 0...max(0, half) {
                let a0 = baseAngle + Float(k) * step
                let x0 = playerX + sin(a0) * ring.r, z0 = playerZ + cos(a0) * ring.r
                if isStaticClear(x0, z0) { candidates.append((x0, z0)) }
                if k > 0 {
                    let a1 = baseAngle - Float(k) * step
                    let x1 = playerX + sin(a1) * ring.r, z1 = playerZ + cos(a1) * ring.r
                    if isStaticClear(x1, z1) { candidates.append((x1, z1)) }
                }
            }
        }
        for minGapSq: Float in [4.0, 1.44] {
            for c in candidates where spots.count < count {
                if isSpotFree(c.x, c.z, minGapSq) { spots.append(c) }
            }
            if spots.count >= count { break }
        }
        while spots.count < count {
            let i = spots.count
            let angle = baseAngle + Float(i % 2 == 0 ? 1 : -1) * Float((Double(i) / 2).rounded(.up)) * 0.45
            let r = 3.5 + Float(i / 6) * 2
            let lim = worldRadius - 3
            spots.append((max(-lim, min(lim, playerX + sin(angle) * r)), max(-lim, min(lim, playerZ + cos(angle) * r))))
        }
        return spots
    }
}

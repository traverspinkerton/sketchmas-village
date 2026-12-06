import Foundation

/// allocateSpawnSpots() in src/batch.ts: clear spots in front of the player.
enum SpawnSpots {
    static func allocate(playerX: Float, playerZ: Float, yaw: Float, colliders: [Collider], count: Int,
                         worldRadius: Float = WorldLayout.worldRadius, pond: Collider = WorldLayout.pond) -> [(x: Float, z: Float)] {
        let fx = -sin(yaw), fz = -cos(yaw)
        var spots: [(x: Float, z: Float)] = []
        func isClear(_ x: Float, _ z: Float, _ minGap: Float) -> Bool {
            hypotf(x, z) < worldRadius - 2 &&
                hypotf(x - pond.x, z - pond.z) > pond.r + 0.6 &&
                !colliders.contains { hypotf($0.x - x, $0.z - z) < $0.r + 1 } &&
                !spots.contains { hypotf($0.x - x, $0.z - z) < minGap }
        }
        if count <= 1 {
            for dist: Float in [5, 6.5, 4, 8] {
                for side: Float in [0, 1.5, -1.5, 3, -3] {
                    let x = playerX + fx * dist + fz * side
                    let z = playerZ + fz * dist - fx * side
                    if isClear(x, z, 1.5) { return [(x, z)] }
                }
            }
            return [(playerX + fx * 3, playerZ + fz * 3)]
        }
        var candidates: [(x: Float, z: Float)] = []
        let baseAngle = atan2(fx, fz)
        let rings: [(r: Float, maxDeg: Float, spacing: Float)] = [(5.4, 62, 2.3), (7.8, 78, 2.4), (10.2, 95, 2.5), (12.6, 115, 2.5), (15.0, 140, 2.5), (4.0, 55, 2.1)]
        for ring in rings {
            let step = ring.spacing / ring.r
            let maxRad = ring.maxDeg * .pi / 180
            let half = Int((maxRad / step).rounded(.down))
            var offsets = [0]
            if half >= 1 { for k in 1...half { offsets += [k, -k] } }
            for k in offsets {
                let a = baseAngle + Float(k) * step
                candidates.append((playerX + sin(a) * ring.r, playerZ + cos(a) * ring.r))
            }
        }
        for minGap: Float in [2.0, 1.2] {
            for c in candidates where spots.count < count {
                if isClear(c.x, c.z, minGap) { spots.append(c) }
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

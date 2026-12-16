import Foundation
import simd

/// The same five stops, tasks and collection radius as src/trail.ts.
final class StarTrail {
    enum Action: String { case visit = "Walk", jump = "Jump", wave = "Wave" }

    struct Stop {
        let name: String
        let point: SIMD2<Float>
        let action: Action

        init(_ name: String, _ x: Float, _ z: Float, _ action: Action, _ props: [Collider]) {
            self.name = name
            self.action = action
            let origin = SIMD2(x, z)
            for ring in 0...16 {
                for step in 0..<16 {
                    let angle = Float(step) * .pi / 8
                    let p = origin + SIMD2(cos(angle), sin(angle)) * (Float(ring) / 2)
                    if props.allSatisfy({ hypotf($0.x - p.x, $0.z - p.y) > $0.r + 1.4 }) {
                        point = p
                        return
                    }
                }
            }
            point = origin
        }
    }

    let stops: [Stop]
    private let store: UserDefaults
    private let key: String
    private(set) var mask: Int
    private(set) var started: TimeInterval?
    private(set) var best: TimeInterval
    var resting: Bool { didSet { store.set(resting, forKey: key + ".rest") } }
    var complete: Bool { mask == (1 << stops.count) - 1 }
    var buddy: Bool { (complete || started != nil) && !resting }
    func found(_ index: Int) -> Bool { mask & (1 << index) != 0 }

    init(world: String, props: [Collider], store: UserDefaults = .standard) {
        self.store = store
        key = "star-trail-v1:" + world
        mask = store.integer(forKey: key) & 31
        best = store.double(forKey: key + ".best")
        resting = store.bool(forKey: key + ".rest")
        stops = [
            Stop("Village Square", -5, 6, .visit, props),
            Stop("Pondside", -19, 9, .jump, props),
            Stop("Windmill Hill", -17, -24, .wave, props),
            Stop("North Cottage", 9, -21, .jump, props),
            Stop("Sunrise Lane", 20, 10, .wave, props)
        ]
    }

    func toggleTrial(now: TimeInterval) {
        if started != nil {
            started = nil
            mask = store.integer(forKey: key) & 31
        } else if complete {
            started = now
            mask = 0
        }
    }

    func nearby(_ pos: SIMD3<Float>) -> Int? {
        guard !complete else { return nil }
        return stops.indices.first { !found($0) && simd_distance(stops[$0].point, SIMD2(pos.x, pos.z)) < 2.35 }
    }

    func collect(pos: SIMD3<Float>, jumping: Bool, waving: Bool, now: TimeInterval) -> String? {
        guard let i = nearby(pos) else { return nil }
        let action = stops[i].action
        guard action == .visit || (action == .jump ? jumping : waving) else { return nil }
        mask |= 1 << i
        if let start = started {
            if complete {
                started = nil
                let elapsed = now - start
                if best == 0 || elapsed < best {
                    best = elapsed
                    store.set(best, forKey: key + ".best")
                    return String(format: "🏆 New best! %.1fs", best)
                }
                return String(format: "⭐ Trail complete! %.1fs", elapsed)
            }
        } else {
            store.set(mask, forKey: key)
            if complete { return "🌟 You found a star buddy! Try a timed run on the map." }
        }
        return "⭐ \(stops[i].name) · \(mask.nonzeroBitCount)/\(stops.count)"
    }
}

/// Reuse a clearance grid across taps. Find the closest reachable point to the
/// destination, then remove unnecessary turns with line-of-sight shortcuts.
struct WalkRoutes {
    private let props: [Collider]
    private let half = 72
    private let width = 145
    private let cell: Float = 0.65
    private var blocked = [Bool]()

    init(props: [Collider]) {
        self.props = props
        blocked = (0..<(width * width)).map { i in
            simd_length_squared(point(i)) >= WorldLayout.worldRadius * WorldLayout.worldRadius
        }
        for c in props {
            let r = c.r + 0.66
            let loX = max(0, Int(floor((c.x - r) / cell)) + half)
            let loZ = max(0, Int(floor((c.z - r) / cell)) + half)
            let hiX = min(width - 1, Int(ceil((c.x + r) / cell)) + half)
            let hiZ = min(width - 1, Int(ceil((c.z + r) / cell)) + half)
            guard loX <= hiX, loZ <= hiZ else { continue }
            for z in loZ...hiZ {
                for x in loX...hiX {
                    let i = x + width * z
                    if simd_distance_squared(point(i), SIMD2(c.x, c.z)) < r * r { blocked[i] = true }
                }
            }
        }
    }

    private func point(_ i: Int) -> SIMD2<Float> {
        SIMD2(Float(i % width - half), Float(i / width - half)) * cell
    }

    private func visible(_ a: SIMD2<Float>, _ b: SIMD2<Float>) -> Bool {
        let delta = b - a
        let length = max(0.0001, simd_length_squared(delta))
        for c in props {
            let offset = SIMD2(c.x, c.z) - a
            let along = min(1, simd_dot(offset, delta) / length)
            if along > 0 && simd_length(offset - delta * along) < c.r + 0.66 { return false }
        }
        return true
    }

    func path(from start: SIMD2<Float>, to goal: SIMD2<Float>) -> [SIMD2<Float>] {
        if visible(start, goal) { return [goal] }
        let x = Int((start.x / cell).rounded()) + half
        let z = Int((start.y / cell).rounded()) + half
        let first = x + z * width
        guard blocked.indices.contains(first) else { return [] }
        var queue = [first], cursor = 0, best = first
        var previous = [Int](repeating: -1, count: blocked.count)
        previous[first] = first
        var closest = Float.infinity
        while cursor < queue.count {
            let i = queue[cursor]
            cursor += 1
            let d = simd_distance_squared(point(i), goal)
            if d < closest {
                best = i
                closest = d
                if d < cell * cell * 0.5 { break }
            }
            for n in [i + 1, i - 1, i + width, i - width] where blocked.indices.contains(n) && !blocked[n] && previous[n] == -1 {
                previous[n] = i
                queue.append(n)
            }
        }
        var back = [SIMD2<Float>]()
        if visible(point(best), goal) { back.append(goal) }
        while best != first {
            back.append(point(best))
            best = previous[best]
        }
        var route = [SIMD2<Float>]()
        while var next = back.popLast() {
            while let later = back.last, visible(route.last ?? start, later) { next = back.removeLast() }
            route.append(next)
        }
        return route
    }
}

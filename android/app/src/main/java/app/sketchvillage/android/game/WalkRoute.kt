package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Collider
import java.util.PriorityQueue
import kotlin.math.ceil
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Same circle clearance and grid spacing as the web player. Build once per village. */
internal class WalkRoute(private val props: List<Collider>) {
    private val step = 0.65f
    private val half = ceil(Terrain.WORLD_RADIUS / step).toInt()
    private val width = 2 * half + 1
    private fun coordinate(i: Int) = (i - half) * step
    private fun cell(x: Float, z: Float) = half + (x / step).roundToInt() + width * (half + (z / step).roundToInt())
    private val blocked = BooleanArray(width * width) {
        hypot(coordinate(it % width), coordinate(it / width)) >= Terrain.WORLD_RADIUS
    }
    private val cost = FloatArray(blocked.size)
    private val parent = IntArray(blocked.size)
    private data class Visit(val cell: Int, val score: Float)
    private val frontier = PriorityQueue(compareBy<Visit> { it.score })

    init {
        for (c in props) {
            val r = c.r + 0.66f
            val left = maxOf(0, half + ceil((c.x - r) / step).toInt())
            var z = maxOf(0, half + ceil((c.z - r) / step).toInt())
            while (z < width && coordinate(z) <= c.z + r) {
                var x = left
                while (x < width && coordinate(x) <= c.x + r) {
                    if (hypot(coordinate(x) - c.x, coordinate(z) - c.z) < r) blocked[x + width * z] = true
                    x++
                }
                z++
            }
        }
    }

    private fun clear(a: FloatArray, b: FloatArray): Boolean {
        val dx = b[0] - a[0]
        val dz = b[2] - a[2]
        val lengthSq = (dx * dx + dz * dz).coerceAtLeast(0.0001f)
        for (c in props) {
            val x = c.x - a[0]
            val z = c.z - a[2]
            val t = minOf(1f, (x * dx + z * dz) / lengthSq)
            if (t > 0 && hypot(x - dx * t, z - dz * t) < c.r + 0.66f) return false
        }
        return true
    }

    /** A* followed by visibility shortcuts. A blocked tap ends at the closest reachable cell. */
    fun find(start: FloatArray, goal: FloatArray): ArrayDeque<FloatArray> {
        val path = ArrayDeque<FloatArray>()
        if (clear(start, goal)) {
            path.add(goal)
            return path
        }
        val first = cell(start[0], start[2])
        val target = cell(goal[0], goal[2])
        cost.fill(Float.POSITIVE_INFINITY)
        cost[first] = 0f
        frontier.clear()
        frontier.add(Visit(first, 0f))
        var best = first
        var nearest = Float.POSITIVE_INFINITY
        fun remaining(i: Int) = hypot(goal[0] - coordinate(i % width), goal[2] - coordinate(i / width))
        while (frontier.isNotEmpty()) {
            val i = frontier.remove().cell
            val d = remaining(i)
            if (d < nearest) {
                best = i
                nearest = d
            }
            if (i == target) break
            for (z in -1..1) for (x in -1..1) {
                val next = i + x + z * width
                if (next !in blocked.indices || blocked[next]) continue
                val diagonal = x != 0 && z != 0
                if (diagonal && (blocked[i + x] || blocked[i + z * width])) continue
                val g = cost[i] + if (diagonal) 1.414214f else 1f
                if (g >= cost[next] - 0.0001f) continue
                cost[next] = g
                parent[next] = i
                frontier.add(Visit(next, g + remaining(next) / step))
            }
        }
        val back = mutableListOf<FloatArray>()
        var i = best
        while (i != first) {
            val x = coordinate(i % width)
            val z = coordinate(i / width)
            back.add(floatArrayOf(x, Terrain.groundHeight(x, z), z))
            i = parent[i]
        }
        if (best == target && clear(back.firstOrNull() ?: start, goal)) back.add(0, goal)
        i = back.lastIndex
        while (i >= 0) {
            val anchor = path.lastOrNull() ?: start
            while (i > 0 && clear(anchor, back[i - 1])) i--
            path.add(back[i--])
        }
        return path
    }
}

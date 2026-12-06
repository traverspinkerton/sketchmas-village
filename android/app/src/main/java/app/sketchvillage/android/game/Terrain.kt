package app.sketchvillage.android.game

import app.sketchvillage.android.math.smoothstep
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/** Village constants and the terrain height function, ported as-is from src/world.ts. */
object Terrain {
    const val RING_RADIUS = 17f
    const val WORLD_RADIUS = 46f
    const val POND_X = -26f
    const val POND_Z = 9f
    const val POND_R = 5.5f

    fun groundHeight(x: Float, z: Float): Float {
        val r = hypot(x, z)
        val hills = sin(x * 0.15f) * cos(z * 0.13f) * 0.55f + sin((x + z) * 0.07f) * 0.45f
        val pond = smoothstep(POND_R + 1, POND_R + 5, hypot(x - POND_X, z - POND_Z))
        val rim = smoothstep(44f, 70f, r) * (r - 44f) * 0.55f
        return hills * smoothstep(20f, 30f, r) * pond + rim
    }

    /**
     * Intersects a ray with the terrain heightfield (player.ts raycastGround), for tap-to-walk.
     * Returns (x, z) or null.
     */
    fun raycastGround(ox: Float, oy: Float, oz: Float, dx: Float, dy: Float, dz: Float, maxDist: Float = 55f): FloatArray? {
        if (dy >= -0.02f) return null
        var prevT = 0.5f
        var prevDiff = oy + dy * prevT - groundHeight(ox + dx * prevT, oz + dz * prevT)
        val step = 1.25f
        var t = step
        while (t <= maxDist) {
            val diff = oy + dy * t - groundHeight(ox + dx * t, oz + dz * t)
            if (diff <= 0 && prevDiff > 0) {
                var lo = prevT
                var hi = t
                repeat(6) {
                    val mid = (lo + hi) * 0.5f
                    if (oy + dy * mid - groundHeight(ox + dx * mid, oz + dz * mid) > 0) lo = mid else hi = mid
                }
                val hitT = (lo + hi) * 0.5f
                val hx = ox + dx * hitT
                val hz = oz + dz * hitT
                if (hx * hx + hz * hz > (WORLD_RADIUS + 4) * (WORLD_RADIUS + 4)) return null
                return floatArrayOf(hx, hz)
            }
            prevT = t
            prevDiff = diff
            t += step
        }
        return null
    }
}

package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Collider
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.sin

/** Port of src/spawn.ts: finds clear ground for new arrivals in front of the player. */
object Spawn {
    data class Context(
        val playerX: Float,
        val playerZ: Float,
        val yaw: Float,
        val reach: Float = 1f,
        val worldRadius: Float = Terrain.WORLD_RADIUS,
        val pondX: Float = Terrain.POND_X,
        val pondZ: Float = Terrain.POND_Z,
        val pondR: Float = Terrain.POND_R,
        val colliders: List<Collider>,
    )

    data class Spot(val x: Float, val z: Float)

    private class Ring(val r: Float, val maxDeg: Float, val spacing: Float)

    private val RINGS = arrayOf(
        Ring(5.4f, 62f, 2.3f),
        Ring(7.8f, 78f, 2.4f),
        Ring(10.2f, 95f, 2.5f),
        Ring(12.6f, 115f, 2.5f),
        Ring(15.0f, 140f, 2.5f),
        Ring(4.0f, 55f, 2.1f),
    )

    fun allocateSpawnSpots(ctx: Context, count: Int): List<Spot> {
        val fx = -sin(ctx.yaw)
        val fz = -cos(ctx.yaw)
        val spots = ArrayList<Spot>(count)

        val worldLimitSq = (ctx.worldRadius - 2f) * (ctx.worldRadius - 2f)
        val pondClearSq = (ctx.pondR + 0.6f) * (ctx.pondR + 0.6f)
        val cols = ctx.colliders

        fun isStaticClear(x: Float, z: Float): Boolean {
            if (x * x + z * z >= worldLimitSq) return false
            val pdx = x - ctx.pondX
            val pdz = z - ctx.pondZ
            if (pdx * pdx + pdz * pdz <= pondClearSq) return false
            for (i in cols.indices) {
                val c = cols[i]
                val dx = c.x - x
                val dz = c.z - z
                val m = c.r + 1f
                if (dx * dx + dz * dz < m * m) return false
            }
            return true
        }

        fun isSpotFree(x: Float, z: Float, minGapSq: Float): Boolean {
            for (i in spots.indices) {
                val s = spots[i]
                val dx = s.x - x
                val dz = s.z - z
                if (dx * dx + dz * dz < minGapSq) return false
            }
            return true
        }

        if (count <= 1) {
            for (dist in floatArrayOf(4.2f, 5.2f, 6.5f, 8f, 10f, 12f)) {
                for (side in floatArrayOf(0f, 1.5f, -1.5f, 3f, -3f, 5f, -5f)) {
                    val d = dist * ctx.reach
                    val x = ctx.playerX + fx * d + fz * side
                    val z = ctx.playerZ + fz * d - fx * side
                    if (isStaticClear(x, z)) return listOf(Spot(x, z))
                }
            }
            return listOf(Spot(ctx.playerX + fx * 3f, ctx.playerZ + fz * 3f))
        }

        val candidates = ArrayList<Spot>()
        val baseAngle = atan2(fx, fz)
        for (ring in RINGS) {
            val stepRad = ring.spacing / ring.r
            val maxRad = (ring.maxDeg * PI.toFloat()) / 180f
            val halfSteps = floor(maxRad / stepRad).toInt()
            for (k in 0..halfSteps) {
                val a0 = baseAngle + k * stepRad
                val x0 = ctx.playerX + sin(a0) * ring.r
                val z0 = ctx.playerZ + cos(a0) * ring.r
                if (isStaticClear(x0, z0)) candidates.add(Spot(x0, z0))
                if (k > 0) {
                    val a1 = baseAngle - k * stepRad
                    val x1 = ctx.playerX + sin(a1) * ring.r
                    val z1 = ctx.playerZ + cos(a1) * ring.r
                    if (isStaticClear(x1, z1)) candidates.add(Spot(x1, z1))
                }
            }
        }

        for (minGapSq in floatArrayOf(4.0f, 1.44f)) {
            for (c in candidates) {
                if (spots.size >= count) break
                if (isSpotFree(c.x, c.z, minGapSq)) spots.add(c)
            }
            if (spots.size >= count) break
        }

        val limit = ctx.worldRadius - 3f
        while (spots.size < count) {
            val i = spots.size
            val angle = baseAngle + (if (i % 2 == 0) 1f else -1f) * ceil(i / 2f) * 0.45f
            val r = 3.5f + (i / 6) * 2.0f
            spots.add(
                Spot(
                    (ctx.playerX + sin(angle) * r).coerceIn(-limit, limit),
                    (ctx.playerZ + cos(angle) * r).coerceIn(-limit, limit),
                ),
            )
        }
        return spots
    }
}

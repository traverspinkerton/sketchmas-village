package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Collider
import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.math.angleLerp
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.render.Drawable
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.render.Tier
import app.sketchvillage.android.scene.Node
import com.google.android.filament.MaterialInstance
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** creatures.ts: brings drawings to life and moves them around. */
class Creatures(
    private val r: SvRenderer,
    private val shared: CartoonShared,
    private val colliders: List<Collider>,
    private val onGreet: (Creation) -> Unit,
) {
    class TierConfig(
        val inflateRes: Int, val texMaxSize: Int, val bleedPasses: Int,
        val lod: LodThresholds, val labelDistSq: Float,
    )

    companion object {
        const val HOP_DURATION = 0.56f
        const val GREET_DIST_SQ = 3.4f * 3.4f
        const val NEAR_DIST_SQ = 14f * 14f

        // Touch-device values (creatures.ts caps inflate at 48 and textures at 384 on coarse pointers).
        val TIERS = mapOf(
            Tier.HIGH to TierConfig(48, 384, 6, LodThresholds(30f * 30, 24f * 24, 28f * 28, 24f * 24), 24f * 24),
            Tier.MEDIUM to TierConfig(48, 384, 6, LodThresholds(18f * 18, 16f * 16, 20f * 20, 16f * 16), 22f * 22),
            Tier.LOW to TierConfig(46, 320, 5, LodThresholds(11f * 11, 12f * 12, 14f * 14, 0f), 18f * 18),
        )

        val FORWARD_OFFSET = mapOf("front" to 0f, "right" to (-PI / 2).toFloat(), "left" to (PI / 2).toFloat())
        val SPARKLE_PALETTE = listOf("#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff").map { ColorUtil.hexToLinear(it) }

        private val WORLD_LIMIT_SQ = (Terrain.WORLD_RADIUS - 2) * (Terrain.WORLD_RADIUS - 2)

        fun rand(a: Float, b: Float) = a + Math.random().toFloat() * (b - a)

        fun blockedPoint(x: Float, z: Float, colliders: List<Collider>): Boolean {
            if (x * x + z * z > WORLD_LIMIT_SQ) return true
            val pdx = x - Terrain.POND_X
            val pdz = z - Terrain.POND_Z
            if (pdx * pdx + pdz * pdz < Terrain.POND_R * Terrain.POND_R) return true
            for (c in colliders) {
                val dx = c.x - x
                val dz = c.z - z
                val m = c.r + 0.8f
                if (dx * dx + dz * dz < m * m) return true
            }
            return false
        }

        /** The heavy, thread-safe part of add(): inflate + cutout texture. */
        fun prepare(image: RgbaImage, tier: Tier): Pair<Inflate.Result, RgbaImage> {
            val cfg = TIERS[tier]!!
            val inflated = Inflate.inflate(image, cfg.inflateRes)
            val tex = Inflate.cutoutTexture(image, cfg.texMaxSize, cfg.bleedPasses)
            return inflated to tex
        }
    }

    class Creature(val data: Creation, val root: Node, val pivot: Node) {
        var rig: CartoonRig? = null
        val home = floatArrayOf(data.x, 0f, data.z)
        val target = floatArrayOf(data.x, 0f, data.z)
        var heading = Math.random().toFloat() * PI.toFloat() * 2
        var wait = rand(0.5f, 2f)
        val phase = Math.random().toFloat() * 10
        var spawnT = 1f
        var hopT = 0f
        var landT = 0f
        var reactT = 0f
        var greetT = 0f
        var greetedAt = -1_000_000_000L
        var bubbleUntil = 0L
        val speed = rand(0.8f, 1.3f)
        var orbit = atan2(data.z, data.x)
        var celebrate = false

        // Label state read by the UI overlay every frame.
        var labelVisible = true
        var talking = false
        var near = false
        val labelPos = FloatArray(3)
        val pos: FloatArray get() = root.position
    }

    private class Sparkle(val node: Node, val d: Drawable, val mi: MaterialInstance, val pos: FloatArray, val vel: FloatArray, var life: Float)

    val list = LinkedHashMap<String, Creature>()
    val root = Node("creatures")
    var tier = Tier.HIGH
    private val sparkles = ArrayList<Sparkle>()

    /** Registers a creature (empty until [attach] gives it a rig). */
    fun add(data: Creation, celebrate: Boolean, faceTowardX: Float? = null, faceTowardZ: Float? = null): Creature? {
        if (list.containsKey(data.id)) return null
        val nodeRoot = Node("creature")
        val pivot = Node("pivot")
        nodeRoot.add(pivot)
        nodeRoot.setPosition(data.x, Terrain.groundHeight(data.x, data.z), data.z)
        val c = Creature(data, nodeRoot, pivot)
        c.home[1] = nodeRoot.position[1]
        c.celebrate = celebrate
        if (celebrate) {
            c.spawnT = 0f
            c.greetedAt = System.currentTimeMillis()
            c.bubbleUntil = System.currentTimeMillis() + 6000
        }
        if (faceTowardX != null && faceTowardZ != null) {
            val toward = atan2(faceTowardX - data.x, faceTowardZ - data.z)
            c.heading = toward - (FORWARD_OFFSET[data.facing] ?: 0f)
            c.wait = if (data.behavior == "walker" || data.behavior == "hopper") 5f else 0f
        }
        list[data.id] = c
        root.add(nodeRoot)
        return c
    }

    /** Builds the rig on the render thread once the drawing has been inflated. */
    fun attach(id: String, inflated: Inflate.Result, texture: RgbaImage) {
        val c = list[id] ?: return
        if (c.rig != null) return
        val rig = CartoonRigBuilder.build(r, shared, c.data, inflated, texture, System.currentTimeMillis())
        c.pivot.add(rig.rig)
        c.root.add(rig.shadow)
        c.rig = rig
        c.data.aspect = inflated.aspect
        if (c.celebrate) burst(c.root.position[0], c.root.position[1] + c.data.size / 2, c.root.position[2])
    }

    fun remove(id: String) {
        val c = list.remove(id) ?: return
        root.remove(c.root)
        c.rig?.destroy(r)
    }

    fun clear() {
        for (id in list.keys.toList()) remove(id)
        for (s in sparkles) destroySparkle(s)
        sparkles.clear()
    }

    fun react(id: String) {
        val c = list[id] ?: return
        c.reactT = 1f
        c.bubbleUntil = System.currentTimeMillis() + 4000
        burst(c.root.position[0], c.root.position[1] + c.data.size * 0.8f, c.root.position[2], 30)
    }

    /** Sparkle burst: PointsMaterial(size .45, glow, additive) -> sv_billboard_add kind 5. */
    fun burst(x: Float, y: Float, z: Float, n: Int = 70) {
        val pos = FloatArray(n * 3)
        val vel = FloatArray(n * 3)
        val vc = n * 4
        val positions = FloatArray(vc * 3)
        val colors = FloatArray(vc * 4) { 1f }
        val uvs = FloatArray(vc * 2)
        val corners = floatArrayOf(0f, 0f, 1f, 0f, 1f, 1f, 0f, 1f)
        val indices = IntArray(n * 6)
        for (i in 0 until n) {
            val k = i * 3
            pos[k] = x; pos[k + 1] = y; pos[k + 2] = z
            val a = Math.random().toFloat() * PI.toFloat() * 2
            val e = Math.random().toFloat() * PI.toFloat() - PI.toFloat() / 2
            val s = rand(2f, 5f)
            vel[k] = cos(a) * cos(e) * s
            vel[k + 1] = abs(sin(e)) * s + 2
            vel[k + 2] = sin(a) * cos(e) * s
            val col = SPARKLE_PALETTE[i % SPARKLE_PALETTE.size]
            for (c in 0 until 4) {
                val v = i * 4 + c
                colors[v * 4] = col[0]; colors[v * 4 + 1] = col[1]; colors[v * 4 + 2] = col[2]
                uvs[v * 2] = corners[c * 2]; uvs[v * 2 + 1] = corners[c * 2 + 1]
            }
            val b = i * 4
            val o = i * 6
            indices[o] = b; indices[o + 1] = b + 1; indices[o + 2] = b + 2
            indices[o + 3] = b; indices[o + 4] = b + 2; indices[o + 5] = b + 3
        }
        fillQuadPositions(pos, positions)
        val geo = GeoData(positions, null, colors, uvs, FloatArray(vc * 4), FloatArray(vc * 4), FloatArray(vc * 4), indices)
        val mi = r.instance("sv_billboard_add")
        mi.setParameter("kind", 5f)
        mi.setParameter("map", shared.glowTex, r.linearSampler)
        mi.setParameter("useFog", 1f)
        val fog = shared.fogColor
        mi.setParameter("fogColor", fog[0], fog[1], fog[2])
        mi.setParameter("focus", 0f, 0f, 0f)
        mi.setParameter("boxSize", 1f, 1f)
        mi.setParameter("fall", 0f)
        mi.setParameter("glowy", 0f)
        mi.setParameter("size", 0.45f)
        mi.setParameter("tint", 1f, 1f, 1f, 1f)
        val d = r.createDrawable(geo, mi, lit = false, box = HUGE_BOX, castShadows = false, receiveShadows = false, culling = false, priority = 4)
        d.ownsMaterial = true
        val node = Node("sparkles")
        node.drawable = d
        root.add(node)
        sparkles += Sparkle(node, d, mi, pos, vel, 1.4f)
    }

    private fun fillQuadPositions(pos: FloatArray, out: FloatArray) {
        val n = pos.size / 3
        for (i in 0 until n) for (c in 0 until 4) {
            val v = (i * 4 + c) * 3
            out[v] = pos[i * 3]; out[v + 1] = pos[i * 3 + 1]; out[v + 2] = pos[i * 3 + 2]
        }
    }

    private fun destroySparkle(s: Sparkle) {
        root.remove(s.node)
        r.destroyDrawable(s.d)
    }

    private fun pickTarget(c: Creature) {
        repeat(12) {
            val a = Math.random().toFloat() * PI.toFloat() * 2
            val rr = rand(2f, 7f)
            val x = c.home[0] + cos(a) * rr
            val z = c.home[2] + sin(a) * rr
            if (!blockedPoint(x, z, colliders)) {
                c.target[0] = x; c.target[2] = z
                return
            }
        }
        c.target[0] = c.home[0]; c.target[2] = c.home[2]
    }

    fun update(dt: Float, t: Float, px: Float, py: Float, pz: Float) {
        val now = System.currentTimeMillis()
        val cfg = TIERS[tier]!!
        for (c in list.values) {
            val d = c.data
            val rootPos = c.root.position
            var moving = 0f
            var wheelSpeed = 0f
            var groundY: Float
            when (d.behavior) {
                "walker", "hopper" -> {
                    if (c.wait > 0) {
                        c.wait -= dt
                        if (c.wait <= 0) pickTarget(c)
                    } else {
                        val dx = c.target[0] - rootPos[0]
                        val dz = c.target[2] - rootPos[2]
                        val dist = hypot(dx, dz)
                        if (dist < 0.3f) c.wait = rand(1f, 4f) else {
                            val hopping = d.behavior == "hopper"
                            val sp = c.speed * (if (hopping) 1.6f else 1f) * max(0.7f, min(1.6f, d.size))
                            val step = if (hopping) (if (c.hopT > 0) sp * dt else 0f) else sp * dt
                            rootPos[0] += dx / dist * step
                            rootPos[2] += dz / dist * step
                            c.heading = angleLerp(c.heading, atan2(dx, dz), min(1f, dt * 4))
                            moving = 1f
                            if (hopping && c.hopT <= 0 && c.landT <= 0.15f) c.hopT = HOP_DURATION
                        }
                    }
                    groundY = Terrain.groundHeight(rootPos[0], rootPos[2])
                    rootPos[1] = groundY
                }
                "flyer" -> {
                    c.orbit += dt * 0.35f * c.speed
                    val rr = 4 + sin(c.phase) * 1.5f
                    val x = c.home[0] + cos(c.orbit) * rr
                    val z = c.home[2] + sin(c.orbit) * rr
                    val fly = min(1f, c.spawnT * 1.2f)
                    groundY = Terrain.groundHeight(x, z)
                    c.root.setPosition(x, groundY + fly * (2.6f + sin(t * 1.5f + c.phase) * 0.65f), z)
                    c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                    moving = 1f
                }
                "vehicle" -> {
                    val lane = Terrain.RING_RADIUS + (if (c.phase % 1 > 0.5f) 0.6f else -0.6f)
                    wheelSpeed = 3.2f * c.speed
                    c.orbit += dt * wheelSpeed / lane
                    val x = cos(c.orbit) * lane
                    val z = sin(c.orbit) * lane
                    groundY = Terrain.groundHeight(x, z)
                    c.root.setPosition(x, groundY + abs(sin(t * 11 + c.phase)) * 0.035f, z)
                    c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                    moving = 1f
                }
                else -> {
                    groundY = Terrain.groundHeight(rootPos[0], rootPos[2])
                    c.heading = atan2(-rootPos[0], -rootPos[2])
                }
            }

            val p = c.pivot
            p.setPosition(0f, 0f, 0f)
            p.setRotation(0f, 0f, 0f)
            var sx = 1f
            var sy = 1f
            var sz = 1f
            var hoppingNow = false
            var hopFrac = 0f
            val breathAmp = if (d.behavior == "vehicle") 0.015f else 0.032f
            val breath = sin(t * 2.6f + c.phase) * breathAmp
            sy *= 1 + breath
            val breathXZ = 1 / sqrt(1 + breath)
            sx *= breathXZ; sz *= breathXZ

            when (d.behavior) {
                "walker" -> {
                    val wp = t * 9.5f + c.phase
                    if (moving > 0) {
                        p.rotation[2] = sin(wp) * 0.11f
                        p.position[1] = abs(sin(wp)) * 0.095f
                        val ss = cos(wp * 2) * 0.045f
                        sy *= 1 - ss; sx *= 1 + ss * 0.55f; sz *= 1 + ss * 0.55f
                    } else p.rotation[2] = sin(t * 1.4f + c.phase) * 0.035f
                }
                "hopper" -> {
                    if (c.hopT > 0) {
                        c.hopT -= dt
                        if (c.hopT <= 0) {
                            c.hopT = 0f; c.landT = 1f
                        } else {
                            hoppingNow = true
                            hopFrac = 1 - c.hopT / HOP_DURATION
                            p.position[1] = sin(hopFrac * PI.toFloat()) * 0.78f * max(0.65f, d.size)
                            val edge = abs(hopFrac - 0.5f) * 2
                            val stretch = edge * 0.20f - 0.03f
                            sy *= 1 + stretch
                            val xz = 1 / sqrt(1 + stretch)
                            sx *= xz; sz *= xz
                        }
                    }
                    if (c.landT > 0) {
                        c.landT = max(0f, c.landT - dt * 3.8f)
                        val rebound = sin(c.landT * PI.toFloat() * 1.5f) * c.landT * 0.22f
                        sy *= 1 - rebound
                        val xz = 1 / sqrt(max(0.65f, 1 - rebound))
                        sx *= xz; sz *= xz
                    }
                }
                "flyer" -> {
                    p.rotation[2] = sin(t * 2.2f + c.phase) * 0.16f + 0.08f
                    p.rotation[0] = cos(t * 1.5f + c.phase) * 0.08f
                    val bob = sin(t * 15.5f + c.phase) * 0.03f
                    sy *= 1 + bob; sx *= 1 - bob * 0.5f
                }
                "vehicle" -> {
                    val chug = sin(t * 11 + c.phase) * 0.035f
                    sy *= 1 + chug; sx *= 1 - chug * 0.45f; sz *= 1 - chug * 0.45f
                    p.rotation[2] = sin(t * 5.5f + c.phase) * 0.025f
                }
                else -> p.rotation[2] = sin(t * 1.2f + c.phase) * 0.035f
            }

            if (c.greetT > 0) {
                c.greetT = max(0f, c.greetT - dt * 1.35f)
                val k = 1 - c.greetT
                val hops = abs(sin(k * PI.toFloat() * 2))
                val env = 1 - k * 0.35f
                p.position[1] += hops * 0.34f * env
                val gs = (hops - 0.35f) * 0.14f * env
                sy *= 1 + gs
                val gxz = 1 / sqrt(max(0.7f, 1 + gs))
                sx *= gxz; sz *= gxz
                p.rotation[2] += sin(k * PI.toFloat() * 4) * 0.14f * (1 - k)
            }
            if (c.reactT > 0) {
                c.reactT = max(0f, c.reactT - dt * 1.25f)
                val k = 1 - c.reactT
                val decay = 1 - k
                p.position[1] += sin(k * PI.toFloat()) * 1.05f
                val smoothK = k * k * (3 - 2 * k)
                p.rotation[1] += smoothK * PI.toFloat() * 2
                p.rotation[2] += sin(k * PI.toFloat() * 4) * decay * 0.24f
                val wobble = sin(k * PI.toFloat() * 5) * decay * 0.22f
                sy *= 1 + wobble; sx *= 1 - wobble * 0.7f; sz *= 1 - wobble * 0.7f
            }
            if (c.spawnT < 1) {
                c.spawnT = min(1f, c.spawnT + dt * 0.9f)
                val s = c.spawnT
                val e = if (s == 1f) 1f else 1 - 2f.pow(-10 * s) * cos(s * PI.toFloat() * 4.5f)
                val m = max(0.001f, e)
                sx *= m; sy *= m; sz *= m
                p.rotation[1] += (1 - s) * PI.toFloat() * 3
            }
            p.setScale(sx, sy, sz)
            c.root.rotation[1] = c.heading + (FORWARD_OFFSET[d.facing] ?: 0f)

            val dx = rootPos[0] - px
            val dy = rootPos[1] - py
            val dz = rootPos[2] - pz
            val distSq = dx * dx + dy * dy + dz * dz
            if (distSq < GREET_DIST_SQ && now - c.greetedAt > 20000) {
                c.greetedAt = now
                c.bubbleUntil = now + 5000
                c.greetT = 1f
                onGreet(d)
            }

            val rig = c.rig
            if (rig != null) {
                CartoonRigBuilder.applyLod(r, rig, distSq, cfg.lod)
                CartoonRigBuilder.animate(rig, dt, t, now, c.phase, moving, hoppingNow, hopFrac, px, py, pz, distSq, d.size, wheelSpeed)
                val altitude = max(0f, rootPos[1] - groundY + p.position[1])
                rig.shadow.position[1] = groundY - rootPos[1] + 0.028f
                val shrink = 1 / (1 + altitude * 0.35f)
                val spawnScale = if (c.spawnT < 1) min(1f, c.spawnT * 1.5f) else 1f
                rig.shadow.setScale(rig.shadowBaseScaleX * shrink * spawnScale, 1f, rig.shadowBaseScaleZ * shrink * spawnScale)
            }

            c.talking = now < c.bubbleUntil
            c.near = distSq < NEAR_DIST_SQ
            c.labelVisible = c.talking || distSq < cfg.labelDistSq
            val lift = rig?.bodyLift ?: 0f
            val ly = (if (rig != null) d.size * (1 + lift) else 1f) + 0.3f + max(0f, p.position[1])
            c.labelPos[0] = rootPos[0]; c.labelPos[1] = rootPos[1] + ly; c.labelPos[2] = rootPos[2]
        }

        val it = sparkles.iterator()
        while (it.hasNext()) {
            val s = it.next()
            s.life -= dt
            val a = s.pos
            var k = 0
            while (k < a.size) {
                s.vel[k + 1] -= 6 * dt
                a[k] += s.vel[k] * dt
                a[k + 1] += s.vel[k + 1] * dt
                a[k + 2] += s.vel[k + 2] * dt
                k += 3
            }
            if (s.life <= 0) {
                destroySparkle(s)
                it.remove()
                continue
            }
            val quad = FloatArray(a.size * 4)
            fillQuadPositions(a, quad)
            r.updatePositions(s.d, quad)
            s.mi.setParameter("tint", 1f, 1f, 1f, max(0f, s.life / 1.4f))
        }
    }

    /**
     * Tap picking: the nearest creature whose body bounding sphere the ray hits
     * (the web raycasts the body mesh; this approximates it with a sphere).
     */
    fun pick(ox: Float, oy: Float, oz: Float, dx: Float, dy: Float, dz: Float): String? {
        var best: String? = null
        var bestT = Float.MAX_VALUE
        for (c in list.values) {
            if (c.rig == null) continue
            val s = c.data.size
            val cx = c.root.position[0]
            val cy = c.root.position[1] + c.pivot.position[1] + s * 0.5f
            val cz = c.root.position[2]
            val rad = s * max(0.55f, c.data.aspect * 0.5f) * 0.9f
            val fx = ox - cx
            val fy = oy - cy
            val fz = oz - cz
            val b = fx * dx + fy * dy + fz * dz
            val cc = fx * fx + fy * fy + fz * fz - rad * rad
            val disc = b * b - cc
            if (disc < 0) continue
            val tHit = -b - sqrt(disc)
            if (tHit > 0 && tHit < bestT) {
                bestT = tHit; best = c.data.id
            }
        }
        return best
    }
}

val HUGE_BOX = app.sketchvillage.android.assets.SvBox(floatArrayOf(0f, 0f, 0f), floatArrayOf(1e4f, 1e4f, 1e4f))

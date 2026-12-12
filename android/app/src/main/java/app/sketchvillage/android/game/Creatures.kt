package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Collider
import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.assets.SvBox
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.math.angleLerp
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.render.Drawable
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.render.Tier
import app.sketchvillage.android.scene.Node
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt

/** Result of off-main-thread creature preparation (either a rigged Puppet or legacy Cartoon). */
sealed interface PreparedCreature {
    class PuppetBody(val puppet: Puppet, val rig: Rig) : PreparedCreature
    class CartoonBody(val inflated: Inflate.Result, val texture: RgbaImage) : PreparedCreature
}

/** Port of src/creatures.ts: brings drawings to life (puppets + legacy cartoons) and moves them around. */
class Creatures(
    private val r: SvRenderer,
    private val shared: CartoonShared,
    private val colliders: List<Collider>,
    private val onGreet: (Creation) -> Unit,
) {
    class TierConfig(
        val inflateRes: Int,
        val texMaxSize: Int,
        val bleedPasses: Int,
        val puppetRes: Int,
        val puppetTex: Int,
        val lod: LodThresholds,
    )

    companion object {
        const val HOP_DURATION = 0.56f
        const val GREET_DIST_SQ = 3.4f * 3.4f
        const val NEAR_DIST_SQ = 14f * 14f
        const val BUBBLE_FADE_MS = 400L

        private const val PAPER_IN = 0.55f
        private const val PAPER_RUSTLE = 1.35f
        private const val STEP_OUT = 2.15f
        private const val PAPER_GONE = 2.9f
        private const val STEP_BACK = 0.95f

        // Touch-device values (creatures.ts caps inflate at 48, tex at 384, puppetRes at 64, puppetTex at 512 on coarse pointers).
        val TIERS = mapOf(
            Tier.HIGH to TierConfig(48, 384, 6, 64, 512, LodThresholds(30f * 30, 24f * 24, 28f * 28, 24f * 24)),
            Tier.MEDIUM to TierConfig(48, 384, 6, 64, 512, LodThresholds(18f * 18, 16f * 16, 20f * 20, 16f * 16)),
            Tier.LOW to TierConfig(46, 320, 5, 56, 384, LodThresholds(11f * 11, 12f * 12, 14f * 14, 0f)),
        )

        val FORWARD_OFFSET = mapOf("front" to 0f, "right" to (-PI / 2).toFloat(), "left" to (PI / 2).toFloat())
        val SPARKLE_PALETTE = listOf("#ffd54a", "#ffffff", "#ff8fab", "#4cc9f0", "#c77dff").map { ColorUtil.hexToLinear(it) }
        private val AROUND = floatArrayOf(0f, 0.5f, 1f, 1.5f, 2f, -0.5f, -1f, -1.5f)

        private val WORLD_LIMIT_SQ = (Terrain.WORLD_RADIUS - 2) * (Terrain.WORLD_RADIUS - 2)
        private val POND_R_SQ = Terrain.POND_R * Terrain.POND_R

        fun rand(a: Float, b: Float) = a + Math.random().toFloat() * (b - a)

        fun blockedPoint(x: Float, z: Float, colliders: List<Collider>): Boolean {
            if (x * x + z * z > WORLD_LIMIT_SQ) return true
            val pdx = x - Terrain.POND_X
            val pdz = z - Terrain.POND_Z
            if (pdx * pdx + pdz * pdz < POND_R_SQ) return true
            for (i in colliders.indices) {
                val c = colliders[i]
                val dx = c.x - x
                val dz = c.z - z
                val m = c.r + 0.8f
                if (dx * dx + dz * dz < m * m) return true
            }
            return false
        }

        /** Steady pseudo-random number from an id, the same on every visit and device (creatures.ts hash). */
        fun hash(id: String, salt: Int): Float {
            var h = 2166136261u.toInt() xor salt
            for (i in id.indices) {
                h = (h xor id[i].code) * 16777619
            }
            val unsigned = h.toLong() and 0xFFFF_FFFFL
            return (unsigned % 10007L).toFloat() / 10007f
        }

        /** Spreads non-celebrating rigged creations out into patches of the village (creatures.ts homeOf). */
        fun homeOf(d: Creation, colliders: List<Collider>, crowd: Int): FloatArray {
            if (d.rig == null || d.behavior == "still" || d.behavior == "vehicle") {
                return floatArrayOf(d.x, 0f, d.z)
            }
            val spread = min(17f, 4f + crowd * 0.5f)
            for (i in 0 until 12) {
                val a = hash(d.id, i * 2 + 1) * PI.toFloat() * 2f
                val r = 2f + sqrt(hash(d.id, i * 2 + 2)) * spread
                val x = d.x + cos(a) * r
                val z = d.z + sin(a) * r
                if (!blockedPoint(x, z, colliders)) return floatArrayOf(x, 0f, z)
            }
            return floatArrayOf(d.x, 0f, d.z)
        }

        /**
         * Turns a character slightly toward the camera so it isn't viewed edge-on (creatures.ts flatteringYaw).
         */
        fun flatteringYaw(yaw: Float, toCamera: Float, facing: String, resting: Boolean): Float {
            var base = toCamera
            var off = atan2(sin(yaw - toCamera), cos(yaw - toCamera))
            if (facing != "front" && abs(off) > PI.toFloat() / 2f) {
                base += PI.toFloat()
                off = atan2(sin(yaw - base), cos(yaw - base))
            }
            val a = abs(off)
            if (resting) return base + 0.6f * sin(off)
            val limit = if (facing == "front") 1.95f else PI.toFloat() / 2f
            val most = 0.95f
            val squeezed = if (a < limit) {
                most * sin((a / limit) * (PI.toFloat() / 2f))
            } else {
                most + ((a - limit) / (PI.toFloat() - limit)) * (PI.toFloat() - most)
            }
            return base + sign(off) * squeezed
        }

        /** The heavy, thread-safe part of add(): builds either a Puppet or legacy Inflate+Cutout. */
        fun prepare(data: Creation, image: RgbaImage, tier: Tier): PreparedCreature {
            val cfg = TIERS[tier]!!
            val rig = data.rig
            if (rig != null) {
                val puppet = PuppetBuilder.build(image, rig, PuppetOptions(data.facing, cfg.puppetRes, cfg.puppetTex))
                return PreparedCreature.PuppetBody(puppet, rig)
            }
            val inflated = Inflate.inflate(image, cfg.inflateRes)
            val tex = Inflate.cutoutTexture(image, cfg.texMaxSize, cfg.bleedPasses)
            return PreparedCreature.CartoonBody(inflated, tex)
        }
    }

    /** The sheet of paper a new drawing steps out of (creatures.ts Arrival). */
    class Arrival(
        val paperNode: Node,
        val paperDrawable: Drawable,
        val paperTex: Texture,
        var t: Float,
        val yaw: Float,
        var popped: Boolean = false,
    )

    class Creature(val data: Creation, val root: Node, val pivot: Node, val home: FloatArray) {
        var rig: CartoonRig? = null
        var actor: Actor? = null
        var arrival: Arrival? = null
        var pendingPaper: RgbaImage? = null
        val target = floatArrayOf(root.position[0], root.position[1], root.position[2])
        var heading = if (data.behavior == "still") atan2(-home[0], -home[2]) else Math.random().toFloat() * PI.toFloat() * 2
        var lastYaw = 0f
        var lookAt = 0L
        var duck = 0f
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
        var orbit = atan2(home[2], home[0])
        var side = if (Math.random() < 0.5) 1f else -1f
        var walked = 0f
        var groundY = root.position[1]
        var celebrate = false

        // Label state read by the UI overlay every frame.
        var labelVisible = false
        var talking = false
        var near = false
        val labelPos = FloatArray(3)
        val pos: FloatArray get() = root.position
        val hasBody: Boolean get() = actor != null || rig != null
    }

    private class Sparkle(
        val node: Node,
        val d: Drawable,
        val mi: MaterialInstance,
        val pos: FloatArray,
        val quadPos: FloatArray,
        val vel: FloatArray,
        var life: Float,
    )

    val list = LinkedHashMap<String, Creature>()
    val root = Node("creatures")
    var tier = Tier.HIGH
    private val sparkles = ArrayList<Sparkle>()
    private val newcomers = ArrayList<Creature>()
    private val crowd = ArrayList<Creature>()
    private var quietUntil = 0L

    /** Registers a creature (empty until [attach] gives it a Puppet Actor or legacy CartoonRig). */
    fun add(
        data: Creation,
        celebrate: Boolean,
        faceTowardX: Float? = null,
        faceTowardZ: Float? = null,
        paper: RgbaImage? = null,
    ): Creature? {
        if (list.containsKey(data.id)) return null
        val nodeRoot = Node("creature")
        val pivot = Node("pivot")
        nodeRoot.add(pivot)
        val home = if (celebrate) floatArrayOf(data.x, 0f, data.z) else homeOf(data, colliders, list.size)
        val initGroundY = Terrain.groundHeight(home[0], home[2])
        nodeRoot.setPosition(home[0], initGroundY, home[2])

        val c = Creature(data, nodeRoot, pivot, home)
        c.groundY = initGroundY
        c.celebrate = celebrate
        c.pendingPaper = paper
        if (celebrate) {
            c.spawnT = 0f
            val now = System.currentTimeMillis()
            c.greetedAt = now
            c.bubbleUntil = now + 6000
            c.labelVisible = true
        }
        if (faceTowardX != null && faceTowardZ != null) {
            val toward = atan2(faceTowardX - home[0], faceTowardZ - home[2])
            c.heading = toward - (FORWARD_OFFSET[data.facing] ?: 0f)
            c.wait = if (data.behavior == "walker" || data.behavior == "hopper") 5f else 0f
        }
        list[data.id] = c
        if (celebrate) {
            newcomers.add(c)
            if (newcomers.size > 4) {
                val settled = newcomers.removeAt(0)
                if (settled.data.behavior != "flyer") {
                    val nh = homeOf(settled.data, colliders, list.size)
                    settled.home[0] = nh[0]; settled.home[1] = nh[1]; settled.home[2] = nh[2]
                }
            }
        }
        root.add(nodeRoot)
        return c
    }

    /** Attaches the prepared Puppet or legacy CartoonRig on the render thread. */
    fun attach(id: String, prepared: PreparedCreature) {
        val c = list[id] ?: return
        if (c.hasBody) return
        val now = System.currentTimeMillis()
        when (prepared) {
            is PreparedCreature.PuppetBody -> {
                val actor = Actor(r, c.data, prepared.puppet, prepared.rig, shared, now)
                c.pivot.add(actor.group)
                c.root.add(actor.shadow)
                c.actor = actor
                c.data.aspect = actor.puppet.aspect
                val paper = c.pendingPaper
                c.pendingPaper = null
                if (paper != null) {
                    startArrival(c, paper, now)
                } else if (c.celebrate) {
                    c.greetT = 1f
                    burst(c.root.position[0], c.root.position[1] + c.data.size * 0.5f, c.root.position[2])
                }
            }
            is PreparedCreature.CartoonBody -> {
                c.pendingPaper = null
                val rig = CartoonRigBuilder.build(r, shared, c.data, prepared.inflated, prepared.texture, now)
                c.pivot.add(rig.rig)
                c.root.add(rig.shadow)
                c.rig = rig
                c.data.aspect = prepared.inflated.aspect
                if (c.celebrate) burst(c.root.position[0], c.root.position[1] + c.data.size * 0.5f, c.root.position[2])
            }
        }
    }

    private fun startArrival(c: Creature, photo: RgbaImage, now: Long) {
        val tex = r.textureFromRgba(photo.width, photo.height, photo.data, srgb = true, mipmaps = true)
        val h = c.data.size * 1.3f
        val w = h * photo.width.toFloat() / max(1, photo.height)
        val geo = Mesh.plane(w, h).toGeoData(false)
        val mi = r.instance("sv_unlit_opaque")
        mi.setCullingMode(Material.CullingMode.NONE)
        mi.setDepthWrite(true)
        mi.setDepthCulling(true)
        mi.setParameter("outlineMode", 0f)
        mi.setParameter("map", tex, r.linearSampler)
        mi.setParameter("useMap", 1f)
        mi.setParameter("useFog", 0f)
        val fog = shared.fogColor
        mi.setParameter("fogColor", fog[0], fog[1], fog[2])
        mi.setParameter("tint", 1f, 1f, 1f, 1f)
        val box = SvBox(floatArrayOf(0f, 0f, 0f), floatArrayOf(w * 0.5f + 0.15f, h * 0.5f + 0.15f, 0.2f))
        val drawable = r.createDrawable(geo, mi, lit = false, box = box, castShadows = false, receiveShadows = false, culling = true, priority = 4)
        drawable.ownsMaterial = true
        val paperNode = Node("paper").also { it.drawable = drawable }
        val yaw = c.heading + (FORWARD_OFFSET[c.data.facing] ?: 0f)
        c.arrival = Arrival(paperNode, drawable, tex, 0f, yaw, popped = false)
        c.spawnT = 1f
        c.wait = max(c.wait, PAPER_GONE + 4f)
        c.bubbleUntil = 0L
        c.greetedAt = now + 60_000L
        quietUntil = now + 8000L
        root.add(paperNode)
    }

    private fun dropPaper(c: Creature) {
        val a = c.arrival ?: return
        root.remove(a.paperNode)
        r.destroyDrawable(a.paperDrawable)
        r.destroyTexture(a.paperTex)
        c.pivot.visible = true
        c.arrival = null
    }

    private fun updateArrival(c: Creature, dt: Float, now: Long) {
        val a = c.arrival ?: return
        a.t += dt
        val t = a.t
        val size = c.data.size
        val fx = sin(a.yaw)
        val fz = cos(a.yaw)
        fun ease(from: Float, to: Float): Float {
            val k = ((t - from) / (to - from)).coerceIn(0f, 1f)
            return k * k * (3f - 2f * k)
        }
        val land = ease(0f, PAPER_IN)
        val gone = ease(STEP_OUT, PAPER_GONE)
        val out = ease(PAPER_RUSTLE, STEP_OUT)
        val rustle = if (t > PAPER_IN && t < PAPER_RUSTLE) {
            sin(t * 42f) * 0.05f * ((t - PAPER_IN) / (PAPER_RUSTLE - PAPER_IN))
        } else 0f
        val back = size * STEP_BACK
        a.paperNode.setPosition(
            c.root.position[0] - fx * back,
            c.groundY + size * 0.6f + (1f - land) * 5f + gone * gone * 7f,
            c.root.position[2] - fz * back,
        )
        a.paperNode.setRotation(0f, a.yaw + (1f - land) * 4f + gone * 9f, rustle + (1f - land) * 0.6f)
        a.paperNode.setScale(max(0.01f, 1f - gone))

        val puffed = if (out <= 0f) 0.02f else 1f - 2f.pow(-9f * out) * cos(out * PI.toFloat() * 3.5f)
        c.pivot.visible = t > PAPER_IN * 0.98f
        c.pivot.setPosition(
            0f,
            c.pivot.position[1] + (1f - out) * size * 0.16f + sin(out * PI.toFloat()) * size * 0.45f,
            -(1f - out) * (back - 0.06f),
        )
        c.pivot.rotation[2] += rustle
        c.pivot.scale[0] *= 0.86f + out * 0.14f
        c.pivot.scale[1] *= 0.86f + out * 0.14f
        c.pivot.scale[2] *= max(0.02f, puffed)
        if (!a.popped && out > 0.12f) {
            a.popped = true
            burst(c.root.position[0] - fx * back * 0.6f, c.groundY + size * 0.6f, c.root.position[2] - fz * back * 0.6f, 110)
        }
        if (out >= 1f && c.bubbleUntil == 0L) {
            c.bubbleUntil = now + 6500L
            c.greetT = 1f
            c.greetedAt = now
            onGreet(c.data)
        }
        if (gone >= 1f) dropPaper(c)
    }

    fun remove(id: String) {
        val c = list.remove(id) ?: return
        newcomers.remove(c)
        if (c.arrival != null) dropPaper(c)
        root.remove(c.root)
        c.actor?.destroy()
        c.rig?.destroy(r)
    }

    fun clear() {
        for (id in list.keys.toList()) remove(id)
        for (s in sparkles) destroySparkle(s)
        sparkles.clear()
    }

    /** Where everyone is standing, so newcomers don't land on a friend (creatures.ts footprints). */
    fun footprints(): List<Collider> =
        list.values.map { c -> Collider(c.root.position[0], c.root.position[2], c.data.size * 0.35f) }

    private var walkingFriend: String? = null
    private var remaining = 0f

    fun inviteAlong(id: String) {
        val behavior = list[id]?.data?.behavior ?: return
        if (behavior != "walker" && behavior != "hopper") return
        walkingFriend?.let { list[it]?.wait = 0.5f }
        walkingFriend = id
        remaining = 15f
    }

    fun react(id: String) {
        val c = list[id] ?: return
        c.reactT = 1f
        c.bubbleUntil = System.currentTimeMillis() + 4000
        if (c.actor != null) {
            // Stay put and look at whoever said hello.
            c.wait = maxOf(c.wait, 4f)
            c.lookAt = System.currentTimeMillis() + 4000L
        }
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
        sparkles += Sparkle(node, d, mi, pos, positions, vel, 1.4f)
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

    private fun nudge(c: Creature, dx: Float, dz: Float) {
        val x = c.root.position[0] + dx
        val z = c.root.position[2] + dz
        if (blockedPoint(x, z, colliders)) return
        c.root.position[0] = x
        c.root.position[2] = z
        c.groundY = Terrain.groundHeight(x, z)
        c.root.position[1] = c.groundY
    }

    /** Is this creature between the camera and what the camera is looking at? (creatures.ts blocksView). */
    private fun blocksView(c: Creature, eyeX: Float, eyeY: Float, eyeZ: Float, focusX: Float, focusZ: Float): Boolean {
        val fx = focusX - eyeX
        val fz = focusZ - eyeZ
        val len = hypot(fx, fz).let { if (it == 0f) 1f else it }
        val dx = c.root.position[0] - eyeX
        val dz = c.root.position[2] - eyeZ
        val along = (dx * fx + dz * fz) / len
        val aside = abs(dx * fz - dz * fx) / len
        val half = c.data.size * min(0.6f, 0.15f + c.data.aspect * 0.35f)
        if (along < -half || along > len - 0.7f - half * 0.5f) return false
        if (c.root.position[1] - c.groundY > eyeY + 0.4f) return false
        return aside < half + 0.35f + max(0f, 1.6f - along) * 0.3f
    }

    /** Wanderers keep personal space, stay off the player's toes and out of the lens, and make room for arrivals. */
    private fun giveSpace(dt: Float, px: Float, pz: Float, camX: Float, camY: Float, camZ: Float, focusX: Float, focusZ: Float) {
        val all = crowd
        all.clear()
        for (c in list.values) {
            if (c.hasBody && c.data.behavior != "flyer" && c.data.behavior != "vehicle") all.add(c)
        }
        val k = min(1f, dt * 3f)
        fun roams(c: Creature) = c.arrival == null && (c.data.behavior == "walker" || c.data.behavior == "hopper")
        for (i in all.indices) {
            val a = all[i]
            if (roams(a)) {
                // Keep off player's toes
                run {
                    val dx = a.root.position[0] - px
                    val dz = a.root.position[2] - pz
                    val d = hypot(dx, dz)
                    val m = 0.75f + a.data.size * 0.35f
                    if (d < m && d > 0.01f) nudge(a, (dx / d) * (m - d) * k, (dz / d) * (m - d) * k)
                }
                // Keep away from camera lens
                run {
                    val dx = a.root.position[0] - camX
                    val dz = a.root.position[2] - camZ
                    val d = hypot(dx, dz)
                    val m = 2.8f + a.data.size * 0.35f
                    if (d < m && d > 0.01f) nudge(a, (dx / d) * (m - d) * k, (dz / d) * (m - d) * k)
                }
                if (blocksView(a, camX, camY, camZ, focusX, focusZ)) {
                    val fx = focusX - camX
                    val fz = focusZ - camZ
                    val len = hypot(fx, fz).let { if (it == 0f) 1f else it }
                    val s = if ((a.root.position[0] - camX) * fz - (a.root.position[2] - camZ) * fx > 0f) 1f else -1f
                    nudge(a, (fz / len) * s * dt * 1.6f, (-fx / len) * s * dt * 1.6f)
                }
            }
            val ra = a.data.size * min(0.6f, 0.18f + a.data.aspect * 0.3f) + (if (a.arrival != null) 1.6f else 0f)
            for (j in i + 1 until all.size) {
                val b = all[j]
                val dx = b.root.position[0] - a.root.position[0]
                val dz = b.root.position[2] - a.root.position[2]
                val m = ra + b.data.size * min(0.6f, 0.18f + b.data.aspect * 0.3f) + (if (b.arrival != null) 1.6f else 0f)
                val d2 = dx * dx + dz * dz
                if (d2 >= m * m) continue
                val moveA = if (roams(a)) 1 else 0
                val moveB = if (roams(b)) 1 else 0
                if (moveA + moveB == 0) continue
                val d = sqrt(d2)
                val push = ((m - d) * k) / (moveA + moveB)
                val nx = if (d > 0.01f) dx / d else cos(i.toFloat())
                val nz = if (d > 0.01f) dz / d else sin(i.toFloat())
                if (moveA != 0) nudge(a, -nx * push, -nz * push)
                if (moveB != 0) nudge(b, nx * push, nz * push)
            }
        }
    }

    fun update(
        dt: Float,
        t: Float,
        nowMs: Long,
        px: Float,
        py: Float,
        pz: Float,
        camX: Float,
        camY: Float,
        camZ: Float,
        fwdX: Float,
        fwdZ: Float,
        focusX: Float = px,
        focusZ: Float = pz,
    ) {
        val cfg = TIERS[tier]!!
        remaining -= dt
        if (remaining <= 0f) {
            walkingFriend?.let { list[it]?.wait = 0.5f }
            walkingFriend = null
        }
        giveSpace(dt, px, pz, camX, camY, camZ, focusX, focusZ)
        for (c in list.values) {
            val d = c.data
            val rootPos = c.root.position
            var moving = 0f
            var wheelSpeed = 0f
            // A walker drawn without legs bounces along instead.
            val hops = d.behavior == "hopper" || (d.behavior == "walker" && c.actor != null && !c.actor!!.hasLegs)
            var groundY = c.groundY

            when (d.behavior) {
                "walker", "hopper" -> {
                    val following = d.id == walkingFriend
                    if (following) {
                        c.target[0] = px
                        c.target[2] = pz
                        c.wait = 0f
                        c.walked = 0f
                    }
                    if (c.wait > 0f) {
                        c.wait -= dt
                        if (c.wait <= 0f) pickTarget(c)
                    } else {
                        val dx = c.target[0] - rootPos[0]
                        val dz = c.target[2] - rootPos[2]
                        val dist = hypot(dx, dz)
                        c.walked += dt
                        if (dist < (if (following) 2.1f else 0.3f) || c.walked > 25f) {
                            c.walked = 0f
                            c.wait = rand(1f, 4f)
                        } else {
                            val sp = if (following) min(7f, dist * 1.45f) else c.speed * (if (hops) 1.6f else 1f) * max(0.7f, min(1.6f, d.size))
                            val step = if (hops) (if (c.hopT > 0f) sp * dt else 0f) else sp * dt
                            var toward = atan2(dx, dz)
                            if ((following || c.actor != null) && !blockedPoint(rootPos[0], rootPos[2], colliders)) {
                                for (ti in AROUND.indices) {
                                    val a = toward + AROUND[ti] * c.side
                                    if (blockedPoint(rootPos[0] + sin(a) * 0.4f, rootPos[2] + cos(a) * 0.4f, colliders)) continue
                                    toward = a
                                    break
                                }
                            }
                            if (step > 0f) {
                                rootPos[0] += sin(toward) * step
                                rootPos[2] += cos(toward) * step
                                groundY = Terrain.groundHeight(rootPos[0], rootPos[2])
                                c.groundY = groundY
                                rootPos[1] = groundY
                            }
                            c.heading = angleLerp(c.heading, toward, min(1f, dt * 4f))
                            moving = 1f
                            if (hops && c.hopT <= 0f && c.landT <= 0.15f) c.hopT = HOP_DURATION
                        }
                    }
                }
                "flyer" -> {
                    c.orbit += dt * 0.35f * c.speed
                    val rr = 4f + sin(c.phase) * 1.5f
                    val x = c.home[0] + cos(c.orbit) * rr
                    val z = c.home[2] + sin(c.orbit) * rr
                    val fly = min(1f, c.spawnT * 1.2f)
                    groundY = Terrain.groundHeight(x, z)
                    c.groundY = groundY
                    c.root.setPosition(x, groundY + fly * (2.6f + sin(t * 1.5f + c.phase) * 0.65f), z)
                    c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                    moving = 1f
                }
                "vehicle" -> {
                    val lane = Terrain.RING_RADIUS + (if (c.phase % 1f > 0.5f) 0.6f else -0.6f)
                    wheelSpeed = 3.2f * c.speed
                    c.orbit += dt * wheelSpeed / lane
                    val x = cos(c.orbit) * lane
                    val z = sin(c.orbit) * lane
                    groundY = Terrain.groundHeight(x, z)
                    c.groundY = groundY
                    c.root.setPosition(x, groundY + abs(sin(t * 11f + c.phase)) * 0.035f, z)
                    c.heading = atan2(-sin(c.orbit), cos(c.orbit))
                    moving = 1f
                }
                else -> {}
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
            sy *= 1f + breath
            val breathXZ = 1f / sqrt(1f + breath)
            sx *= breathXZ; sz *= breathXZ

            if (d.behavior == "walker" && !hops) {
                val wp = t * 9.5f + c.phase
                if (moving > 0f) {
                    p.rotation[2] = sin(wp) * 0.11f
                    p.position[1] = abs(sin(wp)) * 0.095f
                    val ss = cos(wp * 2f) * 0.045f
                    sy *= 1f - ss; sx *= 1f + ss * 0.55f; sz *= 1f + ss * 0.55f
                } else {
                    p.rotation[2] = sin(t * 1.4f + c.phase) * 0.035f
                }
            } else if (hops) {
                if (c.hopT > 0f) {
                    c.hopT -= dt
                    if (c.hopT <= 0f) {
                        c.hopT = 0f; c.landT = 1f
                    } else {
                        hoppingNow = true
                        hopFrac = 1f - c.hopT / HOP_DURATION
                        p.position[1] = sin(hopFrac * PI.toFloat()) * (if (d.behavior == "hopper") 0.6f else 0.34f) * d.size.coerceIn(0.65f, 1.8f)
                        val edge = abs(hopFrac - 0.5f) * 2f
                        val stretch = edge * 0.20f - 0.03f
                        sy *= 1f + stretch
                        val xz = 1f / sqrt(1f + stretch)
                        sx *= xz; sz *= xz
                    }
                }
                if (c.landT > 0f) {
                    c.landT = max(0f, c.landT - dt * 3.8f)
                    val rebound = sin(c.landT * PI.toFloat() * 1.5f) * c.landT * 0.22f
                    sy *= 1f - rebound
                    val xz = 1f / sqrt(max(0.65f, 1f - rebound))
                    sx *= xz; sz *= xz
                }
            } else if (d.behavior == "flyer") {
                p.rotation[2] = sin(t * 2.2f + c.phase) * 0.16f + 0.08f
                p.rotation[0] = cos(t * 1.5f + c.phase) * 0.08f
                val bob = sin(t * 15.5f + c.phase) * 0.03f
                sy *= 1f + bob; sx *= 1f - bob * 0.5f
            } else if (d.behavior == "vehicle") {
                val chug = sin(t * 11f + c.phase) * 0.035f
                sy *= 1f + chug; sx *= 1f - chug * 0.45f; sz *= 1f - chug * 0.45f
                p.rotation[2] = sin(t * 5.5f + c.phase) * 0.025f
            } else {
                p.rotation[2] = sin(t * 1.2f + c.phase) * 0.035f
            }

            if (c.greetT > 0f) {
                c.greetT = max(0f, c.greetT - dt * 1.35f)
                val k = 1f - c.greetT
                val gh = abs(sin(k * PI.toFloat() * 2f))
                val env = 1f - k * 0.35f
                p.position[1] += gh * 0.34f * env
                val gs = (gh - 0.35f) * 0.14f * env
                sy *= 1f + gs
                val gxz = 1f / sqrt(max(0.7f, 1f + gs))
                sx *= gxz; sz *= gxz
                p.rotation[2] += sin(k * PI.toFloat() * 4f) * 0.14f * (1f - k)
            }
            if (c.reactT > 0f) {
                c.reactT = max(0f, c.reactT - dt * 1.25f)
                val k = 1f - c.reactT
                val decay = 1f - k
                p.position[1] += sin(k * PI.toFloat()) * 1.05f
                val smoothK = k * k * (3f - 2f * k)
                p.rotation[1] += smoothK * PI.toFloat() * 2f
                p.rotation[2] += sin(k * PI.toFloat() * 4f) * decay * 0.24f
                val wobble = sin(k * PI.toFloat() * 5f) * decay * 0.22f
                sy *= 1f + wobble; sx *= 1f - wobble * 0.7f; sz *= 1f - wobble * 0.7f
            }

            // Standing between the camera and the action? Duck!
            val inTheWay = c.arrival == null && blocksView(c, camX, camY, camZ, focusX, focusZ)
            c.duck += ((if (inTheWay) 1f else 0f) - c.duck) * min(1f, dt * 9f)
            if (c.duck > 0.01f) {
                sx *= 1f - c.duck * 0.45f
                sy *= 1f - c.duck * 0.75f
                sz *= 1f - c.duck * 0.45f
            }
            p.setScale(sx, sy, sz)

            if (c.arrival != null) updateArrival(c, dt, nowMs)

            if (c.spawnT < 1f) {
                c.spawnT = min(1f, c.spawnT + dt * 0.9f)
                val s = c.spawnT
                val e = if (s == 1f) 1f else 1f - 2f.pow(-10f * s) * cos(s * PI.toFloat() * 4.5f)
                val m = max(0.001f, e)
                p.scale[0] *= m; p.scale[1] *= m; p.scale[2] *= m
                p.rotation[1] += (1f - s) * PI.toFloat() * 3f
            }

            val yaw = c.heading + (FORWARD_OFFSET[d.facing] ?: 0f)
            if (c.arrival != null) {
                c.root.rotation[1] = c.arrival!!.yaw
            } else if (c.actor != null) {
                val want = flatteringYaw(yaw, atan2(camX - rootPos[0], camZ - rootPos[2]), d.facing, moving == 0f)
                c.root.rotation[1] = angleLerp(c.root.rotation[1], want, min(1f, dt * 7f))
            } else {
                c.root.rotation[1] = yaw
            }

            val dx = rootPos[0] - px
            val dy = rootPos[1] - py
            val dz = rootPos[2] - pz
            val distSq = dx * dx + dy * dy + dz * dz
            if (distSq < GREET_DIST_SQ && nowMs - c.greetedAt > 20000L && nowMs > quietUntil) {
                quietUntil = nowMs + 2600L
                c.greetedAt = nowMs
                c.bubbleUntil = nowMs + 5000L
                c.greetT = 1f
                if (c.actor != null && (d.behavior == "walker" || d.behavior == "hopper")) {
                    c.wait = max(c.wait, 4.5f)
                    c.lookAt = nowMs + 4500L
                }
                onGreet(d)
            }
            if (c.actor != null && nowMs < c.lookAt && c.arrival == null) {
                val toward = atan2(px - rootPos[0], pz - rootPos[2])
                c.heading = angleLerp(c.heading, toward - (FORWARD_OFFSET[d.facing] ?: 0f), min(1f, dt * 5f))
            }

            val actor = c.actor
            if (actor != null) {
                actor.lod(distSq, cfg.lod)
                val ry = c.root.rotation[1]
                val spin = if (dt > 0f) atan2(sin(ry - c.lastYaw), cos(ry - c.lastYaw)) / max(dt, 1f / 120f) else 0f
                c.lastYaw = ry
                val pdx = px - rootPos[0]
                val pdz = pz - rootPos[2]
                val cosR = cos(ry)
                val sinR = sin(ry)
                val seen = distSq < 25f || (rootPos[0] - camX) * fwdX + (rootPos[2] - camZ) * fwdZ > -d.size * 2f
                actor.update(
                    dt = dt,
                    t = t,
                    nowMs = nowMs,
                    moving = if (hops || d.behavior == "flyer" || d.behavior == "vehicle") 0f else moving,
                    air = if (hoppingNow) sin(hopFrac * PI.toFloat()) else 0f,
                    flying = d.behavior == "flyer",
                    talking = nowMs < c.bubbleUntil - 2600L,
                    wave = c.greetT,
                    joy = c.reactT,
                    spin = spin.coerceIn(-4f, 4f),
                    distSq = distSq,
                    seen = seen,
                    playerX = (pdx * cosR - pdz * sinR) / d.size,
                    playerY = (py + 1.1f - rootPos[1]) / d.size,
                    playerZ = (pdx * sinR + pdz * cosR) / d.size,
                )
                val altitude = max(0f, rootPos[1] - groundY + p.position[1])
                val shrink = (if (c.spawnT < 1f) min(1f, c.spawnT * 1.5f) else 1f) / (1f + altitude * 0.35f)
                actor.shadow.visible = c.arrival == null
                actor.shadow.position[1] = groundY - rootPos[1] + 0.028f
                actor.shadow.setScale(actor.shadowX * shrink, 1f, actor.shadowZ * shrink)
            }

            val rig = c.rig
            if (rig != null) {
                CartoonRigBuilder.applyLod(r, rig, distSq, cfg.lod)
                CartoonRigBuilder.animate(rig, dt, t, nowMs, c.phase, moving, hoppingNow, hopFrac, px, py, pz, distSq, d.size, wheelSpeed)
                val altitude = max(0f, rootPos[1] - groundY + p.position[1])
                rig.shadow.position[1] = groundY - rootPos[1] + 0.028f
                val shrink = 1f / (1f + altitude * 0.35f)
                val spawnScale = if (c.spawnT < 1f) min(1f, c.spawnT * 1.5f) else 1f
                rig.shadow.setScale(rig.shadowBaseScaleX * shrink * spawnScale, 1f, rig.shadowBaseScaleZ * shrink * spawnScale)
            }

            // Only the greeting bubble is shown while talking (plus fade-out window), matching creatures.ts.
            c.talking = nowMs < c.bubbleUntil
            c.near = distSq < NEAR_DIST_SQ
            c.labelVisible = nowMs < c.bubbleUntil + BUBBLE_FADE_MS
            if (c.labelVisible) {
                val lift = rig?.bodyLift ?: 0f
                val ly = (if (c.hasBody) d.size * (1f + lift) else 1f) + 0.3f + max(0f, p.position[1])
                c.labelPos[0] = rootPos[0]; c.labelPos[1] = rootPos[1] + ly; c.labelPos[2] = rootPos[2]
            }
        }

        val it = sparkles.iterator()
        while (it.hasNext()) {
            val s = it.next()
            s.life -= dt
            val a = s.pos
            var k = 0
            while (k < a.size) {
                s.vel[k + 1] -= 6f * dt
                a[k] += s.vel[k] * dt
                a[k + 1] += s.vel[k + 1] * dt
                a[k + 2] += s.vel[k + 2] * dt
                k += 3
            }
            if (s.life <= 0f) {
                destroySparkle(s)
                it.remove()
                continue
            }
            fillQuadPositions(a, s.quadPos)
            r.updatePositions(s.d, s.quadPos)
            s.mi.setParameter("tint", 1f, 1f, 1f, max(0f, s.life / 1.4f))
        }
    }

    /** Tap picking: nearest creature whose body bounding sphere the ray hits. */
    fun pick(ox: Float, oy: Float, oz: Float, dx: Float, dy: Float, dz: Float): String? {
        var best: String? = null
        var bestT = Float.MAX_VALUE
        for (c in list.values) {
            if (!c.hasBody) continue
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
            if (disc < 0f) continue
            val tHit = -b - sqrt(disc)
            if (tHit > 0f && tHit < bestT) {
                bestT = tHit; best = c.data.id
            }
        }
        return best
    }
}

val HUGE_BOX = SvBox(floatArrayOf(0f, 0f, 0f), floatArrayOf(1e4f, 1e4f, 1e4f))

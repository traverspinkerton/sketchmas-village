package app.sketchvillage.android.game

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import android.view.Choreographer
import android.view.SurfaceView
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.sketchvillage.android.assets.AssetStore
import app.sketchvillage.android.assets.StylePreset
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.math.Mat4
import app.sketchvillage.android.math.angleLerp
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.PlayerState
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.render.Tier
import app.sketchvillage.android.scene.Node
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** One name tag over a drawing, positioned in dp by the frame loop (read in Compose's layout phase). */
class LabelUi(val id: String, val name: String, val artist: String?, val greeting: String) {
    var x by mutableFloatStateOf(0f)
    var y by mutableFloatStateOf(0f)
    var visible by mutableStateOf(false)
    var talking by mutableStateOf(false)
    var near by mutableStateOf(false)
}

/** Decodes a PNG/JPEG into straight-alpha RGBA. */
object Images {
    fun decode(bytes: ByteArray): RgbaImage? {
        val opts = BitmapFactory.Options().apply {
            inPremultiplied = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return null
        return fromBitmap(bmp).also { bmp.recycle() }
    }

    fun fromBitmap(bmp: Bitmap): RgbaImage {
        val w = bmp.width
        val h = bmp.height
        val px = IntArray(w * h)
        bmp.getPixels(px, 0, w, 0, 0, w, h)
        val img = RgbaImage(w, h)
        val d = img.data
        for (i in px.indices) {
            val c = px[i]
            d[i * 4] = (c shr 16).toByte()
            d[i * 4 + 1] = (c shr 8).toByte()
            d[i * 4 + 2] = c.toByte()
            d[i * 4 + 3] = (c ushr 24).toByte()
        }
        return img
    }
}

/**
 * The 3D village: Filament renderer, theme world, the player's character,
 * drawings and visitors, driven by a Choreographer loop on the main thread
 * (main.ts createSceneBase + bootVillage's loop).
 */
class VillageScene(
    context: Context,
    private val store: AssetStore,
    val theme: ThemeData,
    characterId: String,
    scarfHex: String,
    initialStyle: String,
    initialTier: Tier?,
    preferVulkan: Boolean = true,
) {
    companion object {
        private const val TAG = "VillageScene"
        private val TIER_ORDER = listOf(Tier.LOW, Tier.MEDIUM, Tier.HIGH)

        // main.ts QUALITY_TIERS (coarse-pointer values).
        fun maxDpr(t: Tier) = when (t) { Tier.HIGH -> 1.35f; Tier.MEDIUM -> 1.2f; Tier.LOW -> 1f }
        fun particleRatio(t: Tier) = when (t) { Tier.HIGH -> 1f; Tier.MEDIUM -> 0.55f; Tier.LOW -> 0.3f }

        /** Parses everything the scene needs; safe to call off the main thread. */
        fun preload(store: AssetStore, theme: ThemeData) {
            store.asset(theme.world)
            for (id in app.sketchvillage.android.net.Village.CHARACTER_IDS) store.asset(store.characterPath(theme, id))
        }
    }

    private val density = context.resources.displayMetrics.density
    val renderer = SvRenderer(context, preferVulkan)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val sceneRoot = Node("scene")
    val world = VillageWorld(renderer, theme, store.asset(theme.world))
    private val shared = CartoonShared(renderer, theme)
    val controls = Controls()
    val cam = CameraRig()
    val player = Player(theme.colliders)
    var character by mutableStateOf(makeCharacter(characterId, scarfHex))
        private set
    val creatures = Creatures(renderer, shared, theme.colliders) { onGreet?.invoke(it) }

    // ---- state the UI observes / sets
    val labels = mutableStateListOf<LabelUi>()
    var fps by mutableFloatStateOf(0f)
    var tierState by mutableStateOf(initialTier ?: Tier.MEDIUM)
        private set
    var drawnCount by mutableIntStateOf(0)
        private set
    var styleId by mutableStateOf(initialStyle)
        private set
    /** Joystick knob in dp for the on-screen widget (null when idle). */
    var joyVisual by mutableStateOf<FloatArray?>(null)
        private set

    var allowInput = false
        set(value) {
            if (!value && field) { controls.reset(); joyVisual = null }
            field = value
        }
    /** Home screen: orbit slowly, no input. */
    var orbitOnly = false
    var onGreet: ((Creation) -> Unit)? = null
    var onFrame: ((Float, Long) -> Unit)? = null

    private var qualityLocked = initialTier != null
    private val globals = SvRenderer.Globals()
    private var running = false
    private var startNanos = 0L
    private var lastNanos = 0L
    private var viewW = 1f
    private var viewH = 1f
    var surfaceView: SurfaceView? = null
        private set
    private var markers: TrailMarkers? = null
    var onStarTap: ((StarStop) -> Unit)? = null

    fun attachTrail(trail: StarTrail) {
        markers?.destroy()
        trail.configure(theme.colliders)
        markers = TrailMarkers(renderer, shared, trail).also { sceneRoot.add(it.root) }
    }

    private class Visitor(var model: CharacterModel, var character: String, var color: String, var target: PlayerState, val pos: FloatArray, var heading: Float, var jump: Float = 0f)
    private val visitors = HashMap<String, Visitor>()

    init {
        sceneRoot.add(world.root, character.root, creatures.root)
        globals.preset = preset(initialStyle)
        globals.fogNear = theme.lighting.fogNear
        globals.fogFar = theme.lighting.fogFar
        theme.lighting["inkColor"].copyInto(globals.inkColor)
        theme.lighting["shadowTint"].copyInto(globals.shadowTint)
        cam.position[0] = 0f; cam.position[1] = 4f; cam.position[2] = 20f
        applyTier(tierState)
    }

    private fun preset(id: String): StylePreset =
        store.manifest.presets[id] ?: store.manifest.presets["storybook"] ?: store.manifest.presets.values.first()

    private fun makeCharacter(id: String, scarf: String): CharacterModel =
        CharacterModel(renderer, id, theme, store.asset(store.characterPath(theme, id)), scarf)

    fun setAppearance(id: String, scarf: String) {
        if (id != character.character) {
            val old = character
            character = makeCharacter(id, scarf)
            sceneRoot.remove(old.root)
            old.destroy()
            sceneRoot.add(character.root)
        } else character.setScarf(scarf)
    }

    fun setStyle(id: String) {
        styleId = id
        globals.preset = preset(id)
    }

    fun setTier(t: Tier, lock: Boolean = true) {
        if (lock) qualityLocked = true
        applyTier(t)
    }

    private fun applyTier(t: Tier) {
        tierState = t
        globals.tier = t
        globals.shadows = t != Tier.LOW
        world.setParticleRatio(particleRatio(t))
        creatures.tier = t
        resizeSurface()
    }

    private fun resizeSurface() {
        val dpr = min(density, maxDpr(tierState))
        renderer.setDpr(dpr)
        if (viewW > 1 && viewH > 1) renderer.setDesiredSize(max(1, (viewW * dpr).toInt()), max(1, (viewH * dpr).toInt()))
    }

    // ---------------------------------------------------------------------------------
    // Surface + loop

    fun attach(view: SurfaceView) {
        surfaceView = view
        renderer.attachTo(view)
    }

    /** View size in dp (called from the Compose layout). */
    fun setViewSize(wDp: Float, hDp: Float) {
        if (abs(wDp - viewW) < 0.5f && abs(hDp - viewH) < 0.5f) return
        viewW = wDp
        viewH = hDp
        controls.screenW = wDp
        controls.screenH = hDp
        resizeSurface()
    }

    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!running) return
            Choreographer.getInstance().postFrameCallback(this)
            try {
                frame(frameTimeNanos)
            } catch (t: Throwable) {
                Log.e(TAG, "frame failed", t)
            }
        }
    }

    fun start() {
        if (running) return
        running = true
        lastNanos = 0
        sampleMs = 0f; sampleFrames = 0
        Choreographer.getInstance().postFrameCallback(frameCallback)
    }

    fun stop() {
        running = false
        Choreographer.getInstance().removeFrameCallback(frameCallback)
        controls.reset()
    }

    // Adaptive quality (main.ts sampleFrameTime).
    private var warmupUntil = 0L
    private var sampleMs = 0f
    private var sampleFrames = 0
    private var goodWindows = 0
    private var upgradeCooldownUntil = 0L

    private fun sampleFrame(nowMs: Long, rawMs: Float) {
        if (warmupUntil == 0L) warmupUntil = nowMs + 800
        if (rawMs <= 0 || rawMs >= 250 || nowMs < warmupUntil) return
        sampleMs += rawMs
        sampleFrames++
        if (sampleMs < 900 || sampleFrames < 10) return
        val avg = sampleMs / sampleFrames
        fps = 1000f / avg
        sampleMs = 0f
        sampleFrames = 0
        if (qualityLocked) return
        val idx = TIER_ORDER.indexOf(tierState)
        if (avg > 36 && idx > 0) {
            applyTier(TIER_ORDER[idx - 1])
            warmupUntil = nowMs + 800
            upgradeCooldownUntil = nowMs + 10000
            goodWindows = 0
        } else if (avg < 19 && idx < TIER_ORDER.size - 1 && nowMs >= upgradeCooldownUntil) {
            if (++goodWindows >= 5) {
                applyTier(TIER_ORDER[idx + 1])
                warmupUntil = nowMs + 1000
                goodWindows = 0
            }
        } else goodWindows = 0
    }

    private val camWorld = FloatArray(16)
    private val clip = FloatArray(4)

    private fun frame(frameTimeNanos: Long) {
        if (startNanos == 0L) startNanos = frameTimeNanos
        val nowMs = System.currentTimeMillis()
        val rawMs = if (lastNanos == 0L) 0f else (frameTimeNanos - lastNanos) / 1e6f
        val dt = if (lastNanos == 0L) 1f / 60 else min(0.05f, rawMs / 1000f)
        lastNanos = frameTimeNanos
        sampleFrame(nowMs, rawMs)
        val t = (frameTimeNanos - startNanos) / 1e9f

        if (orbitOnly || !allowInput) controls.yaw += dt * 0.08f
        player.update(dt, t, nowMs, controls, cam, allowInput && !orbitOnly)
        character.root.setPosition(player.pos[0], player.pos[1], player.pos[2])
        character.root.setRotation(0f, player.heading, 0f)
        character.waddle(t, min(1f, player.speed / 4f), player.airborne)
        joyVisual = if (controls.joy.active) floatArrayOf(controls.joy.originX, controls.joy.originY, controls.joy.knobX, controls.joy.knobY) else null

        for (v in visitors.values) {
            val k = 1 - exp(-dt * 8)
            v.pos[0] += (v.target.x - v.pos[0]) * k
            v.pos[2] += (v.target.z - v.pos[2]) * k
            v.jump = max(0f, v.jump - dt)
            v.pos[1] = Terrain.groundHeight(v.pos[0], v.pos[2]) + 9f * v.jump * (0.72f - v.jump)
            v.heading = angleLerp(v.heading, v.target.ry, k)
            v.model.root.setPosition(v.pos[0], v.pos[1], v.pos[2])
            v.model.root.setRotation(0f, v.heading, 0f)
            v.model.waddle(t, if (v.target.moving) 1f else 0f, v.jump > 0f)
        }

        val fdx = cam.target[0] - cam.position[0]
        val fdz = cam.target[2] - cam.position[2]
        val flen = kotlin.math.hypot(fdx, fdz).let { if (it < 1e-4f) 1f else it }
        val sc = player.showcase
        val focusX = sc?.x ?: player.pos[0]
        val focusZ = sc?.z ?: player.pos[2]
        creatures.update(
            dt, t, nowMs,
            player.pos[0], player.pos[1], player.pos[2],
            cam.position[0], cam.position[1], cam.position[2],
            fdx / flen, fdz / flen,
            focusX, focusZ,
        )
        world.update(t, player.pos[0], player.pos[1], player.pos[2])
        onFrame?.invoke(dt, nowMs)
        markers?.update(dt, t, player, controls.yaw)

        // Camera
        Mat4.lookAtCamera(cam.position[0], cam.position[1], cam.position[2], cam.target[0], cam.target[1], cam.target[2], camWorld)
        val aspect = viewW / viewH
        val fov = if (viewW < viewH) SvRenderer.FOV_PORTRAIT else SvRenderer.FOV_LANDSCAPE
        renderer.setCamera(camWorld, fov, aspect)

        sceneRoot.updateWorld(null)
        renderer.sync(listOf(sceneRoot))
        drawnCount = renderer.drawnCount
        globals.time = t
        renderer.render(frameTimeNanos, globals)
        updateLabels()
    }

    private fun updateLabels() {
        val vp = renderer.viewProj
        for (l in labels) {
            val c = creatures.list[l.id]
            if (c == null || !c.labelVisible) {
                if (l.visible) l.visible = false
                continue
            }
            val p = c.labelPos
            for (i in 0 until 4) clip[i] = vp[i] * p[0] + vp[4 + i] * p[1] + vp[8 + i] * p[2] + vp[12 + i]
            if (clip[3] <= 0.01f) {
                if (l.visible) l.visible = false
                continue
            }
            val nx = clip[0] / clip[3]
            val ny = clip[1] / clip[3]
            val on = nx > -1.3f && nx < 1.3f && ny > -1.3f && ny < 1.3f
            if (l.visible != on) l.visible = on
            if (!on) continue
            l.x = (nx * 0.5f + 0.5f) * viewW
            l.y = (0.5f - ny * 0.5f) * viewH
            if (l.talking != c.talking) l.talking = c.talking
            if (l.near != c.near) l.near = c.near
        }
    }

    // ---------------------------------------------------------------------------------
    // Input

    private val inv = FloatArray(16)
    private val tmpA = FloatArray(3)
    private val tmpB = FloatArray(3)

    /** Ray through a screen point (dp) in world space: origin + normalised direction. */
    fun screenRay(xDp: Float, yDp: Float): FloatArray {
        val nx = xDp / viewW * 2 - 1
        val ny = -(yDp / viewH * 2 - 1)
        Mat4.invert(renderer.viewProj, inv)
        unproject(nx, ny, -1f, tmpA)
        unproject(nx, ny, 1f, tmpB)
        var dx = tmpB[0] - tmpA[0]
        var dy = tmpB[1] - tmpA[1]
        var dz = tmpB[2] - tmpA[2]
        val len = sqrt(dx * dx + dy * dy + dz * dz)
        dx /= len; dy /= len; dz /= len
        return floatArrayOf(tmpA[0], tmpA[1], tmpA[2], dx, dy, dz)
    }

    private fun unproject(x: Float, y: Float, z: Float, out: FloatArray) {
        val m = inv
        val w = m[3] * x + m[7] * y + m[11] * z + m[15]
        out[0] = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w
        out[1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w
        out[2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) / w
    }

    /** Tap: returns the tapped creature id, or walks to the tapped ground. */
    fun tap(xDp: Float, yDp: Float): String? {
        val ray = screenRay(xDp, yDp)
        markers?.pick(ray)?.let {
            onStarTap?.invoke(it)
            return null
        }
        val id = creatures.pick(ray[0], ray[1], ray[2], ray[3], ray[4], ray[5])
        if (id != null) {
            player.clearWalkTarget()
            creatures.react(id)
            creatures.inviteAlong(id)
            return id
        }
        Terrain.raycastGround(ray[0], ray[1], ray[2], ray[3], ray[4], ray[5])?.let { player.setWalkTarget(it[0], it[1]) }
        return null
    }

    // ---------------------------------------------------------------------------------
    // Drawings

    // Limit concurrent off-main-thread puppet builds + stagger GPU attaches when a busy village loads.
    private val buildPool = Semaphore(2)
    private val attachTurn = Mutex()

    /** Adds a drawing; `load` fetches its PNG (unless `image` is given). */
    fun addCreation(
        c: Creation,
        celebrate: Boolean,
        image: RgbaImage? = null,
        paper: RgbaImage? = null,
        load: suspend () -> ByteArray,
    ) {
        val faceX = if (celebrate) player.pos[0] else null
        val faceZ = if (celebrate) player.pos[2] else null
        creatures.add(c, celebrate, faceX, faceZ, paper) ?: return
        labels.add(LabelUi(c.id, c.name, c.artist, c.greeting))
        val tier = tierState
        scope.launch {
            try {
                val prepared = withContext(Dispatchers.Default) {
                    val img = image ?: Images.decode(load()) ?: error("bad image")
                    if (celebrate) {
                        Creatures.prepare(c, img, tier)
                    } else {
                        buildPool.withPermit { Creatures.prepare(c, img, tier) }
                    }
                }
                if (!celebrate && c.rig != null) {
                    attachTurn.withLock {
                        creatures.attach(c.id, prepared)
                        delay(24)
                    }
                } else {
                    creatures.attach(c.id, prepared)
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Could not load drawing ${c.id}", t)
            }
        }
    }

    fun removeCreation(id: String) {
        creatures.remove(id)
        labels.removeAll { it.id == id }
    }

    /** main.ts visitCreation(): walk up to a drawing and say hello. */
    fun visit(id: String) {
        val c = creatures.list[id] ?: return
        player.clearWalkTarget()
        val at = c.root.position
        val len = kotlin.math.hypot(at[0], at[2])
        val dx = if (len > 0.1f) at[0] / len else 0f
        val dz = if (len > 0.1f) at[2] / len else -1f
        val px = at[0] - dx * 3.5f
        val pz = at[2] - dz * 3.5f
        player.pos[0] = px; player.pos[1] = Terrain.groundHeight(px, pz); player.pos[2] = pz
        player.heading = kotlin.math.atan2(at[0] - px, at[2] - pz)
        controls.yaw = kotlin.math.atan2(px - at[0], pz - at[2])
        controls.pitch = 0.2f
        player.showcase = Player.Showcase(at[0], Terrain.groundHeight(at[0], at[2]), at[2], c.data.size, System.currentTimeMillis() + 2600)
        creatures.react(id)
    }

    /** After a new drawing arrives: look over the shoulder at it (main.ts welcome). */
    fun showcase(c: Creation, beside: Boolean = false) {
        val sc = player.showcase
        if (beside && sc != null) {
            sc.untilMs = System.currentTimeMillis() + 5000
            return
        }
        val toward = kotlin.math.atan2(c.x - player.pos[0], c.z - player.pos[2])
        player.heading = toward
        controls.yaw = toward + Math.PI.toFloat() + 0.55f
        controls.pitch = 0.16f
        player.showcase = Player.Showcase(c.x, Terrain.groundHeight(c.x, c.z), c.z, c.size, System.currentTimeMillis() + 7000)
    }

    /** spawn.ts allocateSpawnSpots(count = 1): a clear spot in front of the player (or beside the star). */
    fun spawnSpot(beside: Boolean = false): FloatArray {
        val sc = if (beside) player.showcase else null
        val ctx = Spawn.Context(
            playerX = sc?.x ?: player.pos[0],
            playerZ = sc?.z ?: player.pos[2],
            yaw = if (sc != null) controls.yaw - (Math.PI / 2).toFloat() else controls.yaw,
            reach = if (sc != null) 0.45f else 1f,
            colliders = theme.colliders + creatures.footprints(),
        )
        val spot = Spawn.allocateSpawnSpots(ctx, 1)[0]
        return floatArrayOf(spot.x, spot.z)
    }

    /** Wave: nearby friends react (the web's dance button). */
    fun wave(): Int {
        var n = 0
        for ((id, c) in creatures.list) {
            val dx = c.root.position[0] - player.pos[0]
            val dz = c.root.position[2] - player.pos[2]
            if (dx * dx + dz * dz < 7.5f * 7.5f) { creatures.react(id); n++ }
        }
        return n
    }

    // ---------------------------------------------------------------------------------
    // Visitors

    fun upsertVisitor(p: PlayerState) {
        val ch = app.sketchvillage.android.net.Village.sanitizeCharacter(p.character)
        val v = visitors[p.id]
        if (v == null) {
            val model = makeCharacter(ch, p.color)
            sceneRoot.add(model.root)
            visitors[p.id] = Visitor(model, ch, p.color, p, floatArrayOf(p.x, Terrain.groundHeight(p.x, p.z), p.z), p.ry)
            return
        }
        if (v.character != ch) {
            sceneRoot.remove(v.model.root)
            v.model.destroy()
            v.model = makeCharacter(ch, p.color)
            sceneRoot.add(v.model.root)
            v.character = ch
            v.color = p.color
        } else if (!v.color.equals(p.color, true)) {
            v.model.setScarf(p.color)
            v.color = p.color
        }
        v.target = p
    }

    fun removeVisitor(id: String) {
        val v = visitors.remove(id) ?: return
        sceneRoot.remove(v.model.root)
        v.model.destroy()
    }

    fun gesture(id: String, action: String) {
        val v = visitors[id] ?: return
        when (action) {
            "jump" -> v.jump = 0.72f
            "star" -> creatures.burst(v.pos[0], v.pos[1] + 1.5f, v.pos[2], 30)
            "wave", "rally" -> v.model.greet()
        }
    }

    val visitorCount: Int get() = visitors.size

    fun destroy() {
        stop()
        scope.cancel()
        for (id in visitors.keys.toList()) removeVisitor(id)
        markers?.destroy()
        creatures.clear()
        character.destroy()
        world.destroy()
        shared.destroy()
        renderer.destroy()
    }
}

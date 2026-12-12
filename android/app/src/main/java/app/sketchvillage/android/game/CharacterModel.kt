package app.sketchvillage.android.game

import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.assets.Lighting
import app.sketchvillage.android.assets.Scarf
import app.sketchvillage.android.assets.SvAsset
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.render.AssetInstance
import app.sketchvillage.android.render.GlbTextures
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.scene.Node
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.cos
import kotlin.math.sqrt

/**
 * A playable character loaded from shared/assets/characters/<id>-<hat>.glb:
 * theme lighting is re-applied (the file carries whichever theme exported it),
 * the scarf is recoloured from `_SCARF`, and `waddle()` animates the named
 * nodes like src/characters.ts.
 */
class CharacterModel(
    private val renderer: SvRenderer,
    val character: String,
    theme: ThemeData,
    asset: SvAsset,
    scarfHex: String,
) {
    var scarf: String = scarfHex
        private set
    private val textures = GlbTextures(renderer, asset)
    private val instance = AssetInstance.create(
        renderer, asset, textures,
        configure = { prim, mi ->
            if (prim.material.name == "sv_clay") {
                for (k in Lighting.CLAY_KEYS) renderer.setParam(mi, k, theme.lighting[k])
                mi.setParameter("isSnow", if (theme.theme.snowCaps) 1f else 0f)
            }
        },
        geoFor = { prim ->
            val s = prim.scarf
            if (s == null) prim.geo else prim.geo.withColors(Scarf.apply(prim.baseColors, s, ColorUtil.hexToLinear(scarfHex)))
        },
    )

    /** Place/rotate this node (named "root" in the file). */
    val root: Node = instance.root
    private val body = instance.node("body") ?: Node()
    private val armL = instance.node("armL") ?: Node()
    private val armR = instance.node("armR") ?: Node()
    private val footL = instance.node("footL") ?: Node()
    private val footR = instance.node("footR") ?: Node()

    fun setScarf(hex: String) {
        if (hex.equals(scarf, ignoreCase = true)) return
        scarf = hex
        val lin = ColorUtil.hexToLinear(hex)
        for (p in instance.parts) {
            val s = p.prim.scarf ?: continue
            renderer.updateColors(p.drawable, Scarf.apply(p.prim.baseColors, s, lin))
        }
    }

    private val head = instance.node("head")
    private val eyes = instance.node("eyes")
    private val tail = instance.node("tail")
    private val fringe = instance.node("scarfEnd")
    private val feet = arrayOf(footL, footR)
    private val arms = arrayOf(armL, armR)
    private val restY = footL.position[1]
    private val restZ = footL.position[2]
    private val hop = character == "frog" || character == "bunny"
    private val gait = when (character) {
        "bunny" -> floatArrayOf(14f, .04f, .21f)
        "frog" -> floatArrayOf(12f, .06f, .27f)
        "bear" -> floatArrayOf(10f, .09f, .055f)
        "fox" -> floatArrayOf(13f, .055f, .09f)
        "cat" -> floatArrayOf(14f, .07f, .085f)
        else -> floatArrayOf(12f, .13f, .07f)
    }
    private var last = 0f
    private var phase = 0f
    private var air = 0f
    private var landing = 0f
    private var greeting = 0f
    private val seed = kotlin.random.Random.nextFloat() * 30f
    val isWaving get() = greeting > 0f
    fun greet() { greeting = 1f }

    /** Same joint pivots and time-based gait as the web character. */
    fun waddle(t: Float, moving: Float, airborne: Boolean) {
        val dt = (t - last).coerceIn(0f, .1f)
        last = t
        val stride = moving.coerceIn(0f, 1f)
        if (!airborne && stride > .04f) phase += dt * gait[0] * sqrt(moving)
        if (airborne) air += dt else if (air > 0f) { air = 0f; landing = 1f }
        val land = sin((1f - landing) * 6.283185f) * landing
        landing = (landing - dt * 3.2f).coerceAtLeast(0f)
        val fly = (air * 9).coerceAtMost(1f)
        val leap = sin((air / .72f).coerceAtMost(1f) * 3.141593f)
        val step = stride * (1 - fly)
        val swing = sin(phase) * step
        val bounce = (if (hop) .5f - .5f * cos(phase) else abs(sin(phase))) * step
        val idle = (1f - stride) * (1f - fly)
        val clock = t + seed
        val breath = sin(t * 2.6f + seed)
        val hello = sin(greeting * 3.141593f)
        greeting = (greeting - dt / 1.45f).coerceAtLeast(0f)
        val squash = 1 + .022f * breath * idle + bounce * .045f + leap * .065f - land * .24f
        val width = 1 / sqrt(squash)
        body.setScale(width, squash, width)
        body.position[1] = bounce * gait[2]
        val roll = swing * gait[1] + idle * sin(t * 1.6f + seed) * .025f
        body.setRotation(.065f * step - leap * .08f + hello * .065f, swing * .095f, roll)
        val look = sin(clock * 1.3f).coerceAtLeast(0f)
        val glance = look * look * look * idle
        eyes?.scale?.set(1, 1 - .93f * (1 - abs(clock % 3.64f - 1.5f) / .095f).coerceAtLeast(0f))
        head?.setRotation(-.1f - breath * idle * .025f + land * .14f - leap * .11f,
            sin(clock * .63f) * glance * .48f, -roll * .58f + .1f * glance + hello * .16f)
        fringe?.setRotation(.7f + stride * .6f + leap * .58f + sin(t * 15) * stride * .14f - land * .38f,
            -.51f + sin(t * 4.8f + seed) * .19f, 0f)
        tail?.setRotation(.15f + sin(clock * 3) * .18f + leap * .24f - swing * .22f,
            sin(clock * (if (hello > 0) 12f else 4.5f)) * (.56f + hello * .34f), 0f)
        for (i in 0..1) {
            val side = if (i == 0) -1f else 1f
            val flap = bounce * (if (character == "penguin") .35f else .12f)
            val wave = if (i == 0) hello * (1.6f + sin(greeting * 23) * .4f) else 0f
            arms[i].setRotation(if (hop) -bounce * .8f else side * swing * .57f, 0f,
                side * (.35f + .06f * breath + flap + fly * 1.08f + wave))
            val up = if (hop) bounce else (side * swing).coerceAtLeast(0f)
            feet[i].position[1] = restY + up * (if (hop) gait[2] + .04f else .12f) + leap * (.12f + side * .055f)
            feet[i].position[2] = restZ + (if (hop) .16f * bounce else -cos(phase) * side * .195f * step) + leap * side * .18f
            feet[i].setRotation(-.34f * up - leap * side * .52f, side * (.16f + leap * .25f), 0f)
        }
    }

    fun destroy() {
        root.parent?.remove(root)
        instance.destroy(renderer)
        textures.destroy()
    }
}

fun GeoData.withColors(colors: FloatArray) = GeoData(positions, normals, colors, uvs, c0, c1, c2, indices)

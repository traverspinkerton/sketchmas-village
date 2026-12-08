package app.sketchvillage.android.game

import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.render.Drawable
import app.sketchvillage.android.render.LiveGeo
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.scene.Node
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Port of src/actor.ts: acting for drawings with a puppet body (walking, waving,
 * flapping, blinking, talking and trailing dangly bits). Zero per-frame allocations.
 */
class Actor(
    private val r: SvRenderer,
    private val data: Creation,
    val puppet: Puppet,
    rig: Rig,
    res: CartoonShared,
    nowMs: Long,
) {
    val group = Node("actor")
    val bodyMesh: Node
    val shadow: Node
    val shadowX: Float
    val shadowZ: Float
    /** Has legs to walk on; everyone else hops along. */
    val hasLegs: Boolean

    private val outline: Node
    private val face = Node("face")
    private val googly = ArrayList<EyeUnit>()
    private var mouth: Node? = null
    private val head: Bone
    private val waver: Bone?
    private var waveTurn = 0f

    private val liveGeo: LiveGeo
    private val bodyTex: Texture
    private val bodyMi: MaterialInstance
    private val drawables = ArrayList<Drawable>()

    private var outlineVisible = true
    private var faceVisible = true
    private var castShadowOn = true

    private var nextBlink = nowMs + 1500L + (Math.random() * 3000.0).toLong()
    private var blinkT = 0f
    private var talk = 0f
    private var frame = (Math.random() * 8.0).toInt()
    private val phase = Math.random().toFloat() * 10f
    private var lag = 0f
    private var lagV = 0f

    init {
        group.setScale(data.size)
        bodyTex = r.textureFromRgba(puppet.textureImage.width, puppet.textureImage.height, puppet.textureImage.data, srgb = true, mipmaps = true)
        bodyMi = res.bodyMi(bodyTex)
        liveGeo = r.createLiveGeo(puppet)

        bodyMesh = Node("body").also { n ->
            val d = r.createDrawable(liveGeo.shared, bodyMi, castShadows = true, receiveShadows = false)
            drawables += d
            n.drawable = d
            n.tag = data.id
        }
        outline = Node("outline").also { n ->
            val d = r.createDrawable(liveGeo.shared, res.bodyOutlineMi, castShadows = false, receiveShadows = false)
            drawables += d
            n.drawable = d
        }
        face.matrixAutoUpdate = false
        group.add(bodyMesh, outline, face)

        hasLegs = puppet.bones.any { it.role == BoneRole.LEG }
        head = puppet.bones.firstOrNull { it.role == BoneRole.HEAD } ?: puppet.bones[0]

        val hands = puppet.bones.filter { (it.role == BoneRole.ARM || it.role == BoneRole.WING) && it.freedom > 0.3f }
            .sortedWith(compareByDescending<Bone> { it.freedom }.thenByDescending { it.side })
        waver = hands.firstOrNull()
        waver?.let { w ->
            val cur = atan2(w.dy, w.dx)
            val up = if (w.side > 0) 0.95f else PI.toFloat() - 0.95f
            waveTurn = wrap(up - cur).coerceIn(-2f, 2f) * min(1f, 0.35f + w.freedom * 0.65f)
        }

        if (data.googlyEyes == true && rig.eyes.isEmpty()) {
            val s = puppet.faceSpot
            val sides = if (data.facing == "front") floatArrayOf(1f) else floatArrayOf(1f, -1f)
            for (z in sides) {
                for (x in floatArrayOf(-1f, 1f)) {
                    val rotY = if (z > 0f) 0f else PI.toFloat()
                    val ex = s.x + x * s.r * 1.08f
                    val ey = s.y
                    val ez = (s.z + s.r * 0.1f) * z
                    val eyeNode = Node("eye").apply {
                        setPosition(ex, ey, ez)
                        setRotation(0f, rotY, 0f)
                        setScale(s.r)
                    }
                    val baseNode = Node("eyeBase").also { n ->
                        val d = r.createDrawable(res.eyeBaseGeo, res.vertexBasicMi)
                        drawables += d
                        n.drawable = d
                    }
                    val pupilPivot = Node("pupilPivot")
                    val pupilNode = Node("eyePupil").also { n ->
                        val d = r.createDrawable(res.eyePupilGeo, res.vertexBasicMi)
                        drawables += d
                        n.drawable = d
                    }
                    pupilPivot.add(pupilNode)
                    eyeNode.add(baseNode, pupilPivot)
                    face.add(eyeNode)
                    val c = cos(rotY)
                    val sn = sin(rotY)
                    googly += EyeUnit(eyeNode, pupilPivot, s.r, floatArrayOf(ex, ey, ez), floatArrayOf(sn, 0f, c), floatArrayOf(c, 0f, -sn))
                }
            }
        }

        val pm = puppet.mouth
        if (pm != null && !pm.open && data.facing == "front" && pm.w > 0.035f) {
            val mNode = Node("mouth").apply {
                val d = r.createDrawable(res.mouthGeo, res.vertexBasicMi)
                drawables += d
                drawable = d
                setPosition(pm.x, pm.y, pm.z)
                visible = false
                setScale(0.01f)
            }
            face.add(mNode)
            mouth = mNode
        }

        shadow = Node("shadow").also { n ->
            val d = r.createDrawable(res.shadowGeo, if (data.behavior == "flyer") res.flyerShadowMi else res.shadowMi)
            drawables += d
            n.drawable = d
        }
        shadowX = max(0.6f, puppet.aspect * 1.1f) * data.size
        shadowZ = max(0.55f, puppet.depth * 3.4f) * data.size
        shadow.setScale(shadowX, 1f, shadowZ)
        shadow.setPosition(0f, 0.028f, 0f)

        copyHeadMatrix()
    }

    fun destroy() {
        for (d in drawables) r.destroyDrawable(d)
        r.destroyLiveGeo(liveGeo)
        r.engine.destroyMaterialInstance(bodyMi)
        r.destroyTexture(bodyTex)
    }

    fun lod(distSq: Float, lod: LodThresholds) {
        val showOutline = distSq < lod.outlineDistSq
        if (showOutline != outlineVisible) {
            outlineVisible = showOutline
            outline.visible = showOutline
        }
        val showFace = distSq < lod.faceDistSq
        if (showFace != faceVisible) {
            faceVisible = showFace
            face.visible = showFace
        }
        val cast = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq
        if (cast != castShadowOn) {
            castShadowOn = cast
            (bodyMesh.drawable as? Drawable)?.let { r.setCastShadows(it, cast) }
        }
    }

    /** Copies row-major 3x4 `head.m` into column-major 4x4 `face.local`. */
    private fun copyHeadMatrix() {
        val m = head.m
        val l = face.local
        l[0] = m[0]; l[1] = m[4]; l[2] = m[8]; l[3] = 0f
        l[4] = m[1]; l[5] = m[5]; l[6] = m[9]; l[7] = 0f
        l[8] = m[2]; l[9] = m[6]; l[10] = m[10]; l[11] = 0f
        l[12] = m[3]; l[13] = m[7]; l[14] = m[11]; l[15] = 1f
    }

    fun update(
        dt: Float,
        t: Float,
        nowMs: Long,
        moving: Float,
        air: Float,
        flying: Boolean,
        talking: Boolean,
        wave: Float,
        joy: Float,
        spin: Float,
        distSq: Float,
        seen: Boolean,
        playerX: Float,
        playerY: Float,
        playerZ: Float,
    ) {
        val p = puppet
        val f = phase
        val side = data.facing != "front"

        // Blink
        if (blinkT > 0f) {
            blinkT = max(0f, blinkT - dt * 6f)
        } else if (nowMs >= nextBlink) {
            blinkT = 1f
            nextBlink = nowMs + if (Math.random() < 0.2) 350L else 2200L + (Math.random() * 3600.0).toLong()
        }
        p.blink = when {
            blinkT > 0f -> min(1f, sin(blinkT * PI.toFloat()) * 1.35f)
            joy > 0.25f && joy < 0.85f -> 0.8f
            else -> 0f
        }

        // Talk
        talk = damp(talk, if (talking) 1f else 0f, 12f, dt)
        val syllable = max(0f, sin(t * 17f + f) * 0.6f + sin(t * 10.3f + f * 2f) * 0.5f)
        p.jawOpen = talk * (syllable * 1.1f - 0.45f) + joy * 0.3f
        val mNode = mouth
        val pm = p.mouth
        if (mNode != null && pm != null) {
            val open = max(talk * syllable, if (joy > 0.2f) 0.8f else 0f)
            mNode.visible = open > 0.08f
            val w = min(0.09f, pm.w * 0.42f)
            mNode.setScale(w * (1f - open * 0.15f), w * (0.18f + open * 0.75f), w)
        }

        // Loose parts lag
        val pull = spin * 0.35f + (if (moving > 0f) sin(t * 9.5f + f) * 0.16f else 0f) - air * 0.25f
        lagV += ((pull - lag) * 90f - lagV * 9f) * dt
        lag = (lag + lagV * dt).coerceIn(-0.7f, 0.7f)

        val step = t * 9.5f + f
        val breathe = sin(t * 2.2f + f)
        val bones = p.bones
        for (bi in bones.indices) {
            val b = bones[bi]
            val free = b.freedom
            var turn = 0f
            var fold = 0f
            when (b.role) {
                BoneRole.HEAD -> {
                    turn = sin(t * 0.9f + f) * 0.06f + talk * sin(t * 7f + f) * 0.05f + wave * 0.13f * (waver?.side ?: 1)
                    if (moving > 0f) turn += sin(step) * 0.055f
                    fold = talk * (syllable - 0.4f) * 0.1f - joy * 0.12f
                }
                BoneRole.LEG -> {
                    val gait = sin(step + if (b.order % 4 == 1 || b.order % 4 == 2) PI.toFloat() else 0f)
                    val amp = 0.45f + free * 0.4f
                    if (side) {
                        turn = gait * 0.55f * (0.4f + free * 0.6f) * moving
                    } else {
                        fold = gait * amp * moving
                        turn = b.side * 0.05f * moving
                    }
                    if (air > 0f) {
                        fold -= air * 0.5f
                        turn += b.side * air * 0.22f * free
                    }
                    if (flying) {
                        turn += sin(t * 3f + f + b.order) * 0.14f
                        fold -= 0.3f
                    }
                }
                BoneRole.ARM -> {
                    val swing = sin(step + if (b.order % 2 != 0) 0f else PI.toFloat())
                    turn = b.side * breathe * 0.07f * free
                    if (side) turn += swing * 0.4f * free * moving
                    else fold = swing * (0.25f + free * 0.45f) * moving
                    turn += b.side * (air * 0.6f + joy * 1.15f * abs(sin(joy * 12f))) * free
                    if (flying) turn += b.side * sin(t * 2.6f + f) * 0.22f * free
                    if (talk > 0.05f && wave <= 0f) turn += b.side * sin(t * 5f + b.order * 2f) * 0.2f * free * talk
                }
                BoneRole.WING -> {
                    val busy = flying || joy > 0f || air > 0f
                    val flap = sin(t * (if (busy) 13f else 2.4f) + f)
                    if (side) {
                        turn = flap * (if (busy) 0.5f else 0.08f) * b.side
                    } else {
                        fold = flap * (if (busy) 0.75f else 0.12f) * (0.45f + free * 0.55f) - (if (busy) 0.15f else 0.05f)
                        turn = -b.side * flap * (if (busy) 0.16f else 0.03f)
                    }
                }
                BoneRole.TAIL -> {
                    turn = sin(t * (if (moving > 0f || wave > 0f || joy > 0f) 7f else 3.2f) + f) * (0.12f + free * 0.2f) + lag * 0.4f
                    fold = cos(t * 2.6f + f) * 0.18f * free
                }
                BoneRole.FLOPPY -> {
                    turn = (lag * 0.85f + sin(t * 1.7f + f + b.order * 1.3f) * 0.07f) * (0.35f + free * 0.65f)
                    fold = sin(t * 2.1f + b.order) * 0.07f * free - air * 0.2f
                }
                BoneRole.BODY -> {}
            }
            if (b === waver && wave > 0f) {
                val up = min(1f, min(1f - wave, wave) * 6f)
                val wiggle = sin(t * 13f) * 0.34f * up
                turn = waveTurn * up + wiggle
                fold = 0.25f * up
            }
            val rate = if (b.role == BoneRole.WING || b.role == BoneRole.LEG) 40f else 14f
            b.smoothTurn = damp(b.smoothTurn, turn, rate, dt)
            b.smoothFold = damp(b.smoothFold, fold, rate, dt)
        }

        val stiff = if (bones.size < 2) 1f else 0.25f
        p.bend = (sin(t * 1.7f + f) * 0.05f + lag * 0.18f + talk * sin(t * 8f + f) * 0.06f + joy * sin(t * 16f) * 0.12f) * stiff

        for (ei in googly.indices) {
            val eye = googly[ei]
            eye.group.setScale(eye.radius, eye.radius * (1f - min(0.92f, p.blink)), eye.radius)
            val dx = playerX - eye.anchor[0]
            val dy = playerY - eye.anchor[1]
            val dz = playerZ - eye.anchor[2]
            val l = sqrt(dx * dx + dy * dy + dz * dz).let { if (it == 0f) 1f else it }
            val look = eye.pupilPivot.position
            look[0] = damp(look[0], ((dx * eye.right[0] + dz * eye.right[2]) / l * 0.36f).coerceIn(-0.26f, 0.26f), 8f, dt)
            look[1] = damp(look[1], (dy / l * 0.3f).coerceIn(-0.22f, 0.22f), 8f, dt)
        }

        frame++
        val every = when {
            distSq < 144f -> 1
            distSq < 500f -> 2
            distSq < 1200f -> 4
            else -> 9
        }
        if (!seen || frame % every != 0) return
        PuppetBuilder.skin(p)
        r.syncLive(liveGeo, p.live)
        copyHeadMatrix()
    }

    companion object {
        private fun damp(from: Float, to: Float, rate: Float, dt: Float): Float =
            from + (to - from) * (1f - exp(-rate * dt))

        private fun wrap(a: Float): Float = atan2(sin(a), cos(a))
    }
}

package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Lighting
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.math.Mat4
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.render.Drawable
import app.sketchvillage.android.render.SharedGeo
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.scene.Node
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** Kind classification from cartoon.ts (which drawings get eyes, feet, wings, wheels). */
object CartoonKinds {
    private val NON_LIVING = Regex(
        "\\b(car|truck|train|bus|sleigh|sled|bike|bicycle|tractor|boat|ship|vehicle|scooter|taxi|wagon|van|jeep|ambulance|firetruck|plane|airplane|jet|rocket|helicopter|ufo|house|home|castle|building|tower|cabin|cottage|igloo|barn|tree|pine|flower|sunflower|plant|cactus|mushroom|star|snowflake|moon|sun|cloud|rainbow|mountain|present|gift|candy ?cane|ornament|stocking|wreath|bell|candle|cake|cookie|cupcake|donut|pizza|ice ?cream|pie|bread|apple|fruit|banana|(?:foot|basket|base|snow|beach)?ball|balloon|kite|heart|snow ?globe|hat|mitten|boot|shoe|crown|sword|shield|chair|table|bed|book|lamp|clock|drum|guitar|piano|flag|sign|fence|bridge|rock|stone|gem|crystal|diamond)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val WHEELED = Regex("\\b(car|truck|train|bus|bike|bicycle|tractor|scooter|taxi|wagon|van|jeep|ambulance|firetruck|race ?car|skateboard|roller ?skate)\\b", RegexOption.IGNORE_CASE)
    private val NON_WHEELED_VEHICLE = Regex("\\b(boat|ship|sleigh|sled|canoe|kayak|submarine|raft|yacht|sailboat|rocket|plane|airplane|jet|helicopter|ufo)\\b", RegexOption.IGNORE_CASE)
    private val NO_FEET = Regex("\\b(snake|worm|snail|slug|fish|whale|dolphin|shark|octopus|jellyfish|ghost|mermaid|caterpillar|seal|walrus)\\b", RegexOption.IGNORE_CASE)
    private val NO_WINGS = Regex("\\b(ghost|witch|wizard|superhero|santa|reindeer|balloon|cloud|star|snowflake)\\b", RegexOption.IGNORE_CASE)

    fun isLiving(kind: String, behavior: String) = behavior != "vehicle" && !NON_LIVING.containsMatchIn(kind)
    fun hasWheels(kind: String, behavior: String) = !NON_WHEELED_VEHICLE.containsMatchIn(kind) && (behavior == "vehicle" || WHEELED.containsMatchIn(kind))
    fun hasFeet(kind: String, behavior: String) = (behavior == "walker" || behavior == "hopper") && isLiving(kind, behavior) && !NO_FEET.containsMatchIn(kind)
    fun hasWings(kind: String, behavior: String) = behavior == "flyer" && isLiving(kind, behavior) && !NO_WINGS.containsMatchIn(kind)
}

/**
 * GPU resources shared by every creature (cartoon.ts getShared()), with each
 * three.js material mapped to an sv_* material exactly as bridge.ts
 * createMatRec() does.
 */
class CartoonShared(private val r: SvRenderer, private val theme: ThemeData) {
    val fogColor: FloatArray get() = theme.lighting["fogColor"]

    companion object {
        val TOY_PALETTE = listOf(
            "#e85d56" to intArrayOf(232, 93, 86),
            "#f2913d" to intArrayOf(242, 145, 61),
            "#f4c44e" to intArrayOf(244, 196, 78),
            "#52b788" to intArrayOf(82, 183, 136),
            "#4da8da" to intArrayOf(77, 168, 218),
            "#7b6fe0" to intArrayOf(123, 111, 224),
            "#ec7fa9" to intArrayOf(236, 127, 169),
            "#9c6b4e" to intArrayOf(156, 107, 78),
            "#535b78" to intArrayOf(83, 91, 120),
            "#f5e6d3" to intArrayOf(245, 230, 211),
        )

        fun pickPaletteIndex(rgb: IntArray, avoidCream: Boolean): Int {
            var best = 0
            var bestD = Int.MAX_VALUE
            val maxIdx = if (avoidCream) TOY_PALETTE.size - 1 else TOY_PALETTE.size
            for (i in 0 until maxIdx) {
                val p = TOY_PALETTE[i].second
                val d = (rgb[0] - p[0]) * (rgb[0] - p[0]) + (rgb[1] - p[1]) * (rgb[1] - p[1]) + (rgb[2] - p[2]) * (rgb[2] - p[2])
                if (d < bestD) { bestD = d; best = i }
            }
            return best
        }

        /** 64x64 radial gradients drawn like the web's canvas textures (straight alpha). */
        fun radialTexture(r0: Float, r1: Float, rgb: IntArray, stops: List<Pair<Float, Float>>): ByteArray {
            val out = ByteArray(64 * 64 * 4)
            for (y in 0 until 64) for (x in 0 until 64) {
                val d = sqrt((x + 0.5f - 32f) * (x + 0.5f - 32f) + (y + 0.5f - 32f) * (y + 0.5f - 32f))
                val t = ((d - r0) / (r1 - r0)).coerceIn(0f, 1f)
                var a = stops.last().second
                for (i in 0 until stops.size - 1) {
                    val (t0, a0) = stops[i]
                    val (t1, a1) = stops[i + 1]
                    if (t <= t1) {
                        a = if (t <= t0) a0 else a0 + (a1 - a0) * (t - t0) / (t1 - t0)
                        break
                    }
                }
                // Outside the outer circle a canvas radial gradient paints nothing.
                if (d > r1) a = 0f
                val o = (y * 64 + x) * 4
                out[o] = rgb[0].toByte(); out[o + 1] = rgb[1].toByte(); out[o + 2] = rgb[2].toByte()
                out[o + 3] = (a * 255 + 0.5f).toInt().coerceIn(0, 255).toByte()
            }
            return out
        }
    }

    // ---- Geometry
    val sphereGeo: SharedGeo = r.createSharedGeo(Mesh.sphere(1f, 10, 8).toGeoData(false), lit = true, pad = 0.25f)
    val lowSphereGeo: SharedGeo = r.createSharedGeo(Mesh.sphere(1f, 7, 5).toGeoData(false), lit = true, pad = 0.25f)
    val eyeBaseGeo: SharedGeo = r.createSharedGeo(
        Mesh.merge(
            listOf(
                Mesh.painted(Mesh.sphere(1f, 10, 8), "#2b233a", 0f, 0f, -0.05f, 1.14f, 1.24f, 0.34f),
                Mesh.painted(Mesh.sphere(1f, 10, 8), "#f8f9ff", 0f, 0f, 0f, 1.0f, 1.12f, 0.54f),
            ),
        ).toGeoData(true), lit = false, pad = 0.15f,
    )
    val eyePupilGeo: SharedGeo = r.createSharedGeo(
        Mesh.merge(
            listOf(
                Mesh.painted(Mesh.sphere(1f, 10, 8), "#191628", 0f, 0f, 0.36f, 0.52f, 0.58f, 0.32f),
                Mesh.painted(Mesh.sphere(1f, 7, 5), "#ffffff", 0.17f, 0.22f, 0.56f, 0.21f, 0.21f, 0.14f),
                Mesh.painted(Mesh.sphere(1f, 6, 4), "#ffffff", -0.15f, -0.14f, 0.54f, 0.095f, 0.095f, 0.08f),
            ),
        ).toGeoData(true), lit = false, pad = 0.15f,
    )
    val wheelGeo: SharedGeo = r.createSharedGeo(
        Mesh.merge(
            listOf(
                Mesh.painted(Mesh.cylinder(1f, 1f, 0.56f, 12).rotateX((PI / 2).toFloat()), "#2c2838"),
                Mesh.painted(Mesh.cylinder(0.56f, 0.56f, 0.62f, 10).rotateX((PI / 2).toFloat()), "#faf4ea"),
                Mesh.painted(Mesh.box(0.92f, 0.18f, 0.66f), "#ff7a6b"),
            ),
        ).toGeoData(true), lit = true, pad = 0.25f,
    )
    val shadowGeo: SharedGeo = r.createSharedGeo(Mesh.plane(1f, 1f).rotateX((-PI / 2).toFloat()).toGeoData(false), lit = false, pad = 0.15f)
    /** Open mouth (ink rim, dark inside, tongue) for rigged drawings whose own mouth is just a line (actor.ts getMouthGeo). */
    val mouthGeo: SharedGeo = r.createSharedGeo(
        Mesh.merge(
            listOf(
                Mesh.painted(Mesh.sphere(1f, 14, 10), "#191222", 0f, 0f, -0.06f, 1.16f, 1.16f, 0.2f),
                Mesh.painted(Mesh.sphere(1f, 14, 10), "#6d1f33", 0f, 0f, 0f, 0.98f, 0.96f, 0.22f),
                Mesh.painted(Mesh.sphere(1f, 10, 8), "#ff8fa3", 0f, -0.46f, 0.06f, 0.58f, 0.42f, 0.2f),
            ),
        ).toGeoData(true), lit = false, pad = 0.15f,
    )

    // ---- Textures
    private val shadowTex: Texture = r.textureFromRgba(
        64, 64,
        radialTexture(3f, 31f, intArrayOf(28, 25, 48), listOf(0f to 0.5f, 0.52f to 0.24f, 0.82f to 0.07f, 1f to 0f)),
        srgb = false, mipmaps = true,
    )
    val glowTex: Texture = r.textureFromRgba(
        64, 64,
        radialTexture(0f, 32f, intArrayOf(255, 255, 255), listOf(0f to 1f, 0.25f to 0.6f, 1f to 0f)),
        srgb = false, mipmaps = true,
    )

    // ---- Materials
    val outlineMi = unlit("sv_unlit_opaque", "#2b233a", outlineMode = 1, culling = Material.CullingMode.FRONT)
    val bodyOutlineMi = unlit("sv_unlit_opaque", "#17111f", outlineMode = 2, culling = Material.CullingMode.FRONT)
    val vertexBasicMi = unlit("sv_unlit_opaque", "#ffffff", outlineMode = 0, culling = Material.CullingMode.BACK)
    val shadowMi = unlit("sv_unlit_transparent", "#ffffff", 0, Material.CullingMode.BACK, map = shadowTex, opacity = 1f, depthWrite = false, polygonOffset = true)
    val flyerShadowMi = unlit("sv_unlit_transparent", "#ffffff", 0, Material.CullingMode.BACK, map = shadowTex, opacity = 0.55f, depthWrite = false, polygonOffset = true)
    val cheekMi = clay(kind = 4, color = ColorUtil.hexToLinear("#ff8fab"), emissive = ColorUtil.hexToLinear("#ff8fab"), emissiveIntensity = 0.18f)
    val wheelMi = clay(kind = 4, color = floatArrayOf(1f, 1f, 1f))
    val toyMis = TOY_PALETTE.map { (hex, _) -> clay(4, ColorUtil.hexToLinear(hex), ColorUtil.hexToLinear(hex), 0.08f) }
    val wingMis = TOY_PALETTE.map { (hex, _) ->
        val c = ColorUtil.hexToLinear(hex)
        val l = FloatArray(3) { c[it] + (1f - c[it]) * 0.42f } // THREE.Color.lerp (linear) towards white
        clay(4, l, l, 0.14f)
    }

    /** MeshBasicMaterial -> sv_unlit_* (bridge.ts createMatRec). */
    private fun unlit(
        name: String,
        hex: String,
        outlineMode: Int,
        culling: Material.CullingMode,
        map: Texture? = null,
        opacity: Float = 1f,
        depthWrite: Boolean = true,
        polygonOffset: Boolean = false,
    ): MaterialInstance {
        val mi = r.instance(name)
        mi.setCullingMode(culling)
        mi.setDepthWrite(depthWrite)
        mi.setDepthCulling(true)
        if (polygonOffset) mi.setPolygonOffset(-1f, 0f)
        mi.setParameter("outlineMode", outlineMode.toFloat())
        mi.setParameter("map", map ?: r.white, r.linearSampler)
        mi.setParameter("useMap", if (map != null) 1f else 0f)
        mi.setParameter("useFog", 1f)
        val fog = fogColor
        mi.setParameter("fogColor", fog[0], fog[1], fog[2])
        val c = ColorUtil.hexToLinear(hex)
        mi.setParameter("tint", c[0], c[1], c[2], if (name.endsWith("opaque")) 1f else opacity)
        return mi
    }

    /** Lit MeshToon / plush materials -> sv_clay. */
    fun clay(kind: Int, color: FloatArray, emissive: FloatArray? = null, emissiveIntensity: Float = 1f, map: Texture? = null): MaterialInstance {
        val mi = r.instance("sv_clay")
        mi.setCullingMode(Material.CullingMode.BACK)
        mi.setDepthWrite(true)
        mi.setDepthCulling(true)
        mi.setParameter("kind", kind.toFloat())
        mi.setParameter("aoMode", 2f)
        mi.setParameter("swayAmp", 0f)
        mi.setParameter("roughnessValue", 1f)
        mi.setParameter("metalnessValue", 0f)
        mi.setParameter("envMapIntensity", 0f)
        mi.setParameter("useFog", 1f)
        mi.setParameter("isSnow", if (theme.theme.snowCaps) 1f else 0f)
        mi.setParameter("map", map ?: r.white, r.linearSampler)
        mi.setParameter("useMap", if (map != null) 1f else 0f)
        mi.setParameter("mapRepeat", 1f, 1f)
        for (k in Lighting.CLAY_KEYS) r.setParam(mi, k, theme.lighting[k])
        mi.setParameter("baseColor", color[0], color[1], color[2], 1f)
        val e = emissive
        if (e != null) mi.setParameter("emissive", e[0] * emissiveIntensity, e[1] * emissiveIntensity, e[2] * emissiveIntensity)
        else mi.setParameter("emissive", 0f, 0f, 0f)
        return mi
    }

    /** createCartoonBodyMaterial(): sv_clay kind 3 (plush) with the drawing texture. */
    fun bodyMi(tex: Texture): MaterialInstance = clay(kind = 3, color = floatArrayOf(1f, 1f, 1f), map = tex)

    fun destroy() {
        for (g in listOf(sphereGeo, lowSphereGeo, eyeBaseGeo, eyePupilGeo, wheelGeo, shadowGeo, mouthGeo)) r.destroySharedGeo(g)
        val mis = listOf(outlineMi, bodyOutlineMi, vertexBasicMi, shadowMi, flyerShadowMi, cheekMi, wheelMi) + toyMis + wingMis
        for (mi in mis) r.engine.destroyMaterialInstance(mi)
        r.destroyTexture(shadowTex)
        r.destroyTexture(glowTex)
    }
}

class EyeUnit(val group: Node, val pupilPivot: Node, val radius: Float, val anchor: FloatArray, val outward: FloatArray, val right: FloatArray)
class FootUnit(val group: Node, val baseX: Float, val baseY: Float, val baseZ: Float, val phaseOffset: Float, val strideZ: Boolean, val strideSign: Float)
class WingUnit(val pivot: Node, val side: Float, val flapZ: Boolean, val baseAngle: Float)
class WheelUnit(val group: Node, val spinZ: Boolean, val spinDir: Float)

/** A built creature rig (cartoon.ts CartoonRig) plus the Filament objects it owns. */
class CartoonRig(
    val rig: Node,
    val bodyMesh: Node,
    val outlineMesh: Node,
    val faceGroup: Node?,
    val limbGroup: Node?,
    val wingGroup: Node?,
    val shadow: Node,
    val shadowBaseScaleX: Float,
    val shadowBaseScaleZ: Float,
    val bodyLift: Float,
    val eyes: List<EyeUnit>,
    val feet: List<FootUnit>,
    val wings: List<WingUnit>,
    val wheels: List<WheelUnit>,
    val bodyGeo: SharedGeo,
    val bodyMi: MaterialInstance,
    val bodyTex: Texture,
    val drawables: List<Drawable>,
    val aspect: Float,
    val maxZ: Float,
) {
    var outlineVisible = true
    var faceVisible = true
    var limbVisible = true
    var castShadowOn = true
    var nextBlinkAt = 0L
    var blinkT = 0f
    var doubleBlink = false

    fun destroy(r: SvRenderer) {
        for (d in drawables) r.destroyDrawable(d)
        r.destroySharedGeo(bodyGeo)
        r.engine.destroyMaterialInstance(bodyMi)
        r.destroyTexture(bodyTex)
    }
}

class LodThresholds(val outlineDistSq: Float, val faceDistSq: Float, val limbDistSq: Float, val shadowCastDistSq: Float)

object CartoonRigBuilder {
    fun build(
        r: SvRenderer,
        res: CartoonShared,
        data: Creation,
        inflated: Inflate.Result,
        texture: RgbaImage,
        nowMs: Long,
    ): CartoonRig {
        val anatomy = inflated.anatomy
        val living = CartoonKinds.isLiving(data.kind, data.behavior)
        val wantFeet = CartoonKinds.hasFeet(data.kind, data.behavior)
        val wantWings = CartoonKinds.hasWings(data.kind, data.behavior)
        val wantWheels = CartoonKinds.hasWheels(data.kind, data.behavior)
        val bodyLift = if (wantWheels) 0.10f else if (wantFeet) 0.055f else 0f
        val drawables = ArrayList<Drawable>()
        fun mesh(geo: SharedGeo, mi: MaterialInstance, cast: Boolean = false, name: String = ""): Node {
            val n = Node(name)
            val d = r.createDrawable(geo, mi, castShadows = cast, receiveShadows = false)
            drawables += d
            n.drawable = d
            return n
        }

        val rig = Node("rig")
        rig.setScale(data.size)
        val bodyGroup = Node("bodyGroup")
        bodyGroup.setPosition(0f, bodyLift, 0f)
        rig.add(bodyGroup)

        val tex = r.textureFromRgba(texture.width, texture.height, texture.data, srgb = true, mipmaps = true)
        val bodyMi = res.bodyMi(tex)
        val bodyGeo = r.createSharedGeo(inflated.mesh.toGeoData(false), lit = true, pad = 0.25f)
        val bodyMesh = mesh(bodyGeo, bodyMi, cast = true, name = "body")
        bodyMesh.tag = data.id
        val outlineMesh = mesh(bodyGeo, res.bodyOutlineMi, name = "outline")
        bodyGroup.add(bodyMesh, outlineMesh)

        val eyes = ArrayList<EyeUnit>()
        var faceGroup: Node? = null
        fun eye(x: Float, y: Float, z: Float, rotY: Float, radius: Float): EyeUnit {
            val g = Node("eye")
            g.setPosition(x, y, z)
            g.setRotation(0f, rotY, 0f)
            g.setScale(radius)
            val base = mesh(res.eyeBaseGeo, res.vertexBasicMi)
            val pupilPivot = Node("pupilPivot")
            pupilPivot.add(mesh(res.eyePupilGeo, res.vertexBasicMi))
            g.add(base, pupilPivot)
            val c = cos(rotY)
            val s = sin(rotY)
            return EyeUnit(g, pupilPivot, radius, floatArrayOf(x, y + bodyLift, z), floatArrayOf(s, 0f, c), floatArrayOf(c, 0f, -s))
        }
        fun cheek(x: Float, y: Float, z: Float, rotY: Float, radius: Float): Node {
            val n = mesh(res.lowSphereGeo, res.cheekMi)
            n.setPosition(x, y, z)
            n.setRotation(0f, rotY, 0f)
            n.setScale(radius * 0.85f, radius * 0.48f, radius * 0.28f)
            return n
        }
        if (living && data.googlyEyes != false) {
            val fg = Node("face")
            faceGroup = fg
            bodyGroup.add(fg)
            if (data.facing == "front") {
                val l = anatomy.frontLeft
                val rr = anatomy.frontRight
                val radius = anatomy.frontRadius
                val eL = eye(l.x, l.y, l.z + radius * 0.12f, -0.08f, radius)
                val eR = eye(rr.x, rr.y, rr.z + radius * 0.12f, 0.08f, radius)
                fg.add(eL.group, eR.group)
                eyes += eL; eyes += eR
                val cheekY = max(0.18f, l.y - radius * 1.15f)
                val off = radius * 0.55f
                fg.add(
                    cheek(l.x - off, cheekY, l.z * 0.92f + radius * 0.06f, -0.22f, radius),
                    cheek(rr.x + off, cheekY, rr.z * 0.92f + radius * 0.06f, 0.22f, radius),
                )
            } else {
                val dir = if (data.facing == "right") 1f else -1f
                val se = if (data.facing == "right") anatomy.sideRight else anatomy.sideLeft
                val rad = se.radius
                val rotFront = dir * 0.24f
                val rotBack = PI.toFloat() - dir * 0.24f
                val ePos = eye(se.x, se.y, se.z + rad * 0.12f, rotFront, rad)
                val eNeg = eye(se.x, se.y, -se.z - rad * 0.12f, rotBack, rad)
                fg.add(ePos.group, eNeg.group)
                eyes += ePos; eyes += eNeg
                val cheekY = max(0.18f, se.y - rad * 1.12f)
                val cheekX = se.x - dir * rad * 0.38f
                fg.add(
                    cheek(cheekX, cheekY, se.z * 0.94f + rad * 0.05f, rotFront * 0.6f, rad),
                    cheek(cheekX, cheekY, -se.z * 0.94f - rad * 0.05f, PI.toFloat() - rotFront * 0.6f, rad),
                )
            }
        }

        val feet = ArrayList<FootUnit>()
        var limbGroup: Node? = null
        fun foot(mi: MaterialInstance, front: Boolean): Node {
            val g = Node("foot")
            val nub = mesh(res.sphereGeo, mi)
            val rim = mesh(res.sphereGeo, res.outlineMi)
            if (front) {
                nub.setScale(0.068f, 0.048f, 0.092f)
                rim.setScale(0.068f * 1.14f, 0.048f * 1.14f, 0.092f * 1.14f)
            } else {
                nub.setScale(0.092f, 0.048f, 0.068f)
                rim.setScale(0.092f * 1.14f, 0.048f * 1.14f, 0.068f * 1.14f)
            }
            g.add(nub, rim)
            return g
        }
        if (wantFeet) {
            val lg = Node("limbs")
            limbGroup = lg
            rig.add(lg)
            val footMi = res.toyMis[CartoonShared.pickPaletteIndex(anatomy.dominantRgb, true)]
            val footY = 0.046f
            if (data.facing == "front") {
                val span = max(0.085f, min(0.22f, anatomy.bottomWidth * 0.28f))
                val cx = anatomy.bottomCenterX
                val fL = foot(footMi, true)
                val fR = foot(footMi, true)
                fL.setPosition(cx - span, footY, 0.02f)
                fR.setPosition(cx + span, footY, 0.02f)
                lg.add(fL, fR)
                feet += FootUnit(fL, cx - span, footY, 0.02f, 0f, true, 1f)
                feet += FootUnit(fR, cx + span, footY, 0.02f, PI.toFloat(), true, 1f)
            } else {
                val dir = if (data.facing == "right") 1f else -1f
                val cx = anatomy.bottomCenterX
                val spreadZ = max(0.06f, min(0.11f, anatomy.bottomZ * 0.55f))
                if (anatomy.width > 1.15f) {
                    val spreadX = max(0.14f, min(0.32f, anatomy.bottomWidth * 0.30f))
                    val coords = listOf(
                        Triple(cx + dir * spreadX, spreadZ, 0f),
                        Triple(cx + dir * spreadX, -spreadZ, PI.toFloat()),
                        Triple(cx - dir * spreadX, spreadZ, PI.toFloat()),
                        Triple(cx - dir * spreadX, -spreadZ, 0f),
                    )
                    for ((fx, fz, po) in coords) {
                        val f = foot(footMi, false)
                        f.setPosition(fx, footY, fz)
                        lg.add(f)
                        feet += FootUnit(f, fx, footY, fz, po, false, dir)
                    }
                } else {
                    val f1 = foot(footMi, false)
                    val f2 = foot(footMi, false)
                    f1.setPosition(cx + dir * 0.02f, footY, spreadZ)
                    f2.setPosition(cx + dir * 0.02f, footY, -spreadZ)
                    lg.add(f1, f2)
                    feet += FootUnit(f1, cx + dir * 0.02f, footY, spreadZ, 0f, false, dir)
                    feet += FootUnit(f2, cx + dir * 0.02f, footY, -spreadZ, PI.toFloat(), false, dir)
                }
            }
        }

        val wings = ArrayList<WingUnit>()
        var wingGroup: Node? = null
        if (wantWings) {
            val wg = Node("wings")
            wingGroup = wg
            bodyGroup.add(wg)
            val wingMi = res.wingMis[CartoonShared.pickPaletteIndex(anatomy.dominantRgb, false)]
            for (side in floatArrayOf(-1f, 1f)) {
                val pivot = Node("wingPivot")
                val blade = mesh(res.sphereGeo, wingMi)
                val rim = mesh(res.sphereGeo, res.outlineMi)
                if (data.facing == "front") {
                    val anchorX = if (side < 0) anatomy.midMinX + 0.02f else anatomy.midMaxX - 0.02f
                    pivot.setPosition(anchorX, anatomy.midY, -anatomy.midZ * 0.15f)
                    blade.setScale(0.16f, 0.08f, 0.036f)
                    blade.setPosition(side * 0.125f, 0f, 0f)
                    rim.setScale(0.16f * 1.13f, 0.08f * 1.16f, 0.036f * 1.25f)
                    rim.setPosition(side * 0.125f, 0f, 0f)
                    wings += WingUnit(pivot, side, true, side * 0.15f)
                } else {
                    pivot.setPosition(anatomy.midCenterX, anatomy.midY, side * (anatomy.midZ * 0.78f))
                    blade.setScale(0.105f, 0.042f, 0.165f)
                    blade.setPosition(0f, 0f, side * 0.125f)
                    rim.setScale(0.105f * 1.15f, 0.042f * 1.22f, 0.165f * 1.13f)
                    rim.setPosition(0f, 0f, side * 0.125f)
                    wings += WingUnit(pivot, side, false, -side * 0.18f)
                }
                pivot.add(blade, rim)
                wg.add(pivot)
            }
        }

        val wheels = ArrayList<WheelUnit>()
        if (wantWheels) {
            val lg = limbGroup ?: Node("limbs").also { limbGroup = it; rig.add(it) }
            val wheelR = 0.14f
            fun wheel(faceAlongX: Boolean): Node {
                val g = Node("wheel")
                val m = mesh(res.wheelGeo, res.wheelMi)
                if (faceAlongX) m.setRotation(0f, (PI / 2).toFloat(), 0f)
                m.setScale(wheelR)
                g.add(m)
                return g
            }
            if (data.facing == "front") {
                val wx = max(0.28f, anatomy.bottomWidth * 0.48f)
                val wz = max(0.08f, anatomy.bottomZ * 0.45f)
                for (sx in floatArrayOf(-1f, 1f)) {
                    val w = wheel(true)
                    w.setPosition(anatomy.bottomCenterX + sx * wx, wheelR, wz * 0.2f)
                    lg.add(w)
                    wheels += WheelUnit(w, false, 1f)
                }
            } else {
                val spanX = max(0.22f, min(0.48f, anatomy.bottomWidth * 0.34f))
                val wz = max(0.13f, anatomy.bottomZ * 0.92f + 0.025f)
                val spinDir = if (data.facing == "right") -1f else 1f
                for (sx in floatArrayOf(-1f, 1f)) for (sz in floatArrayOf(-1f, 1f)) {
                    val w = wheel(false)
                    w.setPosition(anatomy.bottomCenterX + sx * spanX, wheelR, sz * wz)
                    lg.add(w)
                    wheels += WheelUnit(w, true, spinDir)
                }
            }
        }

        val isFlyer = data.behavior == "flyer"
        val shadow = mesh(res.shadowGeo, if (isFlyer) res.flyerShadowMi else res.shadowMi, name = "shadow")
        val sbx = max(0.7f, anatomy.width * 1.15f) * data.size
        val sbz = max(0.65f, max(anatomy.maxZ * 3.8f, anatomy.width * 0.75f)) * data.size
        shadow.setScale(sbx, 1f, sbz)
        shadow.setPosition(0f, 0.028f, 0f)

        return CartoonRig(
            rig, bodyMesh, outlineMesh, faceGroup, limbGroup, wingGroup, shadow, sbx, sbz, bodyLift,
            eyes, feet, wings, wheels, bodyGeo, bodyMi, tex, drawables, inflated.aspect, anatomy.maxZ,
        ).also { it.nextBlinkAt = nowMs + 1800 + (Math.random() * 3500).toLong() }
    }

    fun applyLod(r: SvRenderer, c: CartoonRig, distSq: Float, lod: LodThresholds) {
        val showOutline = distSq < lod.outlineDistSq
        if (showOutline != c.outlineVisible) {
            c.outlineVisible = showOutline
            c.outlineMesh.visible = showOutline
        }
        val showFace = distSq < lod.faceDistSq
        if (showFace != c.faceVisible) {
            c.faceVisible = showFace
            c.faceGroup?.visible = showFace
        }
        val showLimb = distSq < lod.limbDistSq
        if (showLimb != c.limbVisible) {
            c.limbVisible = showLimb
            c.limbGroup?.visible = showLimb
            c.wingGroup?.visible = showLimb
        }
        val cast = lod.shadowCastDistSq > 0 && distSq < lod.shadowCastDistSq
        if (cast != c.castShadowOn) {
            c.castShadowOn = cast
            (c.bodyMesh.drawable as? Drawable)?.let { r.setCastShadows(it, cast) }
        }
    }

    private val inv = FloatArray(16)
    private val local = FloatArray(3)

    /** animateCartoonRig(): blinking, pupil tracking, feet, wings, wheels. */
    fun animate(
        c: CartoonRig, dt: Float, t: Float, nowMs: Long, phase: Float, moving: Float,
        hopping: Boolean, hopFrac: Float, playerX: Float, playerY: Float, playerZ: Float,
        distSq: Float, size: Float, wheelSpeed: Float,
    ) {
        if (c.faceVisible && c.eyes.isNotEmpty()) {
            if (c.blinkT > 0) {
                c.blinkT = max(0f, c.blinkT - dt * 6.5f)
                if (c.blinkT == 0f && c.doubleBlink) {
                    c.doubleBlink = false
                    c.blinkT = 1f
                }
            } else if (nowMs >= c.nextBlinkAt) {
                c.blinkT = 1f
                c.doubleBlink = Math.random() < 0.22
                c.nextBlinkAt = nowMs + 2400 + (Math.random() * 3800).toLong()
            }
            val blinkClose = if (c.blinkT > 0) sin(c.blinkT * PI.toFloat()) else 0f
            val eyeScaleY = 1 - blinkClose * 0.92f

            var track = false
            if (distSq < 121f) {
                // rig.matrixWorld is from the previous frame's update; good enough for gaze.
                Mat4.invert(c.rig.world, inv)
                Mat4.transformPoint(inv, playerX, playerY + 1.15f, playerZ, local)
                track = true
            }
            val lerpK = min(1f, dt * 8)
            val idleX = sin(t * 0.7f + phase) * 0.08f
            val idleY = sin(t * 0.45f + phase * 1.7f) * 0.05f
            for (e in c.eyes) {
                e.group.setScale(e.radius, e.radius * eyeScaleY, e.radius)
                var tx = idleX
                var ty = idleY
                if (track) {
                    var vx = local[0] - e.anchor[0]
                    var vy = local[1] - e.anchor[1]
                    var vz = local[2] - e.anchor[2]
                    val len = sqrt(vx * vx + vy * vy + vz * vz)
                    if (len > 1e-3f) {
                        vx /= len; vy /= len; vz /= len
                        val frontness = vx * e.outward[0] + vy * e.outward[1] + vz * e.outward[2]
                        if (frontness > -0.25f) {
                            tx = (vx * e.right[0] + vy * e.right[1] + vz * e.right[2]) * 0.34f
                            tx = tx.coerceIn(-0.26f, 0.26f)
                            ty = (vy * 0.28f).coerceIn(-0.22f, 0.22f)
                        }
                    }
                }
                val p = e.pupilPivot.position
                p[0] += (tx - p[0]) * lerpK
                p[1] += (ty - p[1]) * lerpK
                e.pupilPivot.setRotation(-p[1] * 0.45f, p[0] * 0.45f, 0f)
            }
        }
        if (!c.limbVisible) return
        if (c.feet.isNotEmpty()) {
            val walk = t * 9.5f + phase
            for (f in c.feet) {
                if (hopping) {
                    val air = sin(hopFrac * PI.toFloat())
                    f.group.setPosition(f.baseX, f.baseY - air * 0.025f, f.baseZ)
                    if (f.strideZ) f.group.setRotation(air * 0.35f, 0f, 0f) else f.group.setRotation(0f, 0f, -air * 0.35f)
                } else if (moving > 0.01f) {
                    val s = sin(walk + f.phaseOffset)
                    val lift = max(0f, cos(walk + f.phaseOffset)) * 0.055f * moving
                    val stride = s * 0.085f * moving * f.strideSign
                    if (f.strideZ) {
                        f.group.setPosition(f.baseX, f.baseY + lift, f.baseZ + stride)
                        f.group.setRotation(-s * 0.32f * moving * f.strideSign, 0f, 0f)
                    } else {
                        f.group.setPosition(f.baseX + stride, f.baseY + lift, f.baseZ)
                        f.group.setRotation(0f, 0f, s * 0.32f * moving * f.strideSign)
                    }
                } else {
                    f.group.setPosition(f.baseX, f.baseY, f.baseZ)
                    f.group.setRotation(0f, 0f, 0f)
                }
            }
        }
        if (c.wings.isNotEmpty()) {
            val flap = sin(t * 15.5f + phase) * 0.68f
            for (w in c.wings) {
                if (w.flapZ) w.pivot.rotation[2] = w.baseAngle + w.side * flap
                else w.pivot.rotation[0] = w.baseAngle + w.side * flap
            }
        }
        if (c.wheels.isNotEmpty() && wheelSpeed > 0) {
            val wheelR = 0.14f * max(0.5f, size)
            val dA = wheelSpeed * dt / wheelR
            for (w in c.wheels) {
                if (w.spinZ) w.group.rotation[2] += dA * w.spinDir else w.group.rotation[0] += dA * w.spinDir
            }
        }
    }
}

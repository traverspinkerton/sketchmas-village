package app.sketchvillage.android.assets

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Style preset (manifest.presets[style]; same fields as `StylePreset` in src/graphics.ts). */
data class StylePreset(
    val styleAmount: Float,
    val rimStrength: Float,
    val grainStrength: Float,
    val aoStrength: Float,
    val wrapStrength: Float,
    val windStrength: Float,
    val gouacheStrength: Float,
    val hatchStrength: Float,
    val envIntensity: Float,
    val exposure: Float,
    val usePost: Boolean,
    val bloomStrength: Float,
    val bloomRadius: Float,
    val bloomThreshold: Float,
    val inkStrength: Float,
    val inkThickness: Float,
    val inkDetailStrength: Float,
    val tiltShiftStrength: Float,
    val tiltShiftFocusY: Float,
    val tiltShiftBand: Float,
    val vignetteStrength: Float,
    val paperGrain: Float,
    val saturation: Float,
    val warmth: Float,
    val shadowLift: Float,
) {
    companion object {
        fun parse(o: JsonObject) = StylePreset(
            styleAmount = o.float("styleAmount"),
            rimStrength = o.float("rimStrength"),
            grainStrength = o.float("grainStrength"),
            aoStrength = o.float("aoStrength"),
            wrapStrength = o.float("wrapStrength"),
            windStrength = o.float("windStrength"),
            gouacheStrength = o.float("gouacheStrength"),
            hatchStrength = o.float("hatchStrength"),
            envIntensity = o.float("envIntensity"),
            exposure = o.float("exposure"),
            usePost = o.bool("usePost"),
            bloomStrength = o.float("bloomStrength"),
            bloomRadius = o.float("bloomRadius"),
            bloomThreshold = o.float("bloomThreshold"),
            inkStrength = o.float("inkStrength"),
            inkThickness = o.float("inkThickness"),
            inkDetailStrength = o.float("inkDetailStrength"),
            tiltShiftStrength = o.float("tiltShiftStrength"),
            tiltShiftFocusY = o.float("tiltShiftFocusY"),
            tiltShiftBand = o.float("tiltShiftBand"),
            vignetteStrength = o.float("vignetteStrength"),
            paperGrain = o.float("paperGrain"),
            saturation = o.float("saturation"),
            warmth = o.float("warmth"),
            shadowLift = o.float("shadowLift"),
        )
    }
}

data class StyleMeta(val id: String, val label: String, val emoji: String, val tagline: String)
data class Swatch(val hex: String, val label: String)

class Manifest(
    val themes: List<String>,
    val characters: List<String>,
    val scarfSwatches: List<Swatch>,
    val styles: List<StyleMeta>,
    val presets: Map<String, StylePreset>,
) {
    companion object {
        fun parse(text: String): Manifest {
            val o = Json.parseToJsonElement(text).jsonObject
            return Manifest(
                themes = o["themes"]!!.jsonArray.map { it.jsonPrimitive.content },
                characters = o["characters"]!!.jsonArray.map { it.jsonPrimitive.content },
                scarfSwatches = o["scarfSwatches"]!!.jsonArray.map { val s = it.jsonObject; Swatch(s.str("hex"), s.str("label")) },
                styles = o["styles"]!!.jsonArray.map {
                    val s = it.jsonObject
                    StyleMeta(s.str("id"), s.str("label"), s.str("emoji"), s.str("tagline"))
                },
                presets = o["presets"]!!.jsonObject.mapValues { StylePreset.parse(it.value.jsonObject) },
            )
        }
    }
}

/** Theme constants pushed into every runtime-built sv_clay instance. */
class Lighting(val vec3: Map<String, FloatArray>, val fogNear: Float, val fogFar: Float) {
    operator fun get(name: String): FloatArray = vec3[name] ?: floatArrayOf(0f, 0f, 0f)

    companion object {
        val CLAY_KEYS = listOf(
            "rimColor", "shadowTint", "inkColor", "fogColor", "hemiSky", "hemiGround",
            "sunRadiance", "sunDir", "bounceRadiance", "bounceDir", "envTop", "envHorizon", "envGround",
        )
    }
}

data class Collider(val x: Float, val z: Float, val r: Float)

/** The Theme object from src/theme.ts (the subset the app uses). */
data class ThemeInfo(
    val id: String,
    val label: String,
    val holiday: String,
    val title: String,
    val tagline: String,
    val skyTop: String,
    val skyHorizon: String,
    val skyBottom: String,
    val fog: String,
    val ground: String,
    val accents: List<String>,
    val hat: String,
    val snowCaps: Boolean,
    val particles: String,
    val music: String?,
)

class ThemeData(
    val id: String,
    val hat: String,
    val world: String,
    val characters: Map<String, String>,
    val clearColor: String,
    val lighting: Lighting,
    val colliders: List<Collider>,
    val worldRadius: Float,
    val pond: Collider,
    val theme: ThemeInfo,
) {
    companion object {
        fun parse(text: String): ThemeData {
            val o = Json.parseToJsonElement(text).jsonObject
            val l = o.obj("lighting")!!
            val vec = LinkedHashMap<String, FloatArray>()
            for ((k, v) in l) if (k != "fogNear" && k != "fogFar") vec[k] = v.floats()
            val t = o.obj("theme")!!
            val sky = t.obj("sky")!!
            val pond = o.obj("pond")!!
            return ThemeData(
                id = o.str("id"),
                hat = o.str("hat"),
                world = o.str("world"),
                characters = o.obj("characters")!!.mapValues { it.value.jsonPrimitive.content },
                clearColor = o.str("clearColor"),
                lighting = Lighting(vec, l.float("fogNear"), l.float("fogFar")),
                colliders = o["colliders"]!!.jsonArray.map { val c = it.jsonObject; Collider(c.float("x"), c.float("z"), c.float("r")) },
                worldRadius = o.float("worldRadius"),
                pond = Collider(pond.float("x"), pond.float("z"), pond.float("r")),
                theme = ThemeInfo(
                    id = t.str("id"),
                    label = t.str("label"),
                    holiday = t.str("holiday"),
                    title = t.strOrNull("title") ?: "Sketch Village",
                    tagline = t.strOrNull("tagline") ?: "",
                    skyTop = sky.str("top"),
                    skyHorizon = sky.str("horizon"),
                    skyBottom = sky.str("bottom"),
                    fog = t.str("fog"),
                    ground = t.str("ground"),
                    accents = t.arr("accents")?.map { it.jsonPrimitive.content } ?: emptyList(),
                    hat = t.str("hat"),
                    snowCaps = t.bool("snowCaps"),
                    particles = t.strOrNull("particles") ?: "none",
                    music = t.strOrNull("music"),
                ),
            )
        }
    }
}

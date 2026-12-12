package app.sketchvillage.android.net

import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.buildClassSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonEncoder
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.put
import java.security.SecureRandom
import java.text.Normalizer
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** A point on the cutout image, 0-1000 of its width and height from the top left. */
data class RigPoint(val x: Float, val y: Float)

data class RigBone(val from: RigPoint, val to: RigPoint)

data class RigSpot(val c: RigPoint, val w: Float, val h: Float)

data class RigMouth(val c: RigPoint, val w: Float, val h: Float, val open: Boolean = false)

/** Where the moving parts of a drawing are, so it can walk, wave, blink and talk. */
@Serializable(with = SafeRigSerializer::class)
data class Rig(
    val eyes: List<RigSpot> = emptyList(),
    val mouth: RigMouth? = null,
    val neck: RigPoint? = null,
    val arms: List<RigBone> = emptyList(),
    val legs: List<RigBone> = emptyList(),
    val wings: List<RigBone> = emptyList(),
    val tails: List<RigBone> = emptyList(),
    val floppy: List<RigBone> = emptyList(),
) {
    companion object {
        fun empty() = Rig()
    }
}

/**
 * Decodes and sanitizes [Rig] data safely from arbitrary/partial JSON, matching
 * `sanitizeRig()` in `src/shared.ts`. Never throws on missing or malformed fields.
 */
object RigSanitizer {
    private fun rigNumber(el: JsonElement?, maxVal: Double = 1000.0): Float? {
        if (el == null || el is JsonNull || el !is JsonPrimitive) return null
        val n = el.doubleOrNull ?: return null
        if (!n.isFinite()) return null
        return max(0.0, min(maxVal, n)).roundToInt().toFloat()
    }

    private fun rigPoint(el: JsonElement?): RigPoint? {
        val arr = el as? JsonArray ?: return null
        if (arr.size < 2) return null
        val x = rigNumber(arr[0]) ?: return null
        val y = rigNumber(arr[1]) ?: return null
        return RigPoint(x, y)
    }

    private fun rigSpot(el: JsonElement?): RigSpot? {
        val obj = el as? JsonObject ?: return null
        val c = rigPoint(obj["c"]) ?: return null
        val w = rigNumber(obj["w"]) ?: return null
        val h = rigNumber(obj["h"]) ?: return null
        return if (w > 0f && h > 0f) RigSpot(c, w, h) else null
    }

    private fun rigBones(el: JsonElement?, maxCount: Int): List<RigBone> {
        val arr = el as? JsonArray ?: return emptyList()
        val out = ArrayList<RigBone>(min(arr.size, maxCount))
        for (item in arr) {
            val obj = item as? JsonObject ?: continue
            val from = rigPoint(obj["from"]) ?: continue
            val to = rigPoint(obj["to"]) ?: continue
            if (hypot((to.x - from.x).toDouble(), (to.y - from.y).toDouble()) > 12.0) {
                out.add(RigBone(from, to))
            }
            if (out.size >= maxCount) break
        }
        return out
    }

    fun sanitize(raw: JsonElement?): Rig? {
        val obj = raw as? JsonObject ?: return null
        val eyesArr = obj["eyes"] as? JsonArray
        val eyes = eyesArr?.take(6)?.mapNotNull { rigSpot(it) } ?: emptyList()
        val mouthObj = obj["mouth"] as? JsonObject
        val mouthSpot = rigSpot(mouthObj)
        val mouth = if (mouthSpot != null) {
            val open = (mouthObj?.get("open") as? JsonPrimitive)?.booleanOrNull == true
            RigMouth(mouthSpot.c, mouthSpot.w, mouthSpot.h, open)
        } else null
        return Rig(
            eyes = eyes,
            mouth = mouth,
            neck = rigPoint(obj["neck"]),
            arms = rigBones(obj["arms"], 6),
            legs = rigBones(obj["legs"], 8),
            wings = rigBones(obj["wings"], 4),
            tails = rigBones(obj["tails"], 3),
            floppy = rigBones(obj["floppy"], 8),
        )
    }

    fun toJson(rig: Rig): JsonObject {
        fun pt(p: RigPoint) = buildJsonArray { add(JsonPrimitive(p.x)); add(JsonPrimitive(p.y)) }
        fun spot(s: RigSpot) = buildJsonObject {
            put("c", pt(s.c))
            put("w", s.w)
            put("h", s.h)
        }
        fun bones(list: List<RigBone>) = buildJsonArray {
            for (b in list) add(buildJsonObject { put("from", pt(b.from)); put("to", pt(b.to)) })
        }
        return buildJsonObject {
            put("eyes", buildJsonArray { for (e in rig.eyes) add(spot(e)) })
            put(
                "mouth",
                rig.mouth?.let { m ->
                    buildJsonObject {
                        put("c", pt(m.c))
                        put("w", m.w)
                        put("h", m.h)
                        put("open", m.open)
                    }
                } ?: JsonNull,
            )
            put("neck", rig.neck?.let { pt(it) } ?: JsonNull)
            put("arms", bones(rig.arms))
            put("legs", bones(rig.legs))
            put("wings", bones(rig.wings))
            put("tails", bones(rig.tails))
            put("floppy", bones(rig.floppy))
        }
    }
}

object SafeRigSerializer : KSerializer<Rig> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("Rig")

    override fun deserialize(decoder: Decoder): Rig {
        val el = (decoder as JsonDecoder).decodeJsonElement()
        return RigSanitizer.sanitize(el) ?: Rig.empty()
    }

    override fun serialize(encoder: Encoder, value: Rig) {
        (encoder as JsonEncoder).encodeJsonElement(RigSanitizer.toJson(value))
    }
}

/** Nullable Rig serializer that returns null on JSON null or non-object values (arrays, strings, numbers). */
object NullableSafeRigSerializer : KSerializer<Rig?> {
    override val descriptor: SerialDescriptor = buildClassSerialDescriptor("NullableRig")

    override fun deserialize(decoder: Decoder): Rig? {
        val el = (decoder as JsonDecoder).decodeJsonElement()
        return RigSanitizer.sanitize(el)
    }

    override fun serialize(encoder: Encoder, value: Rig?) {
        val enc = encoder as JsonEncoder
        if (value == null) enc.encodeJsonElement(JsonNull)
        else enc.encodeJsonElement(RigSanitizer.toJson(value))
    }
}

/** Mirrors src/shared.ts. */
@Serializable
data class Creation(
    val id: String,
    val name: String,
    val kind: String,
    val behavior: String = "walker",
    val facing: String = "front",
    val size: Float = 1.2f,
    val greeting: String = "",
    val artist: String? = null,
    val x: Float = 0f,
    val z: Float = 0f,
    var aspect: Float = 1f,
    val createdAt: Long = 0,
    val googlyEyes: Boolean? = null,
    @Serializable(with = NullableSafeRigSerializer::class)
    val rig: Rig? = null,
)

/** Someone (or something) the server spotted in a photo of a drawing (src/net.ts Subject). */
@Serializable
data class Subject(
    val kind: String = "doodle friend",
    val role: String = "star",
    val box: List<Float> = listOf(0f, 0f, 1000f, 1000f),
    val look: String = "",
    val hidden: String = "",
    val name: String = "",
    val greeting: String = "",
    val behavior: String = "walker",
    val size: Float = 1.2f,
    val alive: Boolean = true,
    val scribble: Boolean = false,
)

/** One lifted character returned by POST /lift (src/net.ts Lifted). */
@Serializable
data class Lifted(
    val image: String,
    val faithful: Float? = null,
    val facing: String = "front",
    @Serializable(with = NullableSafeRigSerializer::class)
    val rig: Rig? = null,
)

/** Identity field sent to POST /creations when /look succeeded (src/magic.ts Newcomer.identity). */
@Serializable
data class NewcomerIdentity(
    val kind: String,
    val name: String,
    val greeting: String,
    val behavior: String,
    val size: Float,
    val alive: Boolean,
    val facing: String,
    val hasEyes: Boolean,
)

@Serializable
data class ThemeSettings(
    val preset: String = "christmas",
    val skyTop: String? = null,
    val ground: String? = null,
    val accent: String? = null,
    val particles: String? = null,
)

@Serializable
data class WorldInfo(
    val id: String,
    val name: String = "",
    val theme: ThemeSettings = ThemeSettings(),
    val locked: Boolean = false,
    val exists: Boolean = true,
    val createdAt: Long? = null,
)

@Serializable
data class PlayerState(
    val id: String,
    val color: String = "#e63946",
    val character: String? = null,
    val x: Float = 0f,
    val z: Float = 0f,
    val ry: Float = 0f,
    val moving: Boolean = false,
)

/** ServerMessage union, decoded by hand from the `t` field. */
@Serializable
data class ServerMessage(
    val t: String,
    val gesture: Gesture? = null,
    val you: String? = null,
    val color: String? = null,
    val players: List<PlayerState>? = null,
    val creation: Creation? = null,
    val id: String? = null,
    val p: PlayerState? = null,
    val name: String? = null,
    val theme: ThemeSettings? = null,
    val locked: Boolean? = null,
    val themeChanged: Boolean? = null,
    val authChanged: Boolean? = null,
)

@Serializable
data class Gesture(val action: String, val drawing: String? = null)

@Serializable
data class GestureMessage(val gesture: Gesture, val t: String = "gesture")

@Serializable
data class MoveMessage(
    val t: String = "move",
    val x: Float,
    val z: Float,
    val ry: Float,
    val moving: Boolean,
    val character: String? = null,
    val color: String? = null,
)

val SvJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
    coerceInputValues = true
}

object Village {
    val CHARACTER_IDS = listOf("penguin", "bunny", "bear", "fox", "cat", "frog")
    val THEME_IDS = listOf("christmas", "winter", "spring", "summer", "autumn", "halloween")
    val WORLD_ID_RE = Regex("^[a-z0-9][a-z0-9-]{2,39}$")
    const val MAX_IMAGE_BYTES = 1_500_000
    const val MAX_ARTIST_LENGTH = 24
    const val MAX_VILLAGE_NAME_LENGTH = 40
    const val MAX_PASSWORD_LENGTH = 128
    private const val CODE_CHARS = "abcdefghjkmnpqrstuvwxyz23456789"
    private val rng = SecureRandom()

    fun sanitizeCharacter(raw: String?): String = if (raw != null && raw in CHARACTER_IDS) raw else "penguin"

    /** cleanName(): plain, short, single-line text. */
    fun cleanName(raw: String, max: Int = MAX_ARTIST_LENGTH): String =
        raw.replace(Regex("[\\u0000-\\u001f<>{}\"`\\\\]"), "").replace(Regex("\\s+"), " ").trim().take(max)

    /** makeVillageCode(): slug of the name plus a 4-char random suffix. */
    fun makeVillageCode(name: String, random: (Int) -> Int = { rng.nextInt(256) }): String {
        val slug = Normalizer.normalize(name.lowercase(), Normalizer.Form.NFKD)
            .replace(Regex("[\\u0300-\\u036f]"), "")
            .replace(Regex("[^a-z0-9]+"), "-")
            .replace(Regex("^-+|-+$"), "")
            .take(28)
            .replace(Regex("-+$"), "")
        val base = if (slug.length >= 2) slug else "village"
        val suffix = buildString { repeat(4) { append(CODE_CHARS[random(it) % CODE_CHARS.length]) } }
        return "$base-$suffix"
    }

    /** extractVillageCode(): accepts a bare code or any link containing /w/<code>. */
    fun extractVillageCode(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val fromUrl = Regex("/w/([a-z0-9-]+)", RegexOption.IGNORE_CASE).find(trimmed)?.groupValues?.get(1)
        val candidate = (fromUrl ?: trimmed).lowercase()
        return if (WORLD_ID_RE.matches(candidate)) candidate else null
    }
}

package app.sketchvillage.android.net

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.SecureRandom
import java.text.Normalizer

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

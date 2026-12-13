package app.sketchvillage.android.net

import android.content.Context
import app.sketchvillage.android.game.TrailProgress
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer

@Serializable
data class RecentVillage(val code: String, val name: String, val theme: String, val visitedAt: Long)

/** Local storage: per-village tokens, recent villages, and the player's look. */
class Prefs(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("sketch-village", Context.MODE_PRIVATE)

    fun token(world: String): String? = sp.getString("village-token:$world", null)
    fun setToken(world: String, token: String?) {
        sp.edit().apply { if (token == null) remove("village-token:$world") else putString("village-token:$world", token) }.apply()
    }

    var character: String
        get() = Village.sanitizeCharacter(sp.getString("character", null))
        set(v) = sp.edit().putString("character", v).apply()

    var scarf: String?
        get() = sp.getString("scarf", null)
        set(v) = sp.edit().putString("scarf", v).apply()

    init {
        // Earlier builds remembered an optional artist name across villages.
        if (sp.contains("artist")) sp.edit().remove("artist").apply()
    }

    var style: String?
        get() = sp.getString("graphics-style", null)
        set(v) = sp.edit().putString("graphics-style", v).apply()

    var tier: String?
        get() = sp.getString("quality-tier", null)
        set(v) = sp.edit().putString("quality-tier", v).apply()

    /** Debug: "VULKAN" (default, falls back automatically) or "OPENGL". */
    var backend: String?
        get() = sp.getString("backend", null)
        set(v) = sp.edit().putString("backend", v).apply()

    var muted: Boolean
        get() = sp.getBoolean("muted", false)
        set(v) = sp.edit().putBoolean("muted", v).apply()

    fun trail(code: String): TrailProgress {
        val key = "star-trail-v1:$code"
        return TrailProgress(sp.getInt(key, 0), sp.getLong("$key:best", 0L), sp.getBoolean("$key:companion", true))
    }

    fun saveTrail(code: String, progress: TrailProgress) {
        val key = "star-trail-v1:$code"
        sp.edit().putInt(key, progress.stars).putLong("$key:best", progress.bestMs)
            .putBoolean("$key:companion", progress.equipped).apply()
    }

    fun recents(): List<RecentVillage> = runCatching {
        SvJson.decodeFromString(ListSerializer(RecentVillage.serializer()), sp.getString("recent", "[]") ?: "[]")
    }.getOrDefault(emptyList()).sortedByDescending { it.visitedAt }

    fun remember(code: String, name: String, theme: String) {
        val list = recents().filter { it.code != code }.toMutableList()
        list.add(0, RecentVillage(code, name, theme, System.currentTimeMillis()))
        sp.edit().putString("recent", SvJson.encodeToString(ListSerializer(RecentVillage.serializer()), list.take(8))).apply()
    }

    fun forget(code: String) {
        val list = recents().filter { it.code != code }
        sp.edit().putString("recent", SvJson.encodeToString(ListSerializer(RecentVillage.serializer()), list)).apply()
    }
}

package app.sketchvillage.android.assets

import android.content.Context

/**
 * Reads the shared/ assets packaged into the APK (see app/build.gradle.kts
 * sourceSets) and caches parsed results. Parsing is thread-safe so it can run
 * off the main thread; Filament objects are created later on the main thread.
 */
class AssetStore(context: Context) {
    private val am = context.applicationContext.assets
    private val themes = HashMap<String, ThemeData>()
    private val assets = HashMap<String, SvAsset>()

    val manifest: Manifest by lazy { Manifest.parse(text("manifest.json")) }

    fun text(path: String): String = am.open(path).use { it.readBytes().toString(Charsets.UTF_8) }
    fun bytes(path: String): ByteArray = am.open(path).use { it.readBytes() }

    @Synchronized
    fun theme(id: String): ThemeData = themes.getOrPut(id) {
        val safe = if (manifest.themes.contains("themes/$id.json")) id else "christmas"
        ThemeData.parse(text("themes/$safe.json"))
    }

    @Synchronized
    fun asset(path: String): SvAsset = assets.getOrPut(path) { SvAsset.load(bytes(path)) }

    fun characterPath(theme: ThemeData, character: String): String =
        theme.characters[character] ?: theme.characters["penguin"] ?: "characters/penguin-${theme.hat}.glb"
}

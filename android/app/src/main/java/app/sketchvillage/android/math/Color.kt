package app.sketchvillage.android.math

import kotlin.math.pow

/** Colour helpers that match three.js' colour management (hex strings are sRGB, math is linear). */
object ColorUtil {
    fun srgbToLinear(c: Float): Float =
        if (c < 0.04045f) c * 0.0773993808f else (c * 0.9478672986f + 0.0521327014f).toDouble().pow(2.4).toFloat()

    fun linearToSrgb(c: Float): Float =
        if (c < 0.0031308f) c * 12.92f else (1.055f * c.toDouble().pow(0.41666).toFloat() - 0.055f)

    /** "#rrggbb" -> sRGB components 0..1. */
    fun hexToSrgb(hex: String): FloatArray {
        val h = hex.trim().removePrefix("#")
        require(h.length == 6) { "bad colour $hex" }
        val v = h.toInt(16)
        return floatArrayOf(((v shr 16) and 255) / 255f, ((v shr 8) and 255) / 255f, (v and 255) / 255f)
    }

    /** "#rrggbb" -> linear RGB, i.e. `new THREE.Color(hex)` under three's ColorManagement. */
    fun hexToLinear(hex: String): FloatArray {
        val s = hexToSrgb(hex)
        return floatArrayOf(srgbToLinear(s[0]), srgbToLinear(s[1]), srgbToLinear(s[2]))
    }

    /** "#rrggbb" -> ARGB int for Android/Compose. */
    fun hexToArgb(hex: String): Int = (0xFF shl 24) or hex.trim().removePrefix("#").toInt(16)
}

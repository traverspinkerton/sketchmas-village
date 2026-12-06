package app.sketchvillage.android.game

import kotlin.math.max
import kotlin.math.min

/** Straight-alpha 8-bit RGBA pixels (row 0 = top), the equivalent of canvas ImageData. */
class RgbaImage(val width: Int, val height: Int, val data: ByteArray = ByteArray(width * height * 4)) {
    fun r(i: Int) = data[i * 4].toInt() and 255
    fun g(i: Int) = data[i * 4 + 1].toInt() and 255
    fun b(i: Int) = data[i * 4 + 2].toInt() and 255
    fun a(i: Int) = data[i * 4 + 3].toInt() and 255

    /**
     * Area-averaged resample with premultiplied alpha (what a browser canvas
     * `drawImage` downscale does), so transparent pixels don't bleed colour.
     */
    fun resized(nw: Int, nh: Int): RgbaImage {
        if (nw == width && nh == height) return RgbaImage(width, height, data.copyOf())
        val out = RgbaImage(nw, nh)
        val sx = width.toFloat() / nw
        val sy = height.toFloat() / nh
        for (y in 0 until nh) {
            val y0 = y * sy
            val y1 = (y + 1) * sy
            for (x in 0 until nw) {
                val x0 = x * sx
                val x1 = (x + 1) * sx
                var r = 0f; var g = 0f; var b = 0f; var a = 0f; var wsum = 0f
                var yy = y0.toInt()
                while (yy < y1 && yy < height) {
                    val wy = min(yy + 1f, y1) - max(yy.toFloat(), y0)
                    var xx = x0.toInt()
                    while (xx < x1 && xx < width) {
                        val wx = min(xx + 1f, x1) - max(xx.toFloat(), x0)
                        val w = wx * wy
                        if (w > 0) {
                            val i = yy * width + xx
                            val al = a(i) / 255f
                            r += r(i) * al * w; g += g(i) * al * w; b += b(i) * al * w; a += al * w
                            wsum += w
                        }
                        xx++
                    }
                    yy++
                }
                val o = (y * nw + x) * 4
                if (wsum > 0 && a > 0) {
                    out.data[o] = (r / a).toInt().coerceIn(0, 255).toByte()
                    out.data[o + 1] = (g / a).toInt().coerceIn(0, 255).toByte()
                    out.data[o + 2] = (b / a).toInt().coerceIn(0, 255).toByte()
                    out.data[o + 3] = (a / wsum * 255 + 0.5f).toInt().coerceIn(0, 255).toByte()
                }
            }
        }
        return out
    }
}

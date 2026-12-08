package app.sketchvillage.android.game

import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Straight-alpha 8-bit RGBA pixels (row 0 = top), the equivalent of canvas ImageData. */
class RgbaImage(val width: Int, val height: Int, val data: ByteArray = ByteArray(width * height * 4)) {
    fun r(i: Int) = data[i * 4].toInt() and 255
    fun g(i: Int) = data[i * 4 + 1].toInt() and 255
    fun b(i: Int) = data[i * 4 + 2].toInt() and 255
    fun a(i: Int) = data[i * 4 + 3].toInt() and 255

    /**
     * Area-averaged resample with premultiplied alpha when downscaling (what a browser canvas
     * `drawImage` downscale does), and bilinear when upscaling, so transparent pixels don't bleed.
     */
    fun resized(nw: Int, nh: Int): RgbaImage {
        if (nw == width && nh == height) return RgbaImage(width, height, data.copyOf())
        if (nw > width || nh > height) return resizedBilinear(nw, nh)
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

    private fun resizedBilinear(nw: Int, nh: Int): RgbaImage {
        val out = RgbaImage(nw, nh)
        val sx = width.toFloat() / nw
        val sy = height.toFloat() / nh
        for (y in 0 until nh) {
            val fy = ((y + 0.5f) * sy - 0.5f).coerceIn(0f, (height - 1).toFloat())
            val y0 = floor(fy).toInt()
            val y1 = min(height - 1, y0 + 1)
            val ty = fy - y0
            for (x in 0 until nw) {
                val fx = ((x + 0.5f) * sx - 0.5f).coerceIn(0f, (width - 1).toFloat())
                val x0 = floor(fx).toInt()
                val x1 = min(width - 1, x0 + 1)
                val tx = fx - x0
                val i00 = y0 * width + x0
                val i10 = y0 * width + x1
                val i01 = y1 * width + x0
                val i11 = y1 * width + x1
                val w00 = (1 - tx) * (1 - ty)
                val w10 = tx * (1 - ty)
                val w01 = (1 - tx) * ty
                val w11 = tx * ty
                val a00 = a(i00) / 255f; val a10 = a(i10) / 255f
                val a01 = a(i01) / 255f; val a11 = a(i11) / 255f
                val wa = a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11
                val o = (y * nw + x) * 4
                if (wa > 1e-6f) {
                    val r = (r(i00) * a00 * w00 + r(i10) * a10 * w10 + r(i01) * a01 * w01 + r(i11) * a11 * w11) / wa
                    val g = (g(i00) * a00 * w00 + g(i10) * a10 * w10 + g(i01) * a01 * w01 + g(i11) * a11 * w11) / wa
                    val b = (b(i00) * a00 * w00 + b(i10) * a10 * w10 + b(i01) * a01 * w01 + b(i11) * a11 * w11) / wa
                    out.data[o] = r.roundToInt().coerceIn(0, 255).toByte()
                    out.data[o + 1] = g.roundToInt().coerceIn(0, 255).toByte()
                    out.data[o + 2] = b.roundToInt().coerceIn(0, 255).toByte()
                    out.data[o + 3] = (wa * 255f).roundToInt().coerceIn(0, 255).toByte()
                }
            }
        }
        return out
    }

    /** Crops the sub-rectangle (sx, sy, sw, sh) and scales so the longest side is at most [maxSize]. */
    fun cropAndScale(sx: Float, sy: Float, sw: Float, sh: Float, maxSize: Int): RgbaImage {
        val x0 = sx.roundToInt().coerceIn(0, width - 1)
        val y0 = sy.roundToInt().coerceIn(0, height - 1)
        val x1 = (sx + sw).roundToInt().coerceIn(x0 + 1, width)
        val y1 = (sy + sh).roundToInt().coerceIn(y0 + 1, height)
        val cw = x1 - x0
        val ch = y1 - y0
        val cropped = if (x0 == 0 && y0 == 0 && cw == width && ch == height) {
            this
        } else {
            val c = RgbaImage(cw, ch)
            for (y in 0 until ch) {
                System.arraycopy(data, ((y + y0) * width + x0) * 4, c.data, y * cw * 4, cw * 4)
            }
            c
        }
        val s = min(1f, maxSize.toFloat() / max(cw, ch))
        val dw = max(1, (cw * s).roundToInt())
        val dh = max(1, (ch * s).roundToInt())
        return cropped.resized(dw, dh)
    }
}

package app.sketchvillage.android.game

import app.sketchvillage.android.math.smoothstep
import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.net.RigBone
import app.sketchvillage.android.net.RigPoint
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Port of src/puppet.ts: gives a cut-out drawing a soft, rounded body with real joints.
 *
 * Pure Kotlin over [RgbaImage] so [PuppetBuilder.build] runs off the main thread and in JVM tests.
 * CPU skinning writes into [LiveGeometry] arrays in place with zero per-frame allocations.
 */
class LiveGeometry(
    var version: Int,
    val positions: FloatArray,
    /** Packed tangent frames (one SHORT4 quaternion per vertex). */
    val quats: ShortArray,
    /** xyz = normal, w = 0, for the ink outline (CUSTOM2). */
    val outline: FloatArray,
    /** How far moving parts can reach outside the resting shape. */
    val pad: Float,
)

enum class BoneRole { BODY, HEAD, ARM, LEG, WING, TAIL, FLOPPY }

class Bone(
    val role: BoneRole,
    val parent: Int,
    /** Joint and tip direction, in body space (height 1, feet at y 0, centred on x). */
    val x: Float,
    val y: Float,
    val dx: Float,
    val dy: Float,
    val length: Float,
    /** 0 = glued along the body, 1 = free to swing. */
    var freedom: Float = 1f,
    /** -1 viewer's left, 1 viewer's right. */
    val side: Int = 1,
    /** Order among bones of the same role, left to right. */
    var order: Int = 0,
    var turn: Float = 0f,
    var fold: Float = 0f,
    var smoothTurn: Float = 0f,
    var smoothFold: Float = 0f,
    /** 3x4 row-major world bone matrix in body space. */
    val m: FloatArray = FloatArray(12),
)

class FaceWarp(val index: IntArray, val shift: FloatArray)

class PuppetMouth(val x: Float, val y: Float, val z: Float, val w: Float, val h: Float, val open: Boolean)

class PuppetFaceSpot(val x: Float, val y: Float, val z: Float, val r: Float)

class PuppetOptions(
    val facing: String,
    val resolution: Int,
    val textureSize: Int,
)

class Puppet(
    val live: LiveGeometry,
    val uvs: FloatArray,
    val indices: IntArray,
    val textureImage: RgbaImage,
    val aspect: Float,
    val depth: Float,
    val bones: List<Bone>,
    val rest: FloatArray,
    val restNormal: FloatArray,
    val boneA: ByteArray,
    val boneB: ByteArray,
    val weightA: FloatArray,
    val eyes: FaceWarp?,
    val jaw: FaceWarp?,
    val mouth: PuppetMouth?,
    val faceSpot: PuppetFaceSpot,
    val dominant: FloatArray,
    val minBounds: FloatArray,
    val maxBounds: FloatArray,
) {
    var blink: Float = 0f
    var jawOpen: Float = 0f
    var bend: Float = 0f

    internal val localMat = FloatArray(12)

    val vertexCount: Int get() = weightA.size
}

object PuppetBuilder {
    private const val PAD = 3
    private const val SUB = 4

    /** Per brightness (0-255): how much to dim a colour, and how much of its colourfulness to keep. */
    private val DIM = FloatArray(256) { v ->
        if (v == 0) 1f
        else {
            val x = v / 255.0
            (1.0 - (240.0 * x.pow(2.5) * (1.0 - x)) / v).toFloat()
        }
    }
    private val KEEP = FloatArray(256) { v ->
        val x = v / 255.0
        (1.0 - 0.56 * sqrt(x * (1.0 - x))).toFloat()
    }

    /**
     * Inverse of the village's warm lighting and colour grading, so a drawing looks
     * the same in the snow as it does on paper.
     */
    fun undoVillageLight(r: Float, g: Float, b: Float, out: ByteArray, at: Int) {
        val v = max(r, max(g, b)).toInt().coerceIn(0, 255)
        val dim = DIM[v]
        val keep = KEEP[v]
        val l = (0.299f * r + 0.587f * g + 0.114f * b) * (1f - keep)
        out[at] = ((r * keep + l) * dim).roundToInt().coerceIn(0, 255).toByte()
        out[at + 1] = ((g * keep + l) * dim).roundToInt().coerceIn(0, 255).toByte()
        out[at + 2] = ((b * keep + l) * dim).roundToInt().coerceIn(0, 255).toByte()
    }

    // ------------------------------------------------------------------ silhouette

    private class FineMask(val mask: ByteArray, val W: Int, val H: Int)

    private fun readMask(image: RgbaImage, gw: Int, gh: Int): FineMask {
        val W = (gw + PAD * 2) * SUB
        val H = (gh + PAD * 2) * SUB
        val scaled = image.resized(gw * SUB, gh * SUB)
        val raw = ByteArray(W * H)
        val padPx = PAD * SUB
        for (y in 0 until gh * SUB) {
            val dstRow = (y + padPx) * W + padPx
            val srcRow = y * (gw * SUB)
            for (x in 0 until gw * SUB) {
                if (scaled.a(srcRow + x) > 110) raw[dstRow + x] = 1
            }
        }

        val core = Lift.dilate(Lift.erode(raw, W, H, SUB * 1.05f), W, H, SUB * 1.35f)
        val thin = ByteArray(W * H) { i -> if (raw[i].toInt() != 0 && core[i].toInt() == 0) 1 else 0 }
        val parts = Lift.components(thin, W, H)
        val span = max(gw, gh) * SUB
        val limb = ByteArray(W * H)
        val mask = ByteArray(W * H)
        for (i in raw.indices) {
            if (raw[i].toInt() == 0) continue
            val id = parts.label[i]
            if (id == 0) {
                mask[i] = 1
                continue
            }
            val b = parts.blobs[id - 1]
            if (hypot((b.x1 - b.x0).toFloat(), (b.y1 - b.y0).toFloat()) > span * 0.055f) limb[i] = 1
        }
        val fat = Lift.dilate(limb, W, H, SUB * 1.15f)
        var any = false
        for (i in raw.indices) {
            if (fat[i].toInt() != 0) mask[i] = 1
            if (mask[i].toInt() == 1) any = true
        }
        return FineMask(if (any) mask else raw, W, H)
    }

    // ------------------------------------------------------------------ texture

    private class PuppetTex(val image: RgbaImage, val hasBack: Boolean, val dominant: FloatArray)

    private fun convexHull(points: List<Pair<Float, Float>>): List<Pair<Float, Float>> {
        if (points.size <= 2) return points
        val p = points.sortedWith(compareBy<Pair<Float, Float>>({ it.first }, { it.second }))
        fun cross(o: Pair<Float, Float>, a: Pair<Float, Float>, b: Pair<Float, Float>) =
            (a.first - o.first) * (b.second - o.second) - (a.second - o.second) * (b.first - o.first)
        fun half(pts: List<Pair<Float, Float>>): List<Pair<Float, Float>> {
            val out = ArrayList<Pair<Float, Float>>()
            for (q in pts) {
                while (out.size >= 2 && cross(out[out.size - 2], out[out.size - 1], q) <= 0f) {
                    out.removeAt(out.size - 1)
                }
                out.add(q)
            }
            if (out.isNotEmpty()) out.removeAt(out.size - 1)
            return out
        }
        return half(p) + half(p.asReversed())
    }

    private fun insideConvex(hull: List<Pair<Float, Float>>, cx: Float, cy: Float, grow: Float, px: Float, py: Float): Boolean {
        val m = hull.size
        if (m < 3) return false
        for (i in 0 until m) {
            val a = hull[i]
            val b = hull[(i + 1) % m]
            val ax = cx + (a.first - cx) * grow
            val ay = cy + (a.second - cy) * grow
            val bx = cx + (b.first - cx) * grow
            val by = cy + (b.second - cy) * grow
            val c = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
            if (c < 0f) return false
        }
        return true
    }

    private fun puppetTexture(image: RgbaImage, rig: Rig, opts: PuppetOptions): PuppetTex {
        val s = min(1f, opts.textureSize.toFloat() / max(image.width, image.height))
        val w = max(4, (image.width * s).roundToInt())
        val h = max(4, (image.height * s).roundToInt())
        val hasBack = opts.facing == "front" && (rig.eyes.isNotEmpty() || rig.mouth != null)
        val scaled = image.resized(w, h)
        val total = w * h
        val rgb = FloatArray(total * 3)
        val known = FloatArray(total)
        var sr = 0f; var sg = 0f; var sb = 0f; var sn = 1e-6f
        for (i in 0 until total) {
            val r = scaled.r(i).toFloat()
            val g = scaled.g(i).toFloat()
            val b = scaled.b(i).toFloat()
            val a = scaled.a(i) / 255f
            rgb[i * 3] = r
            rgb[i * 3 + 1] = g
            rgb[i * 3 + 2] = b
            known[i] = when {
                a > 0.95f -> 1f
                a > 0.5f -> 0.15f
                else -> 0f
            }
            val chroma = a * (max(r, max(g, b)) - min(r, min(g, b)))
            if (chroma > 30f) {
                sr += r * chroma; sg += g * chroma; sb += b * chroma; sn += chroma
            }
        }

        // Let the colour inside chunky parts run over the drawn outline along the silhouette edge.
        run {
            val q = max(1, (max(w, h) / 210f).roundToInt())
            val mw = (w + q - 1) / q + 2
            val mh = (h + q - 1) / q + 2
            val size = max(mw, mh).toFloat()
            val band = size * 0.034f
            val solid = ByteArray(mw * mh)
            for (y in 0 until mh - 2) {
                val sy = min(h - 1, y * q + (q shr 1))
                for (x in 0 until mw - 2) {
                    val sx = min(w - 1, x * q + (q shr 1))
                    if (known[sy * w + sx] > 0f) solid[(y + 1) * mw + x + 1] = 1
                }
            }
            val depth = Lift.distanceTo(Lift.invert(solid), mw, mh)
            val chunky = Lift.dilate(Lift.erode(solid, mw, mh, size * 0.042f), mw, mh, size * 0.047f)
            for (i in 0 until total) {
                if (known[i] == 0f) continue
                val y = i / w
                val x = i - y * w
                val j = (y / q + 1) * mw + (x / q + 1)
                if (chunky[j].toInt() == 0 || depth[j] > band) continue
                val r = rgb[i * 3]; val g = rgb[i * 3 + 1]; val b = rgb[i * 3 + 2]
                val l = 0.299f * r + 0.587f * g + 0.114f * b
                if (l < 150f && max(r, max(g, b)) - min(r, min(g, b)) < 70f) {
                    known[i] = if (l < 120f) 0f else 0.03f
                } else if (depth[j] < band * 0.45f) {
                    known[i] = min(known[i], 0.12f)
                }
            }
        }

        val outW = if (hasBack) w * 2 else w
        val outImg = RgbaImage(outW, h)
        val outData = outImg.data

        fun blitSide(srcRgb: FloatArray, xOffset: Int) {
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val i = y * w + x
                    val o = (y * outW + x + xOffset) * 4
                    undoVillageLight(srcRgb[i * 3], srcRgb[i * 3 + 1], srcRgb[i * 3 + 2], outData, o)
                    outData[o + 3] = -1
                }
            }
        }

        val front = rgb.copyOf()
        Lift.fillUnknown(front, known, w, h)
        blitSide(front, 0)

        if (hasBack) {
            val spots = ArrayList<FloatArray>() // [x, y, rx, ry]
            for (e in rig.eyes) {
                spots.add(
                    floatArrayOf(
                        (e.c.x / 1000f) * w,
                        (e.c.y / 1000f) * h,
                        max(5f, (e.w / 2000f) * w * 1.75f),
                        max(5f, (e.h / 2000f) * h * 1.75f),
                    ),
                )
            }
            rig.mouth?.let { m ->
                spots.add(
                    floatArrayOf(
                        (m.c.x / 1000f) * w,
                        (m.c.y / 1000f) * h,
                        max(5f, (m.w / 2000f) * w * 1.75f),
                        max(5f, (m.h / 2000f) * h * 1.75f),
                    ),
                )
            }
            val pts = ArrayList<Pair<Float, Float>>(spots.size * 12)
            for (e in spots) {
                for (a in 0 until 12) {
                    val ang = (a / 6.0) * PI
                    pts.add((e[0] + cos(ang).toFloat() * e[2]) to (e[1] + sin(ang).toFloat() * e[3]))
                }
            }
            val hull = convexHull(pts)
            if (hull.size >= 3) {
                var cx = 0f; var cy = 0f
                var minX = Float.POSITIVE_INFINITY; var maxX = Float.NEGATIVE_INFINITY
                var minY = Float.POSITIVE_INFINITY; var maxY = Float.NEGATIVE_INFINITY
                for ((hx, hy) in hull) {
                    cx += hx; cy += hy
                    if (hx < minX) minX = hx; if (hx > maxX) maxX = hx
                    if (hy < minY) minY = hy; if (hy > maxY) maxY = hy
                }
                cx /= hull.size; cy /= hull.size
                val top = minY
                val tall = maxY - minY
                val left = minX
                val wide = maxX - minX

                // Rasterize zone: 1 = inner (red), 2 = outer ring (green), 0 = outside
                val zoneInner = ByteArray(total)
                val zoneOuter = ByteArray(total)
                val bx0 = max(0, floor(cx + (minX - cx) * 1.36f).toInt() - 1)
                val bx1 = min(w - 1, floor(cx + (maxX - cx) * 1.36f).toInt() + 1)
                val by0 = max(0, floor(cy + (minY - cy) * 1.36f).toInt() - 1)
                val by1 = min(h - 1, floor(cy + (maxY - cy) * 1.36f).toInt() + 1)
                for (y in by0..by1) {
                    val py = y + 0.5f
                    for (x in bx0..bx1) {
                        val px = x + 0.5f
                        if (insideConvex(hull, cx, cy, 1.36f, px, py)) {
                            val idx = y * w + x
                            zoneOuter[idx] = 1
                            if (insideConvex(hull, cx, cy, 1f, px, py)) {
                                zoneInner[idx] = 1
                            }
                        }
                    }
                }

                val bins = HashMap<Int, ArrayList<Int>>()
                fun collect(inZone: (Int, Int, Int) -> Boolean) {
                    var i = 0
                    while (i < total) {
                        if (known[i] >= 1f) {
                            val r = rgb[i * 3].toInt()
                            val g = rgb[i * 3 + 1].toInt()
                            val b = rgb[i * 3 + 2].toInt()
                            if (r + g + b >= 170 && inZone(i % w, i / w, i)) {
                                val key = (r shr 6) * 16 + (g shr 6) * 4 + (b shr 6)
                                bins.getOrPut(key) { ArrayList() }.add(i)
                            }
                        }
                        i += 2
                    }
                }
                collect { x, y, i ->
                    zoneInner[i].toInt() == 0 && y < top + tall * 0.25f &&
                        y > top - max(tall * 0.8f, h * 0.06f) &&
                        x > left + wide * 0.12f && x < left + wide * 0.88f
                }
                if (bins.values.sumOf { it.size } < 40) {
                    collect { _, _, i -> zoneInner[i].toInt() == 0 && zoneOuter[i].toInt() != 0 }
                }

                val skin = HashMap<Int, Int>()
                run {
                    var i = 0
                    while (i < total) {
                        if (zoneInner[i].toInt() != 0 && known[i] >= 1f) {
                            val key = (rgb[i * 3].toInt() shr 6) * 16 + (rgb[i * 3 + 1].toInt() shr 6) * 4 + (rgb[i * 3 + 2].toInt() shr 6)
                            if (key > 5) skin[key] = (skin[key] ?: 0) + 1
                        }
                        i += 3
                    }
                }
                val skinKey = skin.entries.maxByOrNull { it.value }?.key ?: -1
                val seen = bins.values.sumOf { it.size }
                val hasNonSkinColor = bins.entries.any { (k, o) -> k != skinKey && k != 63 && o.size > seen * 0.12f }
                fun binWeight(key: Int, list: List<Int>): Float {
                    val mult = when {
                        key == 63 -> 0.6f
                        key == skinKey && bins.size > 1 && hasNonSkinColor -> 0.1f
                        else -> 1f
                    }
                    return list.size * mult
                }
                val rule = bins.entries.maxByOrNull { (k, l) -> binWeight(k, l) }?.value ?: emptyList()

                val back = rgb.copyOf()
                val backKnown = known.copyOf()
                if (rule.isNotEmpty()) {
                    var cr = 0f; var cg = 0f; var cb = 0f
                    val invLen = 1f / rule.size
                    for (i in rule) {
                        cr += rgb[i * 3] * invLen
                        cg += rgb[i * 3 + 1] * invLen
                        cb += rgb[i * 3 + 2] * invLen
                    }
                    for (i in 0 until total) {
                        if (zoneOuter[i].toInt() == 0) continue
                        back[i * 3] = cr; back[i * 3 + 1] = cg; back[i * 3 + 2] = cb
                        backKnown[i] = 1f
                    }
                }
                Lift.fillUnknown(back, backKnown, w, h)
                blitSide(back, w)

                if (rule.isNotEmpty()) {
                    val shades = bins.values.sortedByDescending { it.size }.take(2).flatten()
                    val rx = wide * 0.72f
                    val ry = tall * 0.72f
                    val halfWidth = max(1.4f, w / 150f) * 0.5f
                    var seed = 7L
                    fun rnd(): Float {
                        seed = (seed * 16807L) % 2147483647L
                        return seed.toFloat() / 2147483647f
                    }
                    val ink = ByteArray(3)
                    for (k in 0 until 520) {
                        val useRule = rnd() < 0.86f
                        val from = if (useRule) rule else shades
                        val i = from[(rnd() * from.size).toInt().coerceIn(0, from.size - 1)]
                        val alpha = if (useRule) 0.75f else 0.4f
                        undoVillageLight(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], ink, 0)
                        val ir = ink[0].toInt() and 255
                        val ig = ink[1].toInt() and 255
                        val ib = ink[2].toInt() and 255
                        val sx = cx + (rnd() * 2f - 1f) * rx
                        val sy = cy + (rnd() * 2f - 1f) * ry
                        val len = w * (0.02f + rnd() * 0.04f)
                        val a = -1.3f + rnd() * 0.45f
                        val ca = cos(a) * len
                        val sa = sin(a) * len
                        val x0 = sx - ca; val y0 = sy - sa
                        val x1 = sx + ca; val y1 = sy + sa
                        val padR = halfWidth + 1f
                        val px0 = max(0, floor(min(x0, x1) - padR).toInt())
                        val px1 = min(w - 1, floor(max(x0, x1) + padR).toInt() + 1)
                        val py0 = max(0, floor(min(y0, y1) - padR).toInt())
                        val py1 = min(h - 1, floor(max(y0, y1) + padR).toInt() + 1)
                        val segDx = x1 - x0
                        val segDy = y1 - y0
                        val segLenSq = max(1e-6f, segDx * segDx + segDy * segDy)
                        for (py in py0..py1) {
                            val pyc = py + 0.5f
                            for (px in px0..px1) {
                                if (zoneOuter[py * w + px].toInt() == 0) continue
                                val pxc = px + 0.5f
                                val t = (((pxc - x0) * segDx + (pyc - y0) * segDy) / segLenSq).coerceIn(0f, 1f)
                                val d = hypot(pxc - (x0 + segDx * t), pyc - (y0 + segDy * t))
                                val cov = (halfWidth + 0.5f - d).coerceIn(0f, 1f) * alpha
                                if (cov <= 0.005f) continue
                                val o = (py * outW + px + w) * 4
                                val dr = outData[o].toInt() and 255
                                val dg = outData[o + 1].toInt() and 255
                                val db = outData[o + 2].toInt() and 255
                                outData[o] = (dr + (ir - dr) * cov).roundToInt().coerceIn(0, 255).toByte()
                                outData[o + 1] = (dg + (ig - dg) * cov).roundToInt().coerceIn(0, 255).toByte()
                                outData[o + 2] = (db + (ib - db) * cov).roundToInt().coerceIn(0, 255).toByte()
                            }
                        }
                    }
                }
            } else {
                blitSide(front, w)
            }
        }

        return PuppetTex(outImg, hasBack, floatArrayOf(sr / sn, sg / sn, sb / sn))
    }

    // ------------------------------------------------------------------ build

    fun build(image: RgbaImage, rig: Rig, opts: PuppetOptions): Puppet {
        val scale = opts.resolution.toFloat() / max(image.width, image.height)
        val gw = max(6, (image.width * scale).roundToInt())
        val gh = max(6, (image.height * scale).roundToInt())
        val fine = readMask(image, gw, gh)
        val W = gw + PAD * 2
        val H = gh + PAD * 2
        val N = W * H

        // Coverage per grid point
        val cover = FloatArray(N)
        val invSubSq = 1f / (SUB * SUB)
        for (y in 0 until H) {
            for (x in 0 until W) {
                var n = 0
                for (sy in 0 until SUB) {
                    val fRow = (y * SUB + sy) * fine.W + x * SUB
                    for (sx in 0 until SUB) n += fine.mask[fRow + sx].toInt()
                }
                cover[y * W + x] = n * invSubSq
            }
        }
        val field = FloatArray(N)
        for (y in 1 until H - 1) {
            for (x in 1 until W - 1) {
                val i = y * W + x
                field[i] = (cover[i] * 4f +
                    (cover[i - 1] + cover[i + 1] + cover[i - W] + cover[i + W]) * 2f +
                    cover[i - W - 1] + cover[i - W + 1] + cover[i + W - 1] + cover[i + W + 1]) / 16f
            }
        }
        val inside = ByteArray(N)
        var count = 0
        for (i in 0 until N) {
            if (field[i] > 0.46f) {
                inside[i] = 1
                count++
            }
        }
        if (count < 9) {
            for (dy in -2..2) for (dx in -2..2) {
                val i = ((H shr 1) + dy) * W + (W shr 1) + dx
                if (inside[i].toInt() == 0) count++
                inside[i] = 1
            }
        }
        val edge = ByteArray(N)
        val interiorList = IntArray(count)
        var interiorCount = 0
        val rimList = IntArray(count)
        var rimCount = 0
        for (i in 0 until N) {
            if (inside[i].toInt() == 0) continue
            if (inside[i - 1].toInt() != 0 && inside[i + 1].toInt() != 0 && inside[i - W].toInt() != 0 && inside[i + W].toInt() != 0) {
                interiorList[interiorCount++] = i
            } else {
                edge[i] = 1
                rimList[rimCount++] = i
            }
        }

        // Puff: soap film over the silhouette
        val film = FloatArray(N)
        val sweeps = (opts.resolution * 1.4f).roundToInt()
        for (it in 0 until sweeps) {
            for (idx in 0 until interiorCount) {
                val i = interiorList[idx]
                val v = (film[i - 1] + film[i + 1] + film[i - W] + film[i + W] + 4f) * 0.25f
                film[i] += (v - film[i]) * 1.86f
            }
        }
        val maxH = max(gw, gh) * 0.2f
        val puff = FloatArray(N)
        for (idx in 0 until interiorCount) {
            val i = interiorList[idx]
            val ball = sqrt(max(0f, film[i])) * 0.92f
            puff[i] = maxH * (1f - exp(-ball / maxH)) + 0.25f
        }
        repeat(2) {
            for (idx in 0 until interiorCount) {
                val i = interiorList[idx]
                puff[i] = puff[i] * 0.5f + (puff[i - 1] + puff[i + 1] + puff[i - W] + puff[i + W]) * 0.125f
            }
        }

        // Slide rim onto true outline + Taubin relax
        val px = FloatArray(N) { (it % W).toFloat() }
        val py = FloatArray(N) { (it / W).toFloat() }
        for (idx in 0 until rimCount) {
            val i = rimList[idx]
            val gx = (field[i + 1] - field[i - 1]) * 0.5f
            val gy = (field[i + W] - field[i - W]) * 0.5f
            val k = (0.42f - field[i]) / max(0.03f, gx * gx + gy * gy)
            px[i] += (gx * k).coerceIn(-0.75f, 0.75f)
            py[i] += (gy * k).coerceIn(-0.75f, 0.75f)
        }
        val rxBuf = FloatArray(rimCount)
        val ryBuf = FloatArray(rimCount)
        val nOffsets = intArrayOf(-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1)
        fun relax(weight: Float) {
            for (k in 0 until rimCount) {
                val i = rimList[k]
                var sx = 0f; var sy = 0f; var c = 0
                for (off in nOffsets) {
                    val j = i + off
                    if (edge[j].toInt() != 0) {
                        sx += px[j]; sy += py[j]; c++
                    }
                }
                if (c < 2) {
                    rxBuf[k] = px[i]; ryBuf[k] = py[i]
                } else {
                    rxBuf[k] = px[i] + (sx / c - px[i]) * weight
                    ryBuf[k] = py[i] + (sy / c - py[i]) * weight
                }
            }
            for (k in 0 until rimCount) {
                val i = rimList[k]
                px[i] = rxBuf[k]; py[i] = ryBuf[k]
            }
        }
        repeat(3) {
            relax(0.45f)
            relax(-0.3f)
        }

        // Grid -> body space
        var minX = Float.POSITIVE_INFINITY; var maxX = Float.NEGATIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY; var maxY = Float.NEGATIVE_INFINITY
        var top = 0f
        for (i in 0 until N) {
            if (inside[i].toInt() == 0) continue
            if (px[i] < minX) minX = px[i]
            if (px[i] > maxX) maxX = px[i]
            if (py[i] < minY) minY = py[i]
            if (py[i] > maxY) maxY = py[i]
            if (puff[i] > top) top = puff[i]
        }
        val unit = 1f / max(1e-6f, maxY - minY)
        val midX = (minX + maxX) * 0.5f
        fun toX(x: Float) = (x - midX) * unit
        fun toY(y: Float) = (maxY - y) * unit

        val skel = buildBones(rig, inside, W, H, N, gw, gh, ::toX, ::toY, unit)
        val bones = skel.bones
        val weights = boneWeights(skel.owner, bones.size, inside, W, N, opts.resolution)

        val tex = puppetTexture(image, rig, opts)
        val uScale = if (tex.hasBack) 0.5f else 1f
        val total = count * 2
        val rest = FloatArray(total * 3)
        val uv = FloatArray(total * 2)
        val boneA = ByteArray(total)
        val boneB = ByteArray(total)
        val weightA = FloatArray(total)
        val vert = IntArray(N) { -1 }
        var n = 0
        for (i in 0 until N) {
            if (inside[i].toInt() == 0) continue
            val k = n++
            vert[i] = k
            val x = toX(px[i])
            val y = toY(py[i])
            val z = puff[i] * unit
            rest[k * 3] = x; rest[k * 3 + 1] = y; rest[k * 3 + 2] = z
            val kb = k + count
            rest[kb * 3] = x; rest[kb * 3 + 1] = y; rest[kb * 3 + 2] = -z
            val u = ((px[i] - PAD + 0.5f) / gw).coerceIn(0.002f, 0.998f)
            val v = 1f - ((py[i] - PAD + 0.5f) / gh).coerceIn(0.002f, 0.998f)
            uv[k * 2] = u * uScale; uv[k * 2 + 1] = v
            uv[kb * 2] = u * uScale + (if (tex.hasBack) 0.5f else 0f); uv[kb * 2 + 1] = v
            boneA[k] = weights.a[i]; boneA[kb] = weights.a[i]
            boneB[k] = weights.b[i]; boneB[kb] = weights.b[i]
            weightA[k] = weights.wa[i]; weightA[kb] = weights.wa[i]
        }

        val idxBuf = IntArray(N * 12)
        var idxLen = 0
        fun tri(p: Int, q: Int, r: Int) {
            idxBuf[idxLen++] = p; idxBuf[idxLen++] = q; idxBuf[idxLen++] = r
            idxBuf[idxLen++] = r + count; idxBuf[idxLen++] = q + count; idxBuf[idxLen++] = p + count
        }
        for (y in 0 until H - 1) {
            for (x in 0 until W - 1) {
                val i = y * W + x
                val a = vert[i]; val b = vert[i + 1]; val c = vert[i + W]; val d = vert[i + W + 1]
                when {
                    a >= 0 && b >= 0 && c >= 0 && d >= 0 -> { tri(a, c, b); tri(b, c, d) }
                    a < 0 && b >= 0 && c >= 0 && d >= 0 -> tri(b, c, d)
                    b < 0 && a >= 0 && c >= 0 && d >= 0 -> tri(a, c, d)
                    c < 0 && a >= 0 && b >= 0 && d >= 0 -> tri(a, d, b)
                    d < 0 && a >= 0 && b >= 0 && c >= 0 -> tri(a, c, b)
                }
            }
        }
        val indices = idxBuf.copyOf(idxLen)

        // Vertex normals + weld rim normals
        val mesh = Mesh(rest.copyOf(), null, uv, null, indices).computeVertexNormals()
        val normal = mesh.normals!!
        for (idx in 0 until rimCount) {
            val i = rimList[idx]
            val f = vert[i] * 3
            val k = f + count * 3
            var nx = normal[f] + normal[k]
            var ny = normal[f + 1] + normal[k + 1]
            val l = hypot(nx, ny)
            if (l < 1e-4f) continue
            nx /= l; ny /= l
            normal[f] = nx; normal[f + 1] = ny; normal[f + 2] = 0f
            normal[k] = nx; normal[k + 1] = ny; normal[k + 2] = 0f
        }

        val pad = bones.fold(0.2f) { m, q -> max(m, q.length * 0.8f) }
        val minB = floatArrayOf((minX - midX) * unit - pad, 0f - pad, -top * unit - pad)
        val maxB = floatArrayOf((maxX - midX) * unit + pad, 1f + pad, top * unit + pad)

        fun depthAt(gx: Float, gy: Float): Float {
            val x = gx.roundToInt().coerceIn(1, W - 2)
            val y = gy.roundToInt().coerceIn(1, H - 2)
            return puff[y * W + x] * unit
        }
        fun gridX(p: RigPoint) = (p.x / 1000f) * gw + PAD - 0.5f
        fun gridY(p: RigPoint) = (p.y / 1000f) * gh + PAD - 0.5f

        fun warp(spots: List<Triple<RigPoint, Float, Float>>, amount: Float): FaceWarp? {
            val idxList = ArrayList<Int>()
            val shiftList = ArrayList<Float>()
            for ((cPt, sw, sh) in spots) {
                val cx = toX(gridX(cPt))
                val cy = toY(gridY(cPt))
                val rx = (sw / 2000f) * gw * unit
                val ry = (sh / 2000f) * gh * unit
                if (ry < unit * 0.8f) continue
                val invRx = 1f / max(1e-6f, rx * 1.05f)
                val invRy = 1f / max(1e-6f, ry * 1.05f)
                for (k in 0 until total) {
                    val x = rest[k * 3] - cx
                    val y = rest[k * 3 + 1] - cy
                    val r = hypot(x * invRx, y * invRy)
                    if (r >= 1.9f) continue
                    idxList.add(k)
                    shiftList.add(-y * amount * (1f - smoothstep(0.95f, 1.9f, r)))
                }
            }
            if (idxList.isEmpty()) return null
            return FaceWarp(idxList.toIntArray(), shiftList.toFloatArray())
        }

        // Googly eyes spot: widest part of the upper body
        var spotI = if (interiorCount > 0) interiorList[0] else 0
        var spotV = -1f
        for (idx in 0 until interiorCount) {
            val i = interiorList[idx]
            val y = toY(py[i])
            val v = puff[i] * (if (y > 0.45f && y < 0.88f) 1f else 0.55f)
            if (v > spotV) {
                spotV = v
                spotI = i
            }
        }

        val mouthRaw = rig.mouth?.takeIf { it.w > 18f }
        val live = LiveGeometry(
            version = 1,
            positions = rest.copyOf(),
            quats = ShortArray(total * 4),
            outline = FloatArray(total * 4),
            pad = pad,
        )
        val puppet = Puppet(
            live = live,
            uvs = uv,
            indices = indices,
            textureImage = tex.image,
            aspect = (maxX - minX) * unit,
            depth = top * unit,
            bones = bones,
            rest = rest,
            restNormal = normal.copyOf(),
            boneA = boneA,
            boneB = boneB,
            weightA = weightA,
            eyes = warp(rig.eyes.map { Triple(it.c, it.w, it.h) }, 0.9f),
            jaw = if (mouthRaw?.open == true) warp(listOf(Triple(mouthRaw.c, mouthRaw.w, mouthRaw.h)), 0.6f) else null,
            mouth = mouthRaw?.let { m ->
                val gx = gridX(m.c); val gy = gridY(m.c)
                PuppetMouth(
                    x = toX(gx),
                    y = toY(gy),
                    z = depthAt(gx, gy),
                    w = (m.w / 1000f) * gw * unit,
                    h = (m.h / 1000f) * gh * unit,
                    open = m.open,
                )
            },
            faceSpot = PuppetFaceSpot(
                x = toX(px[spotI]),
                y = toY(py[spotI]),
                z = puff[spotI] * unit,
                r = (sqrt(max(0f, film[spotI]).let { if (it == 0f) 1f else it }) * unit * 0.3f).coerceIn(0.045f, 0.1f),
            ),
            dominant = tex.dominant,
            minBounds = minB,
            maxBounds = maxB,
        )
        skin(puppet)
        return puppet
    }

    // ------------------------------------------------------------------ skeleton

    private class Skel(val bones: List<Bone>, val owner: ByteArray)

    private fun buildBones(
        rig: Rig,
        inside: ByteArray,
        W: Int,
        H: Int,
        N: Int,
        gw: Int,
        gh: Int,
        toX: (Float) -> Float,
        toY: (Float) -> Float,
        unit: Float,
    ): Skel {
        val radius = Lift.distanceTo(Lift.invert(inside), W, H)
        fun gx(p: RigPoint) = ((p.x / 1000f) * gw + PAD - 0.5f).coerceIn(1f, (W - 2).toFloat())
        fun gy(p: RigPoint) = ((p.y / 1000f) * gh + PAD - 0.5f).coerceIn(1f, (H - 2).toFloat())
        fun at(p: RigPoint) = floatArrayOf(gx(p), gy(p))

        fun snap(p: FloatArray): Int {
            var best = -1
            var bd = Float.POSITIVE_INFINITY
            for (i in 0 until N) {
                if (inside[i].toInt() == 0) continue
                val dx = (i % W) - p[0]
                val dy = (i / W) - p[1]
                val d = dx * dx + dy * dy
                if (d < bd) { bd = d; best = i }
            }
            return best
        }

        fun line(a: FloatArray, b: FloatArray, t0: Float = 0f, t1: Float = 1f): List<Int> {
            val out = LinkedHashSet<Int>()
            val steps = max(2, kotlin.math.ceil(hypot(b[0] - a[0], b[1] - a[1]) * 1.5f).toInt())
            for (s in 0..steps) {
                val t = t0 + ((t1 - t0) * s) / steps
                val ix = (a[0] + (b[0] - a[0]) * t).roundToInt().coerceIn(0, W - 1)
                val iy = (a[1] + (b[1] - a[1]) * t).roundToInt().coerceIn(0, H - 1)
                val i = iy * W + ix
                if (inside[i].toInt() != 0) out.add(i)
            }
            return out.toList()
        }

        val neighborOffs = intArrayOf(-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1)
        val neighborSteps = floatArrayOf(1f, 1f, 1f, 1f, 1.414f, 1.414f, 1.414f, 1.414f)

        fun claim(seeds: List<List<Int>>): ByteArray {
            val own = ByteArray(N) { -1 }
            val dist = FloatArray(N) { Float.POSITIVE_INFINITY }
            val buckets = ArrayList<ArrayList<Int>>()
            val offset = 60f
            val res = 4f
            fun put(i: Int, d: Float, who: Int) {
                if (d >= dist[i]) return
                dist[i] = d
                own[i] = who.toByte()
                val bi = max(0, ((d + offset) * res).roundToInt())
                while (buckets.size <= bi) buckets.add(ArrayList())
                buckets[bi].add(i)
            }
            seeds.forEachIndexed { who, list ->
                for (i in list) {
                    if (i in 0 until N) put(i, -min(offset - 1f, radius[i] * 0.9f), who)
                }
            }
            var q = 0
            while (q < buckets.size) {
                val bucket = buckets[q]
                var k = 0
                while (k < bucket.size) {
                    val i = bucket[k++]
                    val d = dist[i]
                    if (max(0, ((d + offset) * res).roundToInt()) != q) continue
                    val who = own[i].toInt() and 255
                    for (ni in 0 until 8) {
                        val j = i + neighborOffs[ni]
                        if (j in 0 until N && inside[j].toInt() != 0) {
                            put(j, d + neighborSteps[ni], who)
                        }
                    }
                }
                q++
            }
            for (i in 0 until N) {
                if (inside[i].toInt() != 0 && (own[i].toInt() and 255) == 255) own[i] = 0
            }
            return own
        }

        val joints = (rig.arms + rig.legs + rig.wings + rig.tails).map { at(it.from) }
        val eyes = rig.eyes.map { at(it.c) }
        val face: FloatArray? = when {
            eyes.isNotEmpty() -> floatArrayOf(
                eyes.sumOf { it[0].toDouble() }.toFloat() / eyes.size,
                eyes.sumOf { it[1].toDouble() }.toFloat() / eyes.size,
            )
            rig.mouth != null -> at(rig.mouth.c)
            else -> null
        }
        var neck: FloatArray? = if (rig.neck != null && face != null) at(rig.neck) else null
        if (neck != null && face != null && hypot(neck[0] - face[0], neck[1] - face[1]) < 3f) neck = null

        var thickest = 0
        for (i in 0 until N) if (inside[i].toInt() != 0 && radius[i] > radius[thickest]) thickest = i
        val core = floatArrayOf((thickest % W).toFloat(), (thickest / W).toFloat())

        val bodySeeds = ArrayList<Int>()
        val headSeeds = ArrayList<Int>()
        if (neck != null && face != null) {
            val ux = neck[0] - face[0]
            val uy = neck[1] - face[1]
            val ul = hypot(ux, uy)
            var sx = 0f; var sy = 0f; var sn = 0
            for (i in 0 until N) {
                if (inside[i].toInt() == 0) continue
                val x = (i % W) - neck[0]
                val y = (i / W) - neck[1]
                if ((x * ux + y * uy) / ul > 1f) {
                    sx += (i % W)
                    sy += (i / W)
                    sn++
                }
            }
            if (sn < 12) {
                neck = null
            } else {
                val trunk = floatArrayOf(sx / sn, sy / sn)
                val from = floatArrayOf(neck[0] + (ux / ul) * 1.5f, neck[1] + (uy / ul) * 1.5f)
                bodySeeds.addAll(line(from, trunk))
                bodySeeds.add(snap(trunk))
                for (j in joints) {
                    if (((j[0] - neck[0]) * ux + (j[1] - neck[1]) * uy) / ul > -2f) {
                        bodySeeds.addAll(line(trunk, j))
                    }
                }
                val crown = floatArrayOf(face[0] - ux * 0.5f, face[1] - uy * 0.5f)
                headSeeds.addAll(line(floatArrayOf(neck[0] - (ux / ul) * 2f, neck[1] - (uy / ul) * 2f), crown))
                for (e in eyes) headSeeds.add(snap(e))
            }
        }
        if (neck == null) {
            bodySeeds.add(thickest)
            for (j in joints) bodySeeds.addAll(line(core, j))
            for (e in eyes) bodySeeds.add(snap(e))
        }

        fun makeBone(role: BoneRole, from: FloatArray, to: FloatArray, parent: Int): Bone {
            val dx = (to[0] - from[0]) * unit
            val dy = -(to[1] - from[1]) * unit
            val length = hypot(dx, dy).let { if (it == 0f) 1e-3f else it }
            return Bone(
                role = role,
                parent = parent,
                x = toX(from[0]),
                y = toY(from[1]),
                dx = dx / length,
                dy = dy / length,
                length = length,
                side = if (to[0] < from[0]) -1 else 1,
            )
        }

        val bones = ArrayList<Bone>()
        bones.add(makeBone(BoneRole.BODY, core, floatArrayOf(core[0], core[1] - 1f), 0))
        val seeds = ArrayList<List<Int>>()
        seeds.add(if (bodySeeds.isNotEmpty()) bodySeeds else listOf(thickest))
        if (neck != null && face != null) {
            bones.add(makeBone(BoneRole.HEAD, neck, face, 0))
            seeds.add(headSeeds.filter { it >= 0 })
        }
        val trunkOwner = claim(seeds)

        fun add(role: BoneRole, list: List<RigBone>, start: Float) {
            for (b in list) {
                var from = at(b.from)
                var to = at(b.to)
                val tip = snap(to)
                if (tip < 0 || bones.size >= 24) continue
                to = floatArrayOf((tip % W).toFloat(), (tip / W).toFloat())
                if (hypot(to[0] - from[0], to[1] - from[1]) < 3f) continue
                val cells = line(from, to, start, 1f).toMutableList()
                cells.add(tip)
                val base = snap(from)
                if (role == BoneRole.FLOPPY && hypot(to[0] - from[0], to[1] - from[1]) < 4f) {
                    from = floatArrayOf((base % W).toFloat(), (base / W).toFloat())
                }
                val parentIdx = if (base >= 0) (trunkOwner[base].toInt() and 255).coerceAtMost(bones.size - 1) else 0
                bones.add(makeBone(role, from, to, parentIdx))
                seeds.add(cells)
            }
        }
        add(BoneRole.ARM, rig.arms, 0.3f)
        add(BoneRole.LEG, rig.legs, 0.3f)
        add(BoneRole.WING, rig.wings, 0.3f)
        add(BoneRole.TAIL, rig.tails, 0.3f)
        add(BoneRole.FLOPPY, rig.floppy, 0.35f)

        for (role in arrayOf(BoneRole.ARM, BoneRole.LEG, BoneRole.WING, BoneRole.TAIL, BoneRole.FLOPPY)) {
            bones.filter { it.role == role }
                .sortedBy { it.x + it.dx * it.length * 0.5f }
                .forEachIndexed { idx, bone -> bone.order = idx }
        }
        val owner = claim(seeds)

        // A limb drawn pressed against the body can only wiggle; one with air around it can swing.
        for (k in bones.indices) {
            val b = bones[k]
            if (k == 0 || b.role == BoneRole.HEAD) continue
            val jx = b.x; val jy = b.y
            var touch = 0f
            for (i in 0 until N) {
                if ((owner[i].toInt() and 255) != k || inside[i].toInt() == 0) continue
                val x = toX((i % W).toFloat()) - jx
                val y = toY((i / W).toFloat()) - jy
                if (x * b.dx + y * b.dy < b.length * 0.38f) continue
                if ((inside[i - 1].toInt() != 0 && (owner[i - 1].toInt() and 255) != k) ||
                    (inside[i + 1].toInt() != 0 && (owner[i + 1].toInt() and 255) != k) ||
                    (inside[i - W].toInt() != 0 && (owner[i - W].toInt() and 255) != k) ||
                    (inside[i + W].toInt() != 0 && (owner[i + W].toInt() and 255) != k)
                ) {
                    touch += unit
                }
            }
            b.freedom = (1f - (touch / max(0.02f, b.length * 0.62f)) * 0.7f).coerceIn(0.12f, 1f)
        }
        return Skel(bones, owner)
    }

    private class Weights(val a: ByteArray, val b: ByteArray, val wa: FloatArray)

    private fun boneWeights(owner: ByteArray, count: Int, inside: ByteArray, W: Int, N: Int, resolution: Int): Weights {
        val a = ByteArray(N)
        val b = ByteArray(N)
        val wa = FloatArray(N) { 1f }
        if (count < 2) return Weights(a, b, wa)
        var cellCount = 0
        for (i in 0 until N) if (inside[i].toInt() != 0) cellCount++
        val cells = IntArray(cellCount)
        var ci = 0
        for (i in 0 until N) if (inside[i].toInt() != 0) cells[ci++] = i

        val best = FloatArray(N) { -1f }
        val second = FloatArray(N) { -1f }
        var cur = FloatArray(N)
        var next = FloatArray(N)
        val passes = (resolution / 9f).roundToInt()
        for (k in 0 until count) {
            val kb = k.toByte()
            for (idx in 0 until cellCount) {
                val i = cells[idx]
                cur[i] = if (owner[i] == kb) 1f else 0f
            }
            for (it in 0 until passes) {
                for (idx in 0 until cellCount) {
                    val i = cells[idx]
                    var s = cur[i] * 2f
                    var n = 2
                    if (inside[i - 1].toInt() != 0) { s += cur[i - 1]; n++ }
                    if (inside[i + 1].toInt() != 0) { s += cur[i + 1]; n++ }
                    if (inside[i - W].toInt() != 0) { s += cur[i - W]; n++ }
                    if (inside[i + W].toInt() != 0) { s += cur[i + W]; n++ }
                    next[i] = s / n
                }
                val tmp = cur; cur = next; next = tmp
            }
            for (idx in 0 until cellCount) {
                val i = cells[idx]
                val v = cur[i]
                if (v > best[i]) {
                    second[i] = best[i]
                    b[i] = a[i]
                    best[i] = v
                    a[i] = kb
                } else if (v > second[i]) {
                    second[i] = v
                    b[i] = kb
                }
            }
        }
        for (idx in 0 until cellCount) {
            val i = cells[idx]
            wa[i] = if (second[i] <= 0.002f) 1f else best[i] / (best[i] + second[i])
        }
        return Weights(a, b, wa)
    }

    // ------------------------------------------------------------------ skinning (zero allocations)

    private fun multiply(p: FloatArray, l: FloatArray, out: FloatArray) {
        for (r in 0 until 3) {
            val r4 = r * 4
            val a = p[r4]; val b = p[r4 + 1]; val c = p[r4 + 2]; val t = p[r4 + 3]
            out[r4] = a * l[0] + b * l[4] + c * l[8]
            out[r4 + 1] = a * l[1] + b * l[5] + c * l[9]
            out[r4 + 2] = a * l[2] + b * l[6] + c * l[10]
            out[r4 + 3] = a * l[3] + b * l[7] + c * l[11] + t
        }
    }

    private fun boneMatrix(b: Bone, parent: FloatArray?, local: FloatArray) {
        val cf = cos(b.smoothFold); val sf = sin(b.smoothFold)
        val ct = cos(b.smoothTurn); val st = sin(b.smoothTurn)
        val ax = b.dy; val ay = -b.dx; val k = 1f - cf
        val f00 = cf + ax * ax * k
        val f01 = ax * ay * k
        val f02 = ay * sf
        val f10 = f01
        val f11 = cf + ay * ay * k
        val f12 = -ax * sf
        val f20 = -ay * sf
        val f21 = ax * sf
        val f22 = cf
        val m = if (parent != null) local else b.m
        m[0] = ct * f00 - st * f10; m[1] = ct * f01 - st * f11; m[2] = ct * f02 - st * f12
        m[4] = st * f00 + ct * f10; m[5] = st * f01 + ct * f11; m[6] = st * f02 + ct * f12
        m[8] = f20; m[9] = f21; m[10] = f22
        m[3] = b.x - (m[0] * b.x + m[1] * b.y)
        m[7] = b.y - (m[4] * b.x + m[5] * b.y)
        m[11] = -(m[8] * b.x + m[9] * b.y)
        if (parent != null) multiply(parent, local, b.m)
    }

    /** Applies the current pose to the puppet mesh in place (zero allocations). */
    fun skin(p: Puppet) {
        val rest = p.rest
        val restNormal = p.restNormal
        val boneA = p.boneA
        val boneB = p.boneB
        val weightA = p.weightA
        val bones = p.bones
        val live = p.live
        val pos = live.positions
        val quats = live.quats
        val outline = live.outline
        val local = p.localMat

        for (i in bones.indices) {
            val b = bones[i]
            boneMatrix(b, if (i == 0) null else bones[b.parent].m, local)
        }

        var src = rest
        val doEyes = p.blink > 0.01f && p.eyes != null
        val doJaw = kotlin.math.abs(p.jawOpen) > 0.01f && p.jaw != null
        if (doEyes || doJaw) {
            rest.copyInto(pos)
            src = pos
            if (doEyes) {
                val e = p.eyes
                val blink = p.blink
                for (k in e.index.indices) pos[e.index[k] * 3 + 1] += e.shift[k] * blink
            }
            if (doJaw) {
                val j = p.jaw
                val jo = p.jawOpen
                for (k in j.index.indices) pos[j.index[k] * 3 + 1] -= j.shift[k] * jo
            }
        }

        val bend = p.bend
        val n = weightA.size
        for (i in 0 until n) {
            val i3 = i * 3
            val i4 = i * 4
            val x = src[i3]; val y = src[i3 + 1]; val z = src[i3 + 2]
            val nx = restNormal[i3]; val ny = restNormal[i3 + 1]; val nz = restNormal[i3 + 2]
            val aM = bones[boneA[i].toInt() and 255].m
            val w = weightA[i]
            var rx = aM[0] * x + aM[1] * y + aM[2] * z + aM[3]
            var ry = aM[4] * x + aM[5] * y + aM[6] * z + aM[7]
            var rz = aM[8] * x + aM[9] * y + aM[10] * z + aM[11]
            var u = aM[0] * nx + aM[1] * ny + aM[2] * nz
            var v = aM[4] * nx + aM[5] * ny + aM[6] * nz
            var t = aM[8] * nx + aM[9] * ny + aM[10] * nz
            if (w < 0.998f) {
                val bM = bones[boneB[i].toInt() and 255].m
                val q = 1f - w
                rx = rx * w + (bM[0] * x + bM[1] * y + bM[2] * z + bM[3]) * q
                ry = ry * w + (bM[4] * x + bM[5] * y + bM[6] * z + bM[7]) * q
                rz = rz * w + (bM[8] * x + bM[9] * y + bM[10] * z + bM[11]) * q
                u = u * w + (bM[0] * nx + bM[1] * ny + bM[2] * nz) * q
                v = v * w + (bM[4] * nx + bM[5] * ny + bM[6] * nz) * q
                t = t * w + (bM[8] * nx + bM[9] * ny + bM[10] * nz) * q
                val l = sqrt(u * u + v * v + t * t)
                if (l > 0f) {
                    val invL = 1f / l
                    u *= invL; v *= invL; t *= invL
                }
            }
            if (bend != 0f) rx += bend * ry * ry
            pos[i3] = rx; pos[i3 + 1] = ry; pos[i3 + 2] = rz
            outline[i4] = u; outline[i4 + 1] = v; outline[i4 + 2] = t
            var qw = 1f + t
            var qx = -v
            var qy = u
            if (qw < 1e-3f) {
                qw = 1e-3f; qx = 1f; qy = 0f
            }
            val s = 32767f / sqrt(qx * qx + qy * qy + qw * qw)
            quats[i4] = (qx * s).toInt().coerceIn(-32767, 32767).toShort()
            quats[i4 + 1] = (qy * s).toInt().coerceIn(-32767, 32767).toShort()
            quats[i4 + 2] = 0
            quats[i4 + 3] = max(1, (qw * s).toInt().coerceAtMost(32767)).toShort()
        }
        live.version++
    }
}

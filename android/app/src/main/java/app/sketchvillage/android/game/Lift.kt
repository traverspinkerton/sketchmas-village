package app.sketchvillage.android.game

import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.net.RigBone
import app.sketchvillage.android.net.RigMouth
import app.sketchvillage.android.net.RigPoint
import app.sketchvillage.android.net.RigSpot
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Port of src/lift.ts: turns a "lifted" drawing (the character alone on flat gray)
 * into a clean transparent cutout, and moves its rig points along with it.
 * Also provides morphology, distance transform, connected components, and push-pull
 * colour fill used by [Puppet].
 */
object Lift {
    private const val MAX_WORK = 896
    private const val MAX_CUTOUT = 768
    private val SQRT2 = sqrt(2f)

    class CutoutImage(val image: RgbaImage, val preview: RgbaImage, val aspect: Float)
    class LiftedCutout(val cutout: CutoutImage, val rig: Rig?)
    class ScribbleCutout(val cutout: CutoutImage, val rig: Rig)

    class Blob2D(
        var area: Int = 0,
        var touchesEdge: Boolean = false,
        var x0: Int = 0,
        var y0: Int = 0,
        var x1: Int = 0,
        var y1: Int = 0,
    )

    class Components(val label: IntArray, val blobs: List<Blob2D>)

    private fun readPixels(src: RgbaImage, maxDim: Int): RgbaImage {
        val s = min(1f, maxDim.toFloat() / max(src.width, src.height))
        val w = max(8, (src.width * s).roundToInt())
        val h = max(8, (src.height * s).roundToInt())
        return src.resized(w, h)
    }

    /** Two-pass 3-4 chamfer distance (in pixels) to the nearest pixel where `on` is 1. */
    fun distanceTo(on: ByteArray, w: Int, h: Int): FloatArray {
        val d = FloatArray(w * h) { if (on[it].toInt() != 0) 0f else 1e6f }
        val diag = SQRT2
        for (y in 0 until h) {
            val row = y * w
            for (x in 0 until w) {
                val i = row + x
                var v = d[i]
                if (v == 0f) continue
                if (x > 0) v = min(v, d[i - 1] + 1f)
                if (y > 0) {
                    v = min(v, d[i - w] + 1f)
                    if (x > 0) v = min(v, d[i - w - 1] + diag)
                    if (x + 1 < w) v = min(v, d[i - w + 1] + diag)
                }
                d[i] = v
            }
        }
        for (y in h - 1 downTo 0) {
            val row = y * w
            for (x in w - 1 downTo 0) {
                val i = row + x
                var v = d[i]
                if (v == 0f) continue
                if (x + 1 < w) v = min(v, d[i + 1] + 1f)
                if (y + 1 < h) {
                    v = min(v, d[i + w] + 1f)
                    if (x > 0) v = min(v, d[i + w - 1] + diag)
                    if (x + 1 < w) v = min(v, d[i + w + 1] + diag)
                }
                d[i] = v
            }
        }
        return d
    }

    fun invert(m: ByteArray): ByteArray = ByteArray(m.size) { if (m[it].toInt() != 0) 0 else 1 }

    /** Grows a mask by r pixels. */
    fun dilate(m: ByteArray, w: Int, h: Int, r: Float): ByteArray {
        val d = distanceTo(m, w, h)
        return ByteArray(m.size) { if (d[it] <= r) 1 else 0 }
    }

    /** Shrinks a mask by r pixels; everything outside the picture counts as outside. */
    fun erode(m: ByteArray, w: Int, h: Int, r: Float): ByteArray {
        val d = distanceTo(invert(m), w, h)
        return ByteArray(m.size) { i ->
            val x = i % w
            val y = i / w
            if (m[i].toInt() != 0 && d[i] > r && x >= r && y >= r && x < w - r && y < h - r) 1 else 0
        }
    }

    /** Labels 8-connected regions (1-based labels). */
    fun components(m: ByteArray, w: Int, h: Int): Components {
        val label = IntArray(w * h)
        val blobs = ArrayList<Blob2D>()
        val stack = IntArray(w * h)
        for (s in m.indices) {
            if (m[s].toInt() == 0 || label[s] != 0) continue
            val id = blobs.size + 1
            val b = Blob2D(0, false, w, h, 0, 0)
            var n = 0
            stack[n++] = s
            label[s] = id
            while (n > 0) {
                val i = stack[--n]
                val x = i % w
                val y = i / w
                b.area++
                if (x < b.x0) b.x0 = x
                if (x > b.x1) b.x1 = x
                if (y < b.y0) b.y0 = y
                if (y > b.y1) b.y1 = y
                if (x == 0 || y == 0 || x == w - 1 || y == h - 1) b.touchesEdge = true
                for (dy in -1..1) {
                    val ny = y + dy
                    if (ny < 0 || ny >= h) continue
                    for (dx in -1..1) {
                        val nx = x + dx
                        if (nx < 0 || nx >= w) continue
                        val j = ny * w + nx
                        if (m[j].toInt() != 0 && label[j] == 0) {
                            label[j] = id
                            stack[n++] = j
                        }
                    }
                }
            }
            blobs.add(b)
        }
        return Components(label, blobs)
    }

    /** Pixels reachable from the picture's edge through `open` pixels (4-connected). */
    fun floodFromEdge(open: ByteArray, w: Int, h: Int): ByteArray {
        val out = ByteArray(w * h)
        val stack = IntArray(w * h)
        var n = 0
        fun push(i: Int) {
            if (open[i].toInt() != 0 && out[i].toInt() == 0) {
                out[i] = 1
                stack[n++] = i
            }
        }
        for (x in 0 until w) {
            push(x)
            push((h - 1) * w + x)
        }
        for (y in 0 until h) {
            push(y * w)
            push(y * w + w - 1)
        }
        while (n > 0) {
            val i = stack[--n]
            val x = i % w
            if (x > 0) push(i - 1)
            if (x + 1 < w) push(i + 1)
            if (i >= w) push(i - w)
            if (i + w < open.size) push(i + w)
        }
        return out
    }

    private fun median(xs: IntArray, count: Int): Int {
        if (count <= 0) return 128
        xs.sort(0, count)
        return xs[count ushr 1]
    }

    /**
     * Fills pixels with low `known` from their surroundings, smoothly, at any distance
     * (push-pull pyramid). Edits `rgb` (0-255, 3 per pixel) in place.
     */
    fun fillUnknown(rgb: FloatArray, known: FloatArray, w: Int, h: Int) {
        if (w < 2 && h < 2) return
        val w2 = max(1, w shr 1)
        val h2 = max(1, h shr 1)
        if (w2 == w && h2 == h) return
        val small = FloatArray(w2 * h2 * 3)
        val smallKnown = FloatArray(w2 * h2)
        for (y in 0 until h) {
            val ty = min(h2 - 1, y shr 1)
            for (x in 0 until w) {
                val i = y * w + x
                val k = known[i]
                if (k <= 0f) continue
                val j = ty * w2 + min(w2 - 1, x shr 1)
                small[j * 3] += rgb[i * 3] * k
                small[j * 3 + 1] += rgb[i * 3 + 1] * k
                small[j * 3 + 2] += rgb[i * 3 + 2] * k
                smallKnown[j] += k
            }
        }
        for (j in smallKnown.indices) {
            val k = smallKnown[j]
            if (k <= 0f) continue
            small[j * 3] /= k
            small[j * 3 + 1] /= k
            small[j * 3 + 2] /= k
            smallKnown[j] = min(1f, k)
        }
        fillUnknown(small, smallKnown, w2, h2)
        for (y in 0 until h) {
            val fy = max(0f, min((h2 - 1).toFloat(), (y + 0.5f) / 2f - 0.5f))
            val y0 = fy.toInt()
            val y1 = min(h2 - 1, y0 + 1)
            val ty = fy - y0
            for (x in 0 until w) {
                val i = y * w + x
                val k = known[i]
                if (k >= 1f) continue
                val fx = max(0f, min((w2 - 1).toFloat(), (x + 0.5f) / 2f - 0.5f))
                val x0 = fx.toInt()
                val x1 = min(w2 - 1, x0 + 1)
                val tx = fx - x0
                val i00 = (y0 * w2 + x0) * 3
                val i10 = (y0 * w2 + x1) * 3
                val i01 = (y1 * w2 + x0) * 3
                val i11 = (y1 * w2 + x1) * 3
                val omt = 1f - tx
                val omy = 1f - ty
                val omk = 1f - k
                for (c in 0 until 3) {
                    val a = small[i00 + c] * omt + small[i10 + c] * tx
                    val b = small[i01 + c] * omt + small[i11 + c] * tx
                    rgb[i * 3 + c] = rgb[i * 3 + c] * k + (a * omy + b * ty) * omk
                }
            }
        }
    }

    /** Crops to the mask, softens its edge, and packs it as a Cutout with the rig moved along. */
    private fun pack(rgb: FloatArray, mask: ByteArray, w: Int, h: Int, rig: Rig?): LiftedCutout? {
        var x0 = w
        var y0 = h
        var x1 = -1
        var y1 = -1
        for (i in mask.indices) {
            if (mask[i].toInt() == 0) continue
            val x = i % w
            val y = i / w
            if (x < x0) x0 = x
            if (x > x1) x1 = x
            if (y < y0) y0 = y
            if (y > y1) y1 = y
        }
        if (x1 - x0 < 8 || y1 - y0 < 8) return null
        val m = 3
        x0 -= m; y0 -= m; x1 += m; y1 += m
        val cw = x1 - x0 + 1
        val ch = y1 - y0 + 1
        val full = RgbaImage(cw, ch)
        val out = full.data
        for (y in 0 until ch) {
            val sy = y + y0
            val cy = sy.coerceIn(0, h - 1)
            for (x in 0 until cw) {
                val sx = x + x0
                var sum = 0
                for (dy in -1..1) {
                    val py = sy + dy
                    if (py < 0 || py >= h) continue
                    for (dx in -1..1) {
                        val px = sx + dx
                        if (px >= 0 && px < w && mask[py * w + px].toInt() != 0) {
                            sum += if (dx == 0 && dy == 0) 4 else if (dx == 0 || dy == 0) 2 else 1
                        }
                    }
                }
                val i = cy * w + sx.coerceIn(0, w - 1)
                val o = (y * cw + x) * 4
                out[o] = rgb[i * 3].roundToInt().coerceIn(0, 255).toByte()
                out[o + 1] = rgb[i * 3 + 1].roundToInt().coerceIn(0, 255).toByte()
                out[o + 2] = rgb[i * 3 + 2].roundToInt().coerceIn(0, 255).toByte()
                out[o + 3] = ((sum / 16f) * 255f).roundToInt().coerceIn(0, 255).toByte()
            }
        }
        val s = min(1f, MAX_CUTOUT.toFloat() / max(cw, ch))
        val canvas = full.resized(max(1, (cw * s).roundToInt()), max(1, (ch * s).roundToInt()))
        val preview = Cutout.onWhite(canvas)

        fun px(p: RigPoint): RigPoint = RigPoint(
            ((((p.x / 1000f) * w - x0) / cw) * 1000f).roundToInt().toFloat(),
            ((((p.y / 1000f) * h - y0) / ch) * 1000f).roundToInt().toFloat(),
        )
        fun bones(list: List<RigBone>) = list.map { RigBone(px(it.from), px(it.to)) }
        fun spot(e: RigSpot) = RigSpot(px(e.c), (e.w * w) / cw, (e.h * h) / ch)
        fun mouth(e: RigMouth) = RigMouth(px(e.c), (e.w * w) / cw, (e.h * h) / ch, e.open)

        val movedRig = rig?.let {
            Rig(
                eyes = it.eyes.map(::spot),
                mouth = it.mouth?.let(::mouth),
                neck = it.neck?.let(::px),
                arms = bones(it.arms),
                legs = bones(it.legs),
                wings = bones(it.wings),
                tails = bones(it.tails),
                floppy = bones(it.floppy),
            )
        }
        return LiftedCutout(CutoutImage(canvas, preview, cw.toFloat() / ch), movedRig)
    }

    /** Gray-backed picture -> transparent cutout. Null when there is nothing (or everything) left. */
    fun cutoutFromLifted(src: RgbaImage, rig: Rig?, alive: Boolean = true): LiftedCutout? {
        val img = readPixels(src, MAX_WORK)
        val w = img.width
        val h = img.height
        val d = img.data
        val total = w * h
        val size = max(w, h).toFloat()

        // The backdrop's gray, measured along the border.
        val maxSamples = ((w + 1) / 2) * 4 + ((h + 1) / 2) * 4
        val ringR = IntArray(maxSamples)
        val ringG = IntArray(maxSamples)
        val ringB = IntArray(maxSamples)
        var ringN = 0
        fun sampleAt(x: Int, y: Int) {
            val p = (y.coerceIn(0, h - 1) * w + x.coerceIn(0, w - 1)) * 4
            ringR[ringN] = d[p].toInt() and 255
            ringG[ringN] = d[p + 1].toInt() and 255
            ringB[ringN] = d[p + 2].toInt() and 255
            ringN++
        }
        val ys = intArrayOf(1, 4, h - 5, h - 2)
        val xs = intArrayOf(1, 4, w - 5, w - 2)
        var sx = 0
        while (sx < w) {
            for (y in ys) sampleAt(sx, y)
            sx += 2
        }
        var sy = 0
        while (sy < h) {
            for (x in xs) sampleAt(x, sy)
            sy += 2
        }
        val bgR = median(ringR, ringN)
        val bgG = median(ringG, ringN)
        val bgB = median(ringB, ringN)
        val bgMax = max(bgR, max(bgG, bgB))

        val rgb = FloatArray(total * 3)
        val grayish = ByteArray(total)
        val backdrop = ByteArray(total)
        val white = ByteArray(total)
        for (i in 0 until total) {
            val r = d[i * 4].toInt() and 255
            val g = d[i * 4 + 1].toInt() and 255
            val b = d[i * 4 + 2].toInt() and 255
            rgb[i * 3] = r.toFloat()
            rgb[i * 3 + 1] = g.toFloat()
            rgb[i * 3 + 2] = b.toFloat()
            val off = max(abs(r - bgR), max(abs(g - bgG), abs(b - bgB)))
            if (off < 22) grayish[i] = 1
            if (off < 11) backdrop[i] = 1
            val mn = min(r, min(g, b))
            val mx = max(r, max(g, b))
            if (mn > bgMax + 12 && mx - mn < 26) white[i] = 1
        }
        val outside = floodFromEdge(grayish, w, h)

        // A thin white rim is the paper the drawing was "cut" from: peel it off. White areas
        // wider than the rim (fur trims, beards, snow) are part of the drawing and stay.
        val rim = max(5f, size * 0.026f)
        val wide = dilate(erode(white, w, h, rim / 2f), w, h, rim / 2f + 1.5f)
        val peelable = ByteArray(total)
        for (i in 0 until total) {
            if (outside[i].toInt() != 0 || (white[i].toInt() != 0 && wide[i].toInt() == 0) || (grayish[i].toInt() != 0 && wide[i].toInt() == 0)) {
                peelable[i] = 1
            }
        }
        val peeled = floodFromEdge(peelable, w, h)
        val fromGray = distanceTo(outside, w, h)
        var solid = ByteArray(total) { i ->
            if (peeled[i].toInt() != 0 && fromGray[i] <= rim * 1.3f) 0 else 1
        }

        // Gray areas closed in by the drawing are real holes (a wreath, the gap inside a bent arm)...
        val enclosed = ByteArray(total) { i ->
            if (solid[i].toInt() != 0 && grayish[i].toInt() != 0 && outside[i].toInt() == 0) 1 else 0
        }
        val gaps = components(erode(enclosed, w, h, 1.5f), w, h)
        val holes = ByteArray(total)
        var holeArea = 0
        var solidArea = 0
        for (i in 0 until total) {
            if (solid[i].toInt() != 0) solidArea++
            val id = gaps.label[i]
            if (id > 0 && gaps.blobs[id - 1].area > total * 0.0025f) {
                holes[i] = 1
                holeArea++
            }
        }
        if (holeArea > 0) {
            val all = dilate(holes, w, h, 2.5f)
            // ...unless almost nothing but outline is left: then it was drawn hollow, so it is paper-white inside.
            val lineDrawing = (solidArea - holeArea) < solidArea * 0.34f
            for (i in 0 until total) {
                if (all[i].toInt() == 0 || enclosed[i].toInt() == 0) continue
                if (lineDrawing) {
                    rgb[i * 3] = 252f; rgb[i * 3 + 1] = 252f; rgb[i * 3 + 2] = 252f
                    backdrop[i] = 0
                } else {
                    solid[i] = 0
                }
            }
        }

        // Close hairline gaps between strokes along the edge, then drop crumbs.
        val close = size * 0.007f
        val closed = invert(dilate(invert(dilate(solid, w, h, close)), w, h, close))
        for (i in 0 until total) if (closed[i].toInt() != 0 && holes[i].toInt() == 0) solid[i] = 1
        val parts = components(solid, w, h)
        var largest = 0
        for (b in parts.blobs) if (b.area > largest) largest = b.area
        if (largest < total * 0.01f || largest > total * 0.97f) return null
        val keep = BooleanArray(parts.blobs.size) { idx ->
            val b = parts.blobs[idx]
            b.area == largest || (b.area > largest * 0.006f && !(b.touchesEdge && b.area < largest * 0.2f))
        }
        solid = ByteArray(total) { i ->
            val id = parts.label[i]
            if (solid[i].toInt() != 0 && id > 0 && keep[id - 1]) 1 else 0
        }

        // A house or box drawn with loose, open lines has no inside yet: give it paper-white walls.
        val hollow = ByteArray(total)
        if (!alive) {
            val reach = size * 0.1f
            val walls = invert(dilate(invert(dilate(solid, w, h, reach)), w, h, reach))
            val body = invert(floodFromEdge(invert(walls), w, h))
            var solidCnt = 0
            var bodyCnt = 0
            for (i in 0 until total) {
                if (solid[i].toInt() != 0) solidCnt++
                if (body[i].toInt() != 0) bodyCnt++
            }
            if (solidCnt < bodyCnt * 0.55f) {
                for (i in 0 until total) {
                    if (body[i].toInt() == 0 || (solid[i].toInt() != 0 && grayish[i].toInt() == 0)) continue
                    hollow[i] = 1
                    solid[i] = 1
                    rgb[i * 3] = 252f; rgb[i * 3 + 1] = 252f; rgb[i * 3 + 2] = 252f
                }
            }
        }

        // Pixels right at the edge are part gray: repaint them from just inside.
        val depth = distanceTo(invert(solid), w, h)
        val known = FloatArray(total)
        for (i in 0 until total) {
            if (solid[i].toInt() == 0) continue
            known[i] = when {
                depth[i] > 2.2f -> 1f
                depth[i] > 1.2f -> 0.25f
                else -> 0.04f
            }
            if (hollow[i].toInt() != 0) known[i] = 1f
            else if (outside[i].toInt() != 0 || backdrop[i].toInt() != 0 || (peeled[i].toInt() != 0 && grayish[i].toInt() != 0)) {
                known[i] = 0f
            }
        }
        fillUnknown(rgb, known, w, h)
        return pack(rgb, solid, w, h, rig)
    }

    /**
     * For wild scribbles, where any redrawn copy would be a different picture: the child's real
     * strokes, cut out of the photo as one soft blob of paper (it gets googly eyes later).
     */
    fun cutoutFromScribble(src: RgbaImage): ScribbleCutout? {
        val img = readPixels(src, 640)
        val w = img.width
        val h = img.height
        val d = img.data
        val total = w * h
        val size = max(w, h).toFloat()

        // Even out the light: paper colour = local bright level.
        val cell = max(8, (size / 24f).roundToInt())
        val gw = ceil(w.toFloat() / cell).toInt()
        val gh = ceil(h.toFloat() / cell).toInt()
        val paper = FloatArray(total * 3)
        val paperKnown = FloatArray(total)
        val cellSamples = ArrayList<Int>(256) // packed: (sum << 24) won't fit; store indices into d
        for (gy in 0 until gh) {
            val yEnd = min(h, (gy + 1) * cell)
            for (gx in 0 until gw) {
                val xEnd = min(w, (gx + 1) * cell)
                cellSamples.clear()
                var y = gy * cell
                while (y < yEnd) {
                    var x = gx * cell
                    while (x < xEnd) {
                        cellSamples.add(y * w + x)
                        x += 2
                    }
                    y += 2
                }
                if (cellSamples.isEmpty()) continue
                cellSamples.sortByDescending { idx ->
                    val p = idx * 4
                    (d[p].toInt() and 255) + (d[p + 1].toInt() and 255) + (d[p + 2].toInt() and 255)
                }
                val tIdx = cellSamples[(cellSamples.size * 0.12f).toInt().coerceIn(0, cellSamples.size - 1)]
                val tp = tIdx * 4
                val i = min(h - 1, gy * cell + (cell shr 1)) * w + min(w - 1, gx * cell + (cell shr 1))
                paper[i * 3] = (d[tp].toInt() and 255).toFloat()
                paper[i * 3 + 1] = (d[tp + 1].toInt() and 255).toFloat()
                paper[i * 3 + 2] = (d[tp + 2].toInt() and 255).toFloat()
                paperKnown[i] = 1f
            }
        }
        fillUnknown(paper, paperKnown, w, h)

        val rgb = FloatArray(total * 3)
        val ink = ByteArray(total)
        for (i in 0 until total) {
            var mx = 0f
            var mn = 255f
            for (c in 0 until 3) {
                val dv = (d[i * 4 + c].toInt() and 255).toFloat()
                val v = min(255f, (dv / max(40f, paper[i * 3 + c])) * 250f)
                val p = max(0f, min(255f, 252f - (252f - v) * 1.35f))
                rgb[i * 3 + c] = p
                if (p > mx) mx = p
                if (p < mn) mn = p
            }
            if (mx < 205f || mx - mn > 34f) ink[i] = 1
        }
        val grown = dilate(ink, w, h, size * 0.022f)
        val blob = erode(grown, w, h, size * 0.012f)
        val rounded = dilate(erode(blob, w, h, size * 0.05f), w, h, size * 0.055f)
        val filled = invert(floodFromEdge(invert(rounded), w, h))
        val parts = components(filled, w, h)
        if (parts.blobs.isEmpty()) return null
        var best = 0
        for (idx in parts.blobs.indices) {
            if (parts.blobs[idx].area > parts.blobs[best].area) best = idx
        }
        if (parts.blobs[best].area < total * 0.03f) return null
        val mask = ByteArray(total) { i ->
            val x = ((i % w).toFloat() / w) * 2f - 1f
            val y = ((i / w).toFloat() / h) * 2f - 1f
            if (filled[i].toInt() != 0 && parts.label[i] == best + 1 && abs(x).pow(3.2f) + abs(y).pow(3.2f) < 0.97f) 1 else 0
        }
        val packed = pack(rgb, mask, w, h, null) ?: return null
        return ScribbleCutout(packed.cutout, Rig.empty())
    }

    /** Direct ink is already on white paper. Keep detached marks even on the very edge. */
    fun cutoutFromSketch(src: RgbaImage): ScribbleCutout? {
        val pad = 12
        val w = src.width + 2 * pad
        val h = src.height + 2 * pad
        val ink = ByteArray(w * h)
        val rgb = FloatArray(w * h * 3) { 255f }
        var x0 = w
        var y0 = h
        var x1 = -1
        var y1 = -1
        for (i in 0 until src.width * src.height) {
            if (src.a(i) == 0 || minOf(src.r(i), src.g(i), src.b(i)) >= 235) continue
            val x = i % src.width
            val y = i / src.width
            val j = (y + pad) * w + x + pad
            x0 = min(x0, x); y0 = min(y0, y); x1 = max(x1, x); y1 = max(y1, y)
            ink[j] = 1
            rgb[3 * j] = src.r(i).toFloat()
            rgb[3 * j + 1] = src.g(i).toFloat()
            rgb[3 * j + 2] = src.b(i).toFloat()
        }
        if (x1 < 0) return null
        val rim = (max(x1 - x0, y1 - y0) * 0.015f).coerceIn(4f, 10f)
        val mask = invert(floodFromEdge(invert(dilate(ink, w, h, rim)), w, h))
        val cut = pack(rgb, mask, w, h, null)?.cutout ?: return null
        return ScribbleCutout(cut, sketchRig(cut.image))
    }

    /** Match the web's normalized 0–1000 eye, mouth and leg coordinates on the trimmed image. */
    private fun sketchRig(image: RgbaImage): Rig {
        val scale = min(1f, 224f / max(image.width, image.height))
        val w = max(1, (image.width * scale).roundToInt())
        val h = max(1, (image.height * scale).roundToInt())
        val mini = image.resized(w, h)
        val dark = ByteArray(w * h) { i ->
            if (mini.a(i) > 200 && maxOf(mini.r(i), mini.g(i), mini.b(i)) < 116) 1 else 0
        }
        val marks = components(dark, w, h).blobs.filter { it.area >= 4 && !it.touchesEdge }
            .sortedByDescending { it.area }.take(36).map { b ->
                RigSpot(
                    RigPoint((b.x0 + b.x1 + 1) * 500f / w, (b.y0 + b.y1 + 1) * 500f / h),
                    (b.x1 - b.x0 + 1) * 1000f / w, (b.y1 - b.y0 + 1) * 1000f / h,
                )
            }
        val dots = marks.filter {
            it.c.y in 100f..630f && it.c.x in 90f..910f && it.w <= 175 && it.h <= 210 && it.w / it.h in 0.34f..2.2f
        }
        var best = Float.POSITIVE_INFINITY
        var eyes = emptyList<RigSpot>()
        for (a in dots) for (b in dots) {
            val dx = b.c.x - a.c.x
            val dy = abs(b.c.y - a.c.y)
            val ratio = a.w * a.h / (b.w * b.h)
            if (dx !in 105f..610f || dy > min(80f, dx * 0.25f) || ratio !in 0.33f..3f) continue
            val score = dy + abs(a.w - b.w) + abs(a.h - b.h) + abs(500 - (a.c.x + b.c.x) / 2) * 0.4f
            if (score < best) {
                best = score
                eyes = listOf(a, b)
            }
        }
        val mouth = if (eyes.size == 2) {
            val (l, r) = eyes
            val mid = (l.c.x + r.c.x) / 2
            val span = r.c.x - l.c.x
            val below = max(l.c.y + l.h / 2, r.c.y + r.h / 2)
            marks.firstOrNull { m ->
                abs(mid - m.c.x) < span * 0.32f && m.c.y - m.h / 2 > below && m.c.y - below < 245 &&
                    m.w >= span * 0.35f && m.w < span * 1.6f && m.h < 190 && m.w > m.h * 1.3f
            }?.let { RigMouth(it.c, it.w, it.h) }
        } else null
        fun runs(y: Int): List<Float> {
            val out = mutableListOf<Float>()
            var x = 0
            while (x < w) {
                if (mini.a(y * w + x) < 150) { x++; continue }
                val start = x
                while (x < w && mini.a(y * w + x) >= 150) x++
                if (x - start >= 3) out.add((start + x) * 500f / w)
            }
            return out
        }
        val feet = runs(h * 89 / 100)
        val shins = runs(h * 79 / 100)
        val legs = if (feet.size == 2 && shins.size == 2 && feet[1] - feet[0] > 120 &&
            feet.indices.all { abs(feet[it] - shins[it]) < 125 }) {
            feet.indices.map { RigBone(RigPoint(shins[it], 695f), RigPoint(feet[it], 932f)) }
        } else emptyList()
        return Rig(eyes = eyes, mouth = mouth, legs = legs)
    }
}

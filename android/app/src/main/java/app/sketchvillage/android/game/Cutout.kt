package app.sketchvillage.android.game

import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

/**
 * Port of src/cutout.ts: turns a photo of a drawing on paper into a clean
 * cutout (paper lighting normalisation, inkiness, Otsu threshold, outline
 * closing, enclosed fill, clutter removal, multi-drawing splitting, feathered edge, crop).
 * Pure Kotlin over [RgbaImage] so it runs off the main thread and in JVM tests.
 */
object Cutout {
    const val MAX_ANALYSIS = 640
    const val MAX_SOURCE = 1440

    class Analysis(val w: Int, val h: Int, val norm: FloatArray, val ink: FloatArray, val autoThreshold: Float)

    class Crop(val x: Int, val y: Int, val w: Int, val h: Int)

    /** `image`: transparent cutout (max 512 px); `preview`: composited on white (max 384 px). */
    class Result(val image: RgbaImage, val preview: RgbaImage, val aspect: Float, val coverage: Float, val crop: Crop)

    class SplitDrawing(
        val analysis: Analysis,
        val excluded: ByteArray,
        val bbox: Crop,
        val crop: Crop,
        val area: Int,
    )

    // ------------------------------------------------------------------ paper model

    fun fastBlur(src: FloatArray, w: Int, h: Int, r: Int): FloatArray {
        val tmp = FloatArray(w * h)
        val out = FloatArray(w * h)
        for (y in 0 until h) {
            val row = y * w
            var s = 0f
            var c = 0
            for (x in 0 until min(w, r + 1)) { s += src[row + x]; c++ }
            for (x in 0 until w) {
                tmp[row + x] = s / c
                val add = x + r + 1
                val rem = x - r
                if (add < w) { s += src[row + add]; c++ }
                if (rem >= 0) { s -= src[row + rem]; c-- }
            }
        }
        for (x in 0 until w) {
            var s = 0f
            var c = 0
            for (y in 0 until min(h, r + 1)) { s += tmp[y * w + x]; c++ }
            for (y in 0 until h) {
                out[y * w + x] = s / c
                val add = y + r + 1
                val rem = y - r
                if (add < h) { s += tmp[add * w + x]; c++ }
                if (rem >= 0) { s -= tmp[rem * w + x]; c-- }
            }
        }
        return out
    }

    private class Paper(val tw: Int, val th: Int, val rgb: FloatArray, val sheet: ByteArray?)

    private fun findSheet(weight: FloatArray, tw: Int, th: Int): ByteArray? {
        val cells = tw * th
        val label = IntArray(cells) { -1 }
        var best = -1
        var bestSize = 0
        val stack = IntStack()
        for (start in 0 until cells) {
            if (weight[start] == 0f || label[start] != -1) continue
            var size = 0
            label[start] = start
            stack.push(start)
            while (stack.isNotEmpty()) {
                val t = stack.pop()
                size++
                val x = t % tw
                val y = t / tw
                fun visit(u: Int) { if (weight[u] != 0f && label[u] == -1) { label[u] = start; stack.push(u) } }
                if (x > 0) visit(t - 1)
                if (x < tw - 1) visit(t + 1)
                if (y > 0) visit(t - tw)
                if (y < th - 1) visit(t + tw)
            }
            if (size > bestSize) { bestSize = size; best = start }
        }
        if (best < 0 || bestSize < cells * 0.12f) return null
        val sheet = ByteArray(cells)
        for (t in 0 until cells) if (label[t] == best) sheet[t] = 1
        val outside = ByteArray(cells)
        fun push(t: Int) { if (outside[t].toInt() == 0 && sheet[t].toInt() == 0) { outside[t] = 1; stack.push(t) } }
        for (x in 0 until tw) { push(x); push((th - 1) * tw + x) }
        for (y in 0 until th) { push(y * tw); push(y * tw + tw - 1) }
        while (stack.isNotEmpty()) {
            val t = stack.pop()
            val x = t % tw
            val y = t / tw
            if (x > 0) push(t - 1)
            if (x < tw - 1) push(t + 1)
            if (y > 0) push(t - tw)
            if (y < th - 1) push(t + tw)
        }
        val inner = ByteArray(cells)
        for (y in 1 until th - 1) for (x in 1 until tw - 1) {
            val t = y * tw + x
            if (outside[t].toInt() != 0) continue
            if (outside[t - 1].toInt() != 0 || outside[t + 1].toInt() != 0 || outside[t - tw].toInt() != 0 || outside[t + tw].toInt() != 0) continue
            inner[t] = 1
        }
        return inner
    }

    private fun fitPaper(img: RgbaImage): Paper {
        val W = img.width
        val H = img.height
        val d = img.data
        val q = max(1, (max(W, H) / 200f).roundToInt())
        val tw = ceil(W.toFloat() / q).toInt()
        val th = ceil(H.toFloat() / q).toInt()
        val cells = tw * th
        val cr = FloatArray(cells)
        val cg = FloatArray(cells)
        val cb = FloatArray(cells)
        val cl = FloatArray(cells) { -1f }
        for (y in 0 until H) {
            val ty = (y / q) * tw
            for (x in 0 until W) {
                val k = (y * W + x) * 4
                val r = (d[k].toInt() and 255) / 255f
                val g = (d[k + 1].toInt() and 255) / 255f
                val b = (d[k + 2].toInt() and 255) / 255f
                val l = 0.299f * r + 0.587f * g + 0.114f * b
                val t = ty + x / q
                if (l > cl[t]) { cl[t] = l; cr[t] = r; cg[t] = g; cb[t] = b }
            }
        }
        val sorted = cl.copyOf().also { it.sort() }
        val bright = sorted[floor(cells * 0.9).toInt()]
        val weight = FloatArray(cells)
        for (t in 0 until cells) {
            val mx = max(cr[t], max(cg[t], cb[t]))
            val mn = min(cr[t], min(cg[t], cb[t]))
            val sat = if (mx > 0) (mx - mn) / mx else 0f
            weight[t] = if (cl[t] > bright * 0.6f && sat < 0.22f) 1f else 0f
        }
        val rgb = FloatArray(cells * 3)
        val chans = arrayOf(cr, cg, cb)
        val filled = BooleanArray(cells)
        val big = max(tw, th)
        for (radius in intArrayOf(max(2, (big * 0.03f).roundToInt()), (big * 0.12f).roundToInt(), big)) {
            val wsum = fastBlur(weight, tw, th, radius)
            val sums = chans.map { ch ->
                val v = FloatArray(cells) { ch[it] * weight[it] }
                fastBlur(v, tw, th, radius)
            }
            for (t in 0 until cells) {
                if (filled[t] || wsum[t] < 0.05f) continue
                for (c in 0 until 3) rgb[t * 3 + c] = sums[c][t] / wsum[t]
                filled[t] = true
            }
        }
        for (t in 0 until cells) if (!filled[t]) {
            val v = max(0.5f, bright)
            rgb[t * 3] = v; rgb[t * 3 + 1] = v; rgb[t * 3 + 2] = v
        }
        for (c in 0 until 3) {
            val ch = FloatArray(cells) { rgb[it * 3 + c] }
            val sm = fastBlur(ch, tw, th, 2)
            for (t in 0 until cells) rgb[t * 3 + c] = max(0.12f, sm[t])
        }
        return Paper(tw, th, rgb, findSheet(weight, tw, th))
    }

    private fun paperAt(p: Paper, fx: Float, fy: Float, out: FloatArray) {
        val x = min((p.tw - 1).toFloat(), max(0f, fx - 0.5f))
        val y = min((p.th - 1).toFloat(), max(0f, fy - 0.5f))
        val x0 = floor(x).toInt()
        val y0 = floor(y).toInt()
        val x1 = min(p.tw - 1, x0 + 1)
        val y1 = min(p.th - 1, y0 + 1)
        val ax = x - x0
        val ay = y - y0
        for (c in 0 until 3) {
            val a = p.rgb[(y0 * p.tw + x0) * 3 + c]
            val b = p.rgb[(y0 * p.tw + x1) * 3 + c]
            val d = p.rgb[(y1 * p.tw + x0) * 3 + c]
            val e = p.rgb[(y1 * p.tw + x1) * 3 + c]
            out[c] = (a * (1 - ax) + b * ax) * (1 - ay) + (d * (1 - ax) + e * ax) * ay
        }
    }

    /** Otsu's threshold over 128 bins, returned as a 0..1 value (bin centre). */
    fun otsu(values: FloatArray): Float {
        val bins = 128
        val hist = DoubleArray(bins)
        for (v in values) hist[min(bins - 1, max(0, floor(v * bins).toInt()))]++
        val total = values.size.toDouble()
        var sum = 0.0
        for (i in 0 until bins) sum += i * hist[i]
        var sumB = 0.0
        var wB = 0.0
        var best = 0.0
        var bestT = 0
        for (t in 0 until bins) {
            wB += hist[t]
            if (wB == 0.0) continue
            val wF = total - wB
            if (wF == 0.0) break
            sumB += t * hist[t]
            val mB = sumB / wB
            val mF = (sum - sumB) / wF
            val between = wB * wF * (mB - mF) * (mB - mF)
            if (between > best) { best = between; bestT = t }
        }
        return (bestT + 0.5f) / bins
    }

    fun analyze(img: RgbaImage): Analysis {
        val W = img.width
        val H = img.height
        val data = img.data
        val paper = fitPaper(img)
        val q = max(W.toFloat() / paper.tw, H.toFloat() / paper.th)
        val scale = min(1f, MAX_ANALYSIS.toFloat() / max(W, H))
        val w = max(1, (W * scale).roundToInt())
        val h = max(1, (H * scale).roundToInt())
        val n = w * h
        val sum = FloatArray(n * 3)
        val count = FloatArray(n)
        val dark = FloatArray(n)
        val bg = FloatArray(3)
        for (y in 0 until H) {
            val ay = min(h - 1, (y.toLong() * h / H).toInt())
            var lastCell = -1
            var bgL = 1f
            for (x in 0 until W) {
                val cell = floor(x / q).toInt()
                if (cell != lastCell) {
                    paperAt(paper, (x + 0.5f) / q, (y + 0.5f) / q, bg)
                    bgL = 0.299f * bg[0] + 0.587f * bg[1] + 0.114f * bg[2]
                    lastCell = cell
                }
                val k = (y * W + x) * 4
                val r = (data[k].toInt() and 255) / 255f
                val g = (data[k + 1].toInt() and 255) / 255f
                val b = (data[k + 2].toInt() and 255) / 255f
                val i = ay * w + min(w - 1, (x.toLong() * w / W).toInt())
                sum[i * 3] += r; sum[i * 3 + 1] += g; sum[i * 3 + 2] += b
                count[i]++
                val l = 0.299f * r + 0.587f * g + 0.114f * b
                val dd = (bgL - l) / bgL
                if (dd > dark[i]) dark[i] = dd
            }
        }
        val norm = FloatArray(n * 3)
        val chroma = FloatArray(n)
        val lumInk = FloatArray(n)
        val lw = floatArrayOf(0.299f, 0.587f, 0.114f)
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            paperAt(paper, (x + 0.5f) * W / w / q, (y + 0.5f) * H / h / q, bg)
            var mx = 0f
            var mn = 1f
            var lum = 0f
            for (c in 0 until 3) {
                val v = min(1f, sum[i * 3 + c] / max(1f, count[i]) / bg[c])
                norm[i * 3 + c] = v
                mx = max(mx, v); mn = min(mn, v)
                lum += v * lw[c]
            }
            chroma[i] = mx - mn
            lumInk[i] = 1 - lum
        }
        val chromaSm = fastBlur(chroma, w, h, 1)
        val ink = FloatArray(n)
        val sheet = paper.sheet
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            if (sheet != null) {
                val tx = min(paper.tw - 1, floor((x + 0.5f) * W / w / q).toInt())
                val ty = min(paper.th - 1, floor((y + 0.5f) * H / h / q).toInt())
                if (sheet[ty * paper.tw + tx].toInt() == 0) continue
            }
            ink[i] = min(1f, max(0f, max(dark[i] * 0.9f, max(lumInk[i], chromaSm[i] * 1.3f))))
        }
        val autoThreshold = min(0.32f, max(0.14f, otsu(ink) * 0.8f))
        return Analysis(w, h, norm, ink, autoThreshold)
    }

    // ------------------------------------------------------------------ morphology

    fun morph(mask: ByteArray, w: Int, h: Int, r: Int, dilate: Boolean): ByteArray {
        val tmp = ByteArray(w * h)
        val out = ByteArray(w * h)
        if (r <= 0) { mask.copyInto(out); return out }
        val hit: Byte = if (dilate) 1 else 0
        val miss: Byte = if (dilate) 0 else 1
        for (y in 0 until h) for (x in 0 until w) {
            var v = miss
            for (d in -r..r) {
                val xx = x + d
                val m = if (xx < 0 || xx >= w) miss else mask[y * w + xx]
                if (m == hit) { v = hit; break }
            }
            tmp[y * w + x] = v
        }
        for (y in 0 until h) for (x in 0 until w) {
            var v = miss
            for (d in -r..r) {
                val yy = y + d
                val m = if (yy < 0 || yy >= h) miss else tmp[yy * w + x]
                if (m == hit) { v = hit; break }
            }
            out[y * w + x] = v
        }
        return out
    }

    fun boxBlur(src: FloatArray, w: Int, h: Int, r: Int): FloatArray {
        val tmp = FloatArray(w * h)
        val out = FloatArray(w * h)
        for (y in 0 until h) for (x in 0 until w) {
            var s = 0f
            var c = 0
            for (d in -r..r) { val xx = x + d; if (xx in 0 until w) { s += src[y * w + xx]; c++ } }
            tmp[y * w + x] = s / c
        }
        for (y in 0 until h) for (x in 0 until w) {
            var s = 0f
            var c = 0
            for (d in -r..r) { val yy = y + d; if (yy in 0 until h) { s += tmp[yy * w + x]; c++ } }
            out[y * w + x] = s / c
        }
        return out
    }

    fun fillEnclosed(mask: ByteArray, w: Int, h: Int): ByteArray {
        val outside = ByteArray(w * h)
        val stack = IntStack()
        fun push(i: Int) { if (outside[i].toInt() == 0 && mask[i].toInt() == 0) { outside[i] = 1; stack.push(i) } }
        for (x in 0 until w) { push(x); push((h - 1) * w + x) }
        for (y in 0 until h) { push(y * w); push(y * w + w - 1) }
        while (stack.isNotEmpty()) {
            val i = stack.pop()
            val x = i % w
            val y = i / w
            if (x > 0) push(i - 1)
            if (x < w - 1) push(i + 1)
            if (y > 0) push(i - w)
            if (y < h - 1) push(i + w)
        }
        return ByteArray(w * h) { if (outside[it].toInt() != 0) 0 else 1 }
    }

    fun keepMainComponents(obj: ByteArray, w: Int, h: Int, minRelative: Float = 0.08f): Pair<ByteArray, Int> {
        val label = IntArray(w * h) { -1 }
        val sizes = ArrayList<Int>()
        val stack = IntStack()
        for (start in 0 until w * h) {
            if (obj[start].toInt() == 0 || label[start] != -1) continue
            val id = sizes.size
            var size = 0
            label[start] = id
            stack.push(start)
            while (stack.isNotEmpty()) {
                val i = stack.pop()
                size++
                val x = i % w
                val y = i / w
                fun visit(j: Int) { if (obj[j].toInt() != 0 && label[j] == -1) { label[j] = id; stack.push(j) } }
                if (x > 0) visit(i - 1)
                if (x < w - 1) visit(i + 1)
                if (y > 0) visit(i - w)
                if (y < h - 1) visit(i + w)
            }
            sizes += size
        }
        val largest = sizes.maxOrNull() ?: 0
        val minKeep = max(largest * minRelative, w * h * 0.002f)
        val mask = ByteArray(w * h)
        for (i in 0 until w * h) if (label[i] >= 0 && sizes[label[i]] >= minKeep) mask[i] = 1
        return mask to largest
    }

    fun dropSpecks(mask: ByteArray, w: Int, h: Int, minArea: Int): ByteArray {
        val n = w * h
        val seen = ByteArray(n)
        val out = ByteArray(n)
        val stack = IntStack()
        val comp = IntStack()
        for (start in 0 until n) {
            if (mask[start].toInt() == 0 || seen[start].toInt() != 0) continue
            seen[start] = 1
            stack.push(start)
            comp.clear()
            while (stack.isNotEmpty()) {
                val i = stack.pop()
                comp.push(i)
                val x = i % w
                val y = i / w
                for (dy in -1..1) {
                    val yy = y + dy
                    if (yy < 0 || yy >= h) continue
                    for (dx in -1..1) {
                        val xx = x + dx
                        if (xx < 0 || xx >= w) continue
                        val j = yy * w + xx
                        if (mask[j].toInt() != 0 && seen[j].toInt() == 0) { seen[j] = 1; stack.push(j) }
                    }
                }
            }
            if (comp.size >= minArea) for (k in 0 until comp.size) out[comp[k]] = 1
        }
        return out
    }

    fun dropEdgeClutter(mask: ByteArray, w: Int, h: Int): ByteArray {
        val n = w * h
        val label = IntArray(n) { -1 }
        val sizes = ArrayList<Int>()
        val touches = ArrayList<Boolean>()
        val stack = IntStack()
        for (start in 0 until n) {
            if (mask[start].toInt() == 0 || label[start] != -1) continue
            val id = sizes.size
            var size = 0
            var edge = false
            label[start] = id
            stack.push(start)
            while (stack.isNotEmpty()) {
                val i = stack.pop()
                size++
                val x = i % w
                val y = i / w
                if (x == 0 || y == 0 || x == w - 1 || y == h - 1) edge = true
                if (x > 0 && mask[i - 1].toInt() != 0 && label[i - 1] == -1) { label[i - 1] = id; stack.push(i - 1) }
                if (x < w - 1 && mask[i + 1].toInt() != 0 && label[i + 1] == -1) { label[i + 1] = id; stack.push(i + 1) }
                if (y > 0 && mask[i - w].toInt() != 0 && label[i - w] == -1) { label[i - w] = id; stack.push(i - w) }
                if (y < h - 1 && mask[i + w].toInt() != 0 && label[i + w] == -1) { label[i + w] = id; stack.push(i + w) }
            }
            sizes += size
            touches += edge
        }
        if (sizes.isEmpty()) return mask
        val largest = sizes.max()
        val out = ByteArray(n)
        for (i in 0 until n) {
            val id = label[i]
            if (id < 0) continue
            if (!touches[id] || sizes[id] == largest || sizes[id] >= largest * 0.4f) out[i] = 1
        }
        return out
    }

    fun buildFilledMask(a: Analysis, threshold: Float, excluded: ByteArray? = null): ByteArray {
        val w = a.w
        val h = a.h
        val n = w * h
        var mask = ByteArray(n) { if (a.ink[it] > threshold && (excluded == null || excluded[it].toInt() == 0)) 1 else 0 }
        val dim = min(w, h)
        val rSmall = max(1, (dim / 220f).roundToInt())
        mask = morph(morph(mask, w, h, rSmall, true), w, h, rSmall, false)
        mask = dropSpecks(mask, w, h, max(6, (n * 0.00012f).roundToInt()))
        if (excluded != null) for (i in 0 until n) if (excluded[i].toInt() != 0) mask[i] = 0
        mask = dropEdgeClutter(mask, w, h)
        val filledSmall = fillEnclosed(mask, w, h)
        val rBig = max(rSmall + 1, (dim / 70f).roundToInt())
        val bridged = morph(morph(mask, w, h, rBig, true), w, h, rBig, false)
        val filledBig = fillEnclosed(bridged, w, h)
        val interiors = morph(morph(filledBig, w, h, rBig, false), w, h, rBig, true)
        val filled = ByteArray(n) {
            if (filledSmall[it].toInt() != 0 || (interiors[it].toInt() != 0 && filledBig[it].toInt() != 0)) 1 else 0
        }
        if (excluded != null) for (i in 0 until n) if (excluded[i].toInt() != 0) filled[i] = 0
        return filled
    }

    // ------------------------------------------------------------------ multi-drawing split

    private class Group(val root: Int, var area: Int, var minX: Int, var minY: Int, var maxX: Int, var maxY: Int)

    private fun cropAnalysis(a: Analysis, crop: Crop): Analysis {
        val cw = crop.w; val ch = crop.h; val cx0 = crop.x; val cy0 = crop.y
        val norm = FloatArray(cw * ch * 3)
        val ink = FloatArray(cw * ch)
        for (y in 0 until ch) {
            val sy = y + cy0
            for (x in 0 until cw) {
                val si = sy * a.w + (x + cx0)
                val di = y * cw + x
                ink[di] = a.ink[si]
                norm[di * 3] = a.norm[si * 3]
                norm[di * 3 + 1] = a.norm[si * 3 + 1]
                norm[di * 3 + 2] = a.norm[si * 3 + 2]
            }
        }
        return Analysis(cw, ch, norm, ink, a.autoThreshold)
    }

    /** Port of splitAnalysis() in src/cutout.ts (used for plainCutout fallback when AI models are unavailable). */
    fun splitAnalysis(a: Analysis, threshold: Float = a.autoThreshold): List<SplitDrawing> {
        val w = a.w
        val h = a.h
        val n = w * h
        if (n == 0) return emptyList()
        val filled = buildFilledMask(a, threshold)
        val label = IntArray(n) { -1 }
        val compArea = ArrayList<Int>()
        val compMinX = ArrayList<Int>()
        val compMinY = ArrayList<Int>()
        val compMaxX = ArrayList<Int>()
        val compMaxY = ArrayList<Int>()
        val stack = IntStack()

        for (start in 0 until n) {
            if (filled[start].toInt() == 0 || label[start] != -1) continue
            val id = compArea.size
            var area = 0
            var minX = w; var minY = h; var maxX = -1; var maxY = -1
            label[start] = id
            stack.push(start)
            while (stack.isNotEmpty()) {
                val i = stack.pop()
                area++
                val y = i / w
                val x = i - y * w
                if (x < minX) minX = x; if (x > maxX) maxX = x
                if (y < minY) minY = y; if (y > maxY) maxY = y
                for (yy in max(0, y - 1)..min(h - 1, y + 1)) {
                    val row = yy * w
                    for (xx in max(0, x - 1)..min(w - 1, x + 1)) {
                        val j = row + xx
                        if (filled[j].toInt() != 0 && label[j] == -1) {
                            label[j] = id
                            stack.push(j)
                        }
                    }
                }
            }
            compArea.add(area); compMinX.add(minX); compMinY.add(minY); compMaxX.add(maxX); compMaxY.add(maxY)
        }
        val kCount = compArea.size
        if (kCount == 0) return emptyList()

        val microMin = max(4, (n * 0.00008f).roundToInt())
        val alive = BooleanArray(kCount) { compArea[it] >= microMin }
        val aliveCount = alive.count { it }
        if (aliveCount == 0) return emptyList()

        val parent = IntArray(kCount) { it }
        fun find(x0: Int): Int {
            var r = x0
            while (parent[r] != r) r = parent[r]
            var x = x0
            while (parent[x] != r) {
                val next = parent[x]
                parent[x] = r
                x = next
            }
            return r
        }
        fun union(x: Int, y: Int) {
            val ra = find(x); val rb = find(y)
            if (ra != rb) parent[rb] = ra
        }

        val dim = min(w, h)
        val baseMergeDist = max(4, (dim * 0.025f).roundToInt())
        val smallAttachDist = max(baseMergeDist + 4, (dim * 0.048f).roundToInt())
        val maxExpand = ceil(smallAttachDist / 2f).toInt()

        if (aliveCount > 1 && maxExpand > 0) {
            val owner = IntArray(n) { i -> val id = label[i]; if (id >= 0 && alive[id]) id else -1 }
            val dist = ShortArray(n)
            val queue = IntArray(n)
            var qHead = 0; var qTail = 0
            for (y in 0 until h) {
                val row = y * w
                val hasUp = y > 0; val hasDn = y + 1 < h
                for (x in 0 until w) {
                    val i = row + x
                    val oa = owner[i]
                    if (oa < 0) continue
                    if ((x > 0 && owner[i - 1] != oa) || (x + 1 < w && owner[i + 1] != oa) ||
                        (hasUp && owner[i - w] != oa) || (hasDn && owner[i + w] != oa) ||
                        (hasUp && x > 0 && owner[i - w - 1] != oa) || (hasUp && x + 1 < w && owner[i - w + 1] != oa) ||
                        (hasDn && x > 0 && owner[i + w - 1] != oa) || (hasDn && x + 1 < w && owner[i + w + 1] != oa)
                    ) {
                        queue[qTail++] = i
                    }
                }
            }
            val pairDist = HashMap<Long, Int>()
            fun recordPair(aId: Int, bId: Int, d: Int) {
                val lo = min(aId, bId).toLong()
                val hi = max(aId, bId).toLong()
                val key = lo * kCount + hi
                val prev = pairDist[key]
                if (prev == null || d < prev) pairDist[key] = d
            }
            while (qHead < qTail) {
                val u = queue[qHead++]
                val oa = owner[u]
                val du = dist[u].toInt()
                val uy = u / w; val ux = u - uy * w
                for (yy in max(0, uy - 1)..min(h - 1, uy + 1)) {
                    val row = yy * w
                    for (xx in max(0, ux - 1)..min(w - 1, ux + 1)) {
                        val v = row + xx
                        val ob = owner[v]
                        if (ob == -1) {
                            if (du < maxExpand) {
                                owner[v] = oa
                                dist[v] = (du + 1).toShort()
                                queue[qTail++] = v
                            }
                        } else if (ob != oa) {
                            val d = du + dist[v].toInt() + 1
                            if (d <= smallAttachDist) recordPair(oa, ob, d)
                        }
                    }
                }
            }
            for ((key, d) in pairDist) {
                if (d <= baseMergeDist) union((key / kCount).toInt(), (key % kCount).toInt())
            }
            val aliveIds = (0 until kCount).filter { alive[it] }
            if (aliveIds.size <= 500) {
                for (i in aliveIds.indices) {
                    val ai = aliveIds[i]
                    for (j in aliveIds.indices) {
                        if (i == j) continue
                        val bi = aliveIds[j]
                        if (compArea[ai] <= compArea[bi] &&
                            compMinX[ai] >= compMinX[bi] - 2 && compMaxX[ai] <= compMaxX[bi] + 2 &&
                            compMinY[ai] >= compMinY[bi] - 2 && compMaxY[ai] <= compMaxY[bi] + 2
                        ) {
                            union(ai, bi)
                        }
                    }
                }
            }
            val groupArea = IntArray(kCount)
            var maxGroupArea = 0
            for (id in 0 until kCount) {
                if (!alive[id]) continue
                val r = find(id)
                groupArea[r] += compArea[id]
                if (groupArea[r] > maxGroupArea) maxGroupArea = groupArea[r]
            }
            val smallLimit = max(maxGroupArea * 0.07f, n * 0.004f)
            class Neighbor(val target: Int, val dist: Int, val targetArea: Int)
            val bestNeighbor = HashMap<Int, Neighbor>()
            fun consider(src: Int, dst: Int, d: Int) {
                if (groupArea[src] >= smallLimit) return
                val prev = bestNeighbor[src]
                val dstArea = groupArea[dst]
                if (prev == null || d < prev.dist || (d == prev.dist && dstArea > prev.targetArea)) {
                    bestNeighbor[src] = Neighbor(dst, d, dstArea)
                }
            }
            for ((key, d) in pairDist) {
                if (d > smallAttachDist) continue
                val ra = find((key / kCount).toInt())
                val rb = find((key % kCount).toInt())
                if (ra == rb) continue
                consider(ra, rb, d)
                consider(rb, ra, d)
            }
            for ((src, best) in bestNeighbor) union(src, best.target)
        }

        val groupMap = HashMap<Int, Group>()
        for (id in 0 until kCount) {
            if (!alive[id]) continue
            val r = find(id)
            val g = groupMap[r]
            if (g == null) {
                groupMap[r] = Group(r, compArea[id], compMinX[id], compMinY[id], compMaxX[id], compMaxY[id])
            } else {
                g.area += compArea[id]
                if (compMinX[id] < g.minX) g.minX = compMinX[id]
                if (compMinY[id] < g.minY) g.minY = compMinY[id]
                if (compMaxX[id] > g.maxX) g.maxX = compMaxX[id]
                if (compMaxY[id] > g.maxY) g.maxY = compMaxY[id]
            }
        }
        val allGroups = groupMap.values.toList()
        val largestArea = allGroups.maxOfOrNull { it.area } ?: 0
        if (largestArea == 0) return emptyList()
        val minArea = max(max(40, (n * 0.003f).roundToInt()), (largestArea * 0.05f).roundToInt())
        val minSpan = max(6, (dim * 0.03f).roundToInt())
        var kept = allGroups.filter { g ->
            val bw = g.maxX - g.minX + 1
            val bh = g.maxY - g.minY + 1
            g.area >= minArea && (bw >= minSpan || bh >= minSpan)
        }
        if (kept.size > 16) kept = kept.sortedByDescending { it.area }.take(16)
        if (kept.isEmpty()) return emptyList()

        val compToRoot = IntArray(kCount) { if (alive[it]) find(it) else -1 }
        val exclDilateR = max(2, (dim * 0.008f).roundToInt())

        return kept.map { g ->
            val bw = g.maxX - g.minX + 1
            val bh = g.maxY - g.minY + 1
            val pad = max(12, (max(bw, bh) * 0.15f).roundToInt())
            val cx0 = max(0, g.minX - pad)
            val cy0 = max(0, g.minY - pad)
            val cx1 = min(w - 1, g.maxX + pad)
            val cy1 = min(h - 1, g.maxY + pad)
            val cw = cx1 - cx0 + 1
            val ch = cy1 - cy0 + 1
            val cn = cw * ch
            val mask = ByteArray(cn)
            val otherRaw = ByteArray(cn)
            var hasOther = false
            for (y in 0 until ch) {
                val sy = y + cy0
                for (x in 0 until cw) {
                    val si = sy * w + (x + cx0)
                    val ci = y * cw + x
                    val cid = label[si]
                    if (cid >= 0 && compToRoot[cid] == g.root) {
                        mask[ci] = 1
                    } else if (filled[si].toInt() != 0) {
                        otherRaw[ci] = 1
                        hasOther = true
                    }
                }
            }
            val excluded = if (hasOther) {
                val ex = morph(otherRaw, cw, ch, exclDilateR, true)
                val ownGuard = morph(mask, cw, ch, 1, true)
                for (i in 0 until cn) if (ownGuard[i].toInt() != 0) ex[i] = 0
                ex
            } else ByteArray(cn)
            val crop = Crop(cx0, cy0, cw, ch)
            SplitDrawing(cropAnalysis(a, crop), excluded, Crop(g.minX, g.minY, bw, bh), crop, g.area)
        }
    }

    fun makeCutout(a: Analysis, threshold: Float, excluded: ByteArray? = null): Result? {
        val w = a.w
        val h = a.h
        val n = w * h
        val filled = buildFilledMask(a, threshold, excluded)
        val (main, largest) = keepMainComponents(filled, w, h, if (excluded != null) 0.02f else 0.08f)
        if (largest < n * 0.004f) return null
        val f = FloatArray(n) { main[it].toFloat() }
        val blurred = boxBlur(boxBlur(f, w, h, 2), w, h, 1)
        val alpha = FloatArray(n)
        var coverage = 0
        var minX = w
        var minY = h
        var maxX = -1
        var maxY = -1
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            val t = min(1f, max(0f, (blurred[i] - 0.3f) / 0.4f))
            val s = t * t * (3 - 2 * t)
            alpha[i] = s
            if (s > 0.5f) coverage++
            if (s > 0.02f) {
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }
        if (maxX < 0) return null
        val pad = 3
        minX = max(0, minX - pad); minY = max(0, minY - pad)
        maxX = min(w - 1, maxX + pad); maxY = min(h - 1, maxY + pad)
        val cw = maxX - minX + 1
        val ch = maxY - minY + 1
        val full = RgbaImage(cw, ch)
        val o = full.data
        for (y in 0 until ch) for (x in 0 until cw) {
            val i = (y + minY) * w + (x + minX)
            val k = (y * cw + x) * 4
            var rr = a.norm[i * 3].pow(1.15f)
            var gg = a.norm[i * 3 + 1].pow(1.15f)
            var bb = a.norm[i * 3 + 2].pow(1.15f)
            val l = 0.299f * rr + 0.587f * gg + 0.114f * bb
            val sat = 1.3f
            rr = l + (rr - l) * sat; gg = l + (gg - l) * sat; bb = l + (bb - l) * sat
            o[k] = (rr.coerceIn(0f, 1f) * 255).roundToInt().toByte()
            o[k + 1] = (gg.coerceIn(0f, 1f) * 252).roundToInt().toByte()
            o[k + 2] = (bb.coerceIn(0f, 1f) * 246).roundToInt().toByte()
            o[k + 3] = (alpha[i] * 255).roundToInt().toByte()
        }
        return Result(scale(full, 512), onWhite(scale(full, 384)), cw.toFloat() / ch, coverage.toFloat() / n, Crop(minX, minY, cw, ch))
    }

    fun scale(src: RgbaImage, maxSize: Int): RgbaImage {
        val s = min(1f, maxSize.toFloat() / max(src.width, src.height))
        if (s >= 1f) return src
        return src.resized(max(1, (src.width * s).roundToInt()), max(1, (src.height * s).roundToInt()))
    }

    /** Composites over white (the preview the namer model sees). */
    fun onWhite(src: RgbaImage): RgbaImage {
        val out = RgbaImage(src.width, src.height)
        val s = src.data
        val o = out.data
        for (i in 0 until src.width * src.height) {
            val a = (s[i * 4 + 3].toInt() and 255) / 255f
            for (c in 0 until 3) {
                val v = (s[i * 4 + c].toInt() and 255) * a + 255 * (1 - a)
                o[i * 4 + c] = v.roundToInt().coerceIn(0, 255).toByte()
            }
            o[i * 4 + 3] = -1
        }
        return out
    }
}

/** Growable int stack (avoids boxing in flood fills). */
class IntStack {
    private var a = IntArray(1024)
    var size = 0
        private set
    fun push(v: Int) {
        if (size == a.size) a = a.copyOf(size * 2)
        a[size++] = v
    }
    fun pop(): Int = a[--size]
    fun isNotEmpty() = size > 0
    fun clear() { size = 0 }
    operator fun get(i: Int) = a[i]
}

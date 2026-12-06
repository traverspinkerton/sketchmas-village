package app.sketchvillage.android.game

import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * "Balloon" inflation of a cutout silhouette into a plush mesh, ported 1:1
 * from src/inflate.ts (distance transform, pillow profile, relaxation,
 * Taubin outline smoothing, two-sided mesh with welded seam normals, and the
 * anatomy landmarks used for eyes/feet/wings/wheels). Pure JVM code.
 */
object Inflate {
    class P3(val x: Float, val y: Float, val z: Float, val radius: Float = 0f)

    class Anatomy(
        val width: Float,
        val maxZ: Float,
        val frontLeft: P3,
        val frontRight: P3,
        val frontRadius: Float,
        val sideLeft: P3,
        val sideRight: P3,
        val bottomMinX: Float, val bottomMaxX: Float, val bottomCenterX: Float, val bottomWidth: Float, val bottomZ: Float,
        val midMinX: Float, val midMaxX: Float, val midCenterX: Float, val midY: Float, val midZ: Float,
        val dominantRgb: IntArray,
    )

    class Result(val mesh: Mesh, val aspect: Float, val anatomy: Anatomy)

    private const val INF = 1e20

    private fun edt1d(f: DoubleArray, n: Int, d: DoubleArray, v: IntArray, z: DoubleArray) {
        var k = 0
        v[0] = 0
        z[0] = -INF
        z[1] = INF
        for (q in 1 until n) {
            var s = (f[q] + q * q - (f[v[k]] + v[k].toDouble() * v[k])) / (2 * q - 2 * v[k])
            while (s <= z[k]) {
                k--
                s = (f[q] + q * q - (f[v[k]] + v[k].toDouble() * v[k])) / (2 * q - 2 * v[k])
            }
            k++
            v[k] = q
            z[k] = s
            z[k + 1] = INF
        }
        k = 0
        for (q in 0 until n) {
            while (z[k + 1] < q) k++
            d[q] = (q - v[k]).toDouble() * (q - v[k]) + f[v[k]]
        }
    }

    fun distanceTransform(inside: ByteArray, w: Int, h: Int): FloatArray {
        val grid = DoubleArray(w * h) { if (inside[it].toInt() != 0) INF else 0.0 }
        val n = max(w, h)
        val f = DoubleArray(n); val d = DoubleArray(n); val v = IntArray(n); val z = DoubleArray(n + 1)
        for (x in 0 until w) {
            for (y in 0 until h) f[y] = grid[y * w + x]
            edt1d(f, h, d, v, z)
            for (y in 0 until h) grid[y * w + x] = d[y]
        }
        for (y in 0 until h) {
            for (x in 0 until w) f[x] = grid[y * w + x]
            edt1d(f, w, d, v, z)
            for (x in 0 until w) grid[y * w + x] = d[x]
        }
        return FloatArray(w * h) { sqrt(grid[it]).toFloat() }
    }

    private fun clamp(v: Float, lo: Float, hi: Float) = max(lo, min(hi, v))

    fun inflate(image: RgbaImage, resolution: Int = 52, puff: Float = 0.56f): Result {
        val iw = image.width
        val ih = image.height
        val s = resolution.toFloat() / max(iw, ih)
        val gw = max(6, (iw * s).roundToInt())
        val gh = max(6, (ih * s).roundToInt())
        val small = image.resized(gw, gh)
        val data = small.data

        val PAD = 2
        val W = gw + PAD * 2
        val H = gh + PAD * 2
        val rawAlpha = FloatArray(W * H)
        for (y in 0 until gh) for (x in 0 until gw) {
            rawAlpha[(y + PAD) * W + (x + PAD)] = (data[(y * gw + x) * 4 + 3].toInt() and 255) / 255f
        }

        val blurred = FloatArray(W * H)
        for (y in 1 until H - 1) for (x in 1 until W - 1) {
            val i = y * W + x
            blurred[i] = (rawAlpha[i] * 4 +
                (rawAlpha[i - 1] + rawAlpha[i + 1] + rawAlpha[i - W] + rawAlpha[i + W]) * 2 +
                (rawAlpha[i - W - 1] + rawAlpha[i - W + 1] + rawAlpha[i + W - 1] + rawAlpha[i + W + 1])) / 16f
        }

        val inside = ByteArray(W * H)
        var insideCount = 0
        for (y in 1 until H - 1) for (x in 1 until W - 1) {
            val i = y * W + x
            if (blurred[i] > 0.42f || rawAlpha[i] > 0.5f) {
                inside[i] = 1
                insideCount++
            }
        }
        if (insideCount < 9) {
            val cx = W / 2
            val cy = H / 2
            for (dy in -2..2) for (dx in -2..2) inside[(cy + dy) * W + (cx + dx)] = 1
        }

        val dist = distanceTransform(inside, W, H)
        val boundary = ByteArray(W * H)
        for (y in 1 until H - 1) for (x in 1 until W - 1) {
            val i = y * W + x
            if (inside[i].toInt() != 0 && (inside[i - 1].toInt() == 0 || inside[i + 1].toInt() == 0 || inside[i - W].toInt() == 0 || inside[i + W].toInt() == 0)) {
                boundary[i] = 1
            }
        }

        var dmax = 1f
        for (i in 0 until W * H) if (inside[i].toInt() != 0) dmax = max(dmax, dist[i] - 1)

        val maxDim = max(gw, gh).toFloat()
        val targetPeak = clamp(puff * dmax, maxDim * 0.085f, maxDim * 0.21f)
        var height = FloatArray(W * H)
        for (i in 0 until W * H) {
            if (inside[i].toInt() == 0 || boundary[i].toInt() != 0) continue
            val t = clamp((dist[i] - 1) / max(1f, dmax), 0f, 1f)
            val dome = sqrt(max(0f, 2 * t - t * t))
            val soft = t.toDouble().pow(0.55).toFloat()
            val profile = dome * 0.65f + soft * 0.35f
            height[i] = targetPeak * profile + 0.3f
        }

        var hb = height.copyOf()
        repeat(10) {
            height.copyInto(hb)
            for (y in 1 until H - 1) for (x in 1 until W - 1) {
                val i = y * W + x
                if (inside[i].toInt() == 0 || boundary[i].toInt() != 0) continue
                val avg = (height[i - 1] + height[i + 1] + height[i - W] + height[i + W]) * 0.2f +
                    (height[i - W - 1] + height[i - W + 1] + height[i + W - 1] + height[i + W + 1]) * 0.05f
                hb[i] = height[i] * 0.35f + avg * 0.65f
            }
            val tmp = height
            height = hb
            hb = tmp
        }

        val px = FloatArray(W * H)
        val py = FloatArray(W * H)
        for (y in 0 until H) for (x in 0 until W) {
            px[y * W + x] = x.toFloat()
            py[y * W + x] = y.toFloat()
        }
        val nxBuf = FloatArray(W * H)
        val nyBuf = FloatArray(W * H)
        fun smoothBoundary(weight: Float) {
            px.copyInto(nxBuf)
            py.copyInto(nyBuf)
            for (y in 1 until H - 1) for (x in 1 until W - 1) {
                val i = y * W + x
                if (boundary[i].toInt() == 0) continue
                var sx = 0f; var sy = 0f; var c = 0
                for (dy in -1..1) for (dx in -1..1) {
                    val j = i + dy * W + dx
                    if (boundary[j].toInt() != 0) { sx += px[j]; sy += py[j]; c++ }
                }
                if (c > 0) {
                    nxBuf[i] = px[i] + (sx / c - px[i]) * weight
                    nyBuf[i] = py[i] + (sy / c - py[i]) * weight
                }
            }
            nxBuf.copyInto(px)
            nyBuf.copyInto(py)
        }
        repeat(5) {
            smoothBoundary(0.5f)
            smoothBoundary(-0.32f)
        }
        run {
            px.copyInto(nxBuf)
            py.copyInto(nyBuf)
            for (y in 1 until H - 1) for (x in 1 until W - 1) {
                val i = y * W + x
                if (inside[i].toInt() == 0 || boundary[i].toInt() != 0) continue
                if (boundary[i - 1].toInt() != 0 || boundary[i + 1].toInt() != 0 || boundary[i - W].toInt() != 0 || boundary[i + W].toInt() != 0) {
                    nxBuf[i] = (px[i] * 2 + px[i - 1] + px[i + 1] + px[i - W] + px[i + W]) / 6
                    nyBuf[i] = (py[i] * 2 + py[i - 1] + py[i + 1] + py[i - W] + py[i + W]) / 6
                }
            }
            nxBuf.copyInto(px)
            nyBuf.copyInto(py)
        }

        val index = IntArray(W * H) { -1 }
        val isBoundary = ArrayList<Boolean>()
        val positions = ArrayList<Float>()
        val uvs = ArrayList<Float>()
        var count = 0
        for (i in 0 until W * H) {
            if (inside[i].toInt() == 0) continue
            index[i] = count++
            isBoundary += boundary[i].toInt() == 1
            val u = clamp((px[i] - PAD + 0.5f) / gw, 0f, 1f)
            val v = clamp((py[i] - PAD + 0.5f) / gh, 0f, 1f)
            positions += px[i] - PAD + 0.5f
            positions += gh - (py[i] - PAD + 0.5f)
            positions += height[i]
            uvs += u; uvs += 1 - v
        }
        val frontCount = count
        for (k in 0 until frontCount) {
            positions += positions[k * 3]; positions += positions[k * 3 + 1]; positions += -positions[k * 3 + 2]
            uvs += uvs[k * 2]; uvs += uvs[k * 2 + 1]
        }
        val indices = ArrayList<Int>()
        fun tri(a: Int, b: Int, c: Int) {
            indices += a; indices += b; indices += c
            indices += c + frontCount; indices += b + frontCount; indices += a + frontCount
        }
        for (y in 0 until H - 1) for (x in 0 until W - 1) {
            val a = index[y * W + x]
            val b = index[y * W + x + 1]
            val c = index[(y + 1) * W + x]
            val d = index[(y + 1) * W + x + 1]
            val n = (if (a >= 0) 1 else 0) + (if (b >= 0) 1 else 0) + (if (c >= 0) 1 else 0) + (if (d >= 0) 1 else 0)
            if (n == 4) { tri(a, c, b); tri(b, c, d) }
            else if (n == 3) {
                if (a < 0) tri(b, c, d)
                else if (b < 0) tri(a, c, d)
                else if (c < 0) tri(a, d, b)
                else tri(a, c, b)
            }
        }

        val pos = positions.toFloatArray()
        var minX = Float.POSITIVE_INFINITY; var maxX = Float.NEGATIVE_INFINITY
        var minY = Float.POSITIVE_INFINITY; var maxY = Float.NEGATIVE_INFINITY
        var maxZ = 0f
        for (k in pos.indices step 3) {
            minX = min(minX, pos[k]); maxX = max(maxX, pos[k])
            minY = min(minY, pos[k + 1]); maxY = max(maxY, pos[k + 1])
            maxZ = max(maxZ, kotlin.math.abs(pos[k + 2]))
        }
        val scale = 1f / max(1e-6f, maxY - minY)
        val cx = (minX + maxX) / 2
        for (k in pos.indices step 3) {
            pos[k] = (pos[k] - cx) * scale
            pos[k + 1] = (pos[k + 1] - minY) * scale
            pos[k + 2] = pos[k + 2] * scale
        }
        val normMaxZ = maxZ * scale
        val aspect = (maxX - minX) * scale

        val mesh = Mesh(pos, null, uvs.toFloatArray(), null, indices.toIntArray()).computeVertexNormals()
        val nrm = mesh.normals!!
        for (k in 0 until frontCount) {
            if (!isBoundary[k]) continue
            val kb = k + frontCount
            var nx = nrm[k * 3] + nrm[kb * 3]
            var ny = nrm[k * 3 + 1] + nrm[kb * 3 + 1]
            val len = hypot(nx, ny)
            if (len > 1e-4f) {
                nx /= len; ny /= len
                nrm[k * 3] = nx; nrm[k * 3 + 1] = ny; nrm[k * 3 + 2] = 0f
                nrm[kb * 3] = nx; nrm[kb * 3 + 1] = ny; nrm[kb * 3 + 2] = 0f
            }
        }

        val anatomy = extractAnatomy(W, H, PAD, gw, gh, inside, dist, dmax, height, data, scale, cx, minY, aspect, normMaxZ)
        return Result(mesh, aspect, anatomy)
    }

    private fun extractAnatomy(
        W: Int, H: Int, PAD: Int, gw: Int, gh: Int,
        inside: ByteArray, dist: FloatArray, dmax: Float, height: FloatArray, data: ByteArray,
        scale: Float, cx: Float, minY: Float, aspect: Float, normMaxZ: Float,
    ): Anatomy {
        fun gridToNormX(gx: Float) = (gx - PAD + 0.5f - cx) * scale
        fun gridToNormY(gy: Float) = (gh - (gy - PAD + 0.5f) - minY) * scale
        fun normToGridX(nx: Float) = nx / scale + cx + PAD - 0.5f
        fun normToGridY(ny: Float) = gh - (ny / scale + minY) + PAD - 0.5f
        fun sampleSurfaceZ(nx: Float, ny: Float): Float {
            val gx = clamp(normToGridX(nx), 0f, (W - 2).toFloat())
            val gy = clamp(normToGridY(ny), 0f, (H - 2).toFloat())
            val x0 = floor(gx).toInt()
            val y0 = floor(gy).toInt()
            val fx = gx - x0
            val fy = gy - y0
            val h00 = height[y0 * W + x0]
            val h10 = height[y0 * W + x0 + 1]
            val h01 = height[(y0 + 1) * W + x0]
            val h11 = height[(y0 + 1) * W + x0 + 1]
            val h = (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy
            return h * scale
        }
        fun ins(i: Int) = inside[i].toInt() != 0

        val rowSpanW = FloatArray(W * H)
        val rowSpanCenterX = FloatArray(W * H)
        var maxRowSpan = 1e-4f
        for (y in 1 until H - 1) {
            var x = 1
            while (x < W - 1) {
                if (!ins(y * W + x)) { x++; continue }
                val start = x
                while (x < W - 1 && ins(y * W + x)) x++
                val end = x - 1
                val wNorm = (end - start + 1) * scale
                val cNorm = gridToNormX((start + end) * 0.5f)
                if (wNorm > maxRowSpan) maxRowSpan = wNorm
                for (k in start..end) {
                    rowSpanW[y * W + k] = wNorm
                    rowSpanCenterX[y * W + k] = cNorm
                }
            }
        }

        var bestFront = -1f
        var fhx = 0f
        var fhy = 0.66f
        var fhSpan = aspect * 0.6f
        fun searchFront(minSpanFrac: Float) {
            for (y in 1 until H - 1) {
                val ny = gridToNormY(y.toFloat())
                if (ny < 0.44f || ny > 0.88f) continue
                val yPref = exp(-((ny - 0.70f) / 0.19f).pow(2))
                for (x in 1 until W - 1) {
                    val i = y * W + x
                    if (!ins(i)) continue
                    val sw = rowSpanW[i]
                    if (sw < maxRowSpan * minSpanFrac) continue
                    val nx = gridToNormX(x.toFloat())
                    val thickness = dist[i] / max(1f, dmax)
                    val centerBias = 1 - 0.45f * clamp(kotlin.math.abs(nx) / max(0.1f, aspect * 0.5f), 0f, 1f)
                    val spanCenter = rowSpanCenterX[i]
                    val spanCenterBonus = 1 - 0.55f * clamp(kotlin.math.abs(nx - spanCenter) / (sw * 0.5f + 1e-4f), 0f, 1f)
                    val score = (0.28f + 0.72f * thickness) * yPref * centerBias * spanCenterBonus
                    if (score > bestFront) {
                        bestFront = score
                        fhx = spanCenter
                        fhy = ny
                        fhSpan = sw
                    }
                }
            }
        }
        searchFront(0.24f)
        if (bestFront < 0) searchFront(0.1f)

        val eyeRadius = clamp(fhSpan * 0.135f, 0.044f, 0.070f)
        var eyeSep = clamp(fhSpan * 0.195f, eyeRadius * 1.18f, min(0.138f, fhSpan * 0.32f))
        while (eyeSep > eyeRadius * 0.85f) {
            val zl = sampleSurfaceZ(fhx - eyeSep, fhy)
            val zr = sampleSurfaceZ(fhx + eyeSep, fhy)
            if (zl > normMaxZ * 0.22f && zr > normMaxZ * 0.22f) break
            eyeSep *= 0.85f
        }
        val frontLeftZ = max(normMaxZ * 0.3f, sampleSurfaceZ(fhx - eyeSep, fhy))
        val frontRightZ = max(normMaxZ * 0.3f, sampleSurfaceZ(fhx + eyeSep, fhy))

        fun findSideEye(dir: Int): P3 {
            var bestScore = -1f
            var bx = dir * aspect * 0.2f
            var by = 0.68f
            var bSpan = aspect * 0.5f
            for (y in 1 until H - 1) {
                val ny = gridToNormY(y.toFloat())
                if (ny < 0.42f || ny > 0.89f) continue
                val yPref = exp(-((ny - 0.69f) / 0.21f).pow(2))
                for (x in 1 until W - 1) {
                    val i = y * W + x
                    if (!ins(i)) continue
                    val thickness = dist[i] / max(1f, dmax)
                    if (thickness < 0.22f) continue
                    val nx = gridToNormX(x.toFloat())
                    val sideNorm = clamp(((nx / max(0.1f, aspect * 0.5f)) * dir + 1) * 0.5f, 0f, 1f)
                    val sidePref = 0.2f + 0.8f * sideNorm.pow(1.35f)
                    val score = (0.3f + 0.7f * thickness) * yPref * sidePref
                    if (score > bestScore) {
                        bestScore = score
                        bx = nx
                        by = ny
                        bSpan = rowSpanW[i]
                    }
                }
            }
            val nudge = dir * clamp(bSpan * 0.08f, 0.015f, 0.055f)
            if (sampleSurfaceZ(bx + nudge, by) > normMaxZ * 0.35f) bx += nudge
            val bz = max(normMaxZ * 0.32f, sampleSurfaceZ(bx, by))
            val r = clamp(min(bSpan, 0.55f) * 0.145f, 0.045f, 0.074f)
            return P3(bx, by, bz, r)
        }

        var botMinX = Float.POSITIVE_INFINITY; var botMaxX = Float.NEGATIVE_INFINITY; var botZ = 0f
        var midMinX = Float.POSITIVE_INFINITY; var midMaxX = Float.NEGATIVE_INFINITY; var midZ = 0f
        for (y in 1 until H - 1) {
            val ny = gridToNormY(y.toFloat())
            for (x in 1 until W - 1) {
                val i = y * W + x
                if (!ins(i)) continue
                val nx = gridToNormX(x.toFloat())
                val nz = height[i] * scale
                if (ny >= 0.02f && ny <= 0.20f) {
                    if (nx < botMinX) botMinX = nx
                    if (nx > botMaxX) botMaxX = nx
                    if (nz > botZ) botZ = nz
                }
                if (ny >= 0.44f && ny <= 0.64f) {
                    if (nx < midMinX) midMinX = nx
                    if (nx > midMaxX) midMaxX = nx
                    if (nz > midZ) midZ = nz
                }
            }
        }
        if (!botMinX.isFinite()) { botMinX = -aspect * 0.3f; botMaxX = aspect * 0.3f; botZ = normMaxZ * 0.6f }
        if (!midMinX.isFinite()) { midMinX = -aspect * 0.4f; midMaxX = aspect * 0.4f; midZ = normMaxZ * 0.8f }

        var rSum = 0.0; var gSum = 0.0; var bSum = 0.0; var wSum = 0.0
        for (i in 0 until gw * gh) {
            val p = i * 4
            if ((data[p + 3].toInt() and 255) < 160) continue
            val r = data[p].toInt() and 255
            val g = data[p + 1].toInt() and 255
            val b = data[p + 2].toInt() and 255
            val maxC = max(r, max(g, b))
            val minC = min(r, min(g, b))
            val sat = (maxC - minC).toDouble() / max(1, maxC)
            val weight = 0.15 + sat * 2.5
            rSum += r * weight; gSum += g * weight; bSum += b * weight; wSum += weight
        }
        val dominant = if (wSum > 0) intArrayOf((rSum / wSum).roundToInt(), (gSum / wSum).roundToInt(), (bSum / wSum).roundToInt())
        else intArrayOf(235, 145, 95)

        return Anatomy(
            width = aspect,
            maxZ = normMaxZ,
            frontLeft = P3(fhx - eyeSep, fhy, frontLeftZ),
            frontRight = P3(fhx + eyeSep, fhy, frontRightZ),
            frontRadius = eyeRadius,
            sideLeft = findSideEye(-1),
            sideRight = findSideEye(1),
            bottomMinX = botMinX, bottomMaxX = botMaxX, bottomCenterX = (botMinX + botMaxX) * 0.5f,
            bottomWidth = max(0.1f, botMaxX - botMinX), bottomZ = max(normMaxZ * 0.35f, botZ),
            midMinX = midMinX, midMaxX = midMaxX, midCenterX = (midMinX + midMaxX) * 0.5f, midY = 0.54f,
            midZ = max(normMaxZ * 0.45f, midZ),
            dominantRgb = dominant,
        )
    }

    /**
     * cutoutTexture(): downscale, bleed colours past the silhouette edge (frontier BFS),
     * "ink pop" grey strokes, force opaque. Returns RGBA for an sRGB texture.
     */
    fun cutoutTexture(image: RgbaImage, maxSize: Int, bleedPasses: Int): RgbaImage {
        val scale = min(1f, maxSize.toFloat() / max(1, max(image.width, image.height)))
        val w = max(2, (image.width * scale).roundToInt())
        val h = max(2, (image.height * scale).roundToInt())
        val img = image.resized(w, h)
        val d = img.data
        val total = w * h
        val state = ByteArray(total)
        for (i in 0 until total) if ((d[i * 4 + 3].toInt() and 255) >= 128) state[i] = 2

        var frontier = ArrayList<Int>()
        for (y in 0 until h) for (x in 0 until w) {
            val i = y * w + x
            if (state[i].toInt() != 2) continue
            for (dy in -1..1) {
                val yy = y + dy
                if (yy < 0 || yy >= h) continue
                for (dx in -1..1) {
                    val xx = x + dx
                    if (xx < 0 || xx >= w) continue
                    val j = yy * w + xx
                    if (state[j].toInt() == 0) { state[j] = 1; frontier.add(j) }
                }
            }
        }
        var pass = 0
        while (pass < bleedPasses && frontier.isNotEmpty()) {
            val filled = frontier
            val next = ArrayList<Int>()
            for (i in filled) {
                val x = i % w
                val y = i / w
                var r = 0; var g = 0; var b = 0; var c = 0
                for (dy in -1..1) {
                    val yy = y + dy
                    if (yy < 0 || yy >= h) continue
                    for (dx in -1..1) {
                        val xx = x + dx
                        if (xx < 0 || xx >= w) continue
                        val j = yy * w + xx
                        if (state[j].toInt() != 2) continue
                        r += d[j * 4].toInt() and 255; g += d[j * 4 + 1].toInt() and 255; b += d[j * 4 + 2].toInt() and 255; c++
                    }
                }
                if (c > 0) {
                    d[i * 4] = (r / c).toByte(); d[i * 4 + 1] = (g / c).toByte(); d[i * 4 + 2] = (b / c).toByte()
                }
            }
            for (i in filled) {
                state[i] = 2
                if (pass + 1 >= bleedPasses) continue
                val x = i % w
                val y = i / w
                for (dy in -1..1) {
                    val yy = y + dy
                    if (yy < 0 || yy >= h) continue
                    for (dx in -1..1) {
                        val xx = x + dx
                        if (xx < 0 || xx >= w) continue
                        val j = yy * w + xx
                        if (state[j].toInt() == 0) { state[j] = 1; next.add(j) }
                    }
                }
            }
            frontier = next
            pass++
        }
        for (i in 0 until total) {
            val p = i * 4
            val r = (d[p].toInt() and 255) / 255f
            val g = (d[p + 1].toInt() and 255) / 255f
            val b = (d[p + 2].toInt() and 255) / 255f
            val l = 0.299f * r + 0.587f * g + 0.114f * b
            if (l < 0.62f) {
                val chroma = max(r, max(g, b)) - min(r, min(g, b))
                val grey = max(0f, 1 - chroma * 3.2f)
                val k = 1 - grey * 0.5f * (1 - l / 0.62f)
                d[p] = (r * k * 255).toInt().toByte()
                d[p + 1] = (g * k * 255).toInt().toByte()
                d[p + 2] = (b * k * 255).toInt().toByte()
            }
            d[p + 3] = -1
        }
        return img
    }
}

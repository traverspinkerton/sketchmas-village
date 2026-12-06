package app.sketchvillage.android.game

import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.math.Mat4
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Indexed or non-indexed triangle mesh with the attributes three.js'
 * BufferGeometry would have. Generators below reproduce three.js r187 vertex
 * order exactly so procedural parts (eyes, feet, wheels, shadows) match the web.
 */
class Mesh(
    var positions: FloatArray,
    var normals: FloatArray?,
    var uvs: FloatArray?,
    var colors: FloatArray? = null, // linear RGB (itemSize 3)
    var indices: IntArray? = null,
) {
    val vertexCount get() = positions.size / 3

    fun toNonIndexed(): Mesh {
        val idx = indices ?: return this
        fun expand(a: FloatArray?, size: Int): FloatArray? {
            a ?: return null
            val out = FloatArray(idx.size * size)
            for (i in idx.indices) for (k in 0 until size) out[i * size + k] = a[idx[i] * size + k]
            return out
        }
        return Mesh(expand(positions, 3)!!, expand(normals, 3), expand(uvs, 2), expand(colors, 3), null)
    }

    /** BufferGeometry.applyMatrix4: positions by m, normals by the normal matrix (normalized). */
    fun applyMatrix(m: FloatArray): Mesh {
        val p = positions
        for (i in 0 until vertexCount) {
            val x = p[i * 3]; val y = p[i * 3 + 1]; val z = p[i * 3 + 2]
            p[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12]
            p[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13]
            p[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14]
        }
        normals?.let { n ->
            val nm = Mat4.normalMatrix(m)
            for (i in 0 until vertexCount) {
                val x = n[i * 3]; val y = n[i * 3 + 1]; val z = n[i * 3 + 2]
                var tx = nm[0] * x + nm[3] * y + nm[6] * z
                var ty = nm[1] * x + nm[4] * y + nm[7] * z
                var tz = nm[2] * x + nm[5] * y + nm[8] * z
                val l = sqrt(tx * tx + ty * ty + tz * tz)
                if (l > 0) { tx /= l; ty /= l; tz /= l }
                n[i * 3] = tx; n[i * 3 + 1] = ty; n[i * 3 + 2] = tz
            }
        }
        return this
    }

    fun rotateX(a: Float): Mesh {
        val c = cos(a); val s = sin(a)
        return applyMatrix(floatArrayOf(1f, 0f, 0f, 0f, 0f, c, s, 0f, 0f, -s, c, 0f, 0f, 0f, 0f, 1f))
    }

    /** BufferGeometry.computeVertexNormals (area-weighted, indexed or not). */
    fun computeVertexNormals(): Mesh {
        val n = FloatArray(positions.size)
        val p = positions
        val idx = indices
        val triCount = (idx?.size ?: vertexCount) / 3
        for (t in 0 until triCount) {
            val a = idx?.get(t * 3) ?: (t * 3)
            val b = idx?.get(t * 3 + 1) ?: (t * 3 + 1)
            val c = idx?.get(t * 3 + 2) ?: (t * 3 + 2)
            val cbx = p[c * 3] - p[b * 3]; val cby = p[c * 3 + 1] - p[b * 3 + 1]; val cbz = p[c * 3 + 2] - p[b * 3 + 2]
            val abx = p[a * 3] - p[b * 3]; val aby = p[a * 3 + 1] - p[b * 3 + 1]; val abz = p[a * 3 + 2] - p[b * 3 + 2]
            val nx = cby * abz - cbz * aby
            val ny = cbz * abx - cbx * abz
            val nz = cbx * aby - cby * abx
            for (v in intArrayOf(a, b, c)) {
                n[v * 3] += nx; n[v * 3 + 1] += ny; n[v * 3 + 2] += nz
            }
        }
        for (i in 0 until vertexCount) {
            val l = sqrt(n[i * 3] * n[i * 3] + n[i * 3 + 1] * n[i * 3 + 1] + n[i * 3 + 2] * n[i * 3 + 2])
            if (l > 0) { n[i * 3] /= l; n[i * 3 + 1] /= l; n[i * 3 + 2] /= l }
        }
        normals = n
        return this
    }

    fun bounds(): Pair<FloatArray, FloatArray> {
        val min = floatArrayOf(Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY, Float.POSITIVE_INFINITY)
        val max = floatArrayOf(Float.NEGATIVE_INFINITY, Float.NEGATIVE_INFINITY, Float.NEGATIVE_INFINITY)
        for (i in 0 until vertexCount) for (k in 0 until 3) {
            val v = positions[i * 3 + k]
            if (v < min[k]) min[k] = v
            if (v > max[k]) max[k] = v
        }
        return min to max
    }

    /**
     * Vertex streams the web bridge would upload for this mesh (bridge.ts
     * meshGeoData, non-instanced, smooth shading): custom0 = (pos, 1),
     * custom1 = (originX, originZ, 0, 1), custom2 = normal.
     */
    fun toGeoData(useVertexColors: Boolean, originX: Float = 0f, originZ: Float = 0f): GeoData {
        val n = vertexCount
        val nrm = normals ?: Mesh(positions.copyOf(), null, null, null, indices).computeVertexNormals().normals!!
        val col = FloatArray(n * 4) { 1f }
        val cs = colors
        if (useVertexColors && cs != null) for (i in 0 until n) {
            col[i * 4] = cs[i * 3]; col[i * 4 + 1] = cs[i * 3 + 1]; col[i * 4 + 2] = cs[i * 3 + 2]
        }
        val c0 = FloatArray(n * 4)
        val c1 = FloatArray(n * 4)
        val c2 = FloatArray(n * 4)
        for (i in 0 until n) {
            c0[i * 4] = positions[i * 3]; c0[i * 4 + 1] = positions[i * 3 + 1]; c0[i * 4 + 2] = positions[i * 3 + 2]; c0[i * 4 + 3] = 1f
            c1[i * 4] = originX; c1[i * 4 + 1] = originZ; c1[i * 4 + 3] = 1f
            c2[i * 4] = nrm[i * 3]; c2[i * 4 + 1] = nrm[i * 3 + 1]; c2[i * 4 + 2] = nrm[i * 3 + 2]
        }
        return GeoData(
            positions = positions,
            normals = nrm,
            colors = col,
            uvs = uvs ?: FloatArray(n * 2),
            c0 = c0, c1 = c1, c2 = c2,
            indices = indices ?: IntArray(n) { it },
        )
    }

    companion object {
        /** three.js SphereGeometry(radius, widthSegments, heightSegments). */
        fun sphere(radius: Float, widthSegments: Int, heightSegments: Int): Mesh {
            val pos = ArrayList<Float>()
            val nrm = ArrayList<Float>()
            val uv = ArrayList<Float>()
            val idx = ArrayList<Int>()
            val grid = ArrayList<IntArray>()
            var index = 0
            for (iy in 0..heightSegments) {
                val row = IntArray(widthSegments + 1)
                val v = iy.toFloat() / heightSegments
                var uOffset = 0f
                if (iy == 0) uOffset = 0.5f / widthSegments
                else if (iy == heightSegments) uOffset = -0.5f / widthSegments
                for (ix in 0..widthSegments) {
                    val u = ix.toFloat() / widthSegments
                    val x = -radius * cos(u * 2 * PI.toFloat()) * sin(v * PI.toFloat())
                    val y = radius * cos(v * PI.toFloat())
                    val z = radius * sin(u * 2 * PI.toFloat()) * sin(v * PI.toFloat())
                    pos += x; pos += y; pos += z
                    val l = sqrt(x * x + y * y + z * z).let { if (it == 0f) 1f else it }
                    nrm += x / l; nrm += y / l; nrm += z / l
                    uv += u + uOffset; uv += 1 - v
                    row[ix] = index++
                }
                grid += row
            }
            for (iy in 0 until heightSegments) for (ix in 0 until widthSegments) {
                val a = grid[iy][ix + 1]
                val b = grid[iy][ix]
                val c = grid[iy + 1][ix]
                val d = grid[iy + 1][ix + 1]
                if (iy != 0) { idx += a; idx += b; idx += d }
                if (iy != heightSegments - 1) { idx += b; idx += c; idx += d }
            }
            return Mesh(pos.toFloatArray(), nrm.toFloatArray(), uv.toFloatArray(), null, idx.toIntArray())
        }

        /** three.js CylinderGeometry(radiusTop, radiusBottom, height, radialSegments) with caps. */
        fun cylinder(radiusTop: Float, radiusBottom: Float, height: Float, radialSegments: Int): Mesh {
            val pos = ArrayList<Float>()
            val nrm = ArrayList<Float>()
            val uv = ArrayList<Float>()
            val idx = ArrayList<Int>()
            var index = 0
            val halfHeight = height / 2
            val heightSegments = 1
            val thetaLength = 2 * PI.toFloat()
            val indexArray = ArrayList<IntArray>()
            val slope = (radiusBottom - radiusTop) / height
            for (y in 0..heightSegments) {
                val row = IntArray(radialSegments + 1)
                val v = y.toFloat() / heightSegments
                val radius = v * (radiusBottom - radiusTop) + radiusTop
                for (x in 0..radialSegments) {
                    val u = x.toFloat() / radialSegments
                    val theta = u * thetaLength
                    val s = sin(theta); val c = cos(theta)
                    pos += radius * s; pos += -v * height + halfHeight; pos += radius * c
                    val l = sqrt(s * s + slope * slope + c * c)
                    nrm += s / l; nrm += slope / l; nrm += c / l
                    uv += u; uv += 1 - v
                    row[x] = index++
                }
                indexArray += row
            }
            for (x in 0 until radialSegments) for (y in 0 until heightSegments) {
                val a = indexArray[y][x]
                val b = indexArray[y + 1][x]
                val c = indexArray[y + 1][x + 1]
                val d = indexArray[y][x + 1]
                if (radiusTop > 0 || y != 0) { idx += a; idx += b; idx += d }
                if (radiusBottom > 0 || y != heightSegments - 1) { idx += b; idx += c; idx += d }
            }
            fun cap(top: Boolean) {
                val radius = if (top) radiusTop else radiusBottom
                val sign = if (top) 1f else -1f
                val centerStart = index
                for (x in 1..radialSegments) {
                    pos += 0f; pos += halfHeight * sign; pos += 0f
                    nrm += 0f; nrm += sign; nrm += 0f
                    uv += 0.5f; uv += 0.5f
                    index++
                }
                val centerEnd = index
                for (x in 0..radialSegments) {
                    val u = x.toFloat() / radialSegments
                    val theta = u * thetaLength
                    val c = cos(theta); val s = sin(theta)
                    pos += radius * s; pos += halfHeight * sign; pos += radius * c
                    nrm += 0f; nrm += sign; nrm += 0f
                    uv += c * 0.5f + 0.5f; uv += s * 0.5f * sign + 0.5f
                    index++
                }
                for (x in 0 until radialSegments) {
                    val c = centerStart + x
                    val i = centerEnd + x
                    if (top) { idx += i; idx += i + 1; idx += c } else { idx += i + 1; idx += i; idx += c }
                }
            }
            if (radiusTop > 0) cap(true)
            if (radiusBottom > 0) cap(false)
            return Mesh(pos.toFloatArray(), nrm.toFloatArray(), uv.toFloatArray(), null, idx.toIntArray())
        }

        /** three.js BoxGeometry(width, height, depth) with 1 segment per side. */
        fun box(width: Float, height: Float, depth: Float): Mesh {
            val pos = ArrayList<Float>()
            val nrm = ArrayList<Float>()
            val uv = ArrayList<Float>()
            val idx = ArrayList<Int>()
            var nov = 0
            // u, v, w are axis indices (x=0, y=1, z=2)
            fun plane(u: Int, v: Int, w: Int, udir: Float, vdir: Float, pw: Float, ph: Float, pd: Float) {
                val widthHalf = pw / 2; val heightHalf = ph / 2; val depthHalf = pd / 2
                for (iy in 0..1) {
                    val y = iy * ph - heightHalf
                    for (ix in 0..1) {
                        val x = ix * pw - widthHalf
                        val vec = FloatArray(3)
                        vec[u] = x * udir; vec[v] = y * vdir; vec[w] = depthHalf
                        pos += vec[0]; pos += vec[1]; pos += vec[2]
                        val n = FloatArray(3)
                        n[w] = if (pd > 0) 1f else -1f
                        nrm += n[0]; nrm += n[1]; nrm += n[2]
                        uv += ix.toFloat(); uv += 1f - iy
                    }
                }
                val a = nov + 0 + 2 * 0
                val b = nov + 0 + 2 * 1
                val c = nov + 1 + 2 * 1
                val d = nov + 1 + 2 * 0
                idx += a; idx += b; idx += d
                idx += b; idx += c; idx += d
                nov += 4
            }
            plane(2, 1, 0, -1f, -1f, depth, height, width)
            plane(2, 1, 0, 1f, -1f, depth, height, -width)
            plane(0, 2, 1, 1f, 1f, width, depth, height)
            plane(0, 2, 1, 1f, -1f, width, depth, -height)
            plane(0, 1, 2, 1f, -1f, width, height, depth)
            plane(0, 1, 2, -1f, -1f, width, height, -depth)
            return Mesh(pos.toFloatArray(), nrm.toFloatArray(), uv.toFloatArray(), null, idx.toIntArray())
        }

        /** three.js PlaneGeometry(width, height) (one segment), facing +Z. */
        fun plane(width: Float, height: Float): Mesh {
            val pos = ArrayList<Float>()
            val uv = ArrayList<Float>()
            for (iy in 0..1) {
                val y = iy * height - height / 2
                for (ix in 0..1) {
                    val x = ix * width - width / 2
                    pos += x; pos += -y; pos += 0f
                    uv += ix.toFloat(); uv += 1f - iy
                }
            }
            val nrm = floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 0f, 0f, 1f, 0f, 0f, 1f)
            return Mesh(pos.toFloatArray(), nrm, uv.toFloatArray(), null, intArrayOf(0, 2, 1, 2, 3, 1))
        }

        /** cartoon.ts paintGeoPart: non-indexed, scaled/translated, painted one colour, no uvs. */
        fun painted(src: Mesh, hex: String, px: Float = 0f, py: Float = 0f, pz: Float = 0f, sx: Float = 1f, sy: Float = 1f, sz: Float = 1f): Mesh {
            val g = src.toNonIndexed().let { Mesh(it.positions.copyOf(), it.normals?.copyOf(), null, null, null) }
            g.applyMatrix(Mat4.compose(px, py, pz, 0f, 0f, 0f, 1f, sx, sy, sz, FloatArray(16)))
            val c = ColorUtil.hexToLinear(hex)
            g.colors = FloatArray(g.vertexCount * 3) { c[it % 3] }
            return g
        }

        /** mergeGeometries for non-indexed meshes with positions/normals/colors. */
        fun merge(parts: List<Mesh>): Mesh {
            val n = parts.sumOf { it.vertexCount }
            val p = FloatArray(n * 3)
            val nr = FloatArray(n * 3)
            val c = FloatArray(n * 3)
            var o = 0
            for (m in parts) {
                m.positions.copyInto(p, o * 3)
                m.normals?.copyInto(nr, o * 3)
                m.colors?.copyInto(c, o * 3)
                o += m.vertexCount
            }
            return Mesh(p, nr, null, c, null)
        }
    }
}

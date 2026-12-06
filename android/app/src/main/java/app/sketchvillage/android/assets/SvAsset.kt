package app.sketchvillage.android.assets

import app.sketchvillage.android.math.Mat4
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.atan2
import kotlin.math.sqrt

/**
 * Vertex streams for one Filament primitive, laid out exactly like the web
 * bridge's `GeoData` (src/filament/bridge.ts): every stream is present for
 * every vertex, colours are linear float4.
 */
class GeoData(
    val positions: FloatArray,
    val normals: FloatArray?,
    val colors: FloatArray,
    val uvs: FloatArray,
    val c0: FloatArray,
    val c1: FloatArray,
    val c2: FloatArray,
    val indices: IntArray,
) {
    val vertexCount get() = positions.size / 3
    /** u32 indices are needed once the vertex count no longer fits u16 (bridge.ts rule). */
    val index32 get() = vertexCount > 65535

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
}

/** A material parameter exactly as exported (`material.extras.params`). */
sealed class SvParam {
    data class F(val v: FloatArray) : SvParam() // float, float2, float3, float4 by size
    data class Tex(val texture: Int?, val srgb: Boolean) : SvParam()
}

data class SvRaster(
    val culling: String? = null,
    val depthWrite: Boolean? = null,
    val depthCulling: Boolean? = null,
    val polygonOffset: FloatArray? = null,
)

class SvMaterial(val name: String, val params: MutableMap<String, SvParam>, val raster: SvRaster) {
    fun float(name: String): Float? = (params[name] as? SvParam.F)?.v?.getOrNull(0)
}

class SvBox(val center: FloatArray, val halfExtent: FloatArray)

class SvPrimitive(
    val material: SvMaterial,
    val geo: GeoData,
    val lit: Boolean,
    val castShadows: Boolean,
    val receiveShadows: Boolean,
    val culling: Boolean,
    val priority: Int,
    val box: SvBox,
    /** Per-vertex `_SCARF` shade for characters (null when the primitive has no scarf). */
    val scarf: FloatArray?,
    /** Unmodified COLOR_0 (linear), kept so the scarf can be recoloured again. */
    val baseColors: FloatArray,
)

class SvNode(
    val name: String,
    /** Column-major local matrix (identity when the file has none). */
    val matrix: FloatArray,
    val children: IntArray,
    val primitive: SvPrimitive?,
)

/** A parsed `sketch-village-filament-1` file: node 0 is the root. */
class SvAsset(val glb: Glb, val nodes: List<SvNode>, val extras: JsonObject?) {
    fun find(name: String): Int = nodes.indexOfFirst { it.name == name }

    companion object {
        const val FORMAT = "sketch-village-filament-1"

        fun load(bytes: ByteArray): SvAsset = load(Glb.parse(bytes))

        fun load(glb: Glb): SvAsset {
            val fmt = glb.extras?.strOrNull("format")
            require(fmt == FORMAT) { "unexpected asset format $fmt" }
            val jNodes = glb.nodes
            val n = jNodes.size
            val local = Array(n) { i ->
                val o = jNodes[i].jsonObject
                o["matrix"]?.floats() ?: Mat4.identity()
            }
            val children = Array(n) { i ->
                jNodes[i].jsonObject["children"]?.jsonArray?.map { it.jsonPrimitive.intOrNull!! }?.toIntArray() ?: IntArray(0)
            }
            // World matrices (needed for instance sway origins).
            val world = arrayOfNulls<FloatArray>(n)
            fun visit(i: Int, parent: FloatArray?) {
                world[i] = if (parent == null) local[i].copyOf() else Mat4.multiply(parent, local[i], FloatArray(16))
                for (c in children[i]) visit(c, world[i])
            }
            if (n > 0) visit(0, null)
            for (i in 0 until n) if (world[i] == null) world[i] = local[i].copyOf()

            val nodes = (0 until n).map { i ->
                val o = jNodes[i].jsonObject
                val meshIdx = o.intOrNull("mesh")
                val prim = meshIdx?.let { loadPrimitive(glb, it, world[i]!!) }
                SvNode(o.strOrNull("name") ?: "", local[i], children[i], prim)
            }
            return SvAsset(glb, nodes, glb.extras)
        }

        fun parseMaterial(m: JsonObject): SvMaterial {
            val ex = m.obj("extras") ?: error("material without extras")
            val params = LinkedHashMap<String, SvParam>()
            ex.obj("params")?.forEach { (name, el) ->
                val p = el.jsonObject
                when (p.str("type")) {
                    "float" -> params[name] = SvParam.F(floatArrayOf(p.float("value")))
                    "float2", "float3", "float4" -> params[name] = SvParam.F(p["value"]!!.floats())
                    "texture" -> {
                        val t = p["texture"]
                        val idx = if (t == null || t is JsonNull) null else t.jsonPrimitive.intOrNull
                        params[name] = SvParam.Tex(idx, p.bool("srgb"))
                    }
                }
            }
            val r = ex.obj("raster")
            val raster = SvRaster(
                culling = r?.strOrNull("culling"),
                depthWrite = (r?.get("depthWrite") as? JsonPrimitive)?.content?.toBooleanStrictOrNull(),
                depthCulling = (r?.get("depthCulling") as? JsonPrimitive)?.content?.toBooleanStrictOrNull(),
                polygonOffset = r?.get("polygonOffset")?.floats(),
            )
            return SvMaterial(ex.str("svMaterial"), params, raster)
        }

        private fun loadPrimitive(glb: Glb, meshIdx: Int, world: FloatArray): SvPrimitive {
            val p = glb.meshes[meshIdx].jsonObject["primitives"]!!.jsonArray[0].jsonObject
            val mat = parseMaterial(glb.materials[p.int("material")].jsonObject)
            val attrs = p.obj("attributes")!!
            val ex = p.obj("extras") ?: JsonObject(emptyMap())
            fun attr(name: String): FloatArray? = attrs.intOrNull(name)?.let { glb.readFloats(it) }

            val positions = attr("POSITION") ?: error("primitive without POSITION")
            val normals = attr("NORMAL")
            val colorAcc = attrs.intOrNull("COLOR_0")
            val colors = colorAcc?.let { idx ->
                val raw = glb.readFloats(idx)
                if (glb.accessorComponents(idx) == 4) raw else expand3to4(raw)
            }
            val inst = ex.obj("instances")
            val input = GeoInput(
                positions = positions,
                normals = normals,
                colors = colors,
                uvs = attr("TEXCOORD_0"),
                c0 = attr("_CUSTOM0"),
                c1 = attr("_CUSTOM1"),
                c2 = attr("_CUSTOM2"),
                custom1Const = ex["custom1"]?.takeIf { it !is JsonNull }?.floats(),
                indices = glb.readIndices(p.int("indices")),
                isClay = mat.name == "sv_clay",
                instanceMatrices = inst?.let { glb.readFloats(it.int("matrices")) },
                instanceColors = inst?.get("colors")?.takeIf { it !is JsonNull }?.let { glb.readFloats(it.jsonPrimitive.intOrNull!!) },
                nodeWorld = world,
            )
            val geo = GeoBuilder.build(input)
            val box = ex.obj("boundingBox")
            val scarf = attr("_SCARF")
            return SvPrimitive(
                material = mat,
                geo = geo,
                lit = ex.bool("lit"),
                castShadows = ex.bool("castShadows"),
                receiveShadows = ex.bool("receiveShadows"),
                culling = ex.bool("culling", true),
                priority = ex.intOrNull("priority") ?: 4,
                box = if (box != null) SvBox(box["center"]!!.floats(), box["halfExtent"]!!.floats())
                else SvBox(floatArrayOf(0f, 0f, 0f), floatArrayOf(1e4f, 1e4f, 1e4f)),
                scarf = scarf,
                baseColors = geo.colors.copyOf(),
            )
        }

        private fun expand3to4(a: FloatArray): FloatArray {
            val n = a.size / 3
            val out = FloatArray(n * 4)
            for (i in 0 until n) {
                out[i * 4] = a[i * 3]; out[i * 4 + 1] = a[i * 3 + 1]; out[i * 4 + 2] = a[i * 3 + 2]; out[i * 4 + 3] = 1f
            }
            return out
        }
    }
}

/** Raw streams as found in the file (null = attribute missing). */
class GeoInput(
    val positions: FloatArray,
    val normals: FloatArray?,
    val colors: FloatArray?,
    val uvs: FloatArray?,
    val c0: FloatArray?,
    val c1: FloatArray?,
    val c2: FloatArray?,
    val custom1Const: FloatArray?,
    val indices: IntArray,
    val isClay: Boolean,
    val instanceMatrices: FloatArray? = null,
    val instanceColors: FloatArray? = null,
    val nodeWorld: FloatArray = Mat4.identity(),
)

/**
 * Applies the shared/README.md rules: missing-attribute defaults and the CPU
 * instance expansion recipe (identical to `meshGeoData()` in bridge.ts).
 */
object GeoBuilder {
    fun build(g: GeoInput): GeoData {
        val vCount = g.positions.size / 3
        val m = g.instanceMatrices
        if (m == null) {
            val c0 = g.c0 ?: FloatArray(vCount * 4).also { c0 ->
                if (g.isClay) for (i in 0 until vCount) {
                    c0[i * 4] = g.positions[i * 3]; c0[i * 4 + 1] = g.positions[i * 3 + 1]; c0[i * 4 + 2] = g.positions[i * 3 + 2]; c0[i * 4 + 3] = 1f
                }
            }
            val c1 = g.c1 ?: repeat4(g.custom1Const, vCount)
            return GeoData(
                positions = g.positions,
                normals = g.normals,
                colors = g.colors ?: FloatArray(vCount * 4) { 1f },
                uvs = g.uvs ?: FloatArray(vCount * 2),
                c0 = c0,
                c1 = c1,
                c2 = g.c2 ?: FloatArray(vCount * 4),
                indices = g.indices,
            )
        }

        val instances = m.size / 16
        val total = vCount * instances
        val idxPer = g.indices.size
        val positions = FloatArray(total * 3)
        val normals = FloatArray(total * 3)
        val colors = FloatArray(total * 4)
        val uvs = FloatArray(total * 2)
        val c0 = FloatArray(total * 4)
        val c1 = FloatArray(total * 4)
        val c2 = g.c2?.let { src -> FloatArray(total * 4).also { for (k in 0 until instances) src.copyInto(it, k * vCount * 4) } }
            ?: FloatArray(total * 4)
        val indices = IntArray(idxPer * instances)
        val baseN = g.normals
        val baseCol = g.colors
        val baseUv = g.uvs
        val w = g.nodeWorld
        val mk = FloatArray(16)
        val nm = FloatArray(9)
        for (k in 0 until instances) {
            m.copyInto(mk, 0, k * 16, k * 16 + 16)
            Mat4.normalMatrix(mk, nm)
            val originX = mk[12] + w[12]
            val originZ = mk[14] + w[14]
            val yaw = atan2(mk[8], mk[0])
            val scale = sqrt(mk[0] * mk[0] + mk[1] * mk[1] + mk[2] * mk[2])
            val ir = g.instanceColors?.get(k * 3) ?: 1f
            val ig = g.instanceColors?.get(k * 3 + 1) ?: 1f
            val ib = g.instanceColors?.get(k * 3 + 2) ?: 1f
            val vBase = k * vCount
            for (i in 0 until vCount) {
                val s3 = i * 3
                val d = vBase + i
                val px = g.positions[s3]; val py = g.positions[s3 + 1]; val pz = g.positions[s3 + 2]
                c0[d * 4] = px; c0[d * 4 + 1] = py; c0[d * 4 + 2] = pz; c0[d * 4 + 3] = 1f
                positions[d * 3] = mk[0] * px + mk[4] * py + mk[8] * pz + mk[12]
                positions[d * 3 + 1] = mk[1] * px + mk[5] * py + mk[9] * pz + mk[13]
                positions[d * 3 + 2] = mk[2] * px + mk[6] * py + mk[10] * pz + mk[14]
                if (baseN != null) {
                    val nx = baseN[s3]; val ny = baseN[s3 + 1]; val nz = baseN[s3 + 2]
                    var tx = nm[0] * nx + nm[3] * ny + nm[6] * nz
                    var ty = nm[1] * nx + nm[4] * ny + nm[7] * nz
                    var tz = nm[2] * nx + nm[5] * ny + nm[8] * nz
                    val l = sqrt(tx * tx + ty * ty + tz * tz)
                    if (l > 0f) { tx /= l; ty /= l; tz /= l }
                    normals[d * 3] = tx; normals[d * 3 + 1] = ty; normals[d * 3 + 2] = tz
                }
                c1[d * 4] = originX; c1[d * 4 + 1] = originZ; c1[d * 4 + 2] = yaw; c1[d * 4 + 3] = scale
                if (baseCol != null) {
                    colors[d * 4] = baseCol[i * 4] * ir
                    colors[d * 4 + 1] = baseCol[i * 4 + 1] * ig
                    colors[d * 4 + 2] = baseCol[i * 4 + 2] * ib
                    colors[d * 4 + 3] = baseCol[i * 4 + 3]
                } else {
                    colors[d * 4] = ir; colors[d * 4 + 1] = ig; colors[d * 4 + 2] = ib; colors[d * 4 + 3] = 1f
                }
                if (baseUv != null) {
                    uvs[d * 2] = baseUv[i * 2]; uvs[d * 2 + 1] = baseUv[i * 2 + 1]
                }
            }
            val iBase = k * idxPer
            for (i in 0 until idxPer) indices[iBase + i] = g.indices[i] + vBase
        }
        return GeoData(positions, if (baseN != null) normals else null, colors, uvs, c0, c1, c2, indices)
    }

    private fun repeat4(v: FloatArray?, n: Int): FloatArray {
        val out = FloatArray(n * 4)
        if (v != null && v.size >= 4) for (i in 0 until n) v.copyInto(out, i * 4, 0, 4)
        return out
    }
}

/** Character scarf recolour (shared/README.md "Scarf colour"). */
object Scarf {
    /** Writes `s * scarfLinear` into `colors` wherever `_SCARF = s > 0`; other vertices keep `base`. */
    fun apply(base: FloatArray, scarf: FloatArray, scarfLinear: FloatArray, out: FloatArray = base.copyOf()): FloatArray {
        val n = scarf.size
        for (v in 0 until n) {
            val s = scarf[v]
            if (s > 0f) {
                out[v * 4] = s * scarfLinear[0]
                out[v * 4 + 1] = s * scarfLinear[1]
                out[v * 4 + 2] = s * scarfLinear[2]
                out[v * 4 + 3] = base[v * 4 + 3]
            } else {
                out[v * 4] = base[v * 4]; out[v * 4 + 1] = base[v * 4 + 1]; out[v * 4 + 2] = base[v * 4 + 2]; out[v * 4 + 3] = base[v * 4 + 3]
            }
        }
        return out
    }
}

@Suppress("unused")
private fun JsonPrimitive.f() = doubleOrNull?.toFloat()

package app.sketchvillage.android.assets

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Minimal glTF 2.0 binary (.glb) container reader: the JSON chunk plus typed
 * access to accessors in the BIN chunk. Pure JVM code (unit-tested).
 */
class Glb private constructor(val json: JsonObject, private val bin: ByteBuffer) {

    companion object {
        private const val MAGIC = 0x46546c67 // "glTF"
        private const val CHUNK_JSON = 0x4e4f534a
        private const val CHUNK_BIN = 0x004e4942

        const val FLOAT = 5126
        const val UNSIGNED_BYTE = 5121
        const val UNSIGNED_SHORT = 5123
        const val UNSIGNED_INT = 5125
        const val BYTE = 5120
        const val SHORT = 5122

        fun parse(bytes: ByteArray): Glb = parse(ByteBuffer.wrap(bytes))

        fun parse(data: ByteBuffer): Glb {
            val buf = data.duplicate().order(ByteOrder.LITTLE_ENDIAN)
            val base = buf.position()
            require(buf.getInt(base) == MAGIC) { "not a glb file" }
            require(buf.getInt(base + 4) == 2) { "unsupported glTF version" }
            val total = buf.getInt(base + 8)
            var off = base + 12
            var json: JsonObject? = null
            var bin: ByteBuffer? = null
            while (off + 8 <= base + total) {
                val len = buf.getInt(off)
                val type = buf.getInt(off + 4)
                val start = off + 8
                when (type) {
                    CHUNK_JSON -> {
                        val raw = ByteArray(len)
                        val d = buf.duplicate(); d.position(start); d.get(raw)
                        json = Json.parseToJsonElement(String(raw, Charsets.UTF_8)).jsonObject
                    }
                    CHUNK_BIN -> {
                        val d = buf.duplicate(); d.position(start); d.limit(start + len)
                        bin = d.slice().order(ByteOrder.LITTLE_ENDIAN)
                    }
                }
                off = start + len
            }
            return Glb(json ?: error("glb without JSON chunk"), bin ?: ByteBuffer.allocate(0).order(ByteOrder.LITTLE_ENDIAN))
        }
    }

    val extras: JsonObject? get() = json["extras"] as? JsonObject
    val nodes: JsonArray get() = json["nodes"]?.jsonArray ?: JsonArray(emptyList())
    val meshes: JsonArray get() = json["meshes"]?.jsonArray ?: JsonArray(emptyList())
    val materials: JsonArray get() = json["materials"]?.jsonArray ?: JsonArray(emptyList())

    private val accessors get() = json["accessors"]!!.jsonArray
    private val bufferViews get() = json["bufferViews"]!!.jsonArray

    private fun componentsOf(type: String) = when (type) {
        "SCALAR" -> 1
        "VEC2" -> 2
        "VEC3" -> 3
        "VEC4" -> 4
        "MAT2" -> 4
        "MAT3" -> 9
        "MAT4" -> 16
        else -> error("bad accessor type $type")
    }

    private fun bytesOf(componentType: Int) = when (componentType) {
        FLOAT, UNSIGNED_INT -> 4
        UNSIGNED_SHORT, SHORT -> 2
        UNSIGNED_BYTE, BYTE -> 1
        else -> error("bad componentType $componentType")
    }

    fun accessorCount(index: Int): Int = accessors[index].jsonObject.int("count")
    fun accessorComponents(index: Int): Int = componentsOf(accessors[index].jsonObject.str("type"))

    /** Reads an accessor as floats (normalized integer types are mapped to 0..1 / -1..1). */
    fun readFloats(index: Int): FloatArray {
        val acc = accessors[index].jsonObject
        val count = acc.int("count")
        val comps = componentsOf(acc.str("type"))
        val ct = acc.int("componentType")
        val normalized = acc["normalized"]?.jsonPrimitive?.booleanOrNull ?: false
        val view = bufferViews[acc.int("bufferView")].jsonObject
        val start = (view["byteOffset"]?.jsonPrimitive?.intOrNull ?: 0) + (acc["byteOffset"]?.jsonPrimitive?.intOrNull ?: 0)
        val elemBytes = bytesOf(ct)
        val stride = view["byteStride"]?.jsonPrimitive?.intOrNull ?: (elemBytes * comps)
        val out = FloatArray(count * comps)
        for (i in 0 until count) {
            val p = start + i * stride
            for (c in 0 until comps) {
                val q = p + c * elemBytes
                out[i * comps + c] = when (ct) {
                    FLOAT -> bin.getFloat(q)
                    UNSIGNED_BYTE -> (bin.get(q).toInt() and 0xff).let { if (normalized) it / 255f else it.toFloat() }
                    UNSIGNED_SHORT -> (bin.getShort(q).toInt() and 0xffff).let { if (normalized) it / 65535f else it.toFloat() }
                    UNSIGNED_INT -> bin.getInt(q).toLong().and(0xffffffffL).toFloat()
                    BYTE -> bin.get(q).toInt().let { if (normalized) maxOf(it / 127f, -1f) else it.toFloat() }
                    SHORT -> bin.getShort(q).toInt().let { if (normalized) maxOf(it / 32767f, -1f) else it.toFloat() }
                    else -> 0f
                }
            }
        }
        return out
    }

    /** Reads an index accessor (u8/u16/u32). */
    fun readIndices(index: Int): IntArray {
        val acc = accessors[index].jsonObject
        val count = acc.int("count")
        val ct = acc.int("componentType")
        val view = bufferViews[acc.int("bufferView")].jsonObject
        val start = (view["byteOffset"]?.jsonPrimitive?.intOrNull ?: 0) + (acc["byteOffset"]?.jsonPrimitive?.intOrNull ?: 0)
        val out = IntArray(count)
        for (i in 0 until count) {
            out[i] = when (ct) {
                UNSIGNED_INT -> bin.getInt(start + i * 4)
                UNSIGNED_SHORT -> bin.getShort(start + i * 2).toInt() and 0xffff
                UNSIGNED_BYTE -> bin.get(start + i).toInt() and 0xff
                else -> error("bad index componentType $ct")
            }
        }
        return out
    }

    fun accessorIsU32(index: Int): Boolean = accessors[index].jsonObject.int("componentType") == UNSIGNED_INT

    /** Encoded image bytes (PNG) behind a glTF texture index. */
    fun textureImageBytes(textureIndex: Int): ByteArray {
        val tex = json["textures"]!!.jsonArray[textureIndex].jsonObject
        val img = json["images"]!!.jsonArray[tex.int("source")].jsonObject
        val view = bufferViews[img.int("bufferView")].jsonObject
        val start = view["byteOffset"]?.jsonPrimitive?.intOrNull ?: 0
        val len = view.int("byteLength")
        val out = ByteArray(len)
        val d = bin.duplicate(); d.position(start); d.get(out)
        return out
    }
}

// ---------------------------------------------------------------------------
// Small JSON helpers shared by the asset + network code.

fun JsonObject.str(key: String): String = this[key]!!.jsonPrimitive.content
fun JsonObject.strOrNull(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
fun JsonObject.int(key: String): Int = this[key]!!.jsonPrimitive.intOrNull ?: this[key]!!.jsonPrimitive.doubleOrNull!!.toInt()
fun JsonObject.intOrNull(key: String): Int? = (this[key] as? JsonPrimitive)?.let { it.intOrNull ?: it.doubleOrNull?.toInt() }
fun JsonObject.float(key: String): Float = this[key]!!.jsonPrimitive.doubleOrNull!!.toFloat()
fun JsonObject.floatOrNull(key: String): Float? = (this[key] as? JsonPrimitive)?.doubleOrNull?.toFloat()
fun JsonObject.bool(key: String, default: Boolean = false): Boolean = (this[key] as? JsonPrimitive)?.booleanOrNull ?: default
fun JsonObject.obj(key: String): JsonObject? = this[key] as? JsonObject
fun JsonObject.arr(key: String): JsonArray? = this[key] as? JsonArray
fun JsonElement.floats(): FloatArray = jsonArray.map { it.jsonPrimitive.doubleOrNull!!.toFloat() }.toFloatArray()

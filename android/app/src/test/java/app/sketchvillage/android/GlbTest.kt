package app.sketchvillage.android

import app.sketchvillage.android.assets.GeoBuilder
import app.sketchvillage.android.assets.GeoInput
import app.sketchvillage.android.assets.Glb
import app.sketchvillage.android.assets.Manifest
import app.sketchvillage.android.assets.SvAsset
import app.sketchvillage.android.assets.SvParam
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.math.Mat4
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

class GlbTest {
    /** Builds a minimal GLB: one triangle, float positions + normalized ubyte colours + u16 indices. */
    private fun syntheticGlb(): ByteArray {
        val bin = ByteBuffer.allocate(36 + 12 + 8).order(ByteOrder.LITTLE_ENDIAN)
        floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f).forEach { bin.putFloat(it) } // 36 bytes
        byteArrayOf(-1, 0, 0, -1, 0, -1, 0, -1, 0, 0, -1, -1).forEach { bin.put(it) } // 12 bytes RGBA ubyte
        shortArrayOf(0, 1, 2).forEach { bin.putShort(it) }; bin.putShort(0) // 8 bytes (padded)
        val json = """
            {"asset":{"version":"2.0"},"extras":{"format":"sketch-village-filament-1"},
             "buffers":[{"byteLength":56}],
             "bufferViews":[{"buffer":0,"byteOffset":0,"byteLength":36},{"buffer":0,"byteOffset":36,"byteLength":12},{"buffer":0,"byteOffset":48,"byteLength":6}],
             "accessors":[{"bufferView":0,"componentType":5126,"count":3,"type":"VEC3"},
                          {"bufferView":1,"componentType":5121,"normalized":true,"count":3,"type":"VEC4"},
                          {"bufferView":2,"componentType":5123,"count":3,"type":"SCALAR"}],
             "materials":[{"extras":{"svMaterial":"sv_unlit_opaque","params":{"tint":{"type":"float4","value":[1,0.5,0.25,1]},"map":{"type":"texture","texture":null,"srgb":true}},"raster":{"culling":"front","depthWrite":true}}}],
             "meshes":[{"primitives":[{"attributes":{"POSITION":0,"COLOR_0":1},"indices":2,"material":0,"extras":{"lit":false,"castShadows":false,"receiveShadows":true}}]}],
             "nodes":[{"name":"root","children":[1]},{"name":"tri","mesh":0,"matrix":[1,0,0,0,0,1,0,0,0,0,1,0,5,0,0,1]}],
             "scenes":[{"nodes":[0]}],"scene":0}
        """.trimIndent()
        var jb = json.toByteArray()
        val jpad = (4 - jb.size % 4) % 4
        jb += ByteArray(jpad) { ' '.code.toByte() }
        val total = 12 + 8 + jb.size + 8 + 56
        val out = ByteBuffer.allocate(total).order(ByteOrder.LITTLE_ENDIAN)
        out.putInt(0x46546C67); out.putInt(2); out.putInt(total)
        out.putInt(jb.size); out.putInt(0x4E4F534A); out.put(jb)
        out.putInt(56); out.putInt(0x004E4942); out.put(bin.array())
        return out.array()
    }

    @Test
    fun parsesSyntheticGlbWithDefaults() {
        val asset = SvAsset.load(syntheticGlb())
        assertEquals(2, asset.nodes.size)
        val tri = asset.nodes[1]
        assertEquals("tri", tri.name)
        assertEquals(5f, tri.matrix[12], 0f)
        val p = tri.primitive!!
        assertEquals("sv_unlit_opaque", p.material.name)
        assertEquals("front", p.material.raster.culling)
        assertArrayEquals(floatArrayOf(1f, 0.5f, 0.25f, 1f), (p.material.params["tint"] as SvParam.F).v, 0f)
        assertNull((p.material.params["map"] as SvParam.Tex).texture)
        // Normalized ubyte colours -> 0..1
        assertArrayEquals(floatArrayOf(1f, 0f, 0f, 1f), p.geo.colors.copyOfRange(0, 4), 1e-6f)
        // Missing UV -> 0, CUSTOM0 non-clay -> 0, CUSTOM1 with no extras -> 0
        assertTrue(p.geo.uvs.all { it == 0f })
        assertTrue(p.geo.c0.all { it == 0f })
        assertArrayEquals(intArrayOf(0, 1, 2), p.geo.indices)
        assertTrue(p.receiveShadows)
    }

    @Test
    fun clayDefaultsCustom0ToPosition() {
        val pos = floatArrayOf(1f, 2f, 3f, 4f, 5f, 6f, 7f, 8f, 9f)
        val g = GeoBuilder.build(GeoInput(pos, null, null, null, null, null, null, floatArrayOf(9f, 8f, 7f, 6f), intArrayOf(0, 1, 2), isClay = true))
        assertArrayEquals(floatArrayOf(4f, 5f, 6f, 1f), g.c0.copyOfRange(4, 8), 0f)
        assertArrayEquals(floatArrayOf(9f, 8f, 7f, 6f), g.c1.copyOfRange(8, 12), 0f)
        assertTrue(g.colors.all { it == 1f })
    }

    @Test
    fun instanceExpansionFollowsSpec() {
        // One triangle, two instances: identity at (10,0,20) and yaw 90° scaled 2 at (-3,1,4).
        val pos = floatArrayOf(0f, 0f, 0f, 1f, 0f, 0f, 0f, 1f, 0f)
        val nrm = floatArrayOf(0f, 0f, 1f, 0f, 0f, 1f, 0f, 0f, 1f)
        val col = FloatArray(12) { 1f }
        val m1 = Mat4.identity().also { it[12] = 10f; it[14] = 20f }
        val a = (PI / 2).toFloat()
        val m2 = Mat4.compose(-3f, 1f, 4f, 0f, sin(a / 2), 0f, cos(a / 2), 2f, 2f, 2f, FloatArray(16))
        val world = Mat4.identity().also { it[12] = 100f; it[14] = 200f }
        val g = GeoBuilder.build(
            GeoInput(
                pos, nrm, col, null, null, null, null, null, intArrayOf(0, 1, 2), isClay = true,
                instanceMatrices = m1 + m2, instanceColors = floatArrayOf(1f, 1f, 1f, 0.5f, 0.25f, 1f), nodeWorld = world,
            ),
        )
        assertEquals(6, g.vertexCount)
        assertArrayEquals(intArrayOf(0, 1, 2, 3, 4, 5), g.indices)
        // position = M * p
        assertArrayEquals(floatArrayOf(11f, 0f, 20f), g.positions.copyOfRange(3, 6), 1e-5f)
        assertArrayEquals(floatArrayOf(-3f, 1f, 2f), g.positions.copyOfRange(12, 15), 1e-5f) // (1,0,0) yawed 90° ×2
        // custom0 = base position
        assertArrayEquals(floatArrayOf(1f, 0f, 0f, 1f), g.c0.copyOfRange(16, 20), 0f)
        // custom1 = (M12+W12, M14+W14, atan2(M8, M0), |col0|)
        assertArrayEquals(floatArrayOf(110f, 220f, 0f, 1f), g.c1.copyOfRange(0, 4), 1e-5f)
        val c1b = g.c1.copyOfRange(12, 16)
        assertEquals(97f, c1b[0], 1e-5f); assertEquals(204f, c1b[1], 1e-5f)
        assertEquals(kotlin.math.atan2(m2[8], m2[0]), c1b[2], 1e-5f); assertEquals(2f, c1b[3], 1e-5f)
        // normal = normalMatrix(M) * n (normalised): +z yawed 90° -> +x
        val n = g.normals!!.copyOfRange(9, 12)
        assertEquals(1f, n[0], 1e-5f); assertEquals(0f, abs(n[2]), 1e-5f)
        // colour *= instance colour
        assertArrayEquals(floatArrayOf(0.5f, 0.25f, 1f, 1f), g.colors.copyOfRange(12, 16), 1e-6f)
    }

    @Test
    fun loadsEveryExportedAsset() {
        val manifest = Manifest.parse(TestAssets.text("manifest.json"))
        assertEquals(6, manifest.themes.size)
        assertTrue(manifest.presets.containsKey("storybook"))
        for (t in manifest.themes) {
            val theme = ThemeData.parse(TestAssets.text(t))
            val world = SvAsset.load(TestAssets.bytes(theme.world))
            assertTrue("sky in ${theme.id}", world.find("sky") >= 0)
            val prims = world.nodes.mapNotNull { it.primitive }
            assertTrue(prims.isNotEmpty())
            for (p in prims) {
                val g = p.geo
                assertEquals(g.vertexCount * 4, g.colors.size)
                assertEquals(g.vertexCount * 2, g.uvs.size)
                assertEquals(g.vertexCount * 4, g.c1.size)
                assertTrue("index in range", g.indices.all { it in 0 until g.vertexCount })
            }
            assertEquals(13, app.sketchvillage.android.assets.Lighting.CLAY_KEYS.size)
            for (k in app.sketchvillage.android.assets.Lighting.CLAY_KEYS) assertEquals("$k in ${theme.id}", 3, theme.lighting[k].size)
        }
        // Christmas has the spinning star and its glow.
        val xmas = SvAsset.load(TestAssets.bytes("world/christmas.glb"))
        assertTrue(xmas.find("treeStar") >= 0)
        assertTrue(xmas.find("treeStarGlow") >= 0)
    }

    @Test
    fun characterHasRigAndScarf() {
        for (c in listOf("penguin", "bunny", "bear", "fox", "cat", "frog")) {
            val a = SvAsset.load(TestAssets.bytes("characters/$c-santa.glb"))
            for (n in listOf("body", "bodyMesh", "armL", "armR", "footL", "footR")) assertTrue("$c/$n", a.find(n) >= 0)
            assertNotNull("$c scarf", a.nodes.firstOrNull { it.primitive?.scarf != null })
        }
    }

    @Test
    fun rejectsOtherFormats() {
        val bytes = syntheticGlb()
        val text = String(bytes, Charsets.ISO_8859_1).replace("sketch-village-filament-1", "sketch-village-filament-9")
        val ok = runCatching { SvAsset.load(text.toByteArray(Charsets.ISO_8859_1)) }.isFailure
        assertTrue(ok)
        assertNotNull(Glb.parse(bytes))
    }
}

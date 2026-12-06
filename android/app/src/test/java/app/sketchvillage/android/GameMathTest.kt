package app.sketchvillage.android

import app.sketchvillage.android.assets.Scarf
import app.sketchvillage.android.game.Terrain
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.math.Mat4
import app.sketchvillage.android.net.Village
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GameMathTest {
    @Test
    fun groundHeightMatchesWeb() {
        // Reference values computed with src/world.ts groundHeight() in Node.
        val ref = listOf(
            Triple(0f, 0f, 0.0f), Triple(25f, 3f, 0.066173f), Triple(-30f, -12f, -0.084299f), Triple(40f, 20f, -0.259624f),
            Triple(-26f, 9f, 0.0f), Triple(10f, -35f, -0.531493f), Triple(50f, 10f, 0.430057f),
        )
        for ((x, z, h) in ref) assertEquals("($x,$z)", h, Terrain.groundHeight(x, z), 2e-5f)
    }

    @Test
    fun raycastGroundHitsTheGround() {
        val hit = Terrain.raycastGround(0f, 10f, 0f, 0f, -1f, 0f)
        assertTrue(hit != null && kotlin.math.abs(hit[0]) < 1e-3f && kotlin.math.abs(hit[1]) < 1e-3f)
        assertNull(Terrain.raycastGround(0f, 10f, 0f, 0f, 1f, 0f))
    }

    @Test
    fun scarfRecolour() {
        val base = floatArrayOf(0.1f, 0.2f, 0.3f, 1f, 0.5f, 0.5f, 0.5f, 0.8f)
        val scarf = floatArrayOf(0f, 0.5f)
        val lin = ColorUtil.hexToLinear("#3a86ff")
        val out = Scarf.apply(base, scarf, lin)
        assertArrayEquals(base.copyOfRange(0, 4), out.copyOfRange(0, 4), 0f)
        assertArrayEquals(floatArrayOf(0.5f * lin[0], 0.5f * lin[1], 0.5f * lin[2], 0.8f), out.copyOfRange(4, 8), 1e-7f)
        // three.js Color("#3a86ff") in linear space
        assertEquals(0.042311f, lin[0], 1e-5f)
        assertEquals(0.238398f, lin[1], 1e-5f)
        assertEquals(1f, lin[2], 1e-6f)
    }

    @Test
    fun perspectiveMatchesThree() {
        val m = Mat4.perspective(55f, 0.5f, 0.1f, 280f, FloatArray(16))
        val top = 0.1f * kotlin.math.tan(Math.toRadians(27.5).toFloat())
        assertEquals(0.1f / top / 0.5f, m[0], 1e-4f)
        assertEquals(-(280f + 0.1f) / (280f - 0.1f), m[10], 1e-6f)
        assertEquals(-1f, m[11], 0f)
        val inv = Mat4.invert(m, FloatArray(16))
        val id = Mat4.multiply(m, inv, FloatArray(16))
        assertTrue(Mat4.isIdentity(id, 1e-4f))
    }

    @Test
    fun villageCodes() {
        val code = Village.makeVillageCode("Maya’s Village!") { 0 }
        assertEquals("maya-s-village-aaaa", code)
        assertEquals("village-aaaa", Village.makeVillageCode("☃") { 0 })
        assertEquals("cafe-aaaa", Village.makeVillageCode("Café") { 0 })
        assertTrue(Village.WORLD_ID_RE.matches(Village.makeVillageCode("A very very long village name that keeps going")))
        assertEquals("maple-street-a4k9", Village.extractVillageCode("https://example.dev/w/maple-street-a4k9"))
        assertEquals("maple-street-a4k9", Village.extractVillageCode("  Maple-Street-A4K9 "))
        assertNull(Village.extractVillageCode("no"))
        assertEquals("Sam", Village.cleanName("  S<a>m "))
    }
}

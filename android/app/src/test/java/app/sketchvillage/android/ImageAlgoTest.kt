package app.sketchvillage.android

import app.sketchvillage.android.game.Cutout
import app.sketchvillage.android.game.Inflate
import app.sketchvillage.android.game.RgbaImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.hypot

class ImageAlgoTest {
    /** A cream sheet of paper with a slightly uneven light, and a dark-outlined orange blob on it. */
    private fun photo(w: Int = 400, h: Int = 300): RgbaImage {
        val img = RgbaImage(w, h)
        for (y in 0 until h) for (x in 0 until w) {
            val i = (y * w + x) * 4
            val light = 0.85f + 0.12f * x / w // vignette-ish gradient
            var r = 245 * light
            var g = 238 * light
            var b = 225 * light
            val d = hypot((x - 200f) / 90f, (y - 150f) / 70f)
            if (d < 1f) { r = 235f * light; g = 120f * light; b = 40f * light }
            if (d in 0.93f..1.03f) { r = 30f; g = 25f; b = 35f }
            img.data[i] = r.toInt().toByte(); img.data[i + 1] = g.toInt().toByte(); img.data[i + 2] = b.toInt().toByte(); img.data[i + 3] = -1
        }
        return img
    }

    @Test
    fun otsuSplitsBimodalHistogram() {
        val v = FloatArray(1000) { if (it < 700) 0.1f + (it % 7) * 0.005f else 0.8f + (it % 5) * 0.01f }
        val t = Cutout.otsu(v)
        assertTrue("threshold $t", t > 0.12f && t < 0.8f)
    }

    @Test
    fun cutoutFindsTheDrawing() {
        val a = Cutout.analyze(photo())
        assertTrue("auto threshold ${a.autoThreshold}", a.autoThreshold in 0.14f..0.32f)
        // Paper normalises to ~white.
        val corner = a.norm[(5 * a.w + 5) * 3]
        assertTrue("paper ≈ white ($corner)", corner > 0.9f)
        val cut = Cutout.makeCutout(a, a.autoThreshold)
        assertNotNull(cut)
        cut!!
        // Ellipse 180x140 (+outline, ~0.17 of the photo) -> aspect ≈ 1.29; padding adds a few pixels.
        assertEquals(180f / 140f, cut.aspect, 0.08f)
        assertTrue("coverage ${cut.coverage}", cut.coverage in 0.14f..0.22f)
        // Inside is opaque orange, corners transparent.
        val im = cut.image
        val cx = (im.width / 2 * im.width + 0) // unused guard
        val mid = (im.height / 2 * im.width + im.width / 2) * 4
        assertEquals(255, im.data[mid + 3].toInt() and 255)
        assertTrue((im.data[mid].toInt() and 255) > (im.data[mid + 2].toInt() and 255) + 80)
        assertEquals(0, im.data[3].toInt() and 255)
        assertEquals(255, cut.preview.data[3].toInt() and 255) // preview is on white
        assertTrue(cx >= 0)
    }

    @Test
    fun blankPaperHasNoCutout() {
        val img = RgbaImage(200, 200)
        for (i in 0 until 200 * 200) { img.data[i * 4] = -16; img.data[i * 4 + 1] = -20; img.data[i * 4 + 2] = -30; img.data[i * 4 + 3] = -1 }
        val a = Cutout.analyze(img)
        assertNull(Cutout.makeCutout(a, a.autoThreshold))
    }

    @Test
    fun inflateMakesAClosedPuffyBody() {
        // Transparent cutout: a 2:1 ellipse.
        val w = 200
        val h = 100
        val img = RgbaImage(w, h)
        for (y in 0 until h) for (x in 0 until w) {
            val inside = hypot((x - 100f) / 95f, (y - 50f) / 45f) < 1f
            val i = (y * w + x) * 4
            img.data[i] = 200.toByte(); img.data[i + 1] = 80; img.data[i + 2] = 40
            img.data[i + 3] = if (inside) -1 else 0
        }
        val r = Inflate.inflate(img, 48)
        assertEquals(2f, r.aspect, 0.15f)
        val (mn, mx) = r.mesh.bounds()
        // Height normalised to ~1 and standing on y = 0, centred in x.
        assertEquals(0f, mn[1], 0.05f)
        assertEquals(1f, mx[1], 0.08f)
        assertEquals(0f, (mn[0] + mx[0]) / 2, 0.05f)
        // Puffed: symmetric thickness in z.
        assertTrue(mx[2] > 0.05f)
        assertEquals(mx[2], -mn[2], 0.02f)
        assertTrue(r.anatomy.width > 1.6f)
        assertNotNull(r.mesh.normals)
        assertTrue(r.mesh.vertexCount > 100)
        // dominant colour ≈ the fill
        assertTrue(abs(r.anatomy.dominantRgb[0] - 200) < 30)
    }
}

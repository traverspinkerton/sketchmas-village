package app.sketchvillage.android

import app.sketchvillage.android.assets.Collider
import app.sketchvillage.android.game.BoneRole
import app.sketchvillage.android.game.Creatures
import app.sketchvillage.android.game.Cutout
import app.sketchvillage.android.game.Lift
import app.sketchvillage.android.game.MagicQueue
import app.sketchvillage.android.game.PuppetBuilder
import app.sketchvillage.android.game.PuppetOptions
import app.sketchvillage.android.game.RgbaImage
import app.sketchvillage.android.game.Spawn
import app.sketchvillage.android.net.ApiException
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.Lifted
import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.net.RigBone
import app.sketchvillage.android.net.RigMouth
import app.sketchvillage.android.net.RigPoint
import app.sketchvillage.android.net.RigSpot
import app.sketchvillage.android.net.SafeRigSerializer
import app.sketchvillage.android.net.Subject
import app.sketchvillage.android.net.SvJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.sqrt

class PuppetLiftRigTest {

    // ------------------------------------------------------------------ Rig decoding

    @Test
    fun decodesFullAndPartialRigSafely() {
        val fullJson = """
            {
              "id": "abc-123",
              "name": "Ruby",
              "kind": "girl",
              "behavior": "walker",
              "facing": "front",
              "size": 1.8,
              "greeting": "Hi!",
              "x": 1.5,
              "z": -2.5,
              "aspect": 0.8,
              "createdAt": 1700000000000,
              "googlyEyes": false,
              "rig": {
                "eyes": [{"c":[231,403],"w":104,"h":75},{"c":[677,415],"w":128,"h":92}],
                "mouth": {"c":[481,530],"w":92,"h":29,"open":true},
                "neck": [463,761],
                "arms": [{"from":[304,680],"to":[274,744]},{"from":[100,100],"to":[105,105]}],
                "legs": [{"from":[300,800],"to":[300,980]}],
                "wings": [],
                "tails": [{"from":[457,790],"to":[451,957]}],
                "floppy": [{"from":[158,576],"to":[182,923]}]
              }
            }
        """.trimIndent()
        val c = SvJson.decodeFromString<Creation>(fullJson)
        val rig = c.rig
        assertNotNull(rig)
        rig!!
        assertEquals(2, rig.eyes.size)
        assertEquals(231f, rig.eyes[0].c.x, 0.01f)
        assertEquals(403f, rig.eyes[0].c.y, 0.01f)
        assertEquals(104f, rig.eyes[0].w, 0.01f)
        assertNotNull(rig.mouth)
        assertTrue(rig.mouth!!.open)
        assertEquals(463f, rig.neck!!.x, 0.01f)
        // Second arm had length ~7 <= 12, so sanitizer drops it.
        assertEquals(1, rig.arms.size)
        assertEquals(1, rig.legs.size)
        assertEquals(1, rig.tails.size)
        assertEquals(1, rig.floppy.size)

        // Round-trip encode & decode
        val encoded = SvJson.encodeToString(SafeRigSerializer, rig)
        val decoded = SvJson.decodeFromString(SafeRigSerializer, encoded)
        assertEquals(rig, decoded)
    }

    @Test
    fun decodesMissingAndMalformedRigFieldsWithoutThrowing() {
        // Older creation without rig
        val noRig = SvJson.decodeFromString<Creation>("""{"id":"1","name":"Old","kind":"cat"}""")
        assertNull(noRig.rig)

        // Creation with explicit null rig
        val nullRig = SvJson.decodeFromString<Creation>("""{"id":"2","name":"Null","kind":"cat","rig":null}""")
        assertNull(nullRig.rig)

        // Creation with non-object rig (array/string) -> safely null
        val badRig = SvJson.decodeFromString<Creation>("""{"id":"3","name":"Bad","kind":"cat","rig":[1,2,3]}""")
        assertNull(badRig.rig)

        // Creation with partial/clamped/malformed rig fields
        val partialJson = """
            {
              "id": "4",
              "name": "Partial",
              "kind": "blob",
              "rig": {
                "eyes": [
                  {"c": [-50, 1500.4], "w": 20.6, "h": 15},
                  {"c": [100], "w": 50, "h": 50},
                  {"c": [100, 100], "w": 0, "h": 50},
                  "junk"
                ],
                "mouth": {"c": [500, 500], "w": 60, "h": 30},
                "neck": [500],
                "legs": [
                  {"from": [200, 200], "to": [200, 205]},
                  {"from": [200, 200], "to": [200, 400]}
                ]
              }
            }
        """.trimIndent()
        val partial = SvJson.decodeFromString<Creation>(partialJson)
        val r = partial.rig
        assertNotNull(r)
        r!!
        assertEquals(1, r.eyes.size)
        assertEquals(0f, r.eyes[0].c.x, 0.01f)
        assertEquals(1000f, r.eyes[0].c.y, 0.01f)
        assertEquals(21f, r.eyes[0].w, 0.01f)
        assertNotNull(r.mouth)
        assertFalse(r.mouth!!.open) // missing open defaults to false
        assertNull(r.neck) // length-1 array ignored
        assertEquals(0, r.arms.size) // missing arrays default empty
        assertEquals(1, r.legs.size) // short bone filtered, valid bone kept

        // Lifted with null rig & resting 429 check
        val lifted = SvJson.decodeFromString<Lifted>("""{"image":"data:image/jpeg;base64,AA==","faithful":8,"facing":"left","rig":null}""")
        assertEquals("left", lifted.facing)
        assertEquals(8f, lifted.faithful!!, 0.01f)
        assertNull(lifted.rig)
        assertTrue(ApiException("resting", 429, "RESTING").isResting)
        assertFalse(ApiException("err", 500).isResting)
    }

    // ------------------------------------------------------------------ Keying (Lift.kt)

    /** Synthetic lifted image: flat medium gray backdrop with a bright red figure + dark eyes in the center. */
    private fun liftedFigure(w: Int = 240, h: Int = 240, hollowOnly: Boolean = false): RgbaImage {
        val img = RgbaImage(w, h)
        val d = img.data
        for (y in 0 until h) {
            for (x in 0 until w) {
                val i = (y * w + x) * 4
                var r = 132
                var g = 132
                var b = 132
                val dx = (x - w * 0.5f) / (w * 0.25f)
                val dy = (y - h * 0.5f) / (h * 0.30f)
                val dist = hypot(dx, dy)
                if (hollowOnly) {
                    if (dist in 0.85f..1.02f) { r = 30; g = 30; b = 35 }
                } else {
                    if (dist < 1f) { r = 220; g = 60; b = 50 }
                    if (dist in 0.92f..1.02f) { r = 30; g = 25; b = 35 }
                }
                d[i] = r.toByte(); d[i + 1] = g.toByte(); d[i + 2] = b.toByte(); d[i + 3] = -1
            }
        }
        return img
    }

    @Test
    fun cutoutFromLiftedRemovesGrayBackdropAndRemapsRig() {
        val src = liftedFigure(240, 240)
        val rig = Rig(
            eyes = listOf(RigSpot(RigPoint(450f, 450f), 40f, 30f), RigSpot(RigPoint(550f, 450f), 40f, 30f)),
            mouth = RigMouth(RigPoint(500f, 550f), 60f, 25f, open = true),
            neck = RigPoint(500f, 650f),
            arms = listOf(RigBone(RigPoint(320f, 500f), RigPoint(260f, 600f))),
            legs = listOf(RigBone(RigPoint(450f, 700f), RigPoint(450f, 790f))),
        )
        val result = Lift.cutoutFromLifted(src, rig, alive = true)
        assertNotNull(result)
        result!!
        val cut = result.cutout.image
        // Corner pixel should be fully transparent
        assertEquals(0, cut.a(0))
        // Center pixel should be opaque and red-dominant
        val mid = (cut.height / 2) * cut.width + (cut.width / 2)
        assertEquals(255, cut.a(mid))
        assertTrue("expected red center, got (${cut.r(mid)},${cut.g(mid)},${cut.b(mid)})", cut.r(mid) > cut.b(mid) + 80)
        // Preview is composited on white (corner is opaque white)
        assertEquals(255, result.cutout.preview.a(0))
        assertTrue(result.cutout.preview.r(0) > 240)
        // Rig was cropped and scaled wider (original eye width 40 on full image -> larger fraction of cropped figure)
        assertNotNull(result.rig)
        val movedRig = result.rig!!
        assertEquals(2, movedRig.eyes.size)
        assertTrue("eye width should scale up after cropping: ${movedRig.eyes[0].w}", movedRig.eyes[0].w > 50f)
        val movedMouth = movedRig.mouth
        assertNotNull(movedMouth)
        assertTrue("mouth centered horizontally: ${movedMouth!!.c.x}", movedMouth.c.x in 440f..560f)
    }

    @Test
    fun cutoutFromLiftedRejectsAllGrayImageAndFillsHollowLineDrawing() {
        val flatGray = RgbaImage(120, 120)
        for (i in 0 until 120 * 120) {
            flatGray.data[i * 4] = 130.toByte()
            flatGray.data[i * 4 + 1] = 130.toByte()
            flatGray.data[i * 4 + 2] = 130.toByte()
            flatGray.data[i * 4 + 3] = -1
        }
        assertNull(Lift.cutoutFromLifted(flatGray, null, alive = true))

        // Hollow outline-only drawing should fill inside with paper-white (~252)
        val hollow = liftedFigure(240, 240, hollowOnly = true)
        val res = Lift.cutoutFromLifted(hollow, null, alive = true)
        assertNotNull(res)
        val mid = (res!!.cutout.image.height / 2) * res.cutout.image.width + (res.cutout.image.width / 2)
        assertTrue("hollow interior should be solid white", res.cutout.image.a(mid) > 200 && res.cutout.image.r(mid) > 220)
    }

    @Test
    fun cutoutFromScribbleKeepsStrokesInSoftBlob() {
        val w = 220
        val h = 220
        val img = RgbaImage(w, h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val i = (y * w + x) * 4
                var r = 236; var g = 232; var b = 225
                // Colorful scribble lines near center
                val dx = x - 110f; val dy = y - 110f
                if (hypot(dx, dy) < 60f && (abs(dx - dy) < 8f || abs(dx + dy) < 8f || abs(dy) < 6f)) {
                    r = 40; g = 140; b = 220
                }
                img.data[i] = r.toByte(); img.data[i + 1] = g.toByte(); img.data[i + 2] = b.toByte(); img.data[i + 3] = -1
            }
        }
        val scribble = Lift.cutoutFromScribble(img)
        assertNotNull(scribble)
        scribble!!
        assertEquals(0, scribble.cutout.image.a(0))
        val mid = (scribble.cutout.image.height / 2) * scribble.cutout.image.width + (scribble.cutout.image.width / 2)
        assertEquals(255, scribble.cutout.image.a(mid))
        assertTrue(scribble.rig.eyes.isEmpty())
    }

    @Test
    fun splitAnalysisFindsTwoSeparateDrawings() {
        val w = 320
        val h = 200
        val img = RgbaImage(w, h)
        for (y in 0 until h) {
            for (x in 0 until w) {
                val i = (y * w + x) * 4
                var r = 245; var g = 242; var b = 236
                if (hypot(x - 80f, y - 100f) < 35f) { r = 220; g = 60; b = 50 }
                if (hypot(x - 240f, y - 100f) < 40f) { r = 40; g = 120; b = 220 }
                img.data[i] = r.toByte(); img.data[i + 1] = g.toByte(); img.data[i + 2] = b.toByte(); img.data[i + 3] = -1
            }
        }
        val a = Cutout.analyze(img)
        val splits = Cutout.splitAnalysis(a)
        assertEquals(2, splits.size)
    }

    // ------------------------------------------------------------------ Puppet building & skinning

    /** Synthetic cutout of a character with head, torso, two outstretched arms, and two legs. */
    private fun characterCutout(w: Int = 200, h: Int = 240): RgbaImage {
        val img = RgbaImage(w, h)
        val d = img.data
        for (y in 0 until h) {
            for (x in 0 until w) {
                var hit = false
                var r = 220; var g = 160; var b = 120
                // Head
                if (hypot((x - 100f) / 36f, (y - 54f) / 34f) < 1f) {
                    hit = true
                    if (y < 36) { r = 110; g = 65; b = 30 } // brown hair above face
                }
                // Torso
                if (x in 70..130 && y in 82..166) { hit = true; r = 50; g = 130; b = 210 }
                // Left & right arms
                if (x in 24..72 && y in 94..114) { hit = true; r = 50; g = 130; b = 210 }
                if (x in 128..176 && y in 94..114) { hit = true; r = 50; g = 130; b = 210 }
                // Left & right legs
                if (x in 74..92 && y in 164..226) { hit = true; r = 40; g = 70; b = 140 }
                if (x in 108..126 && y in 164..226) { hit = true; r = 40; g = 70; b = 140 }
                if (hit) {
                    val i = (y * w + x) * 4
                    d[i] = r.toByte(); d[i + 1] = g.toByte(); d[i + 2] = b.toByte(); d[i + 3] = -1
                }
            }
        }
        return img
    }

    @Test
    fun undoVillageLightDimsWarmMidtonesPreservingBlackAndWhite() {
        val out = ByteArray(3)
        PuppetBuilder.undoVillageLight(0f, 0f, 0f, out, 0)
        assertEquals(0, out[0].toInt() and 255)
        PuppetBuilder.undoVillageLight(255f, 255f, 255f, out, 0)
        assertEquals(255, out[0].toInt() and 255)
        // Midtone brown gets slightly dimmed & desaturated to counteract village lighting
        PuppetBuilder.undoVillageLight(180f, 110f, 70f, out, 0)
        val rr = out[0].toInt() and 255
        val gg = out[1].toInt() and 255
        val bb = out[2].toInt() and 255
        assertTrue("expected dimmed red ($rr < 180)", rr in 80..175)
        assertTrue("expected warm ordering ($rr > $gg > $bb)", rr > gg && gg > bb)
    }

    @Test
    fun buildPuppetCreatesBonesPaintedBackWarpsAndSkinsInPlace() {
        val img = characterCutout()
        val rig = Rig(
            eyes = listOf(RigSpot(RigPoint(430f, 220f), 65f, 55f), RigSpot(RigPoint(570f, 220f), 65f, 55f)),
            mouth = RigMouth(RigPoint(500f, 285f), 90f, 45f, open = true),
            neck = RigPoint(500f, 355f),
            arms = listOf(
                RigBone(RigPoint(360f, 430f), RigPoint(140f, 430f)),
                RigBone(RigPoint(640f, 430f), RigPoint(860f, 430f)),
            ),
            legs = listOf(
                RigBone(RigPoint(420f, 700f), RigPoint(420f, 920f)),
                RigBone(RigPoint(580f, 700f), RigPoint(580f, 920f)),
            ),
        )

        val front = PuppetBuilder.build(img, rig, PuppetOptions("front", resolution = 48, textureSize = 256))
        // Front-facing with face gets a double-width front+back texture
        assertTrue("front+back texture should be wider than height*1.2 (${front.textureImage.width}x${front.textureImage.height})",
            front.textureImage.width > front.textureImage.height)
        assertTrue("should have body + head + 2 arms + 2 legs", front.bones.size >= 6)
        assertTrue(front.bones.any { it.role == BoneRole.BODY })
        assertTrue(front.bones.any { it.role == BoneRole.HEAD })
        assertEquals(2, front.bones.count { it.role == BoneRole.ARM })
        assertEquals(2, front.bones.count { it.role == BoneRole.LEG })
        assertNotNull("should build eye blink warp", front.eyes)
        assertNotNull("should build open mouth jaw warp", front.jaw)
        assertNotNull(front.mouth)
        assertTrue(front.vertexCount > 100)
        assertTrue(front.indices.size > 300)
        assertTrue("puffed depth > 0.04", front.depth > 0.04f)

        // Bone weights are in [0, 1] and bone indices are valid
        for (i in 0 until front.vertexCount) {
            assertTrue(front.weightA[i] in 0f..1f)
            assertTrue((front.boneA[i].toInt() and 255) < front.bones.size)
            assertTrue((front.boneB[i].toInt() and 255) < front.bones.size)
        }

        // Skinning with posed arm + blink + jaw updates vertices and bumps version
        val v0 = front.live.version
        val restPos = front.live.positions.copyOf()
        val arm = front.bones.first { it.role == BoneRole.ARM }
        arm.smoothTurn = 0.8f
        arm.smoothFold = 0.3f
        front.blink = 1f
        front.jawOpen = 0.5f
        front.bend = 0.1f
        PuppetBuilder.skin(front)
        assertEquals(v0 + 1, front.live.version)
        var maxDelta = 0f
        for (i in restPos.indices) maxDelta = maxOf(maxDelta, abs(front.live.positions[i] - restPos[i]))
        assertTrue("posing arm + blink should move vertices (maxDelta=$maxDelta)", maxDelta > 0.05f)

        // Tangent quaternions are unit-length (within SHORT4 quantization)
        for (i in 0 until front.vertexCount) {
            val qx = front.live.quats[i * 4] / 32767f
            val qy = front.live.quats[i * 4 + 1] / 32767f
            val qz = front.live.quats[i * 4 + 2] / 32767f
            val qw = front.live.quats[i * 4 + 3] / 32767f
            val len = sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
            assertEquals(1f, len, 0.02f)
        }

        // Side-facing puppet does NOT double texture width
        val side = PuppetBuilder.build(img, rig, PuppetOptions("right", resolution = 40, textureSize = 256))
        assertTrue("side texture stays single-width", side.textureImage.width < front.textureImage.width)
    }

    // ------------------------------------------------------------------ Village helpers

    @Test
    fun flatteringYawAndSpawnAndPaperHelpers() {
        // Resting front-facing character turns gently toward camera
        val restYaw = Creatures.flatteringYaw(yaw = PI.toFloat() * 0.5f, toCamera = 0f, facing = "front", resting = true)
        assertTrue("resting yaw should stay within 0.65 rad of camera ($restYaw)", abs(restYaw) <= 0.65f)

        // Deterministic homeOf spreads rigged walker away from origin while avoiding colliders
        val c = Creation(id = "test-id-1", name = "T", kind = "dog", behavior = "walker", x = 0f, z = 10f, rig = Rig.empty())
        val h1 = Creatures.homeOf(c, emptyList(), crowd = 10)
        val h2 = Creatures.homeOf(c, emptyList(), crowd = 10)
        assertEquals(h1[0], h2[0], 1e-5f)
        assertEquals(h1[2], h2[2], 1e-5f)
        assertNotEquals(0f, hypot(h1[0] - c.x, h1[2] - c.z), 0.1f)

        // Spawn allocates non-overlapping spots clear of colliders
        val cols = listOf(Collider(0f, 6f, 1.5f))
        val spots = Spawn.allocateSpawnSpots(Spawn.Context(0f, 11f, 0f, colliders = cols), 5)
        assertEquals(5, spots.size)
        for (i in spots.indices) {
            assertTrue("clear of collider", hypot(spots[i].x - 0f, spots[i].z - 6f) >= 2.4f)
            for (j in i + 1 until spots.size) {
                assertTrue("spots separated", hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z) >= 1.1f)
            }
        }

        // asPaper brightens dim photo and adds white frame
        val dim = RgbaImage(64, 64)
        for (i in 0 until 64 * 64) {
            dim.data[i * 4] = 120; dim.data[i * 4 + 1] = 120; dim.data[i * 4 + 2] = 120; dim.data[i * 4 + 3] = -1
        }
        val paper = MagicQueue.asPaper(dim)
        assertEquals(255, paper.r(0)) // white border
        assertTrue("interior brightened", paper.r(32 * 64 + 32) > 200)

        // cropSubject respects box + room
        val subj = Subject(box = listOf(200f, 200f, 800f, 800f))
        val cropped = MagicQueue.cropSubject(RgbaImage(100, 100), subj, 0.1f, 512)
        assertTrue("cropped size ~72 (${cropped.width}x${cropped.height})", cropped.width in 68..76 && cropped.height in 68..76)
    }
}

package app.sketchvillage.android

import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.game.*
import org.junit.Assert.*
import org.junit.Test

class AdventureTest {
    @Test fun inkAtThePageEdgeSurvives() {
        val page = RgbaImage(96, 96, ByteArray(96 * 96 * 4) { -1 })
        assertNull(Lift.cutoutFromSketch(page))
        page.data[0] = 0
        assertNotNull(Lift.cutoutFromSketch(page))
    }

    @Test fun mapSelectionSurvivesDismissalAndReachesEveryStop() {
        for (theme in listOf("christmas", "winter", "spring", "summer", "autumn", "halloween")) {
            val props = ThemeData.parse(TestAssets.text("themes/$theme.json")).colliders
            val trail = StarTrail(TrailProgress()) {}
            trail.configure(props)
            val player = Player(props)
            val controls = Controls()
            val camera = CameraRig()
            for (stop in trail.locations) {
                player.setWalkTarget(stop.x, stop.z, guide = true)
                // Compose can dismiss the sheet one frame after scheduling the walk.
                player.update(1f / 60, 0f, 0, controls, camera, false)
                for (frame in 1..1200) {
                    player.update(1f / 60, frame / 60f, frame * 1000L / 60, controls, camera, true)
                    if (trail.update(player.pos[0], player.pos[2], false, false, 0) != null || trail.nearby == stop) break
                }
                if (stop.challenge != Challenge.Visit) {
                    assertEquals("$theme / ${stop.name}", stop, trail.nearby)
                    assertNotNull(trail.update(player.pos[0], player.pos[2], stop.challenge == Challenge.Jump, stop.challenge == Challenge.Wave, 0))
                }
            }
            assertTrue(theme, trail.buddy)
        }
    }

    @Test fun trialsKeepRewardsAndTheFastestTime() {
        var saved = TrailProgress(stars = 31)
        val trail = StarTrail(saved) { saved = it }
        trail.toggleTrial(0)
        assertTrue(trail.buddy)
        trail.toggleTrial(500)
        assertTrue(trail.unlocked)
        for (time in listOf(8800L, 13500L)) {
            trail.toggleTrial(1000)
            for (s in trail.locations) trail.update(s.x, s.z, true, true, 1000 + time)
        }
        assertEquals(8800L, saved.bestMs)
        assertEquals(31, saved.stars)
        assertTrue(StarTrail(saved) {}.buddy)
    }
}

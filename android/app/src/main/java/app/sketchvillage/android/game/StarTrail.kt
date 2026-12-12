package app.sketchvillage.android.game

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.sketchvillage.android.assets.Collider
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

enum class Challenge(val instruction: String) {
    Visit("Walk to the star"), Jump("Jump by the star"), Wave("Wave to the star")
}

data class StarStop(val name: String, val x: Float, val z: Float, val challenge: Challenge) {
    fun clear(props: List<Collider>): StarStop {
        for (ring in 0..16) for (i in 0..15) {
            val angle = (i * PI / 8).toFloat()
            val px = x + ring * 0.5f * cos(angle)
            val pz = z + ring * 0.5f * sin(angle)
            if (props.all { hypot(px - it.x, pz - it.z) > it.r + 1.4f }) return copy(x = px, z = pz)
        }
        return this
    }
}

data class TrailProgress(val stars: Int = 0, val bestMs: Long = 0, val equipped: Boolean = true)

class StarTrail(initial: TrailProgress, private val save: (TrailProgress) -> Unit) {
    companion object {
        val stops = listOf(
            StarStop("Village Square", -5f, 6f, Challenge.Visit),
            StarStop("Pondside", -19f, 9f, Challenge.Jump),
            StarStop("Windmill Hill", -17f, -24f, Challenge.Wave),
            StarStop("North Cottage", 9f, -21f, Challenge.Jump),
            StarStop("Sunrise Lane", 20f, 10f, Challenge.Wave),
        )
        val all = (1 shl stops.size) - 1
        fun format(ms: Long) = "${ms / 1000}.${ms / 100 % 10}s"
    }

    var locations = stops
        private set
    var progress by mutableStateOf(initial)
        private set
    var found by mutableStateOf(initial.stars and all)
        private set
    var nearby by mutableStateOf<StarStop?>(null)
        private set
    var started by mutableStateOf<Long?>(null)
        private set

    val unlocked get() = progress.stars == all
    val buddy get() = unlocked && progress.equipped
    fun collected(index: Int) = (found and (1 shl index)) != 0

    fun configure(props: List<Collider>) {
        locations = stops.map { it.clear(props) }
        nearby = null
    }

    fun toggleBuddy() {
        if (!unlocked) return
        progress = progress.copy(equipped = !progress.equipped)
        save(progress)
    }

    fun toggleTrial(now: Long) {
        if (!unlocked) return
        nearby = null
        started = if (started == null) now else null
        found = if (started == null) all else 0
    }

    /** Trial progress is intentionally transient. Never overwrite an unlocked companion. */
    fun update(x: Float, z: Float, airborne: Boolean, waving: Boolean, now: Long): String? {
        val i = locations.indices.firstOrNull {
            !collected(it) && hypot(locations[it].x - x, locations[it].z - z) < 2.35f
        }
        val stop = i?.let { locations[it] }
        nearby = stop
        if (stop == null || i == null) return null
        when (stop.challenge) {
            Challenge.Jump -> if (!airborne) return null
            Challenge.Wave -> if (!waving) return null
            Challenge.Visit -> Unit
        }
        nearby = null
        found = found or (1 shl i)
        val start = started
        if (start == null) {
            progress = progress.copy(stars = found)
            save(progress)
            if (found == all) return "Star buddy unlocked!"
        } else if (found == all) {
            started = null
            val elapsed = (now - start).coerceAtLeast(1L)
            if (progress.bestMs == 0L || elapsed < progress.bestMs) {
                progress = progress.copy(bestMs = elapsed)
                save(progress)
                return "New best! ${format(elapsed)}"
            }
            return "Finished in ${format(elapsed)}"
        }
        return "${stop.name} · ${found.countOneBits()} / ${locations.size}"
    }
}

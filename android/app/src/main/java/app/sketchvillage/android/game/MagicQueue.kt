package app.sketchvillage.android.game

import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.sketchvillage.android.net.Api
import app.sketchvillage.android.net.ApiException
import app.sketchvillage.android.net.AuthException
import app.sketchvillage.android.net.NewcomerIdentity
import app.sketchvillage.android.net.Rig
import app.sketchvillage.android.net.Subject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Port of src/magic.ts: photo in, living characters out.
 *   look (who is in the photo?) -> lift (each one off the paper) -> cut out -> ready.
 * Runs up to 3 jobs concurrently; friends slip in after the star; falls back to scribble/plain
 * cutout when models are down, except on HTTP 429 ("The magic is resting").
 */
enum class JobState { WAITING, LOOKING, LIFTING, DONE, NOTHING, FAILED }

class Newcomer(
    val cutout: Lift.CutoutImage,
    val rig: Rig,
    /** Missing when the models were down: the server then names it while saving. */
    val identity: NewcomerIdentity?,
    /** The bit of the photo it came from, brightened and framed as a sheet of paper. */
    val paper: RgbaImage,
    val artist: String,
    /** Came along with the star of the same page. */
    val friend: Boolean,
)

/**
 * A photo waiting its turn. Sixty unpacked photos would not fit in a phone's memory, so the
 * full picture stays a JPEG until it is needed, next to a small one for the screen.
 */
class PackedPhoto(val jpeg: ByteArray, val small: RgbaImage) {
    companion object { const val SMALL = 360 }
}

class MagicJob(
    val id: Int,
    val photo: PackedPhoto,
    val artist: String,
) {
    var state by mutableStateOf(JobState.WAITING)
    var star by mutableStateOf<Subject?>(null)
    var friends by mutableIntStateOf(0)
    /** Failed because today's AI allowance is used up (HTTP 429). */
    var resting by mutableStateOf(false)
    /** Blocked by kid-friendly content moderation (HTTP 422). */
    var blocked by mutableStateOf(false)
    var blockedMessage by mutableStateOf<String?>(null)
}

class MagicQueue(
    private val scope: CoroutineScope,
    private val api: Api,
    private val world: String,
    private val holiday: () -> String,
    private val encodeJpeg: (RgbaImage, Int) -> ByteArray,
    private val decodeJpeg: (ByteArray) -> RgbaImage?,
    private val decodeDataUrl: (String) -> RgbaImage?,
    private val onReady: suspend (Newcomer) -> Unit,
    private val onAuthError: () -> Unit = {},
) {
    companion object {
        private const val TAG = "MagicQueue"
        const val MAX_PHOTO = 1800
        const val SEND_SIZE = 1024
        const val AT_ONCE = 3
        /** Below this the copy is a different picture; the child's own strokes win. */
        const val TOO_DIFFERENT = 5f
        /** Extra characters from the same page only come along if they turned out well. */
        const val FRIEND_FAITHFUL = 7f
        private val EYE_RE = Regex("\\beye", RegexOption.IGNORE_CASE)

        /** No models: the biggest drawing the classic ink detector can find. */
        fun plainCutout(src: RgbaImage): Lift.CutoutImage? {
            val a = Cutout.analyze(src)
            val pieces = Cutout.splitAnalysis(a)
                .mapNotNull { d -> Cutout.makeCutout(d.analysis, d.analysis.autoThreshold, d.excluded) }
                .sortedByDescending { it.crop.w * it.crop.h }
            val chosen = pieces.firstOrNull() ?: Cutout.makeCutout(a, a.autoThreshold) ?: return null
            return Lift.CutoutImage(chosen.image, chosen.preview, chosen.aspect)
        }

        /** The subject's part of the photo, with a little room around it. */
        fun cropSubject(photo: RgbaImage, s: Subject, room: Float, maxSize: Int): RgbaImage {
            val w = photo.width.toFloat()
            val h = photo.height.toFloat()
            val a = (s.box.getOrElse(0) { 0f } / 1000f) * w
            val b = (s.box.getOrElse(1) { 0f } / 1000f) * h
            val c = (s.box.getOrElse(2) { 1000f } / 1000f) * w
            val d = (s.box.getOrElse(3) { 1000f } / 1000f) * h
            val m = room * max(c - a, d - b)
            val x0 = max(0f, a - m)
            val y0 = max(0f, b - m)
            val sw = max(1f, min(w, c + m) - x0)
            val sh = max(1f, min(h, d + m) - y0)
            return photo.cropAndScale(x0, y0, sw, sh, maxSize)
        }

        /** Brightens a dim kitchen-table photo and gives it a crisp white edge, so it reads as a sheet of paper. */
        fun asPaper(src: RgbaImage): RgbaImage {
            val w = src.width
            val h = src.height
            val out = RgbaImage(w, h, src.data.copyOf())
            val d = out.data
            val total = w * h
            val sampleCap = total / 37 + 2
            val levels = Array(3) { IntArray(sampleCap) }
            var cnt = 0
            var i = 0
            while (i < total) {
                val p = i * 4
                levels[0][cnt] = d[p].toInt() and 255
                levels[1][cnt] = d[p + 1].toInt() and 255
                levels[2][cnt] = d[p + 2].toInt() and 255
                cnt++
                i += 37
            }
            val gain = FloatArray(3) { c ->
                if (cnt == 0) 1f else {
                    levels[c].sort(0, cnt)
                    val p80 = levels[c][(cnt * 0.8f).toInt().coerceIn(0, cnt - 1)]
                    min(1.9f, 250f / max(90, p80))
                }
            }
            for (px in 0 until total) {
                val p = px * 4
                d[p] = ((d[p].toInt() and 255) * gain[0]).roundToInt().coerceIn(0, 255).toByte()
                d[p + 1] = ((d[p + 1].toInt() and 255) * gain[1]).roundToInt().coerceIn(0, 255).toByte()
                d[p + 2] = ((d[p + 2].toInt() and 255) * gain[2]).roundToInt().coerceIn(0, 255).toByte()
                d[p + 3] = -1
            }
            val border = max(1, (w * 0.035f * 0.5f).roundToInt())
            for (y in 0 until h) {
                for (x in 0 until w) {
                    if (x < border || x >= w - border || y < border || y >= h - border) {
                        val p = (y * w + x) * 4
                        d[p] = -1; d[p + 1] = -1; d[p + 2] = -1; d[p + 3] = -1
                    }
                }
            }
            return out
        }
    }

    val jobs = mutableStateListOf<MagicJob>()
    var added by mutableIntStateOf(0)
        private set

    private var nextId = 1
    private var running = 0

    val busy: Boolean
        get() = jobs.any { it.state == JobState.WAITING || it.state == JobState.LOOKING || it.state == JobState.LIFTING }

    val remainingCount: Int
        get() = jobs.count { it.state == JobState.WAITING || it.state == JobState.LOOKING || it.state == JobState.LIFTING }

    val stuckCount: Int
        get() = jobs.count { it.state == JobState.FAILED || it.state == JobState.NOTHING }

    fun addAll(photos: List<PackedPhoto>, artist: String): List<MagicJob> {
        if (!busy) added = 0
        tidy()
        added += photos.size
        val created = photos.map { p ->
            MagicJob(nextId++, p, artist).also { jobs.add(it) }
        }
        pump()
        return created
    }

    fun retry(job: MagicJob) {
        if (job.state != JobState.FAILED || job.blocked) return
        job.resting = false
        job.blocked = false
        job.blockedMessage = null
        job.state = JobState.WAITING
        pump()
    }

    fun remove(job: MagicJob) {
        jobs.remove(job)
    }

    /** Forgets finished photos. */
    fun tidy() {
        jobs.removeAll { it.state == JobState.DONE || it.state == JobState.NOTHING || it.blocked }
    }

    private fun pump() {
        while (running < AT_ONCE) {
            val job = jobs.firstOrNull { it.state == JobState.WAITING } ?: break
            running++
            job.state = JobState.LOOKING
            scope.launch {
                try {
                    runJob(job)
                } finally {
                    running--
                    pump()
                }
            }
        }
    }

    private suspend fun wakeUp(job: MagicJob, photo: RgbaImage, s: Subject): Newcomer? {
        val crop = withContext(Dispatchers.Default) { cropSubject(photo, s, 0.1f, SEND_SIZE) }
        var madeCutout: Lift.CutoutImage? = null
        var madeRig: Rig? = null
        var spareCutout: Lift.CutoutImage? = null
        var spareRig: Rig? = null
        var facing = "front"

        if (!s.scribble) {
            val cropJpeg = withContext(Dispatchers.Default) { encodeJpeg(crop, 92) }
            val lifted = try {
                api.liftDrawing(world, cropJpeg, crop.width.toFloat() / max(1, crop.height), s)
            } catch (err: CancellationException) {
                throw err
            } catch (err: AuthException) {
                throw err
            } catch (err: ApiException) {
                if (err.isResting || err.isBlocked) throw err
                Log.w(TAG, "Lift failed", err)
                null
            } catch (err: Throwable) {
                Log.w(TAG, "Lift failed", err)
                null
            }
            if (s.role == "friend" && (lifted?.faithful ?: 0f) < FRIEND_FAITHFUL) return null
            if (lifted != null) {
                val cut = withContext(Dispatchers.Default) {
                    val decoded = decodeDataUrl(lifted.image) ?: return@withContext null
                    Lift.cutoutFromLifted(decoded, lifted.rig, s.alive)
                }
                if (cut != null) {
                    facing = lifted.facing
                    val rig = cut.rig ?: Rig.empty()
                    if ((lifted.faithful ?: TOO_DIFFERENT) >= TOO_DIFFERENT) {
                        madeCutout = cut.cutout
                        madeRig = rig
                    } else {
                        spareCutout = cut.cutout
                        spareRig = rig
                    }
                }
            }
        }

        if (madeCutout == null) {
            val fallback = withContext(Dispatchers.Default) {
                val scribble = Lift.cutoutFromScribble(cropSubject(photo, s, 0.02f, SEND_SIZE))
                when {
                    scribble != null -> Triple(scribble.cutout, scribble.rig, false)
                    spareCutout != null -> Triple(spareCutout, spareRig!!, true)
                    else -> plainCutout(crop)?.let { Triple(it, Rig.empty(), false) }
                }
            } ?: return null
            madeCutout = fallback.first
            madeRig = fallback.second
            if (!fallback.third) facing = "front"
        }

        val finalRig = madeRig ?: Rig.empty()
        val hasEyes = finalRig.eyes.isNotEmpty() || (!s.scribble && EYE_RE.containsMatchIn(s.look))
        val paper = withContext(Dispatchers.Default) { asPaper(cropSubject(photo, s, 0.08f, 512)) }
        return Newcomer(
            cutout = madeCutout,
            rig = finalRig,
            identity = NewcomerIdentity(
                kind = s.kind,
                name = s.name,
                greeting = s.greeting,
                behavior = s.behavior,
                size = s.size,
                alive = s.alive,
                facing = facing,
                hasEyes = hasEyes,
            ),
            paper = paper,
            artist = job.artist,
            friend = s.role == "friend",
        )
    }

    private suspend fun runJob(job: MagicJob) {
        try {
            val photo = withContext(Dispatchers.Default) { decodeJpeg(job.photo.jpeg) } ?: error("photo unreadable")
            val photoJpeg = withContext(Dispatchers.Default) {
                val scaled = photo.cropAndScale(0f, 0f, photo.width.toFloat(), photo.height.toFloat(), SEND_SIZE)
                encodeJpeg(scaled, 88)
            }
            val subjects = try {
                api.lookAtPhoto(world, photoJpeg, holiday(), job.artist)
            } catch (err: CancellationException) {
                throw err
            } catch (err: AuthException) {
                throw err
            } catch (err: ApiException) {
                if (err.isResting || err.isBlocked) throw err
                Log.w(TAG, "Look failed", err)
                null
            } catch (err: Throwable) {
                Log.w(TAG, "Look failed", err)
                null
            }

            if (subjects == null) {
                val cutout = withContext(Dispatchers.Default) { plainCutout(photo) }
                if (cutout == null) {
                    job.state = JobState.NOTHING
                    return
                }
                job.state = JobState.LIFTING
                val paper = withContext(Dispatchers.Default) {
                    asPaper(photo.cropAndScale(0f, 0f, photo.width.toFloat(), photo.height.toFloat(), 512))
                }
                onReady(Newcomer(cutout, Rig.empty(), null, paper, job.artist, friend = false))
                job.state = JobState.DONE
                return
            }

            if (subjects.isEmpty()) {
                job.state = JobState.NOTHING
                return
            }

            job.star = subjects[0]
            job.friends = subjects.size - 1
            job.state = JobState.LIFTING

            // The star is what the child is waiting for; friends slip in behind it.
            val starIn = CompletableDeferred<Unit>()
            for (friendSubj in subjects.drop(1)) {
                scope.launch {
                    try {
                        val n = wakeUp(job, photo, friendSubj)
                        starIn.await()
                        if (n != null) onReady(n)
                    } catch (err: CancellationException) {
                        throw err
                    } catch (err: Throwable) {
                        Log.w(TAG, "Friend lift skipped", err)
                    }
                }
            }
            try {
                val star = wakeUp(job, photo, job.star!!)
                if (star == null) {
                    job.state = JobState.NOTHING
                    return
                }
                onReady(star)
            } finally {
                starIn.complete(Unit)
            }
            job.state = JobState.DONE
        } catch (err: CancellationException) {
            throw err
        } catch (err: AuthException) {
            Log.w(TAG, "Auth required during magic", err)
            job.state = JobState.FAILED
            onAuthError()
        } catch (err: Throwable) {
            Log.w(TAG, "Magic failed", err)
            val apiErr = err as? ApiException
            job.resting = apiErr?.isResting == true
            job.blocked = apiErr?.isBlocked == true
            job.blockedMessage = if (job.blocked) apiErr?.message else null
            job.state = JobState.FAILED
        }
    }
}

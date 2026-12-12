package app.sketchvillage.android.ui

import android.content.Context
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.SoundPool
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner

object VillageAudio {
    private var pool: SoundPool? = null
    private var track: MediaPlayer? = null
    private var ready = false
    private val sounds = mutableMapOf<String, Int>()
    var music by mutableStateOf(true)
        private set
    var effects by mutableStateOf(true)
        private set

    fun cue(name: String) {
        if (effects) sounds[name]?.let { pool?.play(it, .65f, .65f, 1, 0, 1f) }
    }

    private fun prefs(context: Context) = context.getSharedPreferences("village-audio", Context.MODE_PRIVATE)
    fun change(context: Context, song: Boolean, enabled: Boolean) {
        if (song) {
            music = enabled
            if (ready) { if (music) track?.start() else track?.pause() }
        } else {
            effects = enabled
            cue("wave")
        }
        prefs(context).edit().putBoolean(if (song) "music" else "effects", enabled).apply()
    }

    fun start(context: Context, tune: String) {
        if (pool != null) return
        music = prefs(context).getBoolean("music", true)
        effects = prefs(context).getBoolean("effects", true)
        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        pool = SoundPool.Builder().setAudioAttributes(attributes).setMaxStreams(4).build()
        runCatching {
            for (key in listOf("jump", "wave", "star")) {
                context.assets.openFd("audio/$key.wav").use { sounds[key] = pool!!.load(it, 1) }
            }
            val song = MediaPlayer()
            track = song
            song.setAudioAttributes(attributes)
            context.assets.openFd("audio/$tune.m4a").use { song.setDataSource(it.fileDescriptor, it.startOffset, it.length) }
            song.isLooping = true
            song.setVolume(.32f, .32f)
            song.setOnPreparedListener {
                if (track === it) {
                    ready = true
                    if (music) it.start()
                }
            }
            song.prepareAsync()
        }.onFailure { android.util.Log.w("VillageAudio", "Unable to play $tune", it) }
    }

    fun stop() {
        ready = false
        track?.release()
        track = null
        pool?.release()
        pool = null
        sounds.clear()
    }
}

@Composable
fun GameSound(tune: String) {
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, tune) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) VillageAudio.start(context, tune)
            if (event == Lifecycle.Event.ON_PAUSE) VillageAudio.stop()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer); VillageAudio.stop() }
    }
}

@Composable
fun AudioControls() {
    val context = LocalContext.current
    for (song in listOf(true, false)) {
        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(if (song) "Music" else "Sound effects", style = svText(17, 600), modifier = Modifier.weight(1f))
            Switch(if (song) VillageAudio.music else VillageAudio.effects, { VillageAudio.change(context, song, it) })
        }
    }
}

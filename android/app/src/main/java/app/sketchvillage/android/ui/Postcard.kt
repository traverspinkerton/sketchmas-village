package app.sketchvillage.android.ui

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Handler
import android.os.Looper
import android.view.PixelCopy
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import app.sketchvillage.android.game.VillageScene
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** PixelCopy reads only the Filament surface, never the room code or Compose overlays. */
@Composable
fun PostcardButton(scene: VillageScene) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var shot by remember { mutableStateOf<Bitmap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var gate by remember { mutableStateOf<String?>(null) }
    var frame by remember { mutableIntStateOf(1) }
    val card = remember(shot, frame) {
        shot?.let { bitmap ->
            if (frame == 0) bitmap else {
                val inset = minOf(bitmap.width, bitmap.height) / 24
                Bitmap.createBitmap(bitmap.width + 2 * inset, bitmap.height + 2 * inset, Bitmap.Config.ARGB_8888).also {
                    val canvas = Canvas(it)
                    canvas.drawColor(if (frame == 1) 0xfffffaf4.toInt() else 0xff2f7d5b.toInt())
                    canvas.drawBitmap(bitmap, inset.toFloat(), inset.toFloat(), null)
                }
            }
        }
    }
    fun capture() {
        val surface = scene.surfaceView
        if (surface == null || !surface.holder.surface.isValid) { error = "Wait for the village to appear."; return }
        busy = true
        runCatching {
            val rect = surface.holder.surfaceFrame
            val bitmap = Bitmap.createBitmap(rect.width(), rect.height(), Bitmap.Config.ARGB_8888)
            PixelCopy.request(surface, bitmap, { code ->
                busy = false
                if (code == PixelCopy.SUCCESS) shot = bitmap else error = "Couldn't take a picture. Please try again."
            }, Handler(Looper.getMainLooper()))
        }.onFailure { busy = false; error = "Please try again when the scene is ready." }
    }
    fun export(destination: android.net.Uri?) {
        val image = card ?: return
        busy = true
        scope.launch {
            try {
                val uri = withContext(Dispatchers.IO) {
                    val target = destination ?: run {
                        val folder = File(context.cacheDir, "postcards").apply { mkdirs() }
                        folder.listFiles()?.filter { System.currentTimeMillis() - it.lastModified() > 86400000 }?.forEach { it.delete() }
                        FileProvider.getUriForFile(context, context.packageName + ".postcards", File.createTempFile("village-", ".png", folder))
                    }
                    check(context.contentResolver.openOutputStream(target)?.use { image.compress(Bitmap.CompressFormat.PNG, 100, it) } == true)
                    target
                }
                if (destination == null) {
                    val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    context.startActivity(Intent.createChooser(send, "Share postcard"))
                } else shot = null
            } catch (_: Exception) { error = "Couldn’t export the postcard. Please try again." }
            finally { busy = false }
        }
    }
    val save = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("image/png")) { it?.let { export(it) } }
    GhostButton(if (busy) "One moment…" else "Take a postcard", Modifier.fillMaxWidth()) { if (!busy) capture() }
    if (card != null) {
        AlertDialog(onDismissRequest = { if (!busy) shot = null }, title = { Text("Your postcard") }, text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Image(card.asImageBitmap(), "Village photo", Modifier.fillMaxWidth().heightIn(max = 290.dp))
                GhostButton(listOf("Plain", "Cream frame", "Pine frame")[frame]) { if (!busy) frame = (frame + 1) % 3 }
                Text("Other visitors and drawings may appear in your picture.")
            }
        }, confirmButton = {
            TextButton(enabled = !busy, onClick = { gate = "share" }) { Text("Share") }
        }, dismissButton = {
            Row {
                TextButton(enabled = !busy, onClick = { shot = null }) { Text("Close") }
                TextButton(enabled = !busy, onClick = { gate = "save" }) { Text("Save") }
            }
        })
    }
    gate?.let { action ->
        androidx.compose.ui.window.Dialog(onDismissRequest = { gate = null }) {
            GrownUpGate("$action the postcard", { gate = null }) {
                gate = null
                if (action == "save") save.launch("Sketch-Village.png") else export(null)
            }
        }
    }
    error?.let { message -> AlertDialog(onDismissRequest = { error = null }, text = { Text(message) },
        confirmButton = { TextButton(onClick = { error = null }) { Text("OK") } }) }
}

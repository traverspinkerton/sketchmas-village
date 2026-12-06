package app.sketchvillage.android.ui

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.util.Base64
import android.util.Log
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import app.sketchvillage.android.AppDeps
import app.sketchvillage.android.game.Cutout
import app.sketchvillage.android.game.Images
import app.sketchvillage.android.game.RgbaImage
import app.sketchvillage.android.game.VillageScene
import app.sketchvillage.android.net.UploadRequest
import app.sketchvillage.android.net.Village
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Bitmap <-> RgbaImage and the PNG/JPEG encodes the upload needs (cutout.ts encodeCutoutBlobs). */
object Codec {
    fun toBitmap(img: RgbaImage): Bitmap {
        val px = IntArray(img.width * img.height)
        val d = img.data
        for (i in px.indices) {
            val r = d[i * 4].toInt() and 255
            val g = d[i * 4 + 1].toInt() and 255
            val b = d[i * 4 + 2].toInt() and 255
            val a = d[i * 4 + 3].toInt() and 255
            px[i] = (a shl 24) or (r shl 16) or (g shl 8) or b
        }
        val bmp = Bitmap.createBitmap(img.width, img.height, Bitmap.Config.ARGB_8888)
        bmp.setPixels(px, 0, img.width, 0, 0, img.width, img.height)
        return bmp
    }

    fun png(img: RgbaImage): ByteArray = ByteArrayOutputStream().also { toBitmap(img).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    fun jpeg(img: RgbaImage, q: Int): ByteArray = ByteArrayOutputStream().also { toBitmap(img).compress(Bitmap.CompressFormat.JPEG, q, it) }.toByteArray()

    fun encode(cut: Cutout.Result, maxBytes: Int): Pair<ByteArray, ByteArray> {
        var image = png(cut.image)
        for (dim in intArrayOf(384, 288, 220)) {
            if (image.size <= maxBytes) break
            image = png(Cutout.scale(cut.image, dim))
        }
        if (image.size > maxBytes) error("Drawing image is too large to upload.")
        var preview = jpeg(cut.preview, 85)
        if (preview.size > maxBytes) preview = jpeg(cut.preview, 65)
        if (preview.size > maxBytes) preview = jpeg(Cutout.onWhite(Cutout.scale(cut.preview, 256)), 70)
        if (preview.size > maxBytes) error("Drawing preview is too large to upload.")
        return image to preview
    }

    /** Decodes a picked photo with EXIF rotation, at most MAX_SOURCE px on its long side. */
    fun loadForAnalysis(context: Context, uri: Uri): RgbaImage {
        val bmp: Bitmap = if (Build.VERSION.SDK_INT >= 28) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { dec, info, _ ->
                val s = min(1f, Cutout.MAX_SOURCE.toFloat() / max(info.size.width, info.size.height))
                dec.setTargetSize(max(1, (info.size.width * s).roundToInt()), max(1, (info.size.height * s).roundToInt()))
                dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                dec.isUnpremultipliedRequired = true
            }
        } else {
            val bytes = context.contentResolver.openInputStream(uri)!!.use { it.readBytes() }
            scaleBitmap(BitmapFactory.decodeByteArray(bytes, 0, bytes.size), Cutout.MAX_SOURCE, 0)
        }
        return Images.fromBitmap(bmp.copy(Bitmap.Config.ARGB_8888, false))
    }

    fun scaleBitmap(src: Bitmap, maxSize: Int, rotation: Int): Bitmap {
        val s = min(1f, maxSize.toFloat() / max(src.width, src.height))
        val m = Matrix().apply { postScale(s, s); postRotate(rotation.toFloat()) }
        return Bitmap.createBitmap(src, 0, 0, src.width, src.height, m, true)
    }

    fun imageProxyToRgba(image: ImageProxy): RgbaImage {
        val bmp = image.toBitmap()
        return Images.fromBitmap(scaleBitmap(bmp, Cutout.MAX_SOURCE, image.imageInfo.rotationDegrees))
    }

    /** The polish endpoint returns a data: URL. */
    fun decodeDataUrl(url: String): RgbaImage? {
        val comma = url.indexOf(',')
        if (!url.startsWith("data:") || comma < 0) return null
        return Images.decode(Base64.decode(url.substring(comma + 1), Base64.DEFAULT))
    }
}

private enum class Step { Camera, Review, Polish, Busy }

/** The "Add a drawing" sheet (capture.ts, single-drawing path). */
@Composable
fun DrawFlow(deps: AppDeps, session: VillageSession, scene: VillageScene, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var step by remember { mutableStateOf(Step.Camera) }
    var analysis by remember { mutableStateOf<Cutout.Analysis?>(null) }
    var cut by remember { mutableStateOf<Cutout.Result?>(null) }
    var cutBitmap by remember { mutableStateOf<ImageBitmap?>(null) }
    var polished by remember { mutableStateOf<Cutout.Result?>(null) }
    var sensitivity by remember { mutableFloatStateOf(0.78f) }
    var hint by remember { mutableStateOf("") }
    var artist by remember { mutableStateOf(deps.prefs.artist) }
    var eyes by remember { mutableStateOf(true) }
    var polish by remember { mutableStateOf(true) }
    var grownUps by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var working by remember { mutableStateOf(false) }

    fun recut() {
        val a = analysis ?: return
        val threshold = 1 - sensitivity
        scope.launch {
            val c = withContext(Dispatchers.Default) { Cutout.makeCutout(a, threshold) }
            cut = c
            cutBitmap = c?.let { Codec.toBitmap(it.image).asImageBitmap() }
            error = if (c == null) "🐧 Hmm, we couldn't find a drawing. Try a closer photo on plain paper!" else null
        }
    }

    fun analyzeImage(load: suspend () -> RgbaImage) {
        working = true
        error = null
        scope.launch {
            try {
                val a = withContext(Dispatchers.Default) { Cutout.analyze(load()) }
                analysis = a
                sensitivity = 1 - a.autoThreshold
                step = Step.Review
                recut()
            } catch (e: Exception) {
                Log.w("DrawFlow", "analyze failed", e)
                error = friendlyError(e, "🐧 Hmm, that photo didn't work. Try another one!")
            }
            working = false
        }
    }

    suspend fun submit(final: Cutout.Result) {
        step = Step.Busy
        try {
            val spot = scene.spawnSpot()
            val (png, jpg) = withContext(Dispatchers.Default) { Codec.encode(final, Village.MAX_IMAGE_BYTES) }
            deps.prefs.artist = artist
            val req = UploadRequest(
                image = png, preview = jpg, hint = hint.trim(), artist = Village.cleanName(artist), holiday = scene.theme.theme.holiday,
                x = spot[0], z = spot[1], aspect = final.aspect, eyes = if (eyes) "auto" else "off",
            )
            session.upload(req, final.image)
            onClose()
        } catch (e: app.sketchvillage.android.net.AuthException) {
            onClose()
            session.promptUnlock("Please unlock this village to continue.")
        } catch (e: Exception) {
            Log.w("DrawFlow", "upload failed", e)
            error = friendlyError(e)
            step = Step.Review
        }
    }

    fun bring() {
        val c = cut ?: return
        scope.launch {
            if (!polish) { submit(c); return@launch }
            step = Step.Busy
            val result = withTimeoutOrNull(30_000) {
                runCatching {
                    val jpg = withContext(Dispatchers.Default) { Codec.jpeg(c.preview, 90) }
                    val res = deps.api.polish(session.code, jpg, hint.trim(), scene.theme.theme.holiday, c.aspect)
                    res.image?.let { url -> withContext(Dispatchers.Default) { Codec.decodeDataUrl(url)?.let(Cutout::fromPolished) } }
                }.onFailure { Log.w("DrawFlow", "Magic polish skipped", it) }.getOrNull()
            }
            if (result != null) {
                polished = result
                step = Step.Polish
            } else submit(c)
        }
    }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) analyzeImage { Codec.loadForAnalysis(context, uri) }
    }

    Box(
        Modifier.fillMaxSize().background(Color(0x992A2C48)).clickable(remember { MutableInteractionSource() }, null) {},
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.safeDrawingPadding().imePadding().padding(12.dp).widthIn(max = 560.dp).fillMaxWidth()
                .clip(RoundedCornerShape(28.dp)).background(Sv.Cream).padding(18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.fillMaxWidth()) {
                Text("✕", style = svText(22, 600, Sv.InkSoft), modifier = Modifier.align(Alignment.TopEnd).clip(CircleShape).clickable(enabled = step != Step.Busy, onClick = onClose).padding(6.dp))
            }
            error?.let { Text(it, style = svText(15, 500, Sv.Berry), textAlign = TextAlign.Center, modifier = Modifier.padding(bottom = 8.dp)) }
            when (step) {
                Step.Camera -> CameraStep(working, onPhoto = { img -> analyzeImage { img } }, onPick = {
                    picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                })
                Step.Review -> Column(Modifier.verticalScroll(rememberScrollState()), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("✨ Look at your drawing!", style = svText(24, 700, Sv.Berry))
                    Spacer(Modifier.height(10.dp))
                    Checkerboard(Modifier.heightIn(max = 300.dp).aspectRatio(1f, matchHeightConstraintsFirst = true).clip(RoundedCornerShape(20.dp))) {
                        cutBitmap?.let { Image(it, null, Modifier.fillMaxSize().padding(10.dp), contentScale = ContentScale.Fit) }
                    }
                    Spacer(Modifier.height(10.dp))
                    ToggleChip("👀 Googly eyes: ", eyes) { eyes = !eyes }
                    Text("Only added if your drawing doesn’t have eyes yet.", style = svText(12, 400, Sv.InkSoft))
                    Spacer(Modifier.height(6.dp))
                    ToggleChip("🪄 Magic polish: ", polish) { polish = !polish }
                    Text("Tidies up lines and finishes your character. Turn off to keep it exactly as drawn.", style = svText(12, 400, Sv.InkSoft), textAlign = TextAlign.Center)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        (if (grownUps) "▾ " else "▸ ") + "🧑‍🤝‍🧑 Grown-ups: Name & adjust",
                        style = svText(14, 600, Sv.InkSoft),
                        modifier = Modifier.clickable { grownUps = !grownUps }.padding(6.dp),
                    )
                    if (grownUps) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            Field("What is it?") { SvInput(hint, { hint = it.take(40) }, "e.g. my dog Biscuit") }
                            Field("Who drew it?") { SvInput(artist, { artist = it.take(Village.MAX_ARTIST_LENGTH) }, "Artist’s first name", capitalize = true) }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text("less", style = svText(13, 500, Sv.InkSoft))
                                Slider(
                                    value = sensitivity, onValueChange = { sensitivity = it }, onValueChangeFinished = { recut() },
                                    valueRange = 0.55f..0.9f, modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                                    colors = SliderDefaults.colors(thumbColor = Sv.Pine, activeTrackColor = Sv.Pine),
                                )
                                Text("more", style = svText(13, 500, Sv.InkSoft))
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        GhostButton("📷 Retake") { step = Step.Camera; analysis = null; cut = null; cutBitmap = null; error = null }
                        BigButton("✨ Bring it to life!", enabled = cut != null, fontSize = 18) { bring() }
                    }
                }
                Step.Polish -> {
                    val mine = cut!!
                    val magic = polished!!
                    Text("🪄 Ta-da! Which one comes to life?", style = svText(22, 700, Sv.Berry), textAlign = TextAlign.Center)
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        for ((label, r) in listOf("✏️ Your drawing" to mine, "🪄 Magic version" to magic)) {
                            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                                Checkerboard(Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(16.dp))) {
                                    val bmp = remember(r) { Codec.toBitmap(r.image).asImageBitmap() }
                                    Image(bmp, null, Modifier.fillMaxSize().padding(8.dp), contentScale = ContentScale.Fit)
                                }
                                Text(label, style = svText(14, 600), modifier = Modifier.padding(top = 4.dp))
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                        GhostButton("✏️ Keep mine") { scope.launch { submit(mine) } }
                        GhostButton("🔄 Try again") { bring() }
                        BigButton("✨ Use magic!", fontSize = 16, padding = androidx.compose.foundation.layout.PaddingValues(horizontal = 18.dp, vertical = 12.dp)) { scope.launch { submit(magic) } }
                    }
                }
                Step.Busy -> Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(vertical = 30.dp)) {
                    CircularProgressIndicator(color = Sv.Berry)
                    Spacer(Modifier.height(16.dp))
                    Text("Sprinkling village magic…", style = svText(22, 700, Sv.Berry))
                    Text("Your drawing is getting puffed up and a name is being picked.", style = svText(15, 400, Sv.InkSoft), textAlign = TextAlign.Center)
                }
            }
        }
    }
}

@Composable
private fun ToggleChip(label: String, on: Boolean, onClick: () -> Unit) {
    Text(
        label + if (on) "On" else "Off",
        style = svText(15, 600, if (on) Color.White else Sv.Ink),
        modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(if (on) Sv.Pine else Color.White)
            .border(2.dp, if (on) Sv.Pine else Sv.Line, RoundedCornerShape(999.dp)).clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 8.dp),
    )
}

@Composable
fun Checkerboard(modifier: Modifier, content: @Composable () -> Unit) {
    Box(modifier, contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val s = 14.dp.toPx()
            drawRect(Color.White)
            var y = 0f
            var row = 0
            while (y < size.height) {
                var x = if (row % 2 == 0) 0f else s
                while (x < size.width) {
                    drawRect(Color(0xFFF1EEF7), Offset(x, y), Size(s, s))
                    x += s * 2
                }
                y += s; row++
            }
        }
        content()
    }
}

@Composable
private fun CameraStep(working: Boolean, onPhoto: (RgbaImage) -> Unit, onPick: () -> Unit) {
    val context = LocalContext.current
    var granted by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    LaunchedEffect(Unit) { if (!granted) perm.launch(Manifest.permission.CAMERA) }
    var back by remember { mutableStateOf(true) }
    val capture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build() }
    val lifecycleOwner = LocalLifecycleOwner.current

    Text("📷 Show your drawing!", style = svText(24, 700, Sv.Berry))
    Spacer(Modifier.height(10.dp))
    Box(Modifier.fillMaxWidth().aspectRatio(3f / 4f).heightIn(max = 440.dp).clip(RoundedCornerShape(22.dp)).background(Color(0xFF1C1B2B)), contentAlignment = Alignment.Center) {
        if (granted) {
            val previewView = remember { PreviewView(context).apply {
                scaleType = PreviewView.ScaleType.FILL_CENTER
                // TextureView: a second SurfaceView would fight the Filament SurfaceView for z-order.
                implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            } }
            AndroidView({ previewView }, Modifier.fillMaxSize())
            DisposableEffect(back) {
                val future = ProcessCameraProvider.getInstance(context)
                var provider: ProcessCameraProvider? = null
                future.addListener({
                    try {
                        val p = future.get()
                        provider = p
                        val preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
                        p.unbindAll()
                        p.bindToLifecycle(lifecycleOwner, if (back) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA, preview, capture)
                    } catch (e: Exception) {
                        Log.w("DrawFlow", "camera unavailable", e)
                    }
                }, ContextCompat.getMainExecutor(context))
                onDispose { provider?.unbindAll() }
            }
            // Paper guide box
            Box(Modifier.fillMaxSize().padding(26.dp).border(3.dp, Color(0xCCFFFFFF), RoundedCornerShape(18.dp)))
        } else {
            Text("Camera permission is off.\nPick a photo instead!", style = svText(16, 500, Color.White), textAlign = TextAlign.Center)
        }
        if (working) CircularProgressIndicator(color = Color.White)
    }
    Spacer(Modifier.height(14.dp))
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(18.dp)) {
        GhostButton("🖼️ Photos", onClick = onPick)
        Box(
            Modifier.size(74.dp).clip(CircleShape).background(Color.White).border(5.dp, Sv.Berry, CircleShape)
                .clickable(enabled = granted && !working) {
                    capture.takePicture(ContextCompat.getMainExecutor(context), object : ImageCapture.OnImageCapturedCallback() {
                        override fun onCaptureSuccess(image: ImageProxy) {
                            val img = try { Codec.imageProxyToRgba(image) } finally { image.close() }
                            onPhoto(img)
                        }

                        override fun onError(exception: ImageCaptureException) {
                            Log.w("DrawFlow", "capture failed", exception)
                        }
                    })
                },
            contentAlignment = Alignment.Center,
        ) { Box(Modifier.size(54.dp).background(Sv.Berry, CircleShape)) }
        GhostButton("🔄 Flip") { back = !back }
    }
    Text("Grown-ups: fill the box with paper.", style = svText(13, 400, Sv.InkSoft), modifier = Modifier.padding(top = 10.dp))
}

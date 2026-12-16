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
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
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
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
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
import app.sketchvillage.android.game.JobState
import app.sketchvillage.android.game.MagicJob
import app.sketchvillage.android.game.MagicQueue
import app.sketchvillage.android.game.PackedPhoto
import app.sketchvillage.android.game.RgbaImage
import app.sketchvillage.android.net.Village
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** Bitmap <-> RgbaImage and the PNG/JPEG encodes the magic flow and upload need. */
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

    fun png(img: RgbaImage): ByteArray {
        val bmp = toBitmap(img)
        return try {
            ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        } finally {
            bmp.recycle()
        }
    }

    fun jpeg(img: RgbaImage, q: Int): ByteArray {
        val bmp = toBitmap(img)
        return try {
            ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.JPEG, q, it) }.toByteArray()
        } finally {
            bmp.recycle()
        }
    }

    fun encode(cutImage: RgbaImage, cutPreview: RgbaImage, maxBytes: Int): Pair<ByteArray, ByteArray> {
        var image = png(cutImage)
        for (dim in intArrayOf(384, 288, 220)) {
            if (image.size <= maxBytes) break
            image = png(Cutout.scale(cutImage, dim))
        }
        if (image.size > maxBytes) error("Drawing image is too large to upload.")
        var preview = jpeg(cutPreview, 85)
        if (preview.size > maxBytes) preview = jpeg(cutPreview, 65)
        if (preview.size > maxBytes) preview = jpeg(Cutout.onWhite(Cutout.scale(cutPreview, 256)), 70)
        if (preview.size > maxBytes) error("Drawing preview is too large to upload.")
        return image to preview
    }

    /** Decodes a picked photo with EXIF rotation, at most [MagicQueue.MAX_PHOTO] px on its long side. */
    fun loadPhoto(context: Context, uri: Uri): RgbaImage {
        val bmp: Bitmap = if (Build.VERSION.SDK_INT >= 28) {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { dec, info, _ ->
                val s = min(1f, MagicQueue.MAX_PHOTO.toFloat() / max(info.size.width, info.size.height))
                dec.setTargetSize(max(1, (info.size.width * s).roundToInt()), max(1, (info.size.height * s).roundToInt()))
                dec.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                dec.isUnpremultipliedRequired = true
            }
        } else {
            val bytes = context.contentResolver.openInputStream(uri)!!.use { it.readBytes() }
            val raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            scaleBitmap(raw, MagicQueue.MAX_PHOTO, 0).also { if (it !== raw) raw.recycle() }
        }
        val argb = if (bmp.config == Bitmap.Config.ARGB_8888) bmp else bmp.copy(Bitmap.Config.ARGB_8888, false)
        return try {
            Images.fromBitmap(argb)
        } finally {
            if (argb !== bmp) argb.recycle()
            bmp.recycle()
        }
    }

    fun scaleBitmap(src: Bitmap, maxSize: Int, rotation: Int): Bitmap {
        val s = min(1f, maxSize.toFloat() / max(src.width, src.height))
        val m = Matrix().apply { postScale(s, s); postRotate(rotation.toFloat()) }
        return Bitmap.createBitmap(src, 0, 0, src.width, src.height, m, true)
    }

    fun imageProxyToRgba(image: ImageProxy): RgbaImage {
        val bmp = image.toBitmap()
        val scaled = scaleBitmap(bmp, MagicQueue.MAX_PHOTO, image.imageInfo.rotationDegrees)
        return try {
            Images.fromBitmap(scaled)
        } finally {
            if (scaled !== bmp) scaled.recycle()
            bmp.recycle()
        }
    }

    fun pack(photo: RgbaImage) = PackedPhoto(jpeg(photo, 93), Cutout.scale(photo, PackedPhoto.SMALL))

    /** Decodes a `data:image/...;base64,...` URL from /lift. */
    fun decodeDataUrl(url: String): RgbaImage? {
        val comma = url.indexOf(',')
        if (!url.startsWith("data:") || comma < 0) return null
        return Images.decode(Base64.decode(url.substring(comma + 1), Base64.DEFAULT))
    }
}

enum class DrawStep { Camera, Magic }

private const val MAX_AT_ONCE = 60

private fun article(kind: String) = if (Regex("^[aeiou]", RegexOption.IGNORE_CASE).containsMatchIn(kind)) "an" else "a"

private fun liftLines(job: MagicJob): List<String> {
    val name = job.star?.name?.takeIf { it.isNotBlank() } ?: "your drawing"
    return listOf(
        "Peeling $name off the paper…",
        "Shaking off the tape and crumbs…",
        "Puffing up the squishy bits…",
        "Showing $name how to wave…",
        "Practising a big hello…",
        "$name is almost ready…",
    )
}

/**
 * The "Add a drawing" sheet (index.html #capture + src/capture.ts).
 * Two steps only: show it (camera or multi-photo picker) and watch the magic.
 * Closes itself when the drawing wakes up.
 */
@Composable
fun DrawFlow(
    deps: AppDeps,
    session: VillageSession,
    initialStep: DrawStep,
    onClose: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val queue = session.magicQueue

    var step by remember(initialStep) { mutableStateOf(initialStep) }
    var artist by remember { mutableStateOf(deps.prefs.artist) }
    var loadingPhotos by remember { mutableStateOf(false) }
    var selectedJobId by remember { mutableStateOf<Int?>(null) }

    // Close the sheet automatically when a drawing steps into the village while watching the magic.
    DisposableEffect(session, step) {
        session.onReveal = {
            if (step == DrawStep.Magic) onClose()
        }
        onDispose { session.onReveal = null }
    }

    fun startPhotos(photos: List<PackedPhoto>) {
        if (photos.isEmpty()) return
        val cleanArtist = artist.trim().take(Village.MAX_ARTIST_LENGTH)
        deps.prefs.artist = cleanArtist
        val created = queue.addAll(photos, cleanArtist)
        selectedJobId = created.firstOrNull()?.id
        step = DrawStep.Magic
    }

    val multiPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(MAX_AT_ONCE)) { uris ->
        if (uris.isEmpty()) return@rememberLauncherForActivityResult
        val picked = uris.take(MAX_AT_ONCE)
        if (uris.size > picked.size) {
            session.showToast("That’s a big pile! Starting with the first $MAX_AT_ONCE.", 5000)
        }
        loadingPhotos = true
        scope.launch {
            val photos = withContext(Dispatchers.IO) {
                picked.mapNotNull { uri ->
                    runCatching { Codec.pack(Codec.loadPhoto(context, uri)) }
                        .onFailure { Log.w("DrawFlow", "Unreadable photo $uri", it) }
                        .getOrNull()
                }
            }
            loadingPhotos = false
            if (photos.size < picked.size) {
                session.showToast(
                    if (photos.isNotEmpty()) "One of those photos wouldn’t open, so I skipped it."
                    else "That photo wouldn’t open. Try another one!",
                )
            }
            if (photos.isNotEmpty()) startPhotos(photos)
        }
    }

    // Resolve current job for Magic step
    val currentJob: MagicJob? = remember(step, selectedJobId, queue.jobs.size, queue.jobs.map { it.state }) {
        val jobs = queue.jobs
        val picked = selectedJobId?.let { id -> jobs.firstOrNull { it.id == id } }
        when {
            picked != null && picked.state != JobState.DONE -> picked
            picked != null && picked.state == JobState.DONE ->
                jobs.firstOrNull { it.state != JobState.DONE } ?: picked
            else ->
                jobs.firstOrNull { it.state == JobState.LIFTING || it.state == JobState.LOOKING } ?: jobs.lastOrNull()
        }
    }

    // If Magic step has no jobs at all, go back to Camera.
    LaunchedEffect(step, currentJob) {
        if (step == DrawStep.Magic && currentJob == null) step = DrawStep.Camera
    }

    Box(
        Modifier
            .fillMaxSize()
            .background(Color(0x992A2C48))
            .clickable(remember { MutableInteractionSource() }, null) {},
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier
                .safeDrawingPadding()
                .imePadding()
                .padding(12.dp)
                .widthIn(max = 560.dp)
                .fillMaxWidth()
                .clip(RoundedCornerShape(28.dp))
                .background(Sv.Cream)
                .padding(18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(Modifier.fillMaxWidth()) {
                Text(
                    "✕",
                    style = svText(22, 600, Sv.InkSoft),
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .clip(CircleShape)
                        .clickable(onClick = onClose)
                        .padding(6.dp),
                )
            }

            when (step) {
                DrawStep.Camera -> CameraStep(
                    loading = loadingPhotos,
                    artist = artist,
                    onArtistChange = { v ->
                        artist = v.take(Village.MAX_ARTIST_LENGTH)
                        deps.prefs.artist = artist.trim()
                    },
                    onPhoto = { img -> scope.launch { startPhotos(listOf(withContext(Dispatchers.Default) { Codec.pack(img) })) } },
                    onPick = {
                        multiPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                    },
                )
                DrawStep.Magic -> {
                    val job = currentJob
                    if (job != null) {
                        MagicStep(
                            queue = queue,
                            job = job,
                            onSelectJob = { selectedJobId = it.id },
                            onTryAnother = {
                                queue.remove(job)
                                step = DrawStep.Camera
                            },
                            onRetry = { queue.retry(job) },
                            onKeepPlaying = onClose,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CameraStep(
    loading: Boolean,
    artist: String,
    onArtistChange: (String) -> Unit,
    onPhoto: (RgbaImage) -> Unit,
    onPick: () -> Unit,
) {
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    var cameraReady by remember { mutableStateOf(false) }
    var cameraFailed by remember { mutableStateOf(false) }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it }
    LaunchedEffect(Unit) { if (!granted) perm.launch(Manifest.permission.CAMERA) }
    var back by remember { mutableStateOf(true) }
    val capture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build() }
    val lifecycleOwner = LocalLifecycleOwner.current

    Column(
        Modifier.verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("📷 Show your drawing!", style = svText(24, 700, Sv.Berry))
        Spacer(Modifier.height(10.dp))
        Box(
            Modifier
                .fillMaxWidth()
                .heightIn(max = 420.dp)
                .aspectRatio(4f / 5f, matchHeightConstraintsFirst = true)
                .clip(RoundedCornerShape(22.dp))
                .background(Color(0xFF1C1B2B)),
            contentAlignment = Alignment.Center,
        ) {
            if (granted && !cameraFailed) {
                val previewView = remember {
                    PreviewView(context).apply {
                        scaleType = PreviewView.ScaleType.FILL_CENTER
                        // TextureView: a second SurfaceView would fight the Filament SurfaceView for z-order.
                        implementationMode = PreviewView.ImplementationMode.COMPATIBLE
                    }
                }
                AndroidView({ previewView }, Modifier.fillMaxSize())
                DisposableEffect(back) {
                    cameraReady = false
                    val future = ProcessCameraProvider.getInstance(context)
                    var provider: ProcessCameraProvider? = null
                    future.addListener({
                        try {
                            val p = future.get()
                            provider = p
                            val preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
                            p.unbindAll()
                            p.bindToLifecycle(
                                lifecycleOwner,
                                if (back) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA,
                                preview,
                                capture,
                            )
                            cameraReady = true
                        } catch (e: Exception) {
                            Log.w("DrawFlow", "camera unavailable", e)
                            cameraFailed = true
                        }
                    }, ContextCompat.getMainExecutor(context))
                    onDispose { provider?.unbindAll() }
                }
                if (!cameraReady) {
                    Text("Waking up the camera…", style = svText(16, 500, Color.White), textAlign = TextAlign.Center, modifier = Modifier.padding(16.dp))
                }
            } else {
                Text(
                    "📷 The camera is resting, so tap Pick photo instead!",
                    style = svText(16, 500, Color.White),
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(20.dp),
                )
            }
            if (loading) CircularProgressIndicator(color = Color.White)
        }
        Spacer(Modifier.height(14.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            GhostButton("🖼️ Pick photo", onClick = onPick)
            Box(
                Modifier
                    .size(72.dp)
                    .clip(CircleShape)
                    .background(Color.White)
                    .border(5.dp, Sv.Berry, CircleShape)
                    .clickable(enabled = granted && cameraReady && !loading) {
                        capture.takePicture(
                            ContextCompat.getMainExecutor(context),
                            object : ImageCapture.OnImageCapturedCallback() {
                                override fun onCaptureSuccess(image: ImageProxy) {
                                    val img = try { Codec.imageProxyToRgba(image) } finally { image.close() }
                                    onPhoto(img)
                                }

                                override fun onError(exception: ImageCaptureException) {
                                    Log.w("DrawFlow", "capture failed", exception)
                                }
                            },
                        )
                    },
                contentAlignment = Alignment.Center,
            ) { Box(Modifier.size(52.dp).background(Sv.Berry, CircleShape)) }
            GhostButton("🔄 Flip") { back = !back }
        }
        Spacer(Modifier.height(14.dp))
        Row(
            Modifier.widthIn(max = 360.dp).fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Who drew it?", style = svText(15, 500, Sv.InkSoft))
            Box(Modifier.weight(1f)) {
                SvInput(artist, onArtistChange, "First name (optional)", capitalize = true)
            }
        }
        Text(
            "Tape, shadows and messy tables are fine. Just get the whole drawing in.",
            style = svText(13, 400, Sv.InkSoft),
            textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = 10.dp),
        )
    }
}

@Composable
private fun MagicStep(
    queue: MagicQueue,
    job: MagicJob,
    onSelectJob: (MagicJob) -> Unit,
    onTryAnother: () -> Unit,
    onRetry: () -> Unit,
    onKeepPlaying: () -> Unit,
) {
    val working = job.state == JobState.WAITING || job.state == JobState.LOOKING || job.state == JobState.LIFTING
    val photoBitmap: ImageBitmap = remember(job.id) {
        Codec.toBitmap(job.photo.small).asImageBitmap()
    }
    val ratio = remember(job.id) { (job.photo.small.width.toFloat() / max(1, job.photo.small.height)).coerceIn(0.45f, 1.8f) }

    // Cycling copy lines during LIFTING (every 3.4s, matching src/capture.ts)
    val lines = remember(job.id, job.star?.name) { liftLines(job) }
    var lineIndex by remember(job.id, job.state) { mutableIntStateOf(0) }
    LaunchedEffect(job.id, job.state) {
        lineIndex = 0
        if (job.state == JobState.LIFTING) {
            while (lineIndex < lines.lastIndex) {
                delay(3400)
                lineIndex = min(lines.lastIndex, lineIndex + 1)
            }
        }
    }

    val infinite = rememberInfiniteTransition(label = "magic")
    val wiggle by infinite.animateFloat(
        initialValue = -2.4f,
        targetValue = 1.8f,
        animationSpec = infiniteRepeatable(tween(1300), RepeatMode.Reverse),
        label = "wiggle",
    )
    val bob by infinite.animateFloat(
        initialValue = 0f,
        targetValue = -5f,
        animationSpec = infiniteRepeatable(tween(1300), RepeatMode.Reverse),
        label = "bob",
    )
    val sweep by infinite.animateFloat(
        initialValue = -0.35f,
        targetValue = 1.35f,
        animationSpec = infiniteRepeatable(tween(2100, easing = LinearEasing), RepeatMode.Restart),
        label = "sweep",
    )

    val title: String
    val line: String
    when (job.state) {
        JobState.WAITING, JobState.LOOKING -> {
            title = "Ooh, let me see…"
            line = "Looking at every line and color."
        }
        JobState.LIFTING -> {
            val s = job.star
            title = if (s != null) "I see ${article(s.kind)} ${s.kind}!" else "I see it!"
            line = lines[lineIndex.coerceIn(0, lines.lastIndex)]
        }
        JobState.DONE -> {
            title = "${job.star?.name?.takeIf { it.isNotBlank() } ?: "Your drawing"} is in the village!"
            line = "Go and say hello."
        }
        JobState.NOTHING -> {
            title = "I couldn’t find a drawing"
            line = "Get a little closer so the drawing fills the picture."
        }
        JobState.FAILED -> {
            title = when {
                job.blocked -> "Let’s try a different one!"
                job.resting -> "The magic is resting"
                else -> "The magic fizzled"
            }
            line = when {
                job.blocked -> job.blockedMessage ?: "Let’s keep our village friendly for kids! Please try a different drawing."
                job.resting -> "So many drawings today! Come back tomorrow for more."
                else -> "Your drawing is safe. Check the internet and try again."
            }
        }
    }

    Column(
        Modifier.verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        // Stage with tilted photo card, spotlight on detected box, and golden shimmer sweep
        Box(
            Modifier.fillMaxWidth().heightIn(min = 210.dp, max = 340.dp).padding(vertical = 10.dp),
            contentAlignment = Alignment.Center,
        ) {
            Box(
                Modifier
                    .heightIn(max = 310.dp)
                    .aspectRatio(ratio, matchHeightConstraintsFirst = true)
                    .graphicsLayer {
                        rotationZ = if (working) wiggle else -2f
                        translationY = if (working) bob * density else 0f
                    }
                    .shadow(14.dp, RoundedCornerShape(10.dp))
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color.White)
                    .border(8.dp, Color.White, RoundedCornerShape(10.dp))
                    .padding(8.dp)
                    .clip(RoundedCornerShape(4.dp)),
            ) {
                Image(photoBitmap, contentDescription = "Your drawing", modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)

                val box = job.star?.box
                if (box != null && box.size >= 4 && job.state != JobState.NOTHING) {
                    Canvas(Modifier.fillMaxSize()) {
                        val left = ((box[0] / 1000f) - 0.02f).coerceIn(0f, 1f) * size.width
                        val top = ((box[1] / 1000f) - 0.02f).coerceIn(0f, 1f) * size.height
                        val bw = (((box[2] - box[0]) / 1000f) + 0.04f).coerceIn(0.05f, 1f) * size.width
                        val bh = (((box[3] - box[1]) / 1000f) + 0.04f).coerceIn(0.05f, 1f) * size.height
                        val r = min(left + bw, size.width)
                        val b = min(top + bh, size.height)
                        val scrim = Color(0x801E203C)
                        // Dim everything outside the spotlight
                        drawRect(scrim, Offset.Zero, Size(size.width, top))
                        drawRect(scrim, Offset(0f, b), Size(size.width, max(0f, size.height - b)))
                        drawRect(scrim, Offset(0f, top), Size(left, max(0f, b - top)))
                        drawRect(scrim, Offset(r, top), Size(max(0f, size.width - r), max(0f, b - top)))
                        if (working) {
                            drawRoundRect(
                                color = Color(0xF2FFFFFF),
                                topLeft = Offset(left, top),
                                size = Size(max(0f, r - left), max(0f, b - top)),
                                cornerRadius = CornerRadius(18.dp.toPx(), 18.dp.toPx()),
                                style = Stroke(
                                    width = 3.dp.toPx(),
                                    pathEffect = PathEffect.dashPathEffect(floatArrayOf(10.dp.toPx(), 7.dp.toPx())),
                                ),
                            )
                        }
                    }
                }

                if (working) {
                    Canvas(Modifier.fillMaxSize()) {
                        val cx = sweep * size.width
                        val band = size.width * 0.35f
                        drawRect(
                            brush = Brush.linearGradient(
                                colors = listOf(Color.Transparent, Color(0x66FFEC96), Color(0x88FFFFFF), Color.Transparent),
                                start = Offset(cx - band, 0f),
                                end = Offset(cx + band, size.height * 0.6f),
                            ),
                        )
                    }
                }
            }
        }

        Text(title, style = svText(24, 700, Sv.Berry), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp))
        Text(line, style = svText(16, 400, Sv.InkSoft), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp, bottom = 10.dp))

        // Multi-photo thumbnail strip
        if (queue.jobs.size >= 2) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
            ) {
                for (j in queue.jobs) {
                    val thumb = remember(j.id) {
                        val s = min(j.photo.small.width, j.photo.small.height).toFloat()
                        val crop = j.photo.small.cropAndScale((j.photo.small.width - s) * 0.5f, (j.photo.small.height - s) * 0.5f, s, s, 96)
                        Codec.toBitmap(crop).asImageBitmap()
                    }
                    val selected = j.id == job.id
                    Box(
                        Modifier
                            .size(54.dp)
                            .alpha(if (selected || j.state == JobState.DONE) 1f else 0.6f)
                            .clip(RoundedCornerShape(12.dp))
                            .border(if (selected) 3.dp else 2.dp, if (selected) Sv.Pine else Sv.Line, RoundedCornerShape(12.dp))
                            .clickable { onSelectJob(j) },
                    ) {
                        Image(thumb, contentDescription = j.star?.name ?: "Drawing", modifier = Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                        val badge = when (j.state) {
                            JobState.DONE -> "✓" to Sv.Pine
                            JobState.NOTHING, JobState.FAILED -> "?" to Sv.Berry
                            else -> null
                        }
                        if (badge != null) {
                            Box(
                                Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(2.dp)
                                    .size(20.dp)
                                    .clip(CircleShape)
                                    .background(badge.second),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(badge.first, style = svText(12, 700, Color.White))
                            }
                        }
                    }
                }
            }
        }

        Spacer(Modifier.height(6.dp))
        Row(
            horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (job.state == JobState.NOTHING || job.blocked) {
                BigButton(
                    "📷 Try another photo",
                    fontSize = 16,
                    padding = PaddingValues(horizontal = 20.dp, vertical = 12.dp),
                    onClick = onTryAnother,
                )
            }
            if (job.state == JobState.FAILED && !job.resting && !job.blocked) {
                GhostButton("🔄 Try again", onClick = onRetry)
            }
            GhostButton(
                if (working || queue.busy) "Keep playing while I work" else "Back to the village",
                onClick = onKeepPlaying,
            )
        }
    }
}

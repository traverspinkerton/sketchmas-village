package app.sketchvillage.android.ui

import android.graphics.Bitmap
import android.graphics.Canvas as InkCanvas
import android.graphics.Paint
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import app.sketchvillage.android.game.Images
import app.sketchvillage.android.game.Lift
import app.sketchvillage.android.game.Newcomer
import app.sketchvillage.android.game.RgbaImage
import app.sketchvillage.android.net.AuthException
import app.sketchvillage.android.net.NewcomerIdentity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.roundToInt

private enum class InkTool { Pen, Fill, Eraser }
private enum class Motion(val behavior: String, val greeting: String) {
    Hop("hopper", "Boing! Can you jump as high as me?"),
    Walk("walker", "Race you to the next tree!"),
    Fly("flyer", "Look up! I can see your whole village!"),
    Drive("vehicle", "Beep beep! One more lap around the village?"),
    Stay("still", "I found my favorite spot. Come visit me!"),
}

private val palette = listOf(
    "Ink" to Color(0xFF292842), "Red" to Sv.Berry, "Orange" to Color(0xFFFF8136),
    "Gold" to Color(0xFFFFCE35), "Green" to Color(0xFF33AD69), "Blue" to Color(0xFF3383ED),
    "Purple" to Color(0xFF8353CF), "Pink" to Color(0xFFF367AE), "Brown" to Color(0xFF905531),
    "Sky" to Color(0xFF49CBD9),
)

private const val SIDE = 640

/** Keep one snapshot per gesture, never per point. Fixed resolution survives rotation. */
private class SketchBook {
    private val blank = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.White.toArgb()) }
    private val past = mutableStateListOf<Bitmap>()
    private val future = mutableStateListOf<Bitmap>()
    var page by mutableStateOf(blank)
        private set
    var revision by mutableIntStateOf(0)
        private set
    val hasDrawing get() = page !== blank
    val canUndo get() = past.isNotEmpty()
    val canRedo get() = future.isNotEmpty()
    var tool by mutableStateOf(InkTool.Pen)
    var color by mutableStateOf(palette.first().second)
    var brush by mutableFloatStateOf(16f)

    private fun commit(next: Bitmap) {
        past.add(page)
        if (past.size > 16) past.removeAt(0)
        future.clear()
        page = next
    }

    fun undo() {
        if (!canUndo) return
        future.add(page)
        page = past.removeAt(past.lastIndex)
    }

    fun redo() {
        if (!canRedo) return
        past.add(page)
        page = future.removeAt(future.lastIndex)
    }

    fun clear() { if (hasDrawing) commit(blank) }

    fun begin(p: Offset): (Offset) -> Unit {
        if (tool == InkTool.Fill) {
            fill(p)
            return {}
        }
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).also {
            it.color = if (tool == InkTool.Eraser) Color.White.toArgb() else color.toArgb()
            it.strokeWidth = brush
            it.strokeCap = Paint.Cap.ROUND
        }
        val next = page.copy(Bitmap.Config.ARGB_8888, true)
        val canvas = InkCanvas(next)
        canvas.drawCircle(p.x, p.y, brush / 2, paint)
        commit(next)
        var prev = p
        return { point ->
            canvas.drawLine(prev.x, prev.y, point.x, point.y, paint)
            prev = point
            revision++
        }
    }

    private fun fill(p: Offset) {
        val pixels = IntArray(SIDE * SIDE)
        page.getPixels(pixels, 0, SIDE, 0, 0, SIDE, SIDE)
        val start = p.y.toInt().coerceIn(0, SIDE - 1) * SIDE + p.x.toInt().coerceIn(0, SIDE - 1)
        val target = pixels[start]
        val replacement = color.toArgb()
        if (target == replacement) return
        val stack = IntArray(pixels.size)
        var count = 0
        fun paint(i: Int) {
            if (pixels[i] != target) return
            pixels[i] = replacement
            stack[count++] = i
        }
        paint(start)
        while (count > 0) {
            val i = stack[--count]
            if (i % SIDE > 0) paint(i - 1)
            if (i % SIDE < SIDE - 1) paint(i + 1)
            if (i >= SIDE) paint(i - SIDE)
            if (i < pixels.size - SIDE) paint(i + SIDE)
        }
        commit(Bitmap.createBitmap(pixels, SIDE, SIDE, Bitmap.Config.ARGB_8888))
    }
}

private class SketchDraft(val made: Lift.ScribbleCutout, val paper: RgbaImage)

@Composable
fun SketchPad(session: VillageSession, onDismiss: () -> Unit) {
    val scope = rememberCoroutineScope()
    val book = remember { SketchBook() }
    var busy by remember { mutableStateOf(false) }
    var discard by remember { mutableStateOf(false) }
    var issue by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf<SketchDraft?>(null) }
    var name by remember { mutableStateOf(listOf("Pogo", "Mochi", "Sprinkles", "Jellybean", "Waffles", "Noodle").random()) }
    var artist by remember { mutableStateOf(session.deps.prefs.artist) }
    var eyes by remember { mutableStateOf<Boolean?>(null) }
    var motion by remember { mutableStateOf(Motion.Hop) }

    fun close() {
        if (busy) return
        if (draft != null) draft = null
        else if (book.hasDrawing) discard = true
        else onDismiss()
    }

    fun prepare() {
        if (busy) return
        busy = true
        val page = book.page
        scope.launch {
            try {
                val result = withContext(Dispatchers.Default) {
                    val paper = Images.fromBitmap(page)
                    Lift.cutoutFromSketch(paper)?.let { SketchDraft(it, paper) }
                }
                if (result == null) {
                    issue = "Add some ink before bringing your friend to life."
                    return@launch
                }
                val rig = result.made.rig
                if (eyes == null) {
                    eyes = rig.eyes.isEmpty()
                    motion = if (rig.legs.isEmpty()) Motion.Hop else Motion.Walk
                } else if (motion == Motion.Walk && rig.legs.isEmpty()) motion = Motion.Hop
                draft = result
            } finally {
                busy = false
            }
        }
    }

    fun send(friend: SketchDraft) {
        if (busy) return
        val identity = NewcomerIdentity("doodle", name.trim().ifEmpty { "Pogo" }, motion.greeting,
            motion.behavior, 1.7f, alive = true, facing = "front", hasEyes = eyes != true)
        val rig = friend.made.rig
        val chosen = if (eyes == true) rig.copy(eyes = emptyList(), mouth = null) else rig
        session.deps.prefs.artist = artist.trim()
        val newcomer = Newcomer(friend.made.cutout, chosen, identity, friend.paper, artist.trim(), false)
        busy = true
        scope.launch {
            try {
                session.welcome(newcomer)
                onDismiss()
            } catch (e: CancellationException) {
                throw e
            } catch (e: AuthException) {
                onDismiss()
                session.promptUnlock("Please unlock this village to add drawings.")
            } catch (_: Exception) {
                issue = "Your drawing is still here. Check your connection and try again."
            } finally {
                busy = false
            }
        }
    }

    Dialog(onDismissRequest = ::close, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
        Box(Modifier.fillMaxSize().background(Sv.Cream).safeDrawingPadding().imePadding(), contentAlignment = Alignment.Center) {
            Column(Modifier.fillMaxSize().padding(horizontal = 12.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                val friend = draft
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = ::close) { Text(if (friend == null) "Close" else "Edit") }
                    Spacer(Modifier.weight(1f))
                    if (friend == null) {
                        TextButton(onClick = book::undo, enabled = book.canUndo) { Text("Undo") }
                        TextButton(onClick = book::redo, enabled = book.canRedo) { Text("Redo") }
                        TextButton(onClick = book::clear, enabled = book.hasDrawing) { Text("Clear") }
                    } else Text("Meet your friend", style = svText(20, 700))
                }
                if (friend == null) {
                    BoxWithConstraints(Modifier.fillMaxSize()) {
                        if (maxWidth > maxHeight) {
                            Row(Modifier.fillMaxSize(), horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                Paper(book, Modifier.weight(1f))
                                Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
                                    Controls(book, ::prepare)
                                }
                            }
                        } else {
                            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally) {
                                Paper(book, Modifier.weight(1f))
                                Controls(book, ::prepare)
                            }
                        }
                    }
                } else {
                    Column(
                        Modifier.widthIn(max = 460.dp).fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = 12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        MotionPreview(friend, motion, eyes == true)
                        SvInput(name, { name = it.take(28) }, "Friend’s name", capitalize = true)
                        val options = Motion.entries.filter { it != Motion.Walk || friend.made.rig.legs.isNotEmpty() }
                        ChoiceRow(options, motion) { motion = it }
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Text("Googly eyes", style = svText(17, 500), modifier = Modifier.weight(1f))
                            Switch(checked = eyes == true, onCheckedChange = { eyes = it })
                        }
                        SvInput(artist, { artist = it.take(24) }, "Artist’s first name (optional)", capitalize = true)
                        BigButton("Bring to life!", Modifier.fillMaxWidth(), enabled = !busy) { send(friend) }
                    }
                }
            }
            if (busy) {
                Box(Modifier.fillMaxSize().background(Sv.Cream.copy(alpha = 0.8f)).pointerInput(Unit) {
                    awaitPointerEventScope { while (true) awaitPointerEvent().changes.forEach { it.consume() } }
                }, contentAlignment = Alignment.Center) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator()
                        Text(if (draft == null) "Cutting out…" else "Bringing to life…", style = svText(18, 600))
                    }
                }
            }
        }
        if (discard) {
            AlertDialog(onDismissRequest = { discard = false }, title = { Text("Leave this drawing behind?") },
                confirmButton = { TextButton(onClick = onDismiss) { Text("Discard drawing") } },
                dismissButton = { TextButton(onClick = { discard = false }) { Text("Keep drawing") } })
        }
        issue?.let { message ->
            AlertDialog(onDismissRequest = { issue = null }, text = { Text(message) },
                confirmButton = { TextButton(onClick = { issue = null }) { Text("OK") } })
        }
    }
}

@Composable
private fun Paper(book: SketchBook, modifier: Modifier) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val shape = RoundedCornerShape(12.dp)
        Box(Modifier.aspectRatio(1f).clip(shape).border(2.dp, Sv.Line, shape), contentAlignment = Alignment.Center) {
            val image = remember(book.page) { book.page.asImageBitmap() }
            Canvas(Modifier.fillMaxSize().semantics { contentDescription = "Drawing paper" }.pointerInput(book) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    down.consume()
                    val scale = SIDE.toFloat() / size.width
                    val draw = book.begin(down.position * scale)
                    while (true) {
                        val change = awaitPointerEvent().changes.firstOrNull { it.id == down.id } ?: break
                        change.consume()
                        if (!change.pressed) break
                        draw(change.position * scale)
                    }
                }
            }) {
                // The mutable bitmap changes between frames even when its reference stays the same.
                book.revision
                drawImage(image, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()))
            }
            if (!book.hasDrawing) Text("Draw here", style = svText(24, 600, Sv.Ink.copy(alpha = 0.2f)))
        }
    }
}

@Composable
private fun <T> ChoiceRow(options: List<T>, selected: T, select: (T) -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(20.dp)).padding(3.dp)) {
        options.forEach { item ->
            val active = selected == item
            Box(Modifier.weight(1f).heightIn(min = 44.dp).clip(RoundedCornerShape(18.dp))
                .background(if (active) Sv.Pine else Color.White).clickable { select(item) },
                contentAlignment = Alignment.Center) {
                Text(item.toString(), style = svText(15, 600, if (active) Color.White else Sv.Ink))
            }
        }
    }
}

@Composable
private fun Controls(book: SketchBook, prepare: () -> Unit) {
    Column(Modifier.widthIn(max = 520.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            for ((label, shade) in palette) {
                val active = shade == book.color && book.tool != InkTool.Eraser
                Box(Modifier.size(48.dp).clip(CircleShape).clickable {
                    book.color = shade
                    if (book.tool == InkTool.Eraser) book.tool = InkTool.Pen
                }.semantics { contentDescription = label }.padding(3.dp)
                    .border(2.dp, if (active) Sv.Ink else Color.Transparent, CircleShape)
                    .padding(4.dp).background(shade, CircleShape), contentAlignment = Alignment.Center) {
                    if (active) Text("✓", style = svText(18, 700, Color.White))
                }
            }
        }
        ChoiceRow(InkTool.entries, book.tool) { book.tool = it }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Size", style = svText(15))
            Slider(book.brush, { book.brush = it }, Modifier.weight(1f).semantics { contentDescription = "Brush size" },
                enabled = book.tool != InkTool.Fill, valueRange = 5f..54f)
            Box(Modifier.size(32.dp), contentAlignment = Alignment.Center) {
                Box(Modifier.size((book.brush * 0.55f).dp).background(if (book.tool == InkTool.Eraser) Sv.InkSoft else book.color, CircleShape))
            }
        }
        BigButton("Customize →", Modifier.fillMaxWidth(), enabled = book.hasDrawing, onClick = prepare)
    }
}

@Composable
private fun MotionPreview(friend: SketchDraft, motion: Motion, eyes: Boolean) {
    val image = remember(friend) { Codec.toBitmap(friend.made.cutout.image).asImageBitmap() }
    val phase by rememberInfiniteTransition(label = "friend").animateFloat(
        initialValue = -1f, targetValue = 1f, animationSpec = infiniteRepeatable(tween(650), RepeatMode.Reverse), label = "motion",
    )
    Box(Modifier.fillMaxWidth().height(190.dp).background(Color(0xFFDBF5EE), RoundedCornerShape(22.dp)).padding(22.dp),
        contentAlignment = Alignment.Center) {
        Box(Modifier.aspectRatio(friend.made.cutout.aspect).graphicsLayer {
            when (motion) {
                Motion.Hop -> translationY = -abs(phase) * 20.dp.toPx()
                Motion.Walk -> rotationZ = phase * 8
                Motion.Fly -> { translationY = phase * 12.dp.toPx(); rotationZ = phase * 8 }
                Motion.Drive -> translationX = phase * 28.dp.toPx()
                Motion.Stay -> Unit
            }
        }) {
            Image(image, contentDescription = "Your friend", modifier = Modifier.fillMaxSize())
            if (eyes) Canvas(Modifier.fillMaxSize()) {
                val r = size.minDimension * 0.102f
                for (side in listOf(-1, 1)) {
                    val center = Offset(size.width / 2 + side * r * 1.08f, size.height * 0.42f)
                    drawCircle(Sv.Ink, r * 1.1f, center)
                    drawCircle(Color.White, r, center)
                    drawCircle(Sv.Ink, r * 0.57f, center + Offset(-side * r * 0.14f, r * 0.08f))
                    drawCircle(Color.White, r * 0.16f, center + Offset((-side * 0.14f - 0.15f) * r, -r * 0.14f))
                }
            }
        }
    }
}

package app.sketchvillage.android.ui

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.sketchvillage.android.game.StarTrail
import app.sketchvillage.android.game.VillageScene
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

@Composable
fun TrailButton(trail: StarTrail, open: () -> Unit) {
    val start = trail.started
    var elapsed by remember(start) { mutableStateOf(0L) }
    LaunchedEffect(start) {
        if (start != null) while (true) {
            elapsed = SystemClock.elapsedRealtime() - start
            delay(100)
        }
    }
    val label = if (start == null) "Trail" else StarTrail.format(elapsed)
    Pill(Modifier.heightIn(min = 48.dp), onClick = open) {
        Text("⭐ $label  ${trail.found.countOneBits()}/5", style = svText(15, 600))
    }
}

@Composable
fun TrailMap(session: VillageSession, scene: VillageScene, close: () -> Unit) {
    val trail = session.trail
    val stops = trail.locations
    var selected by remember { mutableStateOf(stops.indices.firstOrNull { !trail.collected(it) } ?: 0) }
    val stop = stops[selected]
    val visitors = session.visitors
    var online by remember { mutableStateOf(session.online) }
    LaunchedEffect(session) {
        while (true) {
            online = session.online
            delay(500)
        }
    }
    val racing = trail.started != null
    val complete = trail.unlocked && !racing
    Column(
        Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("Star Trail", style = svText(26, 700, Sv.Berry))
        val detail = when {
            racing -> "Find all five stars as fast as you can!"
            !complete -> "${trail.found.countOneBits()} / 5  ·  Find all five to earn a star buddy"
            trail.progress.bestMs > 0 -> "Your best time  ·  ${StarTrail.format(trail.progress.bestMs)}"
            else -> "You earned a star buddy!"
        }
        Text(detail, style = svText(16, 500), textAlign = TextAlign.Center)
        BoxWithConstraints(Modifier.widthIn(max = 268.dp).fillMaxWidth().aspectRatio(1f)) {
            val unit = maxWidth / 100
            Canvas(Modifier.fillMaxSize()) {
                val u = size.width / 100
                fun at(x: Float, z: Float) = center + Offset(x * u, z * u)
                drawCircle(if (scene.theme.theme.snowCaps) Color(0xFFE1F5FA) else Color(0xFFD8EEAC))
                val sand = Color(0xFFE8BE85)
                drawCircle(sand, 17*u, style = Stroke(4*u))
                for ((x,z) in listOf(-26f to -11f, 9f to -27f, 26f to 12f, -11f to 27f)) {
                    drawLine(sand, center, at(x,z), 3*u, StrokeCap.Round)
                    drawCircle(Color.White, 3.7f*u, at(x,z))
                    drawCircle(Sv.Berry, 2.8f*u, at(x,z - 1.5f))
                }
                drawCircle(Color(0xFF6ACDE8), 6.5f*u, at(-26f,9f))
                repeat(26) { i ->
                    val angle = i * PI / 13
                    val p = at(cos(angle).toFloat() * (40 + i%4), sin(angle).toFloat() * (40 + i%4))
                    drawPath(Path().apply {
                        moveTo(p.x, p.y - 4*u)
                        lineTo(p.x - 2.5f*u, p.y + 2*u)
                        lineTo(p.x + 2.5f*u, p.y + 2*u)
                        this.close()
                    }, if (i % 2 == 0) Sv.Pine else Color(0xFF6DBA88))
                }
                for (v in visitors.values) drawCircle(Sv.Berry, 2.6f*u, at(v.x, v.z))
                val you = at(scene.player.pos[0], scene.player.pos[2])
                drawCircle(Color.White, 3.2f*u, you)
                drawCircle(Color(0xFF2271DD), 2.2f*u, you)
            }
            for ((i, point) in stops.withIndex()) {
                val found = trail.collected(i)
                Box(
                    Modifier.offset(unit * (50 + point.x) - 24.dp, unit * (50 + point.z) - 24.dp)
                        .size(48.dp).clip(CircleShape)
                        .semantics { contentDescription = point.name + if (found) ", found" else ", star" }
                        .clickable { selected = i }.padding(6.dp)
                        .background(if (i == selected) Sv.Ink else Color.White, CircleShape)
                        .border(2.dp, if (found) Sv.Pine else Sv.Gold, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(if (found) "✓" else "★", style = svText(22, 700, if (found && selected != i) Sv.Pine else Sv.Gold))
                }
            }
        }
        val status = when {
            !online -> "Reconnecting…"
            visitors.isEmpty() -> "Exploring solo"
            else -> "🔴 ${visitors.size} playing with you"
        }
        Text("🔵 You    $status", style = svText(14, 500, Sv.InkSoft))
        if (!complete) {
            Text("${stop.name} · " + if (trail.collected(selected)) "Found!" else stop.challenge.instruction,
                style = svText(16, 600), textAlign = TextAlign.Center)
        }
        val action = if (!complete) "Walk there" else if (trail.buddy) "Let star rest" else "Bring star along"
        BigButton(action, Modifier.fillMaxWidth(), fontSize = 17, padding = PaddingValues(12.dp)) {
            if (complete) trail.toggleBuddy() else scene.player.setWalkTarget(stop.x, stop.z, guide = true)
            close()
        }
        if (trail.unlocked) GhostButton(if (racing) "End time trial" else "Start time trial", Modifier.fillMaxWidth()) {
            session.toggleTrial()
            close()
        }
        if (online && visitors.isNotEmpty()) {
            GhostButton("👋 Meet here", Modifier.fillMaxWidth()) { session.rally(); close() }
            for (visitor in visitors.values) {
                val meta = characterMeta(visitor.character ?: "penguin")
                GhostButton("${meta.emoji} Walk to ${meta.label}", Modifier.fillMaxWidth()) {
                    session.walkTo(visitor.id)
                    close()
                }
            }
        }
    }
}

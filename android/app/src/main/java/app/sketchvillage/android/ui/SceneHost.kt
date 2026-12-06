package app.sketchvillage.android.ui

import android.view.SurfaceView
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.GenericShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import app.sketchvillage.android.game.LabelUi
import app.sketchvillage.android.game.VillageScene
import kotlin.math.roundToInt

/**
 * The Filament SurfaceView plus everything drawn directly over the 3D view:
 * touch controls, name tags and the floating joystick.
 */
@Composable
fun SceneHost(scene: VillageScene, interactive: Boolean, onTapCreature: (String) -> Unit, modifier: Modifier = Modifier) {
    val density = LocalDensity.current.density
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(scene, lifecycle) {
        val obs = LifecycleEventObserver { _, e ->
            when (e) {
                Lifecycle.Event.ON_RESUME -> scene.start()
                Lifecycle.Event.ON_PAUSE -> scene.stop()
                else -> {}
            }
        }
        lifecycle.addObserver(obs)
        if (lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) scene.start()
        onDispose {
            lifecycle.removeObserver(obs)
            scene.stop()
        }
    }
    scene.allowInput = interactive
    Box(modifier.fillMaxSize().onSizeChanged { scene.setViewSize(it.width / density, it.height / density) }) {
        AndroidView(
            factory = { ctx -> SurfaceView(ctx).also { scene.attach(it) } },
            modifier = Modifier.fillMaxSize(),
        )
        Box(
            Modifier
                .fillMaxSize()
                .pointerInput(scene, interactive) {
                    if (!interactive) return@pointerInput
                    awaitPointerEventScope {
                        while (true) {
                            val ev = awaitPointerEvent()
                            for (c in ev.changes) {
                                val x = c.position.x / density
                                val y = c.position.y / density
                                val id = c.id.value
                                when {
                                    c.pressed && !c.previousPressed -> scene.controls.down(id, x, y)
                                    !c.pressed && c.previousPressed -> {
                                        val tapped = scene.controls.up(id)
                                        if (tapped && ev.type == PointerEventType.Release) {
                                            scene.tap(x, y)?.let(onTapCreature)
                                        }
                                    }
                                    c.pressed -> scene.controls.move(id, x, y)
                                }
                                c.consume()
                            }
                        }
                    }
                },
        )
        for (l in scene.labels) NameTag(l)
        Joystick(scene)
    }
}

@Composable
private fun Joystick(scene: VillageScene) {
    val j = scene.joyVisual ?: return
    Box(
        Modifier
            .offset(j[0].dp - 56.dp, j[1].dp - 56.dp)
            .size(112.dp)
            .background(Color(0x4DFFFFFF), CircleShape)
            .border(3.dp, Color(0xBFFFFFFF), CircleShape),
    ) {
        Box(
            Modifier
                .align(Alignment.Center)
                .offset((j[2] - j[0]).dp, (j[3] - j[1]).dp)
                .size(48.dp)
                .shadow(6.dp, CircleShape)
                .background(Color.White, CircleShape),
        )
    }
}


/** `.tag`: speech bubble over a white name pill; fades in when the player is near. */
@Composable
private fun NameTag(l: LabelUi) {
    if (!l.visible) return
    val alpha by animateFloatAsState(if (l.near) 1f else 0f, label = "tag")
    val bubble by animateFloatAsState(if (l.talking) 1f else 0f, spring(dampingRatio = 0.55f), label = "bubble")
    Column(
        Modifier
            .layout { m, c ->
                val p = m.measure(c.copy(minWidth = 0, minHeight = 0))
                layout(p.width, p.height) {
                    p.place(IntOffset((l.x * density - p.width / 2f).roundToInt(), (l.y * density - p.height).roundToInt()))
                }
            }
            .graphicsLayer { this.alpha = alpha },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        if (l.greeting.isNotBlank()) {
            Column(
                Modifier.graphicsLayer {
                    this.alpha = bubble.coerceIn(0f, 1f)
                    scaleX = 0.6f + 0.4f * bubble
                    scaleY = 0.6f + 0.4f * bubble
                    translationY = (1 - bubble) * 10 * density
                    transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0.5f, 1f)
                },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    l.greeting,
                    style = svText(14, 400),
                    textAlign = TextAlign.Center,
                    modifier = Modifier
                        .widthIn(max = 220.dp)
                        .shadow(6.dp, RoundedCornerShape(16.dp), ambientColor = Sv.Ink, spotColor = Sv.Ink)
                        .background(Color.White, RoundedCornerShape(16.dp))
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                )
                Box(Modifier.size(16.dp, 8.dp).background(Color.White, GenericShape { s, _ ->
                    moveTo(0f, 0f); lineTo(s.width, 0f); lineTo(s.width / 2, s.height); close()
                }))
            }
        }
        Box(Modifier.size(1.dp, 6.dp))
        Text(
            buildAnnotatedString {
                append(l.name)
                if (!l.artist.isNullOrBlank()) withStyle(SpanStyle(fontSize = svText(11).fontSize, color = Sv.InkSoft, fontWeight = androidx.compose.ui.text.font.FontWeight(500))) { append("\nby ${l.artist}") }
            },
            style = svText(14, 600),
            textAlign = TextAlign.Center,
            modifier = Modifier
                .shadow(5.dp, RoundedCornerShape(999.dp), ambientColor = Sv.Ink, spotColor = Sv.Ink)
                .background(Color.White, RoundedCornerShape(999.dp))
                .padding(horizontal = 12.dp, vertical = 3.dp),
        )
    }
}

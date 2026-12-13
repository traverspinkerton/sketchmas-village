package app.sketchvillage.android.ui

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.sketchvillage.android.AppDeps
import app.sketchvillage.android.BuildConfig
import app.sketchvillage.android.game.VillageScene
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.ThemeSettings
import app.sketchvillage.android.net.Village
import app.sketchvillage.android.render.Tier
import kotlinx.coroutines.launch

data class CharacterMeta(val id: String, val label: String, val emoji: String, val swatch: String, val danceToast: String)

val CHARACTERS = listOf(
    CharacterMeta("penguin", "Penguin", "🐧", "#dbe9ff", "🐧 Happy penguin dance!"),
    CharacterMeta("bunny", "Bunny", "🐰", "#ffe4ee", "🐰 Happy bunny hop!"),
    CharacterMeta("bear", "Bear", "🐻", "#f7e5cf", "🐻 Cozy bear wiggle!"),
    CharacterMeta("fox", "Fox", "🦊", "#ffe5d1", "🦊 Playful fox spin!"),
    CharacterMeta("cat", "Cat", "🐱", "#e6e8fb", "🐱 Purr-fect kitty dance!"),
    CharacterMeta("frog", "Frog", "🐸", "#ddf6df", "🐸 Ribbit boogie!"),
)

fun characterMeta(id: String) = CHARACTERS.firstOrNull { it.id == id } ?: CHARACTERS[0]

private enum class Panel { None, Menu, Trail, Sketch, Character, Friends, Archive, Invite, Settings, Debug }

@Composable
fun VillageScreen(deps: AppDeps, code: String, justEntered: Boolean, onLeave: () -> Unit) {
    val session = remember(code) { VillageSession(deps, code) }
    DisposableEffect(session) {
        session.loadInfo()
        onDispose { session.close() }
    }
    val info = session.info
    val themeId = if (session.infoLoaded) (info?.theme?.preset?.takeIf { it in Village.THEME_IDS } ?: "christmas") else null
    val scene = rememberVillageScene(deps, themeId?.let { "$it" }, session.themeReload)
    LaunchedEffect(scene) { session.scene = scene }

    var panel by remember { mutableStateOf(Panel.None) }
    var welcome by remember { mutableStateOf(!justEntered) }
    var drawStep by remember { mutableStateOf<DrawStep?>(null) }
    var gate by remember { mutableStateOf<Pair<String, () -> Unit>?>(null) }
    var hintGone by remember { mutableStateOf(false) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    BackHandler(gate != null || panel != Panel.None || drawStep != null) {
        when {
            gate != null -> gate = null
            drawStep != null -> drawStep = null
            panel == Panel.Archive -> panel = Panel.Friends
            else -> panel = Panel.None
        }
    }
    val blocked = welcome || drawStep != null || session.needsUnlock || panel != Panel.None || gate != null
    Box(Modifier.fillMaxSize().background(scene?.theme?.let { hexColor(it.theme.fog) } ?: Color(0xFFF1DBE8))) {
        if (scene == null) {
            LoadingBackdrop()
        } else {
            scene.orbitOnly = false
            SceneHost(scene, interactive = !blocked, onTapCreature = { id ->
                session.greetDrawing(id)
                val c = session.creations.firstOrNull { it.id == id }
                if (c != null) session.showToast("${c.name}: “${c.greeting}”")
            })
            LaunchedEffect(scene) {
                while (true) {
                    kotlinx.coroutines.delay(500)
                    if (!hintGone && scene.player.speed > 1f) {
                        kotlinx.coroutines.delay(2500)
                        hintGone = true
                    }
                }
            }
        }

        if (scene != null && !session.needsUnlock) {
            GameSound(scene.theme.theme.music ?: "twinkle")
            Hud(
                session, scene,
                onPanel = { p -> panel = if (panel == p) Panel.None else p },
            )
            // Background magic progress pill (#batch-pill)
            val mq = session.magicQueue
            val left = mq.remainingCount
            val stuck = mq.stuckCount
            val showPill = drawStep == null && (left > 0 || stuck > 0)
            AnimatedVisibility(
                showPill,
                Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(bottom = 96.dp),
                enter = fadeIn() + slideInVertically { it / 2 },
                exit = fadeOut(),
            ) {
                val hasError = left == 0 && stuck > 0
                val pillText = when {
                    left > 1 -> "Waking up $left drawings…"
                    left == 1 -> "Waking up your drawing…"
                    stuck == 1 -> "One photo needs another look"
                    else -> "$stuck photos need another look"
                }
                val frac = if (mq.added > 0) ((mq.added - left).toFloat() / mq.added).coerceIn(0f, 1f) else 0f
                Row(
                    Modifier
                        .shadow(10.dp, RoundedCornerShape(999.dp))
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (hasError) Color(0xFFFFF0F2) else Color.White)
                        .border(2.dp, if (hasError) Sv.Berry else Sv.Pine, RoundedCornerShape(999.dp))
                        .clickable { drawStep = DrawStep.Magic }
                        .padding(horizontal = 16.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Box(Modifier.size(10.dp).clip(CircleShape).background(if (hasError) Sv.Berry else Sv.Pine))
                    Text(pillText, style = svText(14, 600, if (hasError) Sv.Berry else Sv.Ink))
                    if (!hasError) {
                        Box(Modifier.width(48.dp).height(6.dp).clip(RoundedCornerShape(999.dp)).background(Sv.Line)) {
                            Box(Modifier.fillMaxWidth(frac).height(6.dp).background(Sv.Pine))
                        }
                    }
                }
            }
            val nearby = session.trail.nearby
            val invitation = session.meetup
            if (!blocked && !showPill && (nearby != null || invitation != null)) {
                Box(Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(bottom = 112.dp)) {
                    if (nearby != null) {
                        Pill(onClick = { session.challenge() }) { Text("⭐ " + nearby.challenge.instruction, style = svText(16, 600)) }
                    } else if (invitation != null) {
                        Pill(onClick = { session.walkTo(invitation) }) { Text("👋 Meet your friend", style = svText(16, 600)) }
                    }
                }
            }
            // Hint
            AnimatedVisibility(!hintGone && !blocked && !showPill && nearby == null && invitation == null, Modifier.align(Alignment.BottomCenter).padding(bottom = 108.dp).safeDrawingPadding(), enter = fadeIn(), exit = fadeOut()) {
                Text(
                    "👈 Drag left to walk • 👆 Tap a friend!",
                    style = svText(14, 500, Color.White),
                    modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(Color(0xB82A2C48)).padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
            // Draw button
            Box(Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(bottom = 22.dp)) {
                BigButton(
                    "🖍️ Draw!", color = Sv.Berry, edge = Color(0xFF8F1C2E), fontSize = 20,
                    padding = PaddingValues(start = 22.dp, end = 28.dp, top = 16.dp, bottom = 16.dp),
                ) {
                    panel = Panel.Sketch
                }
            }
            Box(Modifier.align(Alignment.BottomStart).safeDrawingPadding().padding(start = 16.dp, bottom = 22.dp)) {
                DockButton("📷", "Photo", Brush.verticalGradient(listOf(Color.White, Sv.Cream)), Sv.Line, Sv.Ink) {
                    drawStep = if (session.magicQueue.busy) DrawStep.Magic else DrawStep.Camera
                }
            }
            // Kid dock: wave + jump
            Column(Modifier.align(Alignment.BottomEnd).safeDrawingPadding().padding(end = 16.dp, bottom = 22.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                DockButton("👋", "Wave", Brush.verticalGradient(listOf(Color(0xFFFFE27A), Color(0xFFFFBE2E))), Color(0xFFC78B00), Sv.Ink) {
                    session.wave()
                }
                DockButton("⤴", "Jump", Brush.verticalGradient(listOf(Color(0xFF3DA378), Sv.Pine)), Sv.PineDeep, Color.White) {
                    session.jump()
                }
            }
        }

        // Toast
        val toast = session.toast
        AnimatedVisibility(toast != null, Modifier.align(Alignment.TopCenter).safeDrawingPadding().padding(top = 144.dp, start = 16.dp, end = 16.dp), enter = fadeIn() + slideInVertically { -it / 3 }, exit = fadeOut()) {
            Text(
                toast?.text ?: "",
                style = svText(17, 500),
                textAlign = TextAlign.Center,
                modifier = Modifier.shadow(10.dp, RoundedCornerShape(18.dp)).background(Color.White, RoundedCornerShape(18.dp)).padding(horizontal = 20.dp, vertical = 12.dp),
            )
        }

        // Celebration banner for a new drawing (kids.ts Celebration)
        val cel = session.celebration
        LaunchedEffect(cel) {
            if (cel != null) {
                kotlinx.coroutines.delay(3200)
                session.celebration = null
            }
        }
        AnimatedVisibility(cel != null, Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(bottom = 150.dp), enter = fadeIn() + slideInVertically { it / 2 }, exit = fadeOut()) {
            Column(
                Modifier.padding(horizontal = 24.dp).shadow(20.dp, RoundedCornerShape(28.dp)).background(Color.White, RoundedCornerShape(28.dp)).border(4.dp, Sv.Gold, RoundedCornerShape(28.dp)).padding(horizontal = 24.dp, vertical = 10.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text("🎉 Yay!", style = svText(18, 600, Sv.InkSoft))
                Text("Meet ${cel?.name ?: ""}!", style = svText(26, 700, Sv.Berry), textAlign = TextAlign.Center)
                cel?.artist?.let { Text("drawn by $it", style = svText(15, 500, Sv.InkSoft)) }
            }
        }

        // Panels
        if (scene != null) {
            when (panel) {
                Panel.Sketch -> SketchPad(session) { panel = Panel.None }
                Panel.Trail -> Sheet(onClose = { panel = Panel.None }) { TrailMap(session, scene) { panel = Panel.None } }
                Panel.Menu -> Sheet(onClose = { panel = Panel.None }) {
                    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Village menu", style = svText(23, 700))
                        AudioControls()
                        PostcardButton(scene)
                        if (session.isOwner) {
                            GhostButton("Invite a friend", Modifier.fillMaxWidth()) {
                                gate = "invite from another phone" to { panel = Panel.Invite }
                            }
                            GhostButton("Village settings", Modifier.fillMaxWidth()) {
                                gate = "open Village Settings" to { panel = Panel.Settings }
                            }
                        } else {
                            Text("You can visit and draw. Use the device that created this village to invite guests, change settings or remove drawings.", style = svText(15, 500, Sv.InkSoft))
                        }
                        GhostButton("Return home", Modifier.fillMaxWidth()) { panel = Panel.None; onLeave() }
                    }
                }
                Panel.Character -> Sheet(onClose = { panel = Panel.None }) { CharacterPanel(deps, scene, session) }
                Panel.Friends -> Sheet(onClose = { panel = Panel.None }) {
                    FriendsPanel(session, onArchive = {
                        gate = "manage saved drawings" to { panel = Panel.Archive }
                    }, onVisit = { c ->
                        panel = Panel.None
                        scene.visit(c.id)
                        session.showToast("🧭 Saying hello to ${c.name}!")
                    }, onRemove = { c ->
                        gate = "remove ${c.name} from the village" to { scope.launch { session.deleteCreation(c) } }
                    })
                }
                Panel.Archive -> {
                    if (session.isOwner && !session.needsUnlock) {
                        Sheet(onClose = { panel = Panel.Friends }) { ArchivePanel(session) }
                    } else {
                        LaunchedEffect(Unit) { panel = Panel.None }
                    }
                }
                Panel.Invite -> Sheet(onClose = { panel = Panel.None }) {
                    InvitePanel(session, onShare = {
                        val link = deps.api.shareLink(code)
                        val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_TEXT, "Come play in ${session.info?.name ?: "our village"} on Sketch Village! $link")
                        context.startActivity(Intent.createChooser(send, "Share village"))
                    }, onLeave = onLeave)
                }
                Panel.Settings -> Sheet(onClose = { panel = Panel.None }) { SettingsPanel(session) { panel = Panel.None } }
                Panel.Debug -> Sheet(onClose = { panel = Panel.None }) { DebugPanel(deps, scene) }
                Panel.None -> {}
            }
        }

        // Welcome card ("enter" mode)
        if (welcome && !session.needsUnlock && session.infoLoaded) {
            WelcomeOverlay(deps, session, scene, onPlay = { welcome = false }, onHome = { gate = "leave this village" to onLeave })
        }
        if (session.needsUnlock) UnlockOverlay(session, onHome = onLeave)
        val activeDrawStep = drawStep
        if (activeDrawStep != null && scene != null) {
            DrawFlow(session, activeDrawStep, onClose = { drawStep = null })
        }
        gate?.let { (reason, run) ->
            GrownUpGate(reason, onCancel = { gate = null }, onPass = { gate = null; run() })
        }
    }
}

@Composable
private fun DockButton(icon: String, label: String, bg: Brush, edge: Color, fg: Color, onClick: () -> Unit) {
    Column(
        Modifier.size(68.dp).shadow(8.dp, CircleShape).clip(CircleShape).background(edge).padding(bottom = 5.dp).clip(CircleShape).background(bg)
            .border(2.5.dp, Color(0xA6FFFFFF), CircleShape).clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(icon, style = svText(24, 700, fg))
        Text(label, style = svText(12, 700, fg))
    }
}

@Composable
private fun Hud(session: VillageSession, scene: VillageScene, onPanel: (Panel) -> Unit) {
    val info = session.info
    Column(Modifier.fillMaxWidth().safeDrawingPadding().padding(horizontal = 10.dp, vertical = 10.dp), horizontalAlignment = Alignment.End) {
        Row(
            Modifier.fillMaxWidth().shadow(8.dp, RoundedCornerShape(999.dp)).clip(RoundedCornerShape(999.dp)).background(Sv.Frost)
                .combinedClickable(
                    onClick = { onPanel(Panel.Menu) },
                    onLongClick = { onPanel(Panel.Debug) },
                )
                .padding(start = 12.dp, end = 16.dp, top = 6.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(THEME_EMOJIS[scene.theme.id] ?: "⭐", style = svText(24))
            Spacer(Modifier.width(8.dp))
            Column {
                Text(info?.name ?: session.code, style = svText(18, 700), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(
                    if (session.isOwner) "Village owner" else "Guest",
                    style = svText(12, 500, Sv.InkSoft), maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TrailButton(session.trail) { onPanel(Panel.Trail) }
            Pill(Modifier.semantics { contentDescription = "Choose character" }, onClick = { onPanel(Panel.Character) }) { Text(characterMeta(scene.character.character).emoji, style = svText(18)) }
            Pill(Modifier.semantics { contentDescription = "Village drawings" }, onClick = { onPanel(Panel.Friends) }) { Text("♥ ${session.creations.size}", style = svText(15, 600, Sv.Berry)) }
            Pill(Modifier.semantics { contentDescription = "Village menu" }, onClick = { onPanel(Panel.Menu) }) { Text("☰", style = svText(20, 700)) }
        }
    }
}

/** Bottom sheet with a scrim (the web's side panels). */
@Composable
fun Sheet(onClose: () -> Unit, content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().background(Color(0x332A2C48)).clickable(remember { MutableInteractionSource() }, null, onClick = onClose)) {
        Column(
            Modifier.align(Alignment.BottomCenter).widthIn(max = 560.dp).fillMaxWidth().heightIn(max = 620.dp)
                .clickable(remember { MutableInteractionSource() }, null) {}
                .shadow(24.dp, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .background(Sv.Cream, RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp))
                .safeDrawingPadding().imePadding()
                .padding(20.dp),
        ) {
            Box(Modifier.fillMaxWidth()) {
                Text("✕", style = svText(20, 600, Sv.InkSoft), modifier = Modifier.align(Alignment.TopEnd).clip(CircleShape).clickable(onClick = onClose).padding(6.dp))
            }
            content()
        }
    }
}

@Composable
private fun CharacterPanel(deps: AppDeps, scene: VillageScene, session: VillageSession) {
    var current by remember { mutableStateOf(scene.character.character) }
    var scarf by remember { mutableStateOf(scene.character.scarf.lowercase()) }
    fun apply(ch: String, sc: String) {
        scene.setAppearance(ch, sc)
        deps.prefs.character = ch
        deps.prefs.scarf = sc
        scene.player.heading = scene.controls.yaw
        session.sendPosition(System.currentTimeMillis(), true)
        current = ch; scarf = sc
    }
    Column(Modifier.verticalScroll(rememberScrollState())) {
        Text("Choose your character", style = svText(22, 700, Sv.Berry))
        Spacer(Modifier.height(12.dp))
        for (row in CHARACTERS.chunked(3)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(bottom = 10.dp)) {
                for (c in row) {
                    val sel = c.id == current
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(20.dp)).background(Color.White)
                            .border(if (sel) 3.dp else 2.dp, if (sel) Sv.Berry else Sv.Line, RoundedCornerShape(20.dp))
                            .clickable {
                                val changed = c.id != current
                                apply(c.id, scarf)
                                if (changed) session.showToast("${c.emoji} Now playing as ${c.label}!", 2200)
                            }.padding(10.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(Modifier.size(56.dp).background(hexColor(c.swatch), CircleShape), contentAlignment = Alignment.Center) { Text(c.emoji, style = svText(30)) }
                        Text(c.label, style = svText(15, 600), modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
        }
        Text("Scarf colour", style = svText(16, 600, Sv.InkSoft), modifier = Modifier.padding(top = 6.dp, bottom = 8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (sw in deps.store.manifest.scarfSwatches) {
                val sel = sw.hex.lowercase() == scarf
                Box(
                    Modifier.size(36.dp).clip(CircleShape).background(hexColor(sw.hex))
                        .border(if (sel) 4.dp else 2.dp, if (sel) Sv.Ink else Color.White, CircleShape)
                        .clickable { apply(current, sw.hex.lowercase()) },
                )
            }
        }
    }
}

@Composable
private fun FriendsPanel(session: VillageSession, onArchive: () -> Unit, onVisit: (Creation) -> Unit, onRemove: (Creation) -> Unit) {
    val items = session.creations.sortedByDescending { it.createdAt }
    Text("Friends in this village (${items.size})", style = svText(22, 700, Sv.Berry))
    Spacer(Modifier.height(10.dp))
    if (session.isOwner) {
        GhostButton("🔒 Saved drawings", Modifier.fillMaxWidth(), onClick = onArchive)
        Spacer(Modifier.height(10.dp))
    }
    if (items.isEmpty()) {
        Text("No drawings yet. Tap 🖍️ Draw! to bring your first friend to life.", style = svText(16, 400, Sv.InkSoft))
        return
    }
    LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        items(items, key = { it.id }) { c ->
            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White).padding(10.dp)) {
                Row(Modifier.fillMaxWidth().clickable { onVisit(c) }, verticalAlignment = Alignment.CenterVertically) {
                    RemoteImage(session.deps.api.imageUrl(session.code, c.id).toString(), Modifier.size(54.dp).clip(RoundedCornerShape(12.dp)).background(Color(0xFFF4F1FA)))
                    Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                        Text(c.name, style = svText(17, 700))
                        Text(c.kind + (c.artist?.let { " · by $it" } ?: ""), style = svText(13, 400, Sv.InkSoft), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Text("🧭 Go see!", style = svText(13, 600, Color.White), modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(Sv.Pine).padding(horizontal = 10.dp, vertical = 6.dp))
                }
                if (session.isOwner) Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Grown-ups:", style = svText(12, 500, Sv.InkSoft), modifier = Modifier.weight(1f))
                    Text("Remove", style = svText(13, 600, Sv.Berry), modifier = Modifier.clip(RoundedCornerShape(999.dp)).clickable { onRemove(c) }.padding(horizontal = 10.dp, vertical = 4.dp))
                }
            }
        }
    }
}

@Composable
private fun InvitePanel(session: VillageSession, onShare: () -> Unit, onLeave: () -> Unit) {
    val link = session.deps.api.shareLink(session.code)
    val clipboard = LocalClipboardManager.current
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
        Text("Invite friends", style = svText(22, 700, Sv.Berry))
        Spacer(Modifier.height(10.dp))
        QrCode(link, Modifier.size(200.dp))
        Text("Village code", style = svText(13, 600, Sv.InkSoft), modifier = Modifier.padding(top = 10.dp))
        Text(session.code, style = svText(22, 700, Sv.Pine))
        if (session.info?.locked == true) Text("🔒 Visitors will need the village password.", style = svText(13, 400, Sv.InkSoft))
        Spacer(Modifier.height(12.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            BigButton("Copy link", fontSize = 16, padding = PaddingValues(horizontal = 22.dp, vertical = 10.dp)) {
                clipboard.setText(AnnotatedString(link))
                session.showToast("Link copied! Share it so others can visit.")
            }
            GhostButton("Share…", onClick = onShare)
        }
        Spacer(Modifier.height(10.dp))
        GhostButton("Start a brand-new village", onClick = onLeave)
    }
}

@Composable
private fun SettingsPanel(session: VillageSession, onDone: () -> Unit) {
    val info = session.info
    var name by remember { mutableStateOf(info?.name ?: "") }
    var preset by remember { mutableStateOf(info?.theme?.preset ?: "christmas") }
    var password by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Text("Village settings", style = svText(22, 700, Sv.Berry))
        Field("Village name") { SvInput(name, { name = it }, "Village name", capitalize = true) }
        Field("Theme") { ThemePicker(preset) { preset = it } }
        Field("Guest password") { SvInput(password, { password = it }, "New password (8–128 characters)", password = true) }
        Text("Changing the password signs out all guests.", style = svText(14, 500, Sv.InkSoft))
        BigButton(if (busy) "Saving…" else "Save changes", Modifier.fillMaxWidth(), fontSize = 16, enabled = !busy) {
            busy = true
            scope.launch {
                val clean = Village.cleanName(name, Village.MAX_VILLAGE_NAME_LENGTH)
                val ok = session.saveSettings(
                    clean.takeIf { it.isNotEmpty() && it != info?.name },
                    if (preset != info?.theme?.preset) ThemeSettings(preset) else null,
                    password.takeIf { it.isNotEmpty() },
                )
                busy = false
                if (ok) onDone()
            }
        }
    }
}

@Composable
private fun DebugPanel(deps: AppDeps, scene: VillageScene) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text("Graphics (debug)", style = svText(22, 700, Sv.Berry))
        Text(
            "Backend: ${scene.renderer.backendName} · ${"%.0f".format(scene.fps)} fps · tier ${scene.tierState} · ${scene.drawnCount} drawables · ${BuildConfig.API_BASE}",
            style = svText(13, 400, Sv.InkSoft),
        )
        Text("Style", style = svText(15, 600, Sv.InkSoft))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (s in deps.store.manifest.styles) {
                val sel = s.id == scene.styleId
                Text(
                    "${s.emoji} ${s.label}",
                    style = svText(14, 600, if (sel) Color.White else Sv.Ink),
                    modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(if (sel) Sv.Pine else Color.White).clickable {
                        scene.setStyle(s.id); deps.prefs.style = s.id
                    }.padding(horizontal = 10.dp, vertical = 8.dp),
                )
            }
        }
        Text("Quality", style = svText(15, 600, Sv.InkSoft))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (t in Tier.entries) {
                val sel = t == scene.tierState
                Text(
                    t.name.lowercase(),
                    style = svText(14, 600, if (sel) Color.White else Sv.Ink),
                    modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(if (sel) Sv.Pine else Color.White).clickable {
                        scene.setTier(t); deps.prefs.tier = t.name
                    }.padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
            Text(
                "auto",
                style = svText(14, 600),
                modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(Color.White).clickable { deps.prefs.tier = null }.padding(horizontal = 12.dp, vertical = 8.dp),
            )
        }
        Text("Backend (applies on next village load)", style = svText(15, 600, Sv.InkSoft))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            for (b in listOf("VULKAN", "OPENGL")) {
                val sel = (deps.prefs.backend ?: "VULKAN") == b
                Text(
                    b, style = svText(14, 600, if (sel) Color.White else Sv.Ink),
                    modifier = Modifier.clip(RoundedCornerShape(999.dp)).background(if (sel) Sv.Pine else Color.White).clickable { deps.prefs.backend = b }.padding(horizontal = 12.dp, vertical = 8.dp),
                )
            }
        }
    }
}

@Composable
private fun WelcomeOverlay(deps: AppDeps, session: VillageSession, scene: VillageScene?, onPlay: () -> Unit, onHome: () -> Unit) {
    val theme = scene?.theme
    val compact = LocalWindowInfo.current.containerSize.height < with(LocalDensity.current) { 500.dp.roundToPx() }
    var current by remember { mutableStateOf(deps.prefs.character) }
    Box(Modifier.fillMaxSize().background(WelcomeScrim).clickable(remember { MutableInteractionSource() }, null) {}, contentAlignment = Alignment.Center) {
        Column(
            Modifier.safeDrawingPadding().padding(16.dp).widthIn(max = 460.dp).fillMaxWidth().card().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = if (compact) 8.dp else 24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            if (!compact) Text(THEME_EMOJIS[theme?.id] ?: "🔮", style = svText(58))
            Text(session.info?.name ?: session.code, style = svText(30, 700, Sv.Berry), textAlign = TextAlign.Center)
            if (!compact) Text(theme?.theme?.tagline ?: "", style = svText(15, 400, Sv.InkSoft), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp, bottom = 16.dp))
            Text("Pick who you'll play as", style = svText(14, 600, Sv.InkSoft))
            Row(Modifier.fillMaxWidth().padding(vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                for (c in CHARACTERS) {
                    val sel = c.id == current
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(if (sel) Color(0xFFFFF0F2) else Color.White)
                            .border(if (sel) 3.dp else 2.dp, if (sel) Sv.Berry else Sv.Line, RoundedCornerShape(16.dp))
                            .clickable {
                                current = c.id
                                deps.prefs.character = c.id
                                scene?.setAppearance(c.id, scene.character.scarf)
                                scene?.let { it.player.heading = it.controls.yaw }
                            }.padding(vertical = 6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(c.emoji, style = svText(26))
                        Text(c.label, style = svText(11, 600), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            BigButton("▶️ Let’s Play!", fontSize = 22, enabled = scene != null, onClick = onPlay)
            Text(
                "Create or switch village", style = svText(14, 500, Sv.InkSoft),
                modifier = Modifier.padding(top = 14.dp).clickable(onClick = onHome),
            )
        }
    }
}

@Composable
private fun UnlockOverlay(session: VillageSession, onHome: () -> Unit) {
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize().background(WelcomeScrim).clickable(remember { MutableInteractionSource() }, null) {}, contentAlignment = Alignment.Center) {
        Column(
            Modifier.safeDrawingPadding().imePadding().padding(16.dp).widthIn(max = 460.dp).fillMaxWidth().card().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text("🔒", style = svText(54))
            Text("Locked Village", style = svText(30, 700, Sv.Berry))
            Text(
                session.unlockMessage ?: "${session.info?.name ?: session.code} is password-protected. Ask a grown-up for the password.",
                style = svText(15, 400, Sv.InkSoft), textAlign = TextAlign.Center,
            )
            Field("Village password") { SvInput(password, { password = it }, "Enter password", password = true) }
            error?.let { Text(it, style = svText(14, 500, Sv.Berry), textAlign = TextAlign.Center) }
            BigButton(if (busy) "Unlocking…" else "Unlock village", Modifier.fillMaxWidth(), enabled = !busy && password.isNotEmpty()) {
                busy = true; error = null
                scope.launch {
                    try {
                        session.unlock(password)
                    } catch (e: app.sketchvillage.android.net.ApiException) {
                        error = if (e.retryAfterSeconds != null) "Too many tries. Wait ${e.retryAfterSeconds}s and try again." else friendlyError(e, "Wrong password.")
                    } catch (e: Exception) {
                        error = friendlyError(e)
                    }
                    busy = false
                }
            }
            Text("← Back to Sketch Village home", style = svText(14, 500, Sv.InkSoft), modifier = Modifier.clickable(onClick = onHome))
        }
    }
}

/** kids.ts GrownUpGate: a quick sum only a grown-up would bother to solve. */
@Composable
fun GrownUpGate(reason: String, onCancel: () -> Unit, onPass: () -> Unit) {
    val a = remember { (3..9).random() }
    val b = remember { (3..9).random() }
    var answer by remember { mutableStateOf("") }
    var wrong by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize().background(Color(0x662A2C48)).clickable(remember { MutableInteractionSource() }, null, onClick = onCancel), contentAlignment = Alignment.Center) {
        Column(
            Modifier.safeDrawingPadding().imePadding().padding(24.dp).widthIn(max = 380.dp).fillMaxWidth()
                .clickable(remember { MutableInteractionSource() }, null) {}.card(RoundedCornerShape(26.dp)).verticalScroll(rememberScrollState()).padding(22.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Grown-ups only", style = svText(22, 700, Sv.Berry))
            Text("To $reason, what is $a × $b?", style = svText(16, 500), textAlign = TextAlign.Center)
            SvInput(answer, { answer = it.filter(Char::isDigit).take(3); wrong = false }, "Answer", keyboard = androidx.compose.ui.text.input.KeyboardType.Number)
            if (wrong) Text("Not quite — try again!", style = svText(14, 500, Sv.Berry))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                GhostButton("Cancel", onClick = onCancel)
                BigButton("OK", fontSize = 16, padding = PaddingValues(horizontal = 26.dp, vertical = 10.dp)) {
                    if (answer.toIntOrNull() == a * b) onPass() else wrong = true
                }
            }
        }
    }
}

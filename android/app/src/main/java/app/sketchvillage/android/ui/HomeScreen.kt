package app.sketchvillage.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.sketchvillage.android.AppDeps
import app.sketchvillage.android.net.ApiException
import app.sketchvillage.android.net.ThemeSettings
import app.sketchvillage.android.net.Village
import app.sketchvillage.android.net.WorldWithToken
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

val THEME_EMOJIS = mapOf("christmas" to "🎄", "winter" to "❄️", "spring" to "🌸", "summer" to "☀️", "autumn" to "🍂", "halloween" to "🎃")

fun hexColor(hex: String): Color = Color(android.graphics.Color.parseColor(hex))

/** Home: an orbiting Christmas village behind the Create / Join card (village-ui.ts initHomeScreen). */
@Composable
fun HomeScreen(deps: AppDeps, onEnter: (String, Boolean) -> Unit) {
    val scene = rememberVillageScene(deps, "christmas")
    Box(Modifier.fillMaxSize().background(Color(0xFFF1DBE8))) {
        if (scene != null) {
            scene.orbitOnly = true
            SceneHost(scene, interactive = false, onTapCreature = {})
        }
        Box(Modifier.fillMaxSize().background(WelcomeScrim))
        Column(
            Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 20.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Spacer(Modifier.height(40.dp))
            HomeCard(deps, onEnter)
        }
    }
}

@Composable
private fun HomeCard(deps: AppDeps, onEnter: (String, Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var tab by remember { mutableStateOf("create") }
    var name by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var preset by remember { mutableStateOf("christmas") }
    var code by remember { mutableStateOf("") }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val recents = remember { deps.prefs.recents() }

    Column(
        Modifier.widthIn(max = 500.dp).fillMaxWidth().card().padding(horizontal = 22.dp, vertical = 22.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text("🔮", style = svText(64), modifier = Modifier.padding(bottom = 2.dp))
        Text("Sketch Village", style = svText(30, 700, Sv.Berry))
        Text("🖍️ Draw on paper • 📷 Snap a photo • 🐧 Play in 3D!", style = svText(15, 400, Sv.InkSoft), textAlign = TextAlign.Center, modifier = Modifier.padding(top = 4.dp, bottom = 16.dp))

        val last = recents.firstOrNull()
        if (last != null) {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White).border(2.dp, Sv.Line, RoundedCornerShape(18.dp)).padding(horizontal = 14.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text("CONTINUE", style = svText(12, 600, Sv.InkSoft))
                    Text("${THEME_EMOJIS[last.theme] ?: ""} ${last.name}", style = svText(16, 600), maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                BigButton("▶️ Play!", fontSize = 16, padding = androidx.compose.foundation.layout.PaddingValues(horizontal = 22.dp, vertical = 10.dp)) { onEnter(last.code, false) }
            }
            if (recents.size > 1) {
                Column(Modifier.fillMaxWidth().padding(top = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (r in recents.drop(1).take(4)) {
                        Row(
                            Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Color.White).clickable { onEnter(r.code, false) }.padding(horizontal = 12.dp, vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("${THEME_EMOJIS[r.theme] ?: ""} ${r.name}", style = svText(15, 500), modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(r.code, style = svText(12, 500, Sv.Pine))
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
        }

        // Mode tabs
        Row(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(999.dp)).background(Color.White).border(2.dp, Sv.Line, RoundedCornerShape(999.dp)).padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            for ((id, label) in listOf("create" to "✨ New Village", "join" to "🔑 Join")) {
                val sel = tab == id
                Box(
                    Modifier.weight(1f).clip(RoundedCornerShape(999.dp)).background(if (sel) Sv.Berry else Color.Transparent).clickable { tab = id; error = null }.padding(vertical = 9.dp),
                    contentAlignment = Alignment.Center,
                ) { Text(label, style = svText(15, 600, if (sel) Color.White else Sv.InkSoft)) }
            }
        }
        Spacer(Modifier.height(16.dp))

        if (tab == "create") {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Field("Village name") { SvInput(name, { name = it }, "e.g. Maya’s Village", capitalize = true) }
                Field("Theme") { ThemePicker(preset) { preset = it } }
                Field("Password (optional)") { SvInput(password, { password = it }, "Leave blank so anyone with the link can enter", password = true) }
                error?.let { Text(it, style = svText(14, 500, Sv.Berry)) }
                BigButton(if (busy) "✨ Building village…" else "🚀 Make Village!", Modifier.fillMaxWidth(), fontSize = 22, enabled = !busy) {
                    val clean = Village.cleanName(name, Village.MAX_VILLAGE_NAME_LENGTH)
                    if (clean.isEmpty()) { error = "Please give your village a name."; return@BigButton }
                    busy = true; error = null
                    scope.launch {
                        try {
                            var created: WorldWithToken? = null
                            var newCode = ""
                            for (attempt in 0 until 3) {
                                newCode = Village.makeVillageCode(clean)
                                try {
                                    created = deps.api.createWorld(newCode, clean, ThemeSettings(preset), password.ifEmpty { null })
                                    break
                                } catch (e: ApiException) {
                                    if (e.status == 409 && attempt < 2) continue
                                    throw e
                                }
                            }
                            val c = created ?: error("Could not create village. Please try again.")
                            deps.prefs.setToken(newCode, c.token)
                            deps.prefs.remember(newCode, c.world.name, c.world.theme.preset)
                            onEnter(newCode, true)
                        } catch (e: Exception) {
                            error = friendlyError(e, "🐧 Oops! We couldn't build that village yet. Tap to try again!")
                            busy = false
                        }
                    }
                }
            }
        } else {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                Field("Village code or link") { SvInput(code, { code = it }, "e.g. maple-street-a4k9", keyboard = KeyboardType.Uri) }
                error?.let { Text(it, style = svText(14, 500, Sv.Berry)) }
                BigButton("🚀 Visit Village!", Modifier.fillMaxWidth(), fontSize = 22) {
                    val c = Village.extractVillageCode(code)
                    if (c == null) error = "Enter a valid village code (e.g. maple-street-a4k9) or paste its link." else onEnter(c, false)
                }
            }
        }
    }
}

@Composable
fun Field(label: String, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = svText(14, 600, Sv.InkSoft))
        content()
    }
}

@Composable
fun SvInput(
    value: String,
    onChange: (String) -> Unit,
    placeholder: String,
    password: Boolean = false,
    capitalize: Boolean = false,
    keyboard: KeyboardType = if (password) KeyboardType.Password else KeyboardType.Text,
    modifier: Modifier = Modifier,
) {
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        textStyle = svText(17, 500),
        visualTransformation = if (password) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        keyboardOptions = KeyboardOptions(keyboardType = keyboard, capitalization = if (capitalize) KeyboardCapitalization.Words else KeyboardCapitalization.None, autoCorrectEnabled = false),
        modifier = modifier.fillMaxWidth(),
        decorationBox = { inner ->
            Box(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Color.White).border(2.dp, Sv.Line, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = 12.dp),
            ) {
                if (value.isEmpty()) Text(placeholder, style = svText(16, 400, Color(0xFF9A9CB8)), maxLines = 1, overflow = TextOverflow.Ellipsis)
                inner()
            }
        },
    )
}

@Composable
fun ThemePicker(selected: String, onPick: (String) -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val deps = remember { AppDeps.get(ctx) }
    val themes = remember { Village.THEME_IDS.map { deps.store.theme(it).theme } }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        for (row in themes.chunked(3)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                for (t in row) {
                    val sel = t.id == selected
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(Color.White)
                            .border(if (sel) 3.dp else 2.dp, if (sel) Sv.Berry else Sv.Line, RoundedCornerShape(16.dp))
                            .clickable { onPick(t.id) }.padding(6.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Box(
                            Modifier.fillMaxWidth().height(48.dp).clip(RoundedCornerShape(11.dp)).background(
                                Brush.verticalGradient(0f to hexColor(t.skyTop), 0.62f to hexColor(t.skyHorizon), 0.62f to hexColor(t.ground), 1f to hexColor(t.ground)),
                            ),
                        ) {
                            Text(THEME_EMOJIS[t.id] ?: "", style = svText(22), modifier = Modifier.align(Alignment.Center))
                            Row(Modifier.align(Alignment.BottomEnd).padding(4.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                for (a in t.accents.take(3)) Box(Modifier.size(7.dp).background(hexColor(a), CircleShape).border(1.dp, Color.White, CircleShape))
                            }
                        }
                        Text(t.label, style = svText(13, 600), modifier = Modifier.padding(top = 4.dp))
                    }
                }
            }
        }
    }
}

/** kids.ts friendlyError(). */
fun friendlyError(e: Throwable, fallback: String = "🐧 Oops! The penguin tripped over a snowball. Let's try again!"): String {
    val msg = e.message ?: ""
    val i = RegexOption.IGNORE_CASE
    return when {
        Regex("password", i).containsMatchIn(msg) -> "🔒 Hmm, that password didn't match. Ask a grown-up to check it!"
        e is java.io.IOException || Regex("network|failed to fetch|load failed|timeout", i).containsMatchIn(msg) ->
            "🐧 Oops! The village is playing hide-and-seek. Let's tap Try again!"
        Regex("too large|max|size", i).containsMatchIn(msg) -> "🖼️ That photo is super big! Let's try another photo."
        Regex("500|502|503|504|upload failed|could not", i).containsMatchIn(msg) ->
            "🐧 Oh no, the magic wand wiggled! Your drawing is safe right here — tap Try again!"
        msg.isNotEmpty() && msg.length < 110 -> "🐧 $msg"
        else -> fallback
    }
}

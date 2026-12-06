package app.sketchvillage.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import app.sketchvillage.android.AppDeps
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.game.VillageScene
import app.sketchvillage.android.render.Tier
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

sealed interface Route {
    data object Home : Route
    data class Village(val code: String, val justEntered: Boolean) : Route
}

@Composable
fun AppRoot(deps: AppDeps, deepLink: MutableState<String?>) {
    var route by remember { mutableStateOf<Route>(Route.Home) }
    val link = deepLink.value
    LaunchedEffect(link) {
        if (link != null) {
            route = Route.Village(link, false)
            deepLink.value = null
        }
    }
    when (val r = route) {
        Route.Home -> HomeScreen(deps, onEnter = { code, just -> route = Route.Village(code, just) })
        is Route.Village -> {
            BackHandler { route = Route.Home }
            VillageScreen(deps, r.code, r.justEntered, onLeave = { route = Route.Home })
        }
    }
}

/** Builds a [VillageScene] for a theme (assets parsed off the main thread) and destroys it on dispose. */
@Composable
fun rememberVillageScene(deps: AppDeps, themeId: String?, reload: Int = 0): VillageScene? {
    val context = LocalContext.current
    var scene by remember(themeId, reload) { mutableStateOf<VillageScene?>(null) }
    LaunchedEffect(themeId, reload) {
        if (themeId == null) return@LaunchedEffect
        val theme: ThemeData = withContext(Dispatchers.IO) {
            deps.store.theme(themeId).also { VillageScene.preload(deps.store, it) }
        }
        val prefs = deps.prefs
        val scarf = prefs.scarf ?: theme.theme.accents.firstOrNull() ?: "#e63946"
        val tier = prefs.tier?.let { runCatching { Tier.valueOf(it) }.getOrNull() }
        val vulkan = prefs.backend != "OPENGL"
        scene = VillageScene(context, deps.store, theme, prefs.character, scarf, prefs.style ?: "storybook", tier, vulkan)
    }
    DisposableEffect(themeId, reload) {
        onDispose {
            scene?.destroy()
            scene = null
        }
    }
    return scene
}

@Composable
fun LoadingBackdrop(color: Color = Color(0xFFF1DBE8)) {
    Box(Modifier.fillMaxSize().background(color), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = Sv.Berry)
    }
}

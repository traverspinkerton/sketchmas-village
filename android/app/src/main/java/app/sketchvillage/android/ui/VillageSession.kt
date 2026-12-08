package app.sketchvillage.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.sketchvillage.android.AppDeps
import app.sketchvillage.android.game.MagicQueue
import app.sketchvillage.android.game.Newcomer
import app.sketchvillage.android.game.RgbaImage
import app.sketchvillage.android.game.VillageScene
import app.sketchvillage.android.net.AuthException
import app.sketchvillage.android.net.Creation
import app.sketchvillage.android.net.Live
import app.sketchvillage.android.net.MoveMessage
import app.sketchvillage.android.net.ServerMessage
import app.sketchvillage.android.net.ThemeSettings
import app.sketchvillage.android.net.UploadRequest
import app.sketchvillage.android.net.Village
import app.sketchvillage.android.net.WorldInfo
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlin.math.abs
import kotlin.math.round

/**
 * Network + game state of one open village (main.ts bootVillage minus the DOM):
 * world info, drawings, the live socket, magic queue, visitors and position updates.
 */
class VillageSession(val deps: AppDeps, val code: String) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    var info by mutableStateOf<WorldInfo?>(null)
        private set
    var infoLoaded by mutableStateOf(false)
        private set
    var needsUnlock by mutableStateOf(false)
    var unlockMessage by mutableStateOf<String?>(null)
    var toast by mutableStateOf<Toast?>(null)
        private set
    var celebration by mutableStateOf<Creation?>(null)
    var themeReload by mutableStateOf(0)
        private set
    val creations = mutableStateListOf<Creation>()

    /** Called when a newcomer steps into the village so the capture sheet can close itself. */
    var onReveal: (() -> Unit)? = null

    val magicQueue: MagicQueue = MagicQueue(
        scope = scope,
        api = deps.api,
        world = code,
        holiday = { scene?.theme?.theme?.holiday ?: "Christmas" },
        encodeJpeg = { img, q -> Codec.jpeg(img, q) },
        decodeJpeg = { app.sketchvillage.android.game.Images.decode(it) },
        decodeDataUrl = { url -> Codec.decodeDataUrl(url) },
        onReady = { newcomer -> welcome(newcomer) },
        onAuthError = { promptUnlock("Please unlock this village to continue.") },
    )

    var scene: VillageScene? = null
        set(v) {
            field = v
            if (v != null) {
                v.onGreet = { /* chime (audio not implemented) */ }
                v.onFrame = { _, now -> sendPosition(now, false) }
                for (c in creations) addToScene(c, false, null, null)
            }
        }

    private var live: Live? = null
    private var ignoreAuthChangeUntil = 0L

    // Uploads in flight + entrance turn queue (main.ts saving / ownIds / entrance).
    private val ownIds = HashSet<String>()
    private var savingCount = 0
    private val pendingWsCreations = ArrayList<Creation>()
    private var entrance: CompletableDeferred<Unit> = CompletableDeferred<Unit>().apply { complete(Unit) }

    class Toast(val text: String, val id: Long = System.nanoTime())

    fun showToast(text: String, ms: Long = 3500) {
        val t = Toast(text)
        toast = t
        scope.launch {
            delay(ms)
            if (toast === t) toast = null
        }
    }

    val token: String? get() = deps.prefs.token(code)

    fun loadInfo() {
        scope.launch {
            info = try {
                deps.api.worldInfo(code)
            } catch (e: Exception) {
                WorldInfo(id = code, name = code, theme = ThemeSettings(), locked = false, exists = false)
            }
            val i = info!!
            deps.prefs.remember(code, i.name, i.theme.preset)
            infoLoaded = true
            if (i.locked && token == null) promptUnlock(null) else startContent()
        }
    }

    private fun startContent() {
        scope.launch {
            if (loadCreations()) startLive()
        }
    }

    private suspend fun loadCreations(): Boolean = try {
        val list = deps.api.listCreations(code)
        for (c in list) addCreation(c, false)
        true
    } catch (e: AuthException) {
        promptUnlock(null)
        false
    } catch (e: Exception) {
        showToast(friendlyError(e, "🐧 Oops! The village is taking a quick nap. Try again soon!"))
        true
    }

    fun promptUnlock(message: String?) {
        deps.prefs.setToken(code, null)
        live?.close()
        live = null
        unlockMessage = message
        needsUnlock = true
    }

    suspend fun unlock(password: String) {
        val res = deps.api.unlock(code, password)
        deps.prefs.setToken(code, res.token)
        info = res.world
        needsUnlock = false
        unlockMessage = null
        if (loadCreations()) startLive()
    }

    private fun startLive() {
        live?.close()
        live = Live(deps.api, code, token, ::onMessage) {
            if (System.currentTimeMillis() > ignoreAuthChangeUntil) {
                promptUnlock("The village password was updated. Enter the new password to continue.")
            }
        }
    }

    private fun flushWsCreations() {
        if (savingCount > 0 || pendingWsCreations.isEmpty()) return
        val copy = pendingWsCreations.toList()
        pendingWsCreations.clear()
        for (c in copy) {
            if (ownIds.contains(c.id) || creations.any { it.id == c.id }) continue
            addCreation(c, true)
            val from = c.artist?.let { ", drawn by $it" } ?: ""
            showToast("${c.name} just arrived$from!")
        }
    }

    private fun onMessage(m: ServerMessage) {
        when (m.t) {
            "hello" -> {
                m.players?.forEach { scene?.upsertVisitor(it) }
                sendPosition(System.currentTimeMillis(), true)
            }
            "creation" -> m.creation?.let { c ->
                if (savingCount > 0) {
                    pendingWsCreations.add(c)
                } else if (!ownIds.contains(c.id) && creations.none { it.id == c.id }) {
                    addCreation(c, true)
                    val from = c.artist?.let { ", drawn by $it" } ?: ""
                    showToast("${c.name} just arrived$from!")
                }
            }
            "removed" -> m.id?.let { removeCreation(it) }
            "player" -> m.p?.let { scene?.upsertVisitor(it) }
            "left" -> m.id?.let { scene?.removeVisitor(it) }
            "settings" -> {
                val prev = info
                val next = (prev ?: WorldInfo(id = code)).copy(
                    name = m.name ?: prev?.name ?: code,
                    theme = m.theme ?: prev?.theme ?: ThemeSettings(),
                    locked = m.locked ?: false,
                    exists = true,
                )
                info = next
                val now = System.currentTimeMillis()
                when {
                    m.authChanged == true && now > ignoreAuthChangeUntil ->
                        promptUnlock("The village password was updated. Enter the new password to continue.")
                    m.themeChanged == true && now > ignoreAuthChangeUntil -> {
                        showToast("This village’s theme was updated! Reloading…")
                        themeReload++
                    }
                    prev != null && next.name != prev.name && now > ignoreAuthChangeUntil -> showToast("Village renamed to ${next.name}!")
                }
            }
        }
    }

    fun addCreation(c: Creation, celebrate: Boolean, image: RgbaImage? = null, paper: RgbaImage? = null) {
        if (creations.any { it.id == c.id }) return
        creations.add(c)
        addToScene(c, celebrate, image, paper)
        if (celebrate) {
            if (paper != null) {
                scope.launch {
                    delay(1450)
                    celebration = c
                }
            } else {
                celebration = c
            }
        }
    }

    private fun addToScene(c: Creation, celebrate: Boolean, image: RgbaImage?, paper: RgbaImage?) {
        val s = scene ?: return
        s.addCreation(c, celebrate, image, paper) { deps.api.imageBytes(code, c.id) }
    }

    fun removeCreation(id: String) {
        creations.removeAll { it.id == id }
        scene?.removeCreation(id)
    }

    suspend fun deleteCreation(c: Creation) {
        try {
            deps.api.deleteCreation(code, c.id)
            removeCreation(c.id)
            showToast("Said goodbye to ${c.name}.")
        } catch (e: AuthException) {
            promptUnlock("Please unlock this village to continue.")
        } catch (e: Exception) {
            showToast(friendlyError(e, "🐧 Couldn't remove that one. Try again?"))
        }
    }

    /** Saves a finished drawing from [MagicQueue] and lets it step out of its paper in front of you (main.ts welcome). */
    private suspend fun welcome(n: Newcomer) {
        val (png, jpg) = withContext(Dispatchers.Default) {
            Codec.encode(n.cutout.image, n.cutout.preview, Village.MAX_IMAGE_BYTES)
        }
        val prevTurn = entrance
        val nextDone = CompletableDeferred<Unit>()
        entrance = nextDone
        prevTurn.await()
        try {
            val s = scene
            val beside = n.friend && s?.player?.showcase != null
            val spot = s?.spawnSpot(beside) ?: floatArrayOf(0f, 6f)
            val req = UploadRequest(
                image = png,
                preview = jpg,
                hint = "",
                artist = Village.cleanName(n.artist),
                holiday = s?.theme?.theme?.holiday ?: "Christmas",
                x = spot[0],
                z = spot[1],
                aspect = n.cutout.aspect,
                identity = n.identity,
                rig = n.rig,
            )
            savingCount++
            val creation = try {
                deps.api.uploadCreation(code, req).also { ownIds.add(it.id) }
            } finally {
                savingCount--
                flushWsCreations()
            }
            onReveal?.invoke()
            addCreation(creation, celebrate = true, image = n.cutout.image, paper = n.paper)
            s?.showcase(creation, beside = beside)
            scope.launch {
                delay(if (beside) 1800L else 3600L)
                nextDone.complete(Unit)
            }
        } catch (t: Throwable) {
            nextDone.complete(Unit)
            throw t
        }
    }

    suspend fun saveSettings(name: String?, theme: ThemeSettings?, password: String?, removePassword: Boolean): Boolean {
        val body = kotlinx.serialization.json.buildJsonObject {
            if (name != null) put("name", kotlinx.serialization.json.JsonPrimitive(name))
            if (theme != null) put("theme", app.sketchvillage.android.net.SvJson.encodeToJsonElement(ThemeSettings.serializer(), theme))
            if (removePassword) put("password", kotlinx.serialization.json.JsonNull)
            else if (!password.isNullOrEmpty()) put("password", kotlinx.serialization.json.JsonPrimitive(password))
        }
        return try {
            ignoreAuthChangeUntil = System.currentTimeMillis() + 4000
            val prevTheme = info?.theme?.preset
            val res = deps.api.updateSettings(code, body)
            info = res.world
            deps.prefs.remember(code, res.world.name, res.world.theme.preset)
            val authChanged = removePassword || !password.isNullOrEmpty()
            if (authChanged) {
                deps.prefs.setToken(code, res.token)
                live?.setKey(res.token)
            }
            if (res.world.theme.preset != prevTheme) {
                showToast("Theme updated! Reloading village…")
                themeReload++
            } else showToast("Village settings saved!")
            true
        } catch (e: AuthException) {
            promptUnlock("Please unlock this village to change its settings.")
            false
        } catch (e: Exception) {
            showToast(friendlyError(e, "Could not save settings."))
            false
        }
    }

    // ---- position updates (main.ts sendPosition)
    private var lastX = 0f
    private var lastZ = 0f
    private var lastRy = 0f
    private var lastMoving = false
    private var lastChar = ""
    private var lastColor = ""
    private var lastAt = 0L

    fun sendPosition(now: Long, force: Boolean) {
        val l = live ?: return
        val s = scene ?: return
        if (!force && now - lastAt < 100) return
        val p = s.player
        val moving = p.speed > 0.3f
        val ch = s.character.character
        val color = s.character.scarf
        val changed = force || abs(p.pos[0] - lastX) > 0.05f || abs(p.pos[2] - lastZ) > 0.05f ||
            abs(p.heading - lastRy) > 0.05f || moving != lastMoving || ch != lastChar || color != lastColor
        if (!changed) return
        lastX = p.pos[0]; lastZ = p.pos[2]; lastRy = p.heading; lastMoving = moving; lastChar = ch; lastColor = color; lastAt = now
        fun r2(v: Float) = round(v * 100) / 100
        l.send(MoveMessage(x = r2(p.pos[0]), z = r2(p.pos[2]), ry = r2(p.heading), moving = moving, character = ch, color = color))
    }

    fun close() {
        live?.close()
        live = null
        scope.cancel()
    }
}

package app.sketchvillage.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import app.sketchvillage.android.net.ApiException
import app.sketchvillage.android.net.ArchivePage
import app.sketchvillage.android.net.AuthException
import app.sketchvillage.android.net.Creation
import kotlinx.coroutines.CancellationException

private data class ArchiveAction(val drawing: Creation, val restore: Boolean)

/** Opened from Friends after an owner-only grown-up check. Keep one page of drawings in memory. */
@Composable
fun ArchivePanel(session: VillageSession) {
    var history by remember(session) { mutableStateOf(emptyList<String>()) }
    val cursor = history.lastOrNull()
    val list = rememberLazyListState()
    val revision = session.archiveRevision
    var page by remember(session, revision, cursor) { mutableStateOf<ArchivePage?>(null) }
    var error by remember(session, revision, cursor) { mutableStateOf<String?>(null) }
    var pending by remember(session, revision, cursor) { mutableStateOf<ArchiveAction?>(null) }
    var reload by remember(session) { mutableStateOf(0) }
    val busy = session.archiveBusy
    LaunchedEffect(cursor) { list.scrollToItem(0) }
    LaunchedEffect(session, revision, cursor, reload, busy) {
        if (busy || !session.isOwner) return@LaunchedEffect
        error = null
        page = null
        try {
            val loaded = session.deps.api.archive(session.code, cursor)
            if (loaded.creations.isEmpty() && history.isNotEmpty()) {
                history = history.dropLast(1)
            } else {
                page = loaded
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: AuthException) {
            session.promptUnlock("Please unlock the village to continue.")
        } catch (e: Exception) {
            error = if (e is ApiException && e.status == 403) "Only the village owner can view saved drawings."
                else "Couldn’t load saved drawings. Check your connection and refresh."
        }
    }

    LazyColumn(state = list, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("Saved drawings", style = svText(22, 700, Sv.Berry), modifier = Modifier.weight(1f))
                TextButton(enabled = !busy, onClick = {
                    session.archiveMessage = null
                    history = emptyList()
                    reload++
                }) { Text("Refresh", style = svText(15, 600, Sv.Pine)) }
            }
            Text("Up to 150 drawings can play at once. When the village fills up, the drawing that’s been there longest moves here.", style = svText(15, 400, Sv.InkSoft))
            session.archiveMessage?.let {
                Text(it, style = svText(15, 600), modifier = Modifier.padding(top = 8.dp))
            }
        }
        when {
            busy -> item { Text("Saving changes…", style = svText(16, 500)) }
            error != null -> item { Text(error.orEmpty(), style = svText(16, 500, Sv.Berry)) }
            page == null -> item { Text("Loading drawings…", style = svText(16, 500)) }
            page?.creations.isNullOrEmpty() -> item { Text("All your drawings are in the village.", style = svText(16, 500)) }
            else -> {
                items(page?.creations.orEmpty(), key = { it.id }) { c ->
                    Column(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(18.dp)).padding(12.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            RemoteImage(session.deps.api.imageUrl(session.code, c.id).toString(),
                                Modifier.size(56.dp).clip(RoundedCornerShape(12.dp)).background(Color(0xFFF4F1FA)))
                            Column(Modifier.weight(1f).padding(start = 12.dp)) {
                                Text(c.name, style = svText(17, 700))
                                Text(c.kind, style = svText(14, 400, Sv.InkSoft))
                            }
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                            TextButton(onClick = { pending = ArchiveAction(c, true) }) {
                                Text("Restore", style = svText(16, 600, Sv.Pine))
                            }
                            TextButton(onClick = { pending = ArchiveAction(c, false) }) {
                                Text("Delete", style = svText(16, 600, Sv.Berry))
                            }
                        }
                    }
                }
                item {
                    val next = page?.next
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        if (history.isNotEmpty()) GhostButton("Previous") { history = history.dropLast(1) }
                        if (next != null) GhostButton("Next") { history = history + next }
                    }
                }
            }
        }
    }

    pending?.let { action ->
        val verb = if (action.restore) "Restore" else "Delete"
        AlertDialog(
            onDismissRequest = { pending = null },
            title = { Text("$verb ${action.drawing.name}?", style = svText(22, 700)) },
            text = {
                val message = if (action.restore) {
                    "This friend will return to the village. If all 150 spots are full, the drawing that’s been there longest will move to Saved drawings."
                } else {
                    "This permanently deletes the drawing for everyone. You can’t undo this."
                }
                Text(message, style = svText(16, 400))
            },
            confirmButton = {
                TextButton(onClick = {
                    pending = null
                    session.changeArchive(action.drawing, action.restore)
                }) { Text(verb, style = svText(16, 600, if (action.restore) Sv.Pine else Sv.Berry)) }
            },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("Cancel", style = svText(16, 600)) } },
        )
    }
}

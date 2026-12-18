package com.ferrotune.feature.player

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.PlaylistAdd
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.core.network.generated.QueueToolsResponse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

@Composable
internal fun QueueToolsBar(
    session: String,
    count: Int,
    state: QueueSheetUiState,
    viewModel: QueueSheetViewModel,
    player: PlayerViewModel,
) {
    var search by remember { mutableStateOf(false) }
    var save by remember { mutableStateOf(false) }
    var totals by remember { mutableStateOf<QueueToolsResponse?>(null) }
    LaunchedEffect(session, count, state.currentIndex, state.upNextCount, state.track?.id, state.isShuffled) {
        totals = null
        try {
            totals = viewModel.tools(session)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The local queue remains usable while the server is offline.
        }
    }
    Row(
        Modifier.fillMaxWidth().padding(start = 16.dp, end = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            totals?.let { QueueTime(it, player, state.repeatMode == "off") }
        }
        IconButton(onClick = { search = true }) { Icon(Icons.Default.Search, "Search queue") }
        IconButton(onClick = { save = true }) { Icon(Icons.AutoMirrored.Filled.PlaylistAdd, "Save queue as playlist") }
    }
    if (search) {
        key(count, state.sourceId, state.isShuffled) {
            SearchQueue(session, viewModel) { search = false }
        }
    }
    if (save) SaveQueue(session, count, state, viewModel) { save = false }
}

@Composable
private fun QueueTime(totals: QueueToolsResponse, player: PlayerViewModel, showFinish: Boolean) {
    val progress by player.progress.collectAsStateWithLifecycle()
    val remaining = (totals.remainingSeconds * 1000 - progress.positionMs).coerceAtLeast(0L)
    val context = LocalContext.current
    val playback by player.uiState.collectAsStateWithLifecycle()
    val finish = if (progress.playing && showFinish && !playback.endlessAutoplay) {
        val end = System.currentTimeMillis() + remaining
        val flags = DateUtils.FORMAT_SHOW_TIME or (if (DateUtils.isToday(end)) 0 else DateUtils.FORMAT_SHOW_DATE)
        " · Ends " + DateUtils.formatDateTime(context, end, flags)
    } else ""
    Text("${formatClockDuration(remaining)} left$finish", style = MaterialTheme.typography.bodySmall)
    if (totals.upNextSeconds > 0) {
        Text("Up next · ${formatClockDuration(totals.upNextSeconds * 1000)}", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun SearchQueue(session: String, viewModel: QueueSheetViewModel, close: () -> Unit) {
    var text by remember { mutableStateOf("") }
    var offset by remember { mutableIntStateOf(0) }
    var results by remember(text, offset) { mutableStateOf<QueueToolsResponse?>(null) }
    var failed by remember(text, offset) { mutableStateOf(false) }
    var retry by remember { mutableIntStateOf(0) }
    LaunchedEffect(session, text, offset, retry) {
        if (text.isBlank()) return@LaunchedEffect
        failed = false
        delay(250)
        try {
            results = viewModel.tools(session, text.trim(), offset)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Search queue") },
        text = {
            Column {
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it; offset = 0 },
                    label = { Text("Title, artist or album") },
                    singleLine = true,
                )
                when {
                    failed -> TextButton(onClick = { retry++ }) { Text("Search failed. Retry") }
                    text.isNotBlank() && results == null -> Text("Searching…")
                }
                results?.let { page ->
                    if (page.matchCount == 0L) Text("No matching tracks")
                    key(offset) {
                        LazyColumn(Modifier.heightIn(max = 280.dp)) {
                            items(page.matches, key = { it.position }) { match ->
                                Row(
                                    Modifier.fillMaxWidth().clickable {
                                        viewModel.jumpTo(match.position.toInt())
                                        close()
                                    }.padding(vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(Icons.Default.PlayArrow, "Play")
                                    Text("${match.position + 1}", Modifier.padding(horizontal = 8.dp))
                                    Column {
                                        Text(match.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(listOfNotNull(match.artist, match.album).joinToString(" · "),
                                            style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                        }
                    }
                    val end = offset + page.matches.size
                    if (offset > 0 || end < page.matchCount) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TextButton(enabled = offset > 0, onClick = { offset = (offset - 25).coerceAtLeast(0) }) { Text("Previous") }
                            Text("$end of ${page.matchCount}")
                            TextButton(enabled = end < page.matchCount, onClick = { offset = end }) { Text("Next") }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text("Close") } },
    )
}

@Composable
private fun SaveQueue(session: String, count: Int, state: QueueSheetUiState, viewModel: QueueSheetViewModel, close: () -> Unit) {
    var name by remember { mutableStateOf("") }
    var selection by remember { mutableStateOf("entire") }
    var saving by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf<Int?>(null) }
    val scope = rememberCoroutineScope()
    val options = listOf(
        Triple("entire", "Entire queue", count),
        Triple("remaining", "Current track to end", count - state.currentIndex.coerceIn(0, count)),
        Triple("upNext", "Up next only", state.upNextCount),
    )
    AlertDialog(
        onDismissRequest = { if (!saving) close() },
        title = { Text("Save queue as playlist") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (saved != null) {
                    Text("Saved $saved tracks to “${name.trim()}”")
                } else {
                    OutlinedTextField(name, { name = it }, enabled = !saving, label = { Text("Playlist name") }, singleLine = true)
                    options.forEach { (value, label, size) ->
                        val enabled = size > 0 && !saving
                        Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { selection = value },
                            verticalAlignment = Alignment.CenterVertically) {
                            RadioButton(selected = selection == value, onClick = { selection = value }, enabled = enabled)
                            Text(label, Modifier.weight(1f))
                            Text(size.toString())
                        }
                    }
                    if (failed) Text("Couldn’t save the playlist. Try again.", color = MaterialTheme.colorScheme.error)
                }
            }
        },
        dismissButton = { if (saved == null) TextButton(enabled = !saving, onClick = close) { Text("Cancel") } },
        confirmButton = {
            if (saved != null) {
                TextButton(onClick = close) { Text("Done") }
            } else {
                TextButton(
                    enabled = !saving && name.isNotBlank() && options.any { it.first == selection && it.third > 0 },
                    onClick = {
                        saving = true
                        scope.launch {
                            try {
                                saved = viewModel.savePlaylist(session, name, selection)
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                failed = true
                            } finally {
                                saving = false
                            }
                        }
                    },
                ) { Text(if (saving) "Saving…" else "Save playlist") }
            }
        },
    )
}

package com.ferrotune.feature.player

import android.text.format.DateUtils
import androidx.compose.foundation.clickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.paging.LoadState
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.compose.collectAsLazyPagingItems
import com.ferrotune.core.designsystem.components.FilterPill
import com.ferrotune.core.network.generated.QueueMatch
import com.ferrotune.core.network.paging.OffsetPagingSource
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

internal fun formatQueueDuration(durationMs: Long): String {
    val minutes = durationMs / 60_000
    if (minutes < 1440) return formatClockDuration(durationMs)
    val hours = minutes / 60 % 24
    return buildList {
        add("${minutes / 1440}d")
        if (hours > 0) add("${hours}h")
        if (minutes % 60 > 0) add("${minutes % 60}m")
    }.joinToString(" ")
}

@Composable
internal fun QueueToolsBar(
    session: String,
    count: Int,
    state: QueueSheetUiState,
    viewModel: QueueSheetViewModel,
    player: PlayerViewModel,
    onSearch: () -> Unit,
) {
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
        Modifier.fillMaxWidth().padding(start = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            totals?.let { QueueTime(it, player, state.repeatMode == "off") }
        }
        IconButton(onClick = onSearch) { Icon(Icons.Default.Search, "Search queue") }
    }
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
    Text("${formatQueueDuration(remaining)} left$finish", style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
    if (totals.upNextSeconds > 0) {
        Text("Up next · ${formatQueueDuration(totals.upNextSeconds * 1000)}", style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
internal fun QueueSearchBar(query: String, onChange: (String) -> Unit, onClose: () -> Unit) {
    val focus = remember { FocusRequester() }
    Row(
        Modifier.fillMaxWidth().padding(start = 4.dp, end = 16.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = onClose) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "Close queue search") }
        FilterPill(query, onChange, Modifier.weight(1f).focusRequester(focus), "Title, artist or album")
    }
    LaunchedEffect(Unit) { focus.requestFocus() }
}

@Composable
internal fun QueueSearchResults(
    query: String,
    load: suspend (String, Int) -> QueueToolsResponse,
    onPlay: (Int) -> Unit,
) {
    val pager = remember(query) {
        Pager(PagingConfig(pageSize = 25, enablePlaceholders = false)) {
            object : OffsetPagingSource<QueueMatch>() {
                override val pageSize = 25 // /queue/tools returns at most 25 matches.
                override suspend fun loadPage(offset: Int, count: Int): PageResult<QueueMatch> {
                    if (offset == 0) delay(250)
                    val page = load(query, offset)
                    return PageResult(page.matches, page.matchCount)
                }
            }
        }
    }
    val matches = pager.flow.collectAsLazyPagingItems()
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 16.dp)) {
        items(matches.itemCount) { index ->
            val match = matches[index] ?: return@items
            Row(
                Modifier.fillMaxWidth().clickable { onPlay(match.position.toInt()) }.padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Default.PlayArrow, "Play")
                Text("${match.position + 1}", Modifier.padding(horizontal = 8.dp))
                Column {
                    Text(match.title, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                        listOfNotNull(match.artist, match.album).joinToString(" · "),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        item {
            when {
                matches.loadState.refresh is LoadState.Error || matches.loadState.append is LoadState.Error ->
                    TextButton(onClick = matches::retry) { Text("Search failed. Retry") }
                matches.loadState.refresh is LoadState.Loading || matches.loadState.append is LoadState.Loading ->
                    LinearProgressIndicator(Modifier.fillMaxWidth())
                matches.itemCount == 0 -> Text("No matching tracks", Modifier.padding(vertical = 12.dp))
            }
        }
    }
}

@Composable
internal fun SaveQueue(session: String, count: Int, state: QueueSheetUiState, viewModel: QueueSheetViewModel, close: () -> Unit) {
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

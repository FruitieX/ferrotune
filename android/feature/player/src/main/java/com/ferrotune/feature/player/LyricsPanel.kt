package com.ferrotune.feature.player

import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.core.network.generated.LyricLine
import com.ferrotune.core.network.generated.LyricsSource
import kotlinx.coroutines.CancellationException

// Upper bound also handles backward seeks and repeated timestamps.
internal fun activeLyric(lines: List<LyricLine>, positionMs: Long): Int {
    var low = 0
    var high = lines.size
    while (low < high) {
        val mid = (low + high) / 2
        if (lines[mid].startMs <= positionMs) low = mid + 1 else high = mid
    }
    return low - 1
}

internal fun preferredLyrics(sources: List<LyricsSource>) =
    sources.indexOfFirst { it.lines.isNotEmpty() }.coerceAtLeast(0)

private fun LyricsSource.label(index: Int): String {
    val name = if (source == "embedded") "Embedded" else source.uppercase()
    return "${index + 1}. $name · " + if (lines.isEmpty()) "Plain" else "Timed"
}

@Composable
internal fun LyricsPanel(
    songId: String,
    progress: PlaybackProgress,
    load: suspend (String) -> List<LyricsSource>,
    onSeek: (Long) -> Unit,
    modifier: Modifier = Modifier,
) = key(songId) {
    var attempt by remember { mutableIntStateOf(0) }
    var sources by remember { mutableStateOf<List<LyricsSource>?>(null) }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(attempt) {
        failed = false
        sources = null
        try {
            sources = load(songId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        val options = sources
        when {
            failed || options?.isEmpty() == true -> {
                Text(if (failed) "Couldn’t load lyrics" else "No lyrics for this track")
                TextButton(onClick = { attempt++ }) { Text("Retry") }
            }
            options == null -> CircularProgressIndicator()
            else -> {
                var index by remember { mutableIntStateOf(preferredLyrics(options)) }
                var expanded by remember { mutableStateOf(false) }
                val source = options[index]
                key(index) {
                    var follow by remember { mutableStateOf(true) }
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            if (options.size == 1) {
                                Text(source.label(index), style = MaterialTheme.typography.labelMedium, modifier = Modifier.padding(vertical = 8.dp))
                            } else {
                                TextButton(onClick = { expanded = true }) { Text(source.label(index) + " ▾") }
                                DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
                                    options.forEachIndexed { i, item ->
                                        DropdownMenuItem(text = { Text(item.label(i)) }, onClick = {
                                            expanded = false
                                            index = i
                                        })
                                    }
                                }
                            }
                        }
                        if (!follow) TextButton(onClick = { follow = true }) { Text("Follow") }
                    }
                    if (source.lines.isEmpty()) {
                        val rows = remember(source) { source.text.lines() }
                        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
                            items(rows.size) { Text(rows[it], style = MaterialTheme.typography.titleLarge) }
                        }
                    } else {
                        TimedLyrics(source.lines, progress, follow, { follow = it }, onSeek, Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun TimedLyrics(
    lines: List<LyricLine>,
    progress: PlaybackProgress,
    follow: Boolean,
    setFollow: (Boolean) -> Unit,
    onSeek: (Long) -> Unit,
    modifier: Modifier,
) {
    val position = rememberPlaybackPosition(progress)
    val current by remember(lines, position) { derivedStateOf { activeLyric(lines, position.value) } }
    val state = rememberLazyListState()
    val dragging by state.interactionSource.collectIsDraggedAsState()
    LaunchedEffect(dragging) { if (dragging) setFollow(false) }
    LaunchedEffect(current, follow) {
        if (follow) state.animateScrollToItem(current.coerceAtLeast(0))
    }
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val padding = (maxHeight / 2 - 24.dp).coerceAtLeast(0.dp)
        LazyColumn(state = state, contentPadding = PaddingValues(vertical = padding)) {
            itemsIndexed(lines) { _, line ->
                val active = lines.getOrNull(current)?.startMs == line.startMs
                Text(
                    text = line.text.ifBlank { "♪" },
                    style = MaterialTheme.typography.titleLarge,
                    color = if (active) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.62f),
                    fontWeight = if (active) androidx.compose.ui.text.font.FontWeight.Bold else null,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp)
                        .semantics { selected = active }
                        .clickable(onClickLabel = "Seek to ${formatClockDuration(line.startMs)}") {
                            onSeek(line.startMs)
                            setFollow(true)
                        }
                        .padding(vertical = 10.dp),
                )
            }
        }
    }
}

package com.ferrotune.feature.player

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AllInclusive
import com.ferrotune.core.designsystem.components.TrackRow
import com.ferrotune.core.designsystem.components.formatCount
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import com.ferrotune.core.designsystem.components.inlineCoverModel
import com.ferrotune.core.media.TrackInfo
import kotlinx.coroutines.CancellationException
import com.ferrotune.core.designsystem.components.formatClockDuration

internal data class AutoplaySong(val id: String, val title: String, val artist: String, val cover: String?, val durationMs: Long)

/** A lazy footer, separate from the editable positions and drag targets. */
@Composable
internal fun OfflineAutoplayPreview(
    viewModel: QueueSheetViewModel,
    local: List<TrackInfo>,
    downloads: Set<String>,
    expanded: Boolean,
    onToggle: () -> Unit,
    onPlay: (List<String>) -> Unit,
) {
    var retry by remember { mutableIntStateOf(0) }
    val result by produceState<Result<List<AutoplaySong>>?>(null, local, downloads, retry) {
        value = null
        value = runCatching { viewModel.offlineSuggestions(local, downloads) }
            .onFailure { if (it is CancellationException) throw it }
    }
    AutoplayPreview(result?.getOrNull(), expanded, onToggle, onPlay, result?.isFailure == true) { retry++ }
}

@Composable
internal fun AutoplayPreview(
    songs: List<AutoplaySong>?,
    expanded: Boolean,
    onToggle: () -> Unit,
    onPlay: (List<String>) -> Unit,
    failed: Boolean,
    retry: () -> Unit,
) {
    Column(Modifier.fillMaxWidth()) {
        QueueSectionToggle(
            label = "Endless autoplay",
            detail = songs?.let { formatCount(it.size, "song") }.orEmpty(),
            expanded = expanded,
            onToggle = onToggle,
            icon = Icons.Filled.AllInclusive,
        )
        if (!expanded) return@Column
        when {
            failed -> TextButton(onClick = retry) { Text("Suggestions unavailable · Retry") }
            songs == null -> Text("Finding suggestions…")
            songs.isEmpty() -> Text("No more suggestions", style = MaterialTheme.typography.bodySmall)
            else -> songs.forEachIndexed { index, song ->
                val play = { onPlay(songs.take(index + 1).map { it.id }) }
                TrackRow(
                    title = song.title,
                    subtitle = song.artist,
                    coverModel = inlineCoverModel(song.cover),
                    coverSeed = song.id,
                    duration = formatClockDuration(song.durationMs),
                    onClick = play,
                )
            }
        }
    }
}

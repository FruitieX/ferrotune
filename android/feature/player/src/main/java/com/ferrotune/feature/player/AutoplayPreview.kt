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
internal fun AutoplayPreview(
    viewModel: QueueSheetViewModel,
    session: String?,
    local: List<TrackInfo>?,
    expanded: Boolean,
    onToggle: () -> Unit,
    onPlay: (List<String>) -> Unit,
) {
    var retry by remember { mutableIntStateOf(0) }
    val result by produceState<Result<List<AutoplaySong>>?>(null, session, local, retry) {
        value = null
        value = runCatching { viewModel.autoplayPreview(session, local) }
            .onFailure { if (it is CancellationException) throw it }
    }
    Column(Modifier.fillMaxWidth()) {
        val songs = result?.getOrNull()
        QueueSectionToggle(
            label = "Endless autoplay",
            detail = songs?.let { formatCount(it.size, "song") }.orEmpty(),
            expanded = expanded,
            onToggle = onToggle,
            icon = Icons.Filled.AllInclusive,
        )
        if (!expanded) return@Column
        when {
            result == null -> Text("Finding suggestions…")
            songs == null -> TextButton(onClick = { retry++ }) { Text("Suggestions unavailable · Retry") }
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

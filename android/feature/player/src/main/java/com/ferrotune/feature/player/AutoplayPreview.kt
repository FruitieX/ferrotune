package com.ferrotune.feature.player

import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.components.CoverArt
import com.ferrotune.core.designsystem.components.inlineCoverModel
import com.ferrotune.core.media.TrackInfo
import kotlinx.coroutines.CancellationException
import com.ferrotune.core.designsystem.components.formatClockDuration

internal data class AutoplaySong(val title: String, val artist: String, val cover: String?, val durationMs: Long)

/** A lazy footer, separate from the editable positions and drag targets. */
@Composable
internal fun AutoplayPreview(viewModel: QueueSheetViewModel, session: String?, local: List<TrackInfo>?) {
    var retry by remember { mutableIntStateOf(0) }
    val result by produceState<Result<List<AutoplaySong>>?>(null, session, local, retry) {
        value = null
        value = runCatching { viewModel.autoplayPreview(session, local) }
            .onFailure { if (it is CancellationException) throw it }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 12.dp)) {
        Text("Endless autoplay", style = MaterialTheme.typography.titleSmall)
        val songs = result?.getOrNull()
        when {
            result == null -> Text("Finding suggestions…")
            songs == null -> TextButton(onClick = { retry++ }) { Text("Suggestions unavailable · Retry") }
            songs.isEmpty() -> Text("No more suggestions", style = MaterialTheme.typography.bodySmall)
            else -> Column(if (songs.size <= 4) Modifier else Modifier
                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                .drawWithContent {
                    drawContent()
                    drawRect(Brush.verticalGradient(0.55f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
                }) {
                songs.take(4).forEach { song ->
                    Row(
                        Modifier.fillMaxWidth().padding(vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        CoverArt(model = inlineCoverModel(song.cover), contentDescription = null,
                            seed = song.title, modifier = Modifier.size(40.dp))
                        Column(Modifier.weight(1f)) {
                            Text(song.title, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium)
                            Text(song.artist, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        Text(formatClockDuration(song.durationMs), style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
    }
}

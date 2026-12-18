package com.ferrotune.core.designsystem.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MusicNote
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/** Height of a [TrackRow], for skeletons and scroll math. */
val TrackRowHeight = 56.dp

/** Height of a [TrackRow] with a details line. */
val TrackRowWithDetailsHeight = 70.dp

/**
 * Touch variant of the web `SongRow`/`MediaRow`: an optional index column
 * (track number, now-playing bars, or the selection checkbox), a 40dp cover,
 * title and muted subtitle, and right-aligned metadata such as the duration.
 * Long-pressing opens the action sheet; the current track is tinted and
 * highlighted like the web row.
 *
 * With [onPlay] (song rows, where playing replaces the queue) only the index
 * and cover column or a double tap plays, like the web row on touch, so stray
 * taps can't replace the queue; a single tap elsewhere fades a play hint in
 * over the cover. Without it (or while selecting) a tap anywhere is [onClick].
 * A row that shows neither index nor cover plays on a single tap.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun TrackRow(
    title: String,
    subtitle: String?,
    coverModel: Any?,
    coverSeed: String,
    modifier: Modifier = Modifier,
    onClick: () -> Unit = {},
    onPlay: (() -> Unit)? = null,
    onLongClick: (() -> Unit)? = null,
    index: Int? = null,
    showIndexColumn: Boolean = index != null,
    isCurrent: Boolean = false,
    isPlaying: Boolean = false,
    showCover: Boolean = true,
    coverShape: Shape = RoundedCornerShape(4.dp),
    coverPlaceholder: ImageVector = Icons.Filled.MusicNote,
    duration: String? = null,
    selectionActive: Boolean = false,
    selected: Boolean = false,
    dimmed: Boolean = false,
    details: String? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val colors = MaterialTheme.colorScheme
    val background = when {
        selected -> colors.primary.copy(alpha = 0.15f)
        isCurrent -> colors.surfaceContainerHighest.copy(alpha = 0.3f)
        else -> Color.Transparent
    }
    val hint = rememberPlayHintState()
    val haptics = LocalHapticFeedback.current
    val showIndex = showIndexColumn || selectionActive
    val hasLead = showIndex || showCover
    val play = onPlay?.takeIf { !selectionActive }
    val playNow: () -> Unit = {
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        play?.invoke()
    }
    val rowClick: () -> Unit = when {
        play == null -> onClick
        hasLead -> hint::show
        else -> playNow
    }
    Row(
        modifier = modifier
            .fillMaxWidth()
            .height(if (details.isNullOrBlank()) TrackRowHeight else TrackRowWithDetailsHeight)
            .background(background)
            .combinedClickable(
                onClick = rowClick,
                onLongClick = onLongClick,
                onDoubleClick = if (play != null && hasLead) playNow else null,
            )
            .alpha(if (dimmed) 0.45f else 1f),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        // Web rows draw a 2dp primary left border on selected rows.
        Box(
            modifier = Modifier
                .width(2.dp)
                .fillMaxHeight()
                .background(if (selected) colors.primary else Color.Transparent),
        )
        Row(
            modifier = Modifier
                .weight(1f)
                .padding(start = if (hasLead) 0.dp else 14.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (hasLead) {
                // The play zone spans the row's height from its start edge to the
                // end of the cover, a much bigger target than the 40dp cover.
                Row(
                    modifier = Modifier
                        .fillMaxHeight()
                        .then(
                            if (play != null) {
                                Modifier.playZone(hint, onPlay = playNow, onLongClick = onLongClick)
                            } else {
                                Modifier
                            },
                        )
                        .padding(start = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(14.dp),
                ) {
                    if (showIndex) {
                        Box(modifier = Modifier.size(28.dp), contentAlignment = Alignment.Center) {
                            val hintOnIndex = !showCover && hint.isVisible
                            when {
                                selectionActive -> Checkbox(
                                    checked = selected,
                                    onCheckedChange = null,
                                    modifier = Modifier.size(20.dp),
                                )

                                isCurrent -> NowPlayingBars(
                                    isAnimating = isPlaying,
                                    modifier = Modifier.alpha(if (hintOnIndex) 0f else 1f),
                                )

                                index != null -> Text(
                                    text = index.toString(),
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = colors.onSurfaceVariant,
                                    textAlign = TextAlign.Center,
                                    maxLines = 1,
                                    modifier = Modifier.alpha(if (hintOnIndex) 0f else 1f),
                                )
                            }
                            if (!showCover) {
                                PlayHintOverlay(hint, shape = null, iconTint = colors.primary)
                            }
                        }
                    }
                    if (showCover) {
                        Box(modifier = Modifier.size(40.dp)) {
                            CoverArt(
                                model = coverModel,
                                contentDescription = null,
                                seed = coverSeed,
                                shape = coverShape,
                                placeholder = coverPlaceholder,
                                modifier = Modifier.size(40.dp),
                            )
                            PlayHintOverlay(hint, shape = coverShape)
                        }
                    }
                }
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = if (isCurrent) colors.primary else colors.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                if (!details.isNullOrBlank()) {
                    Text(
                        text = details,
                        style = MaterialTheme.typography.labelSmall,
                        color = colors.onSurfaceVariant.copy(alpha = 0.8f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            trailing?.invoke(this)
            if (duration != null) {
                Text(
                    text = duration,
                    style = MaterialTheme.typography.bodyMedium.copy(
                        fontFeatureSettings = "tnum",
                        fontSize = 13.sp,
                    ),
                    color = colors.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }
    }
}

/** Reserve the same trailing touch target for a track and its column header. */
@Composable
fun TrackWithAction(action: @Composable () -> Unit = {}, content: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { content() }
        Box(Modifier.width(48.dp), contentAlignment = Alignment.Center) { action() }
    }
}

/** Web track-list column header: "#", "Title", "Time" over a divider. */
@Composable
fun TrackListHeader(modifier: Modifier = Modifier, showIndex: Boolean = true, showTime: Boolean = true) {
    val muted = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (showIndex) {
                Text("#", style = MaterialTheme.typography.labelMedium, color = muted, textAlign = TextAlign.Center, modifier = Modifier.width(28.dp))
            }
            Text("Title", style = MaterialTheme.typography.labelMedium, color = muted, modifier = Modifier.weight(1f))
            if (showTime) {
                Text("Time", style = MaterialTheme.typography.labelMedium, color = muted)
            }
        }
        androidx.compose.material3.HorizontalDivider(
            modifier = Modifier.padding(horizontal = 16.dp),
            color = MaterialTheme.colorScheme.outline,
        )
    }
}

/** Web "Disc N" label with a trailing rule, above the disc's first track. */
@Composable
fun TrackGroupHeader(text: String, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        androidx.compose.material3.HorizontalDivider(
            modifier = Modifier.weight(1f),
            color = MaterialTheme.colorScheme.outline,
        )
    }
}

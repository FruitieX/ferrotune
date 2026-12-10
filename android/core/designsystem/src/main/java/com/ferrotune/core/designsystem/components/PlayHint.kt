package com.ferrotune.core.designsystem.components

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

/** Test tag of a song row's play zone (index/now-playing and cover column). */
const val PLAY_ZONE_TAG = "play-zone"

/** How long the play hint stays fully visible before it fades out. */
const val PLAY_HINT_HOLD_MS = 900L

/**
 * Song rows play only from their cover (and index) column or a double tap, so
 * a stray tap can't replace the queue (web `MediaRow` on touch). A single tap
 * elsewhere calls [show], which fades a play button in over the cover to point
 * at where playback starts, then fades it out again.
 */
@Stable
class PlayHintState internal constructor() {
    internal val alpha = Animatable(0f)
    internal val pressAlpha = Animatable(0f)
    internal var requests by mutableIntStateOf(0)

    /** Presses on the play zone (see [playZone]). */
    val interactionSource = MutableInteractionSource()

    /** How visible the hint is: after a tap elsewhere, or while the play zone is pressed. */
    internal val visibility: Float get() = maxOf(alpha.value, pressAlpha.value)

    /** Whether the hint is (partly) visible; for tests and semantics. */
    val isVisible: Boolean get() = visibility > 0f

    fun show() {
        requests++
    }
}

@Composable
fun rememberPlayHintState(): PlayHintState {
    val state = remember { PlayHintState() }
    // Each request restarts the effect, so repeated taps keep the hint up.
    LaunchedEffect(state, state.requests) {
        if (state.requests == 0) return@LaunchedEffect
        state.alpha.animateTo(1f, tween(durationMillis = 150))
        delay(PLAY_HINT_HOLD_MS)
        state.alpha.animateTo(0f, tween(durationMillis = 350))
    }
    val pressed by state.interactionSource.collectIsPressedAsState()
    LaunchedEffect(state, pressed) {
        state.pressAlpha.animateTo(
            if (pressed) 1f else 0f,
            tween(durationMillis = if (pressed) 60 else 250),
        )
    }
    return state
}

/**
 * The play zone's tap target. It draws no ripple: a ripple fills the zone as a
 * hard-edged block across the row (and past rounded card corners). The cover
 * dims under the play button while pressed instead, like the web cover's
 * `active:brightness-75`.
 */
fun Modifier.playZone(state: PlayHintState, onPlay: () -> Unit, onLongClick: (() -> Unit)?): Modifier =
    combinedClickable(
        interactionSource = state.interactionSource,
        indication = null,
        onClickLabel = "Play",
        onClick = onPlay,
        onLongClick = onLongClick,
    ).testTag(PLAY_ZONE_TAG)

/**
 * The hint itself: a dimmed play button filling its parent (the cover), or
 * with [shape] null a bare play icon in [iconTint] (an index column).
 */
@Composable
fun BoxScope.PlayHintOverlay(
    state: PlayHintState,
    shape: Shape?,
    iconTint: Color = Color.White,
    iconSize: Dp = 22.dp,
) {
    if (!state.isVisible) return
    Box(
        modifier = Modifier
            .matchParentSize()
            .graphicsLayer { alpha = state.visibility }
            .then(
                if (shape != null) {
                    Modifier.clip(shape).background(Color.Black.copy(alpha = 0.45f))
                } else {
                    Modifier
                },
            ),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            imageVector = Icons.Filled.PlayArrow,
            contentDescription = null,
            tint = iconTint,
            modifier = Modifier.size(iconSize),
        )
    }
}

package com.ferrotune.feature.player

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** Deltas are synchronous. No queued snap can cancel the release animation. */
internal class QueueSlide(private val scope: CoroutineScope) {
    var progress by mutableFloatStateOf(0f)
        private set
    var width = 0
    private var animation: Job? = null

    fun drag(delta: Float) {
        animation?.cancel()
        if (width > 0) progress = (progress - delta / width).coerceIn(0f, 1f)
    }

    fun open() = settle(1f, 320) {}
    fun close(dismiss: () -> Unit) = settle(0f, 250, dismiss)

    fun release(velocity: Float, threshold: Float, dismiss: () -> Unit) {
        if (progress < 0.7f || velocity > threshold) close(dismiss)
        else settle(1f, 200) {}
    }

    private fun settle(target: Float, millis: Int, done: () -> Unit) {
        animation?.cancel()
        animation = scope.launch {
            animate(progress, target, animationSpec = tween(millis)) { value, _ -> progress = value }
            done()
        }
    }
}

@Composable
internal fun Modifier.queueSlide(slide: QueueSlide, dismiss: () -> Unit): Modifier {
    val threshold = with(LocalDensity.current) { 800.dp.toPx() }
    return onSizeChanged { slide.width = it.width }
        .graphicsLayer { translationX = (1f - slide.progress) * size.width }
        .draggable(
            orientation = Orientation.Horizontal,
            state = rememberDraggableState(slide::drag),
            onDragStopped = { velocity -> slide.release(velocity, threshold, dismiss) },
        )
}

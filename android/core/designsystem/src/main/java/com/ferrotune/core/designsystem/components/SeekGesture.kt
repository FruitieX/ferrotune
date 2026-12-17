package com.ferrotune.core.designsystem.components

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import kotlin.math.abs

internal fun seekFraction(start: Float, x: Float, width: Int, fine: Boolean): Float {
    if (width <= 0) return 0f
    val target = if (fine) start + (x - start) / 10f else x
    return (target / width).coerceIn(0f, 1f)
}

/** A stationary hold enables tenth-speed scrubbing. Commit only on release. */
@Composable
fun Modifier.seekGesture(
    trackKey: Any?,
    onPreview: (Float?, Boolean) -> Unit,
    onSeek: (Float) -> Unit,
): Modifier {
    val preview by rememberUpdatedState(onPreview)
    val commit by rememberUpdatedState(onSeek)
    val haptics = LocalHapticFeedback.current
    return pointerInput(trackKey) {
        awaitEachGesture {
            val down = awaitFirstDown()
            down.consume()
            val start = down.position.x
            var fine = false
            var waiting = true
            try {
                preview(seekFraction(start, start, size.width, false), false)
                while (true) {
                    val event = if (waiting) {
                        val left = viewConfiguration.longPressTimeoutMillis - (android.os.SystemClock.uptimeMillis() - down.uptimeMillis)
                        withTimeoutOrNull(left.coerceAtLeast(1L)) { awaitPointerEvent() }
                    } else awaitPointerEvent()
                    if (event == null) {
                        waiting = false
                        fine = true
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        preview(seekFraction(start, start, size.width, true), true)
                        continue
                    }
                    val change = event.changes.singleOrNull() ?: break
                    if (change.id != down.id || change.isConsumed) break
                    val x = change.position.x
                    if (abs(x - start) > viewConfiguration.touchSlop) waiting = false
                    val value = seekFraction(start, x, size.width, fine)
                    change.consume()
                    if (!change.pressed) {
                        commit(value)
                        break
                    }
                    preview(value, fine)
                }
            } finally {
                preview(null, false)
            }
        }
    }
}

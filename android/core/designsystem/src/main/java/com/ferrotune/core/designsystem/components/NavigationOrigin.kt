package com.ferrotune.core.designsystem.components

import android.os.SystemClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.lerp
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.util.lerp

/**
 * Where each screen was opened from: a tile records its bounds when tapped
 * ([rememberNavigationOrigin]), the screen it opens claims them, and leaving
 * that screen shrinks it back into the tile (container transform). Screens
 * opened any other way have no origin and use the ordinary transition.
 */
class NavigationOrigins {
    private var pending: Rect? = null
    private var pendingAt = 0L
    private val byEntry = object : LinkedHashMap<String, Rect>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Rect>?) = size > MAX_ENTRIES
    }

    fun record(bounds: Rect) {
        pending = bounds
        pendingAt = SystemClock.uptimeMillis()
    }

    /**
     * Gives [entryId] the tile tapped just before it opened. Repeat calls for
     * the same entry return its origin; a stale tap (one that opened nothing,
     * e.g. a folder in place) is never claimed.
     */
    fun claim(entryId: String): Rect? {
        byEntry[entryId]?.let { return it }
        val bounds = pending ?: return null
        pending = null
        if (SystemClock.uptimeMillis() - pendingAt > CLAIM_WINDOW_MS) return null
        byEntry[entryId] = bounds
        return bounds
    }

    fun originOf(entryId: String): Rect? = byEntry[entryId]

    private val popping = mutableSetOf<String>()

    /**
     * Whether [entryId] is leaving by a pop (back), the only exit that
     * shrinks into the tile; set from the nav host's pop/forward transitions.
     */
    fun setPopping(entryId: String, isPop: Boolean) {
        if (isPop) popping += entryId else popping -= entryId
    }

    fun isPopping(entryId: String): Boolean = entryId in popping

    private companion object {
        const val CLAIM_WINDOW_MS = 1_000L
        const val MAX_ENTRIES = 64
    }
}

val LocalNavigationOrigins = staticCompositionLocalOf<NavigationOrigins?> { null }

/** Tracks a tile's bounds; call [record] in its click handler before navigating. */
class NavigationOriginRecorder internal constructor(private val origins: NavigationOrigins?) {
    private var coordinates: LayoutCoordinates? = null

    val modifier: Modifier = Modifier.onGloballyPositioned { coordinates = it }

    fun record() {
        val bounds = coordinates?.takeIf { it.isAttached }?.boundsInRoot() ?: return
        if (bounds.width > 0f && bounds.height > 0f) origins?.record(bounds)
    }
}

@Composable
fun rememberNavigationOrigin(): NavigationOriginRecorder {
    val origins = LocalNavigationOrigins.current
    return remember(origins) { NavigationOriginRecorder(origins) }
}

/**
 * How a screen filling [frame] is drawn while it shrinks into [origin]
 * ([progress] 0 = full screen, 1 = the tile): scaled uniformly to the tile's
 * width from its top-left corner, clipped to the tile's aspect ratio, and
 * faded out at the end so the tile underneath shows through. Lengths are in
 * the screen's own (unscaled) coordinates, as a graphics layer takes them.
 */
data class OriginTransform(
    val scale: Float,
    val translationX: Float,
    val translationY: Float,
    val clipHeight: Float,
    val cornerRadius: Float,
    val alpha: Float,
)

fun originTransform(
    frame: Rect,
    origin: Rect,
    progress: Float,
    peakCornerPx: Float,
    originCornerPx: Float,
): OriginTransform {
    val p = progress.coerceIn(0f, 1f)
    val box = lerp(frame, origin, p)
    val scale = (box.width / frame.width).coerceAtLeast(0.01f)
    // Corners round in quickly, then settle on the tile's own radius.
    val corner = lerp(minOf(peakCornerPx, peakCornerPx * p * 6f), originCornerPx, p)
    return OriginTransform(
        scale = scale,
        translationX = box.left - frame.left,
        translationY = box.top - frame.top,
        clipHeight = box.height / scale,
        cornerRadius = corner / scale,
        alpha = 1f - ((p - FADE_START) / (1f - FADE_START)).coerceIn(0f, 1f),
    )
}

private const val FADE_START = 0.65f

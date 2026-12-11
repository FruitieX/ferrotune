package com.ferrotune.core.designsystem.components

import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertEquals
import org.junit.Test

class NavigationOriginTest {
    private val frame = Rect(0f, 100f, 1000f, 2100f)
    private val tile = Rect(400f, 600f, 700f, 1000f)

    @Test
    fun startsAsTheFullScreen() {
        val t = originTransform(frame, tile, 0f, peakCornerPx = 80f, originCornerPx = 20f)
        assertEquals(1f, t.scale, 0.0001f)
        assertEquals(0f, t.translationX, 0.0001f)
        assertEquals(0f, t.translationY, 0.0001f)
        assertEquals(2000f, t.clipHeight, 0.0001f)
        assertEquals(0f, t.cornerRadius, 0.0001f)
        assertEquals(1f, t.alpha, 0.0001f)
    }

    @Test
    fun endsExactlyOnTheTile() {
        val t = originTransform(frame, tile, 1f, peakCornerPx = 80f, originCornerPx = 20f)
        // Drawn from the frame's top-left corner, scaled to the tile's width.
        assertEquals(0.3f, t.scale, 0.0001f)
        assertEquals(400f, frame.left + t.translationX, 0.0001f)
        assertEquals(600f, frame.top + t.translationY, 0.0001f)
        // The clip, once scaled, is the tile's height and corner radius.
        assertEquals(400f, t.clipHeight * t.scale, 0.01f)
        assertEquals(20f, t.cornerRadius * t.scale, 0.01f)
        assertEquals(0f, t.alpha, 0.0001f)
    }

    @Test
    fun staysOpaqueUntilLateInTheShrink() {
        assertEquals(1f, originTransform(frame, tile, 0.6f, 80f, 20f).alpha, 0.0001f)
        val late = originTransform(frame, tile, 0.85f, 80f, 20f).alpha
        assertEquals(true, late in 0.01f..0.99f)
    }
}

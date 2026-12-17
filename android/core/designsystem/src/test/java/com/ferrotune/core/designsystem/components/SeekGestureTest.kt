package com.ferrotune.core.designsystem.components

import org.junit.Assert.assertEquals
import org.junit.Test

class SeekGestureTest {
    @Test fun holdKeepsAnchorAndScalesMovement() {
        assertEquals(0.9f, seekFraction(50f, 90f, 100, false), 0.0001f)
        assertEquals(0.54f, seekFraction(50f, 90f, 100, true), 0.0001f)
        assertEquals(0.46f, seekFraction(50f, 10f, 100, true), 0.0001f)
        assertEquals(0f, seekFraction(0f, -100f, 100, true), 0f)
        assertEquals(1f, seekFraction(100f, 200f, 100, true), 0f)
    }
}

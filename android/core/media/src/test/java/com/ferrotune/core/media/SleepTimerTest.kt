package com.ferrotune.core.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SleepTimerTest {
    @Test fun deadlineUsesElapsedTimeAndNeverGoesNegative() {
        val deadline = SleepTimer.Deadline(310_000)
        assertEquals(300_000L, deadline.remainingMs(10_000))
        assertEquals(0L, deadline.remainingMs(310_000))
        assertEquals(0L, deadline.remainingMs(360_000))
    }

    @Test fun trackAndAlbumRespectQueueBoundaries() {
        assertTrue(SleepTimer.Track.stopsAfterItem("a", "a", false))
        assertFalse(SleepTimer.Album.stopsAfterItem("a", "a", false))
        assertTrue(SleepTimer.Album.stopsAfterItem("a", "b", false))
        assertTrue(SleepTimer.Album.stopsAfterItem("a", null, false))
        assertTrue(SleepTimer.Album.stopsAfterItem("a", "a", true))
        assertFalse(SleepTimer.Deadline(100).stopsAfterItem("a", "b", false))
        assertFalse(null.stopsAfterItem("a", null, false))
    }
}

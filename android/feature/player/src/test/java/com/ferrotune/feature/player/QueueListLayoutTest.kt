package com.ferrotune.feature.player

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class QueueListLayoutTest {

    @Test
    fun `played songs fold away and the list starts after the playing track`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, historyExpanded = false)

        assertEquals(4, layout.firstShown)
        assertEquals(3, layout.playedCount)
        // The "Played" toggle is list item 0.
        assertEquals(1, layout.headerItems)
        assertEquals(6, layout.entryRows)
        assertEquals(4, layout.positionOf(1))
        assertEquals(1, layout.listIndexOf(4))
    }

    @Test
    fun `expanding shows the whole queue below the toggle`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, historyExpanded = true)

        assertEquals(0, layout.firstShown)
        assertEquals(10, layout.entryRows)
        assertEquals(0, layout.positionOf(1))
        assertEquals(4, layout.listIndexOf(3))
    }

    @Test
    fun `without played songs there is no toggle`() {
        val first = queueListLayout(itemCount = 5, currentIndex = 0, historyExpanded = true)
        assertEquals(1, first.firstShown)
        assertEquals(0, first.headerItems)
        assertEquals(1, first.positionOf(0))

        val unknown = queueListLayout(itemCount = 5, currentIndex = -1, historyExpanded = false)
        assertEquals(0, unknown.firstShown)
        assertEquals(5, unknown.entryRows)
    }

    @Test
    fun `sections start after the playing track`() {
        assertEquals(QueueSection.UP_NEXT, queueSectionAt(3, currentIndex = 2, upNextCount = 2, itemCount = 10))
        assertNull(queueSectionAt(4, currentIndex = 2, upNextCount = 2, itemCount = 10))
        assertEquals(QueueSection.SOURCE, queueSectionAt(5, currentIndex = 2, upNextCount = 2, itemCount = 10))
        // No up next: the source list starts right after the playing track.
        assertEquals(QueueSection.SOURCE, queueSectionAt(3, currentIndex = 2, upNextCount = 0, itemCount = 10))
        // Nothing after up next.
        assertNull(queueSectionAt(5, currentIndex = 2, upNextCount = 2, itemCount = 5))
        assertNull(queueSectionAt(0, currentIndex = -1, upNextCount = 0, itemCount = 5))
    }
}

package com.ferrotune.feature.player

import org.junit.Assert.assertEquals
import org.junit.Test

class QueueListLayoutTest {

    private fun QueueListLayout.sections() = headers.map { it.position to it.section }

    @Test
    fun `folded, the list starts after the playing track with up next and the source list`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, upNextCount = 2, historyExpanded = false)

        assertEquals(4, layout.firstShown)
        assertEquals(6, layout.entryRows)
        assertEquals(listOf(4 to QueueSection.UP_NEXT, 6 to QueueSection.SOURCE), layout.sections())
        // Items: [Up next] 4 5 [Next from] 6 7 8 9
        assertEquals(4, layout.positionOf(0))
        assertEquals(4, layout.positionOf(1))
        assertEquals(5, layout.positionOf(2))
        assertEquals(6, layout.positionOf(3))
        assertEquals(6, layout.positionOf(4))
        assertEquals(9, layout.positionOf(7))
        assertEquals(1, layout.listIndexOf(4))
        assertEquals(4, layout.listIndexOf(6))
        assertEquals(3, layout.headerIndexOf(6))
        assertEquals(5, layout.headerIndexOf(7))
    }

    @Test
    fun `expanded history shares a single toggle above all preceding tracks`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, upNextCount = 0, historyExpanded = true)
        assertEquals(0, layout.firstShown)
        assertEquals(listOf(3 to QueueSection.NOW_PLAYING, 4 to QueueSection.SOURCE), layout.sections())
        assertEquals(0, layout.listIndexOf(0))
        assertEquals(1, layout.listIndexOf(1))
        assertEquals(4, layout.listIndexOf(3))
        assertEquals(3, layout.headerIndexOf(3))
        assertEquals(3, layout.positionOf(4))
        assertEquals(4, layout.positionOf(6))
        assertEquals(0, layout.scrollTargetFor(0))
    }

    @Test
    fun `nothing to fold at the first song or without a playing track`() {
        val first = queueListLayout(itemCount = 5, currentIndex = 0, upNextCount = 0, historyExpanded = true)
        assertEquals(1, first.firstShown)
        assertEquals(listOf(1 to QueueSection.SOURCE), first.sections())

        val last = queueListLayout(itemCount = 5, currentIndex = 4, upNextCount = 0, historyExpanded = false)
        assertEquals(0, last.entryRows)
        assertEquals(emptyList<Pair<Int, QueueSection>>(), last.sections())

        val unknown = queueListLayout(itemCount = 5, currentIndex = -1, upNextCount = 0, historyExpanded = false)
        assertEquals(0, unknown.firstShown)
        assertEquals(5, unknown.entryRows)
        assertEquals(2, unknown.positionOf(2))
    }
}

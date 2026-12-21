package com.ferrotune.feature.player

import org.junit.Assert.assertEquals
import org.junit.Test

class QueueListLayoutTest {

    private fun QueueListLayout.sections() = headers.map { it.position to it.section }

    @Test
    fun `folding history keeps the playing row available for reordering`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, upNextCount = 2, historyExpanded = false)

        assertEquals(3, layout.firstShown)
        assertEquals(7, layout.entryRows)
        assertEquals(
            listOf(3 to QueueSection.NOW_PLAYING, 4 to QueueSection.UP_NEXT, 6 to QueueSection.SOURCE),
            layout.sections(),
        )
        // Items: [Now playing] 3 [Up next] 4 5 [Next from] 6 7 8 9
        assertEquals(listOf(3, 3, 4, 4, 5, 6, 6, 7, 8, 9), (0..9).map(layout::positionOf))
        assertEquals(1, layout.listIndexOf(3))
        assertEquals(3, layout.listIndexOf(4))
        assertEquals(6, layout.listIndexOf(6))
        assertEquals(5, layout.headerIndexOf(6))
        assertEquals(7, layout.headerIndexOf(7))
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
    fun `first song is a drag source and target without a Played toggle`() {
        for (expanded in listOf(false, true)) {
            val first = queueListLayout(itemCount = 5, currentIndex = 0, upNextCount = 0, historyExpanded = expanded)
            assertEquals(0, first.firstShown)
            assertEquals(listOf(0 to QueueSection.NOW_PLAYING, 1 to QueueSection.SOURCE), first.sections())
            assertEquals(0, first.positionOf(1))
            assertEquals(1, first.positionOf(3))
            for (position in 0..4) assertEquals(position, first.positionOf(first.listIndexOf(position)))
        }
    }

    @Test
    fun `last song stays visible and an unknown position has no playing header`() {
        val last = queueListLayout(itemCount = 5, currentIndex = 4, upNextCount = 0, historyExpanded = false)
        assertEquals(1, last.entryRows)
        assertEquals(listOf(4 to QueueSection.NOW_PLAYING), last.sections())

        val unknown = queueListLayout(itemCount = 5, currentIndex = -1, upNextCount = 0, historyExpanded = false)
        assertEquals(0, unknown.firstShown)
        assertEquals(5, unknown.entryRows)
        assertEquals(2, unknown.positionOf(2))
    }
}

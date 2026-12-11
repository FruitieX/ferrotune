package com.ferrotune.feature.player

import org.junit.Assert.assertEquals
import org.junit.Test

class QueueListLayoutTest {

    private fun QueueListLayout.sections() = headers.map { it.position to it.section }

    @Test
    fun `folded, the list starts after the playing track with up next and the source list`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, historyStart = 1, upNextCount = 2, historyExpanded = false)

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
    fun `expanded, songs before the play-through and played songs get their own sections`() {
        val layout = queueListLayout(itemCount = 10, currentIndex = 3, historyStart = 1, upNextCount = 0, historyExpanded = true)

        assertEquals(0, layout.firstShown)
        assertEquals(
            listOf(
                0 to QueueSection.EARLIER,
                1 to QueueSection.PLAYED,
                3 to QueueSection.NOW_PLAYING,
                4 to QueueSection.SOURCE,
            ),
            layout.sections(),
        )
        // Items: [Earlier] 0 [Played] 1 2 [Now playing] 3 [Next from] 4 ...
        assertEquals(1, layout.listIndexOf(0))
        assertEquals(3, layout.listIndexOf(1))
        assertEquals(6, layout.listIndexOf(3))
        assertEquals(5, layout.headerIndexOf(3))
        assertEquals(3, layout.positionOf(6))
        assertEquals(4, layout.positionOf(8))
        // Scrolling to a section's first song shows its header; to a later
        // song, the row above it, which the sticky header covers.
        assertEquals(2, layout.scrollTargetFor(1))
        assertEquals(3, layout.scrollTargetFor(2))
        assertEquals(0, layout.scrollTargetFor(0))
    }

    @Test
    fun `a queue started at its first song has only played songs, one started halfway only earlier ones`() {
        val played = queueListLayout(itemCount = 5, currentIndex = 2, historyStart = 0, upNextCount = 0, historyExpanded = true)
        assertEquals(QueueSection.PLAYED, played.headers.first().section)

        val halfway = queueListLayout(itemCount = 5, currentIndex = 2, historyStart = 2, upNextCount = 0, historyExpanded = true)
        assertEquals(listOf(0 to QueueSection.EARLIER, 2 to QueueSection.NOW_PLAYING, 3 to QueueSection.SOURCE), halfway.sections())

        // A start past the playing track (it went back) counts as the track itself.
        val back = queueListLayout(itemCount = 5, currentIndex = 1, historyStart = 3, upNextCount = 0, historyExpanded = true)
        assertEquals(QueueSection.EARLIER, back.headers.first().section)
        assertEquals(QueueSection.NOW_PLAYING, back.headers[1].section)
    }

    @Test
    fun `nothing to fold at the first song or without a playing track`() {
        val first = queueListLayout(itemCount = 5, currentIndex = 0, historyStart = 0, upNextCount = 0, historyExpanded = true)
        assertEquals(1, first.firstShown)
        assertEquals(listOf(1 to QueueSection.SOURCE), first.sections())

        val last = queueListLayout(itemCount = 5, currentIndex = 4, historyStart = 0, upNextCount = 0, historyExpanded = false)
        assertEquals(0, last.entryRows)
        assertEquals(emptyList<Pair<Int, QueueSection>>(), last.sections())

        val unknown = queueListLayout(itemCount = 5, currentIndex = -1, historyStart = 0, upNextCount = 0, historyExpanded = false)
        assertEquals(0, unknown.firstShown)
        assertEquals(5, unknown.entryRows)
        assertEquals(2, unknown.positionOf(2))
    }
}

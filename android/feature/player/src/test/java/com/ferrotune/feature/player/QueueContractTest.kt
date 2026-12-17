package com.ferrotune.feature.player

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class QueueContractTest {
    private val cases = Json.decodeFromString<Map<String, List<Map<String, Int>>>>(
        requireNotNull(javaClass.getResourceAsStream("/layout.json")).bufferedReader().use { it.readText() },
    )

    @Test
    fun sharedHistory() {
        for (row in cases.getValue("history")) {
            val current = row.getValue("current")
            val start = row.getValue("start")
            val layout = queueListLayout(current + 1, current, start, 0, true)
            val headers = layout.headers.associate { it.section to it.position }
            assertEquals(if (start > 0) 0 else null, headers[QueueSection.EARLIER])
            val played = row.getValue("played").coerceAtMost(current)
            assertEquals(if (played > 0) current - played else null, headers[QueueSection.PLAYED])
        }
    }

    @Test
    fun sharedMoves() {
        for (row in cases.getValue("moves")) {
            val slot = upNextSlot(row.getValue("from"), row.getValue("to"), row.getValue("current"), row.getValue("upNext"))
            assertEquals(row.toString(), row.getValue("slot"), slot)
        }
        assertEquals("Up Next · #1", queueDropLabel(4, 1, 0, 0))
        assertEquals("Out of Up Next", queueDropLabel(1, 4, 0, 1))
        assertEquals("Move with Up Next", queueDropLabel(0, 4, 0, 1))
        assertEquals("No change", queueDropLabel(0, 1, 0, 1))
    }
}

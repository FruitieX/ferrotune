package com.ferrotune.core.media

import com.ferrotune.core.network.FerrotuneApiException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackRecoveryTest {
    private val tasks = mutableListOf<Runnable>()
    private val removed = mutableListOf<Runnable>()
    private val recovery = PlaybackRecovery({ task, _ -> tasks += task }, { removed += it })
    private val entry = PlaybackRecovery.Entry("a", 1, "media")
    private var current = entry
    private val positions = mutableListOf<Long>()

    private fun schedule(): Long {
        assertTrue(recovery.beginRetry(retryable = true, offline = false))
        return recovery.schedule(entry, 5000, { current }, { 0 }, { 6300 }, { positions += it })
    }

    @Test
    fun onlyRetryableStreamsSpendTheBudgetAndSuccessResetsIt() {
        assertFalse(recovery.beginRetry(retryable = true, offline = true))
        assertFalse(recovery.beginRetry(retryable = false, offline = false))
        repeat(5) { schedule() }
        assertFalse(recovery.beginRetry(retryable = true, offline = false))
        recovery.reset()
        assertTrue(recovery.beginRetry(retryable = true, offline = false))
        assertNull(recovery.pendingTrackId)
    }

    @Test
    fun retriesBackOffAndOnlyTheLatestCanResumeAtTheFurthestPosition() {
        assertEquals(listOf(1500L, 3000L, 6000L, 10000L, 10000L), List(5) { schedule() })
        assertEquals(tasks.dropLast(1), removed)
        tasks.forEach { it.run() }
        tasks.last().run()
        assertEquals(listOf(6300L), positions)
        assertNull(recovery.pendingTrackId)
        assertEquals(0L, PlaybackRecovery.resumePosition(-1, -3, -1))
        assertEquals(7000L, PlaybackRecovery.resumePosition(10, 7000, 5000))
    }

    @Test
    fun pauseOrChangedEntryRejectsEvenAnAlreadyDispatchedRetry() {
        schedule()
        recovery.cancel()
        tasks.last().run()
        for (replacement in listOf(entry.copy(index = 2), entry.copy(trackId = "b"), entry.copy(mediaId = "new"))) {
            schedule()
            current = replacement
            tasks.last().run()
        }
        assertTrue(positions.isEmpty())
    }

    @Test
    fun localFallbackIsLimitedToTransportTimeoutAndServerFailures() {
        for (code in listOf(0, 408, 503)) assertTrue(FerrotuneApiException(code, "").canUseDownloads())
        for (code in listOf(400, 401, 403, 404)) assertFalse(FerrotuneApiException(code, "").canUseDownloads())
    }

    @Test
    fun offlineShuffleRestoresTheSameOccurrenceWithoutServerAccess() {
        val entries = listOf("a", "b", "a").mapIndexed { index, id ->
            QueueWindowEntry("entry-$index", index, QueueSong(id, id, "", "", null, null, 10, null, null))
        }
        val order = OfflineOrder(GetQueueResponse(totalCount = 3, currentIndex = 2, positionMs = 0,
            isShuffled = false, repeatMode = "off", window = QueueWindow(0, entries)))
        val shuffled = order.reorder(true, 2, "all")
        assertEquals("entry-2", shuffled.window.songs.first().entryId)
        assertEquals(0, shuffled.currentIndex)
        val restored = order.reorder(false, 0, "all")
        assertEquals(2, restored.currentIndex)
        assertEquals(entries, restored.window.songs)
        assertEquals("all", restored.repeatMode)
    }
}

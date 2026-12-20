package com.ferrotune.core.media

import androidx.media3.common.C
import androidx.media3.common.Player
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.Executor

class PlaybackCoordinationTest {
    private val track = TrackInfo("a", "url", "title", "artist", "album", null, durationMs = 5_000)

    @Test
    fun newGainWaitsForPlaybackThreadAndCannotOverwriteNewerSettings() {
        val pending = ArrayDeque<() -> Unit>()
        var gain = 0f
        val changes = TrackGain({ pending.addLast(it) }, { gain = it })
        changes.update(-5f)
        changes.update(3f, afterSeek = true)
        assertEquals(-5f, gain, 0f)
        pending.removeFirst()()
        assertEquals(3f, gain, 0f)
        changes.update(6f, afterSeek = true)
        changes.update(-2f)
        pending.removeFirst()()
        assertEquals(-2f, gain, 0f)
    }

    @Test
    fun manualSeekSkipsOnlyTheInlineDuplicatePositionReport() {
        val coordination = PlaybackCoordinator()
        var reports = 0
        fun transition() { if (!coordination.sendingQueueJump) reports++ }
        coordination.seekForQueueJump { transition() }
        assertEquals(0, reports)
        transition()
        assertEquals(1, reports)
        runCatching { coordination.seekForQueueJump { error("seek failed") } }
        assertFalse(coordination.sendingQueueJump)
    }

    @Test
    fun restoringRouteDoesNotUndoANewerPause() {
        val coordination = PlaybackCoordinator()
        val intent = coordination.intent
        coordination.loseOutput()
        assertEquals(PlaybackCoordinator.Block.ROUTE, coordination.blockedBy(intent))
        coordination.pause()
        coordination.restoreOutput()
        assertEquals(PlaybackCoordinator.Block.PAUSED, coordination.blockedBy(intent))
        coordination.nextQueue()
        assertEquals(1, coordination.queueGeneration)
        assertNull(coordination.blockedBy(coordination.intent))
    }

    @Test
    fun handoffEndsClaimGraceAndClearsPreviousFollowerPosition() {
        var losses = 0
        val owner = PlaybackOwnership { losses++ }
        owner.claim("phone", 100)
        assertTrue(owner.ignoreSnapshot(false, 101, false))
        assertFalse(owner.ignoreSnapshot(false, 101, true))
        owner.applyOwner("desktop", "Desktop", false)
        owner.remote = RemotePlayback(true, 300, 150, 2)
        owner.takeOver("desktop")
        assertEquals("Desktop", owner.name)
        assertNotNull(owner.remote)
        assertFalse(owner.ignoreSnapshot(false, 200, false))
        owner.takeOver("ferrotune-cast:phone")
        assertTrue(owner.isCast)
        assertNull(owner.remote)
        owner.claim("phone", 300)
        assertTrue(owner.local)
        assertFalse(owner.isCast)
        owner.reset()
        assertNull(owner.claimedAt)
        assertFalse(owner.local)
        assertEquals(4, losses)
    }

    @Test
    fun delayedReportsKeepTheLatestMatchingIndexTrackAndPosition() {
        val tasks = ArrayDeque<Runnable>()
        val sent = mutableListOf<Any>()
        val sync = PlaybackQueueSync(Executor { tasks.add(it) }, { sent.add(it) }, { sent.add(it) }, { throw it })
        sync.position(1, 200)
        sync.heartbeat(1, 200, true, null)
        sync.position(2, 10)
        sync.heartbeat(2, 10, false, track)
        assertEquals(2, tasks.size)
        tasks.removeFirst().run()
        tasks.removeFirst().run()
        assertEquals(listOf(PlaybackQueueSync.Position(2, 10), PlaybackQueueSync.Heartbeat(2, 10, false, track)), sent)
    }

    @Test
    fun staleExecutorTasksCannotSendOrConsumeTheNewOwnersReports() {
        val tasks = ArrayDeque<Runnable>()
        val sent = mutableListOf<Int>()
        val sync = PlaybackQueueSync(Executor { tasks.add(it) }, { sent.add(it.index) }, { sent.add(it.index) }, { throw it })
        val owner = PlaybackOwnership(sync::clear)
        sync.position(1, 100)
        sync.heartbeat(1, 100, true, track)
        owner.takeOver("desktop")
        owner.claim("phone", 300)
        sync.position(3, 500)
        tasks.removeFirst().run()
        tasks.removeFirst().run()
        assertTrue(sent.isEmpty())
        tasks.removeFirst().run()
        assertEquals(listOf(3), sent)
    }

    @Test
    fun previousPrefetchCannotUnlockTheNewWindow() {
        val prefetch = QueuePrefetch()
        assertNull(prefetch.begin(0, 0, 0, 1, 1, 0))
        assertNull(prefetch.begin(6, 6, 10, 23, 100, 0))
        val first = prefetch.begin(0, 10, 5, 16, 100, 1)!!
        assertTrue(first.behind)
        val second = prefetch.begin(10, 0, 0, 11, 100, 2)!!
        assertTrue(second.ahead)
        assertFalse(prefetch.finish(first, 2))
        assertNull(prefetch.begin(10, 0, 0, 11, 100, 2))
        assertTrue(prefetch.finish(second, 2))
        assertFalse(prefetch.finish(second, 2))
    }

    @Test
    fun sessionTimelineUsesIndexedDuplicateAndClampsTranscodedSeeks() {
        val copy = track.copy(title = "Other entry")
        val session = SessionSnapshot(listOf(track, copy), track, 500, false, "all", true)
        assertSame(copy, session.resolveSessionTrack("a", 1))
        assertSame(track, session.resolveSessionTrack("a", 99))
        assertNull(session.resolveSessionTrack("missing", 1))
        assertEquals(Player.REPEAT_MODE_ALL, session.mediaSessionRepeatMode())
        assertEquals(500L, offsetSessionPositionMs(C.TIME_UNSET, 500, track))
        assertEquals(5_000L, offsetSessionPositionMs(4_800, 500, track))
    }
}

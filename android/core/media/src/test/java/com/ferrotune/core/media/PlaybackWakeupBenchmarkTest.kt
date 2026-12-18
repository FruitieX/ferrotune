package com.ferrotune.core.media

import java.util.PriorityQueue
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Virtual time measures scheduled work, independent of CPU speed and OS wakeup batching. */
class PlaybackWakeupBenchmarkTest {
    private data class Event(val at: Long, val task: Runnable)

    private val pending = PriorityQueue(compareBy(Event::at))
    private var now = 0L
    private var progress = 0
    private var watchdog = 0
    private val ticks = PlaybackTicks(
        post = { task, delay -> pending.add(Event(now + delay, task)) },
        remove = { task -> pending.removeAll { it.task === task } },
        progress = { progress++; true },
        watchdog = { watchdog++; true },
    )

    private fun advance(duration: Long) {
        val end = now + duration
        while (pending.isNotEmpty() && pending.peek()!!.at <= end) {
            val event = pending.remove()
            now = event.at
            event.task.run()
        }
        now = end
    }

    private fun keepAlivesPerHour(visible: Boolean, playing: Boolean): Long =
        if (shouldHoldSessionSse(true, visible, playing)) 3600L / FerrotuneApiClient.SSE_KEEP_ALIVE_SECS else 0L

    @Test
    fun playbackHourThenEightIdleHours() {
        repeat(100) {
            ticks.startProgress()
            ticks.startWatchdog()
        }
        advance(3_600_000)
        // The progress loop posts immediately on start.
        assertEquals(3_601, progress)
        assertEquals(1_200, watchdog)
        assertEquals(15L, keepAlivesPerHour(false, true))
        assertEquals(15L, keepAlivesPerHour(true, false))
        ticks.stopProgress()
        ticks.stopWatchdog()
        val before = progress + watchdog
        advance(8 * 3_600_000L)
        assertEquals(before, progress + watchdog)
        assertTrue(pending.isEmpty())
        assertEquals(0L, keepAlivesPerHour(false, false))
        println("Playback hour: progress=$progress watchdog=$watchdog. Idle eight hours: zero recurring callbacks.")
    }

    @Test
    fun stoppingDuringACallbackCannotRearmTheTimer() {
        lateinit var timer: PlaybackTicks
        timer = PlaybackTicks(
            post = { task, delay -> pending.add(Event(now + delay, task)) },
            remove = { task -> pending.removeAll { it.task === task } },
            progress = { progress++; timer.stopProgress(); true },
            watchdog = { false },
        )
        timer.startProgress()
        advance(60_000)
        assertEquals(1, progress)
        assertTrue(pending.isEmpty())
    }

    @Test
    fun stalledNetworkCoalescesTenThousandSeekEvents() {
        val work = ArrayDeque<Runnable>()
        var sends = 0
        val sync = PlaybackQueueSync(Executor { work.add(it) }, { sends++ }, { sends++ }, { throw it })
        repeat(10_000) {
            sync.position(5, it.toLong())
            sync.heartbeat(5, it.toLong(), true, null)
        }
        assertEquals(2, work.size)
        work.forEach { it.run() }
        assertEquals(2, sends)
    }
}

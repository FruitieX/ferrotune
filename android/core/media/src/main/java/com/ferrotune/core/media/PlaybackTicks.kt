package com.ferrotune.core.media

/** Main-thread recurring work. A callback may synchronously pause or restart playback. */
internal class PlaybackTicks(
    post: (Runnable, Long) -> Unit,
    remove: (Runnable) -> Unit,
    progress: () -> Boolean,
    watchdog: () -> Boolean,
) {
    private val progressTask = Task(1_000L, post, remove, progress)
    private val watchdogTask = Task(3_000L, post, remove, watchdog)

    fun startProgress() = progressTask.start(0)
    fun startWatchdog() = watchdogTask.start()
    fun stopProgress() = progressTask.stop()
    fun stopWatchdog() = watchdogTask.stop()

    private class Task(
        private val interval: Long,
        private val post: (Runnable, Long) -> Unit,
        private val remove: (Runnable) -> Unit,
        private val sample: () -> Boolean,
    ) : Runnable {
        private var generation = 0

        fun start(delay: Long = interval) {
            stop()
            post(this, delay)
        }

        fun stop() {
            generation++
            remove(this)
        }

        override fun run() {
            val current = generation
            if (sample() && current == generation) post(this, interval)
        }
    }
}

package com.ferrotune.core.media

/** Only the latest retry can reload audio, and only for the same queue entry. */
internal class PlaybackRecovery(
    private val post: (Runnable, Long) -> Unit,
    private val remove: (Runnable) -> Unit,
) {
    data class Entry(val trackId: String, val index: Int, val mediaId: String?)

    var attempts = 0
        private set
    val exhausted get() = attempts >= MAX_RETRIES

    fun reset() {
        cancel()
        attempts = 0
    }

    fun beginRetry(retryable: Boolean, offline: Boolean): Boolean {
        if (!retryable || offline || exhausted) return false
        attempts++
        return true
    }

    private var pending: Runnable? = null
    var pendingTrackId: String? = null
        private set

    fun cancel() {
        pending?.let(remove)
        pending = null
        pendingTrackId = null
    }

    fun schedule(
        entry: Entry,
        positionMs: Long,
        current: () -> Entry?,
        livePosition: () -> Long,
        lastGoodPosition: () -> Long,
        reload: (Long) -> Unit,
    ): Long {
        cancel()
        val task = object : Runnable {
            override fun run() {
                if (pending !== this) return
                pending = null
                pendingTrackId = null
                val active = current() ?: return
                if (active.trackId != entry.trackId || active.index != entry.index) return
                if (entry.mediaId != null && active.mediaId != null && entry.mediaId != active.mediaId) return
                reload(resumePosition(positionMs, livePosition(), lastGoodPosition()))
            }
        }
        pending = task
        pendingTrackId = entry.trackId
        val delay = minOf(10_000L, 1_500L shl (attempts.coerceIn(1, 5) - 1))
        post(task, delay)
        return delay
    }

    companion object {
        const val MAX_RETRIES = 5
        fun resumePosition(error: Long, live: Long, lastGood: Long) = maxOf(0L, error, live, lastGood)
    }
}

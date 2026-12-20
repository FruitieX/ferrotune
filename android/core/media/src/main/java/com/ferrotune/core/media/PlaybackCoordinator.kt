package com.ferrotune.core.media

/** Main-thread playback intent and asynchronous queue load ordering. */
internal class PlaybackCoordinator {
    var intent = 0
        private set
    var queueGeneration = 0
        private set
    var outputLost = false
        private set

    // A queue tap already sends a position edit to reconcile Up Next.
    // Suppress only the duplicate report from ExoPlayer's inline seek callback.
    var sendingQueueJump = false
        private set

    fun seekForQueueJump(seek: () -> Unit) {
        sendingQueueJump = true
        try {
            seek()
        } finally {
            sendingQueueJump = false
        }
    }

    fun nextQueue() { queueGeneration++ }
    fun pause() { intent++ }
    fun loseOutput() { outputLost = true }
    fun restoreOutput() { outputLost = false }

    enum class Block(val event: String, val description: String) {
        PAUSED("auto_play_suppressed_newer_pause", "a newer pause intent"),
        ROUTE("auto_play_suppressed_audio_output_loss", "audio-output loss"),
    }

    fun blockedBy(requestIntent: Int): Block? = when {
        requestIntent != intent -> Block.PAUSED
        outputLost -> Block.ROUTE
        else -> null
    }
}

/**
 * A manual seek changes the public timeline while outgoing PCM can still be
 * processed. Queue the new gain behind the seek on the playback thread.
 * Later settings changes supersede any gain still waiting for delivery.
 */
internal class TrackGain(
    private val enqueue: (() -> Unit) -> Unit,
    private val applyGain: (Float) -> Unit,
) {
    private var revision = 0L

    @Synchronized
    fun update(db: Float, afterSeek: Boolean = false) {
        val requested = ++revision
        if (afterSeek) {
            enqueue {
                synchronized(this) {
                    if (revision == requested) applyGain(db)
                }
            }
        } else {
            applyGain(db)
        }
    }
}

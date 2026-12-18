package com.ferrotune.core.media

/** Main-thread playback intent and asynchronous queue load ordering. */
internal class PlaybackCoordinator {
    var intent = 0
        private set
    var queueGeneration = 0
        private set
    var outputLost = false
        private set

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

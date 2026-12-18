package com.ferrotune.core.media

/**
 * Decides whether an SSE queue refresh should keep playback running.
 *
 * A queue start is delivered through two paths: the explicit native queue
 * invalidation and the server's QueueChanged event. If audio focus was lost,
 * ExoPlayer reports playWhenReady=false while the explicit invalidation is
 * still in flight. The explicit request must win over that paused snapshot.
 */
internal object QueuePlaybackIntent {
    fun shouldContinuePlayback(
        explicitPlayPending: Boolean,
        playWhenReady: Boolean,
        isPlaying: Boolean,
    ): Boolean = explicitPlayPending || playWhenReady || isPlaying
}


/** Explicit Next bypasses repeat-one. Natural repeat-one stays in the player. */
internal data class QueueAdvance(val index: Int, val reshuffle: Boolean)

internal fun skipNext(current: Int, total: Int, repeat: String, shuffle: Boolean): QueueAdvance? = when {
    total <= 0 -> null
    current + 1 < total -> QueueAdvance(current + 1, false)
    repeat == "all" -> QueueAdvance(0, shuffle)
    else -> null
}

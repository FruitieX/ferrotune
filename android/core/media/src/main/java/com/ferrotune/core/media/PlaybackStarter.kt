package com.ferrotune.core.media

import com.ferrotune.core.network.generated.QueueSourceRequest
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow

data class QueueUndo(val sessionId: String, val token: String, val message: String)

/** A transient action, never replayed after switching accounts. */
class QueueUndoActions {
    private val pending = MutableSharedFlow<QueueUndo>(extraBufferCapacity = 1, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    val actions = pending.asSharedFlow()

    fun offer(sessionId: String, token: String, message: String) {
        pending.tryEmit(QueueUndo(sessionId, token, message))
    }
}

/** Where newly added queue entries land relative to the current track. */
enum class QueueAddPosition {
    NEXT,
    END,
}

/**
 * Songs to append to the active queue, either as explicit ids or as collection
 * descriptors the server materializes.
 */
data class QueueAddSpec(
    val songIds: List<String> = emptyList(),
    val sources: List<QueueSourceRequest> = emptyList(),
)

/**
 * Playback start surface used by UI features. Implemented by
 * [PlaybackSessionStarter]; extracted so ViewModels can be unit tested with a
 * fake.
 */
interface PlaybackStarter {
    val queueUndo: QueueUndoActions
    suspend fun undoQueue(edit: QueueUndo)

    suspend fun startQueue(spec: QueueStartSpec)

    /** Reattaches to the server session and loads its queue paused; see [PlaybackSessionStarter.restoreSession]. */
    suspend fun restoreSession(): Boolean

    suspend fun addToQueue(spec: QueueAddSpec, position: QueueAddPosition)

    suspend fun startRandomQueue(size: Int = 50)

    suspend fun startSongRadio(
        seedSongId: String,
        sourceName: String? = null,
        startSongId: String? = null,
    )

    suspend fun startAlbum(
        albumId: String,
        sourceName: String? = null,
        startSongId: String? = null,
    )


    suspend fun startArtist(
        artistId: String,
        sourceName: String? = null,
        startSongId: String? = null,
    )

    suspend fun playAtIndex(index: Int)

    /**
     * Makes the player pick up a queue edit this app just made (move,
     * remove, clear) instead of waiting for the server's queue event.
     */
    suspend fun refreshQueue()

    /**
     * Turns server-side queue shuffle on or off, like the player's shuffle
     * button. With [reshuffle] an already shuffled queue is shuffled again.
     */
    suspend fun setShuffle(enabled: Boolean, reshuffle: Boolean = false)

    /** Sets the queue's repeat mode (`off`, `all`, `one`), like the player's repeat button. */
    suspend fun setRepeatMode(mode: String)

    suspend fun startOfflineQueue(
        response: GetQueueResponse,
        playWhenReady: Boolean = true,
    )

    val state: StateFlow<PlaybackState>
    val endlessAutoplay: kotlinx.coroutines.flow.Flow<Boolean>

    /** Web "Apply search terms to queues" (default on); see [PlaybackSettingsRepository.applySearchTermsToQueue]. */
    suspend fun appliesSearchTermsToQueue(): Boolean
}

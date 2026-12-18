package com.ferrotune.core.media

import kotlinx.coroutines.flow.Flow

/**
 * Supplies a locally materialized queue when the server is unreachable.
 * Implemented by the downloads feature from persisted download metadata.
 */
interface OfflineQueueSource {
    val available: Flow<Set<String>>

    suspend fun offlineQueue(
        sourceType: String,
        sourceId: String?,
        startSongId: String?,
        songIds: List<String>? = null,
        shuffle: Boolean = false,
    ): GetQueueResponse?
}

/** Keep the original occurrence indices so duplicate songs survive shuffle and restore. */
internal class OfflineOrder(private val original: GetQueueResponse) {
    private var order = original.window.songs.indices.toList()

    fun reorder(shuffle: Boolean, current: Int, repeat: String): GetQueueResponse {
        val playing = order[current]
        order = if (shuffle) listOf(playing) + order.filterNot { it == playing }.shuffled()
            else original.window.songs.indices.toList()
        return original.copy(
            currentIndex = order.indexOf(playing),
            isShuffled = shuffle,
            repeatMode = repeat,
            window = QueueWindow(0, order.mapIndexed { index, old ->
                original.window.songs[old].copy(position = index)
            }),
        )
    }
}

package com.ferrotune.core.media

import kotlinx.coroutines.flow.Flow

/**
 * Supplies a locally materialized queue when the server is unreachable.
 * Implemented by the downloads feature from persisted download metadata.
 */
interface OfflineQueueSource {
    val available: Flow<Set<String>>

    /** Playable downloads outside the current queue, in suggested order. */
    suspend fun autoplayCandidates(exclude: Set<String>): GetQueueResponse? = null

    suspend fun offlineQueue(
        sourceType: String,
        sourceId: String?,
        startSongId: String?,
        songIds: List<String>? = null,
        shuffle: Boolean = false,
    ): GetQueueResponse?
}

/** Keep the original occurrence indices so duplicate songs survive shuffle and restore. */
internal class OfflineOrder(
    private var original: GetQueueResponse,
    val downloads: OfflineQueueSource? = null,
) {
    private var order = original.window.songs.indices.toList()

    fun initial(): GetQueueResponse = if (original.isShuffled && order.isNotEmpty())
        reorder(true, original.currentIndex, original.repeatMode) else original

    fun songIds(): Set<String> = original.window.songs.mapTo(mutableSetOf()) { it.song.id }

    fun extend(available: GetQueueResponse, shuffled: Boolean, through: List<String> = emptyList()): GetQueueResponse? {
        val existing = original.window.songs
        val seen = existing.mapTo(mutableSetOf()) { it.song.id }
        val additions = available.window.songs.asSequence()
            .filter { seen.add(it.song.id) }.take(through.size.coerceAtLeast(1)).toList()
        if (additions.isEmpty() || (through.isNotEmpty() && additions.map { it.song.id } != through)) return null
        val songs = existing + additions
        order = order + (existing.size until songs.size)
        original = original.copy(totalCount = songs.size, window = QueueWindow(0, songs))
        return original.copy(
            currentIndex = songs.lastIndex,
            positionMs = 0,
            isShuffled = shuffled,
            repeatMode = "off",
            window = QueueWindow(0, order.mapIndexed { index, old -> songs[old].copy(position = index) }),
        )
    }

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

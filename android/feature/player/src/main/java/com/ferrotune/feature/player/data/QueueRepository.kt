package com.ferrotune.feature.player.data

import com.ferrotune.core.network.FerrotuneApiProvider
import com.ferrotune.core.network.FerrotuneJson
import com.ferrotune.core.network.dto.MoveInQueueRequest
import com.ferrotune.core.network.dto.QueueParams
import com.ferrotune.core.network.dto.RepeatModeRequest
import com.ferrotune.core.network.dto.SessionParams
import com.ferrotune.core.network.dto.ShuffleRequest
import com.ferrotune.core.network.generated.GetQueueResponse
import com.ferrotune.core.network.generated.QueueToolsResponse
import com.ferrotune.core.network.generated.SongResponse
import com.ferrotune.core.network.toQueryMap
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.json.decodeFromJsonElement
import javax.inject.Inject
import javax.inject.Singleton

data class QueueEntry(
    val position: Long,
    val entryId: String,
    /** `source` or `upNext` (server `QueueSongEntry.origin`). */
    val origin: String,
    val song: SongResponse,
    /** Only the last row carries the non-editable tail of its page. */
    val autoplay: List<SongResponse>? = null,
)

data class QueueSnapshot(
    val totalCount: Int,
    val upNextCount: Int,
    val currentIndex: Int,
    /** Where this play-through started: rows from here to [currentIndex] were played, earlier ones never were. */
    val historyStart: Int,
    val isShuffled: Boolean,
    val repeatMode: String,
    val sourceName: String?,
    val offset: Int,
    val entries: List<QueueEntry>,
)

/**
 * Server-side queue reads and edits for the queue sheet. The engine keeps
 * playing; mutations land on the server queue and flow back through SSE.
 */
@Singleton
class QueueRepository @Inject constructor(
    private val apiProvider: FerrotuneApiProvider,
) {
    private val _upNextCount = MutableStateFlow(0)

    /** Number of up-next songs (the rows right after the current track), updated from every queue page load. */
    val upNextCount: StateFlow<Int> = _upNextCount.asStateFlow()

    private val _historyStart = MutableStateFlow(0)

    /** Queue position where this play-through started (see [QueueSnapshot.historyStart]), from every page load. */
    val historyStart: StateFlow<Int> = _historyStart.asStateFlow()

    /** Paged view of the whole queue for the queue sheet. */
    fun queuePages(sessionId: String, includeAutoplay: Boolean = false): QueuePagingSource =
        QueuePagingSource(apiProvider, sessionId, includeAutoplay = includeAutoplay) { snapshot ->
            _upNextCount.value = snapshot.upNextCount
            _historyStart.value = snapshot.historyStart
        }

    suspend fun tools(sessionId: String, query: String, offset: Int): QueueToolsResponse =
        apiProvider.requireApi().queueTools(
            mapOf("sessionId" to sessionId, "query" to query, "offset" to offset.toString()),
        )

    suspend fun savePlaylist(sessionId: String, name: String, scope: String): Int =
        apiProvider.requireApi().saveQueuePlaylist(
            mapOf("sessionId" to sessionId, "name" to name.trim(), "scope" to scope),
        ).matchedCount

    suspend fun removeEntry(sessionId: String, position: Long, entryId: String): String? =
        apiProvider.requireApi().removeFromQueue(
            position,
            mapOf("sessionId" to sessionId, "entryId" to entryId),
        ).also { check(it.success) { "Queue changed" } }.undoToken

    suspend fun clear(sessionId: String): String? =
        apiProvider.requireApi().clearQueue(SessionParams(sessionId = sessionId).toQueryMap()).undoToken

    suspend fun clearUpNext(sessionId: String): String? =
        apiProvider.requireApi().clearUpNext(SessionParams(sessionId = sessionId).toQueryMap()).undoToken

    suspend fun moveEntry(sessionId: String, fromPosition: Long, toPosition: Long) {
        apiProvider.requireApi().moveInQueue(
            MoveInQueueRequest(
                sessionId = sessionId,
                fromPosition = fromPosition,
                toPosition = toPosition,
            ),
        )
    }

    suspend fun setShuffled(sessionId: String, enabled: Boolean) {
        apiProvider.requireApi().toggleQueueShuffle(
            ShuffleRequest(sessionId = sessionId, enabled = enabled),
        )
    }

    suspend fun setRepeatMode(sessionId: String, mode: String) {
        apiProvider.requireApi().setQueueRepeatMode(
            RepeatModeRequest(sessionId = sessionId, mode = mode),
        )
    }
}

fun GetQueueResponse.toSnapshot(): QueueSnapshot = QueueSnapshot(
    totalCount = totalCount.toInt(),
    upNextCount = upNextCount.toInt(),
    currentIndex = currentIndex.toInt(),
    historyStart = historyStart.toInt(),
    isShuffled = isShuffled,
    repeatMode = repeatMode,
    sourceName = source.name,
    offset = window.offset.toInt(),
    entries = window.songs.map { entry ->
        QueueEntry(
            position = entry.position,
            autoplay = window.autoplay?.takeIf { entry.position == totalCount - 1 },
            entryId = entry.entryId,
            origin = entry.origin,
            song = FerrotuneJson.decodeFromJsonElement<SongResponse>(entry.song),
        )
    },
)

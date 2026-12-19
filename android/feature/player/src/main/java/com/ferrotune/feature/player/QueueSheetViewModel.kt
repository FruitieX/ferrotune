package com.ferrotune.feature.player

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.paging.Pager
import androidx.paging.PagingConfig
import androidx.paging.PagingData
import androidx.paging.cachedIn
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.media.OfflineQueueSource
import com.ferrotune.core.media.PlaybackStarter
import com.ferrotune.core.media.PlaybackStatus
import com.ferrotune.core.media.TrackInfo
import com.ferrotune.feature.player.data.QUEUE_PAGE_SIZE
import com.ferrotune.feature.player.data.QueueEntry
import com.ferrotune.feature.player.data.QueueRepository
import com.ferrotune.feature.player.data.alignedQueueKey
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

/**
 * Queue header state. The engine's queue index is authoritative for the
 * now-playing highlight: the server snapshot can lag behind it when position
 * syncs were dropped while the app played in the background.
 */
data class QueueSheetUiState(
    val sessionId: String? = null,
    val currentIndex: Int = -1,
    val isPlaying: Boolean = false,
    val sourceName: String? = null,
    val sourceType: String? = null,
    val sourceId: String? = null,
    val upNextCount: Int = 0,
    /**
     * Where this play-through started: the rows from here to [currentIndex]
     * were played, the ones before it never were (a playlist started halfway).
     */
    val historyStart: Int = 0,
    val isShuffled: Boolean = false,
    val repeatMode: String = "off",
    /** The engine's playing track, shown above the list. */
    val track: TrackInfo? = null,
    val offlineQueue: List<TrackInfo>? = null,
    val loadedWindow: List<TrackInfo> = emptyList(),
)

/** What forces a fresh page load: a different session, queue shape, or an explicit refresh. */
private data class QueueGeneration(
    val sessionId: String?,
    val queueLength: Int,
    val isShuffled: Boolean,
    val sourceId: String?,
    val refreshes: Int,
    val instanceId: String?,
    val revision: Int,
    val autoplay: Boolean,
)

@OptIn(ExperimentalCoroutinesApi::class)
@HiltViewModel
class QueueSheetViewModel @Inject constructor(
    private val queueRepository: QueueRepository,
    private val playbackStarter: PlaybackStarter,
    private val messages: UserMessages,
    private val offline: OfflineQueueSource,
) : ViewModel() {

    val available = offline.available.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), emptySet())

    fun playDownloadedWindow(songId: String) {
        val tracks = playbackStarter.state.value.loadedWindow
        viewModelScope.launch {
            runCatching {
                val queue = offline.offlineQueue("downloads", null, songId, tracks.map { it.id })
                    ?: error("Download unavailable")
                playbackStarter.startOfflineQueue(queue, true)
            }.onFailure { messages.failure("Couldn’t play downloads", it) }
        }
    }

    private val refreshes = MutableStateFlow(0)

    private val _pageRefreshes = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    /**
     * Asks the panel to refresh its current pages in place after an edit that
     * keeps the queue's length (a move). Unlike [reload], the old rows stay up
     * until the new ones arrive, so the list keeps its scroll anchor.
     */
    val pageRefreshes: SharedFlow<Unit> = _pageRefreshes.asSharedFlow()

    val uiState: StateFlow<QueueSheetUiState> = combine(
        playbackStarter.state,
        queueRepository.upNextCount,
        queueRepository.historyStart,
    ) { state, upNextCount, historyStart ->
        QueueSheetUiState(
            sessionId = state.sessionId.takeIf { state.offlineQueue == null },
            offlineQueue = state.offlineQueue,
            loadedWindow = state.loadedWindow,
            currentIndex = state.queueIndex,
            isPlaying = state.status == PlaybackStatus.PLAYING || state.status == PlaybackStatus.BUFFERING,
            sourceName = state.sourceName,
            sourceType = state.sourceType,
            sourceId = state.sourceId,
            upNextCount = if (state.offlineQueue == null) upNextCount else 0,
            historyStart = historyStart.coerceIn(0, state.queueIndex.coerceAtLeast(0)),
            isShuffled = state.isShuffled,
            repeatMode = state.repeatMode,
            track = state.track,
        )
    }
        .distinctUntilChanged()
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), QueueSheetUiState())

    /**
     * The whole queue, paged with placeholders so positions are list indices.
     * Starts at the page holding the current track.
     */
    val entries: Flow<PagingData<QueueEntry>> = combine(
        playbackStarter.state,
        refreshes,
        playbackStarter.endlessAutoplay,
    ) { state, refresh, enabled ->
        QueueGeneration(
            state.sessionId.takeIf { state.offlineQueue == null }, state.queueLength,
            state.isShuffled, state.sourceId, refresh, state.queueInstanceId, state.queueRevision,
            enabled && state.repeatMode == "off",
        )
    }
        .distinctUntilChanged()
        .flatMapLatest { generation ->
            val session = generation.sessionId
            if (session == null) {
                flowOf(PagingData.empty())
            } else {
                Pager(
                    config = PagingConfig(
                        pageSize = QUEUE_PAGE_SIZE,
                        initialLoadSize = QUEUE_PAGE_SIZE * 2,
                        enablePlaceholders = true,
                        jumpThreshold = QUEUE_PAGE_SIZE * 3,
                    ),
                    initialKey = alignedQueueKey(playbackStarter.state.value.queueIndex - 5),
                ) { queueRepository.queuePages(session, generation.autoplay) }.flow
            }
        }
        .cachedIn(viewModelScope)

    /** Reloads the queue pages (explicit edits or returning to the app). */
    fun reload() {
        refreshes.value++
    }

    // The local queue has no server pages. Reuse its picks across sheet
    // openings until the order or the set of playable downloads changes.
    private data class LocalPicks(val queue: List<String>, val downloads: Set<String>, val songs: List<AutoplaySong>)
    private var localPicks: LocalPicks? = null

    internal suspend fun offlineSuggestions(local: List<TrackInfo>, downloads: Set<String>): List<AutoplaySong> {
        val ids = local.map { it.id }
        localPicks?.takeIf { it.queue == ids && it.downloads == downloads }?.let { return it.songs }
        val picks = offline.autoplayCandidates(ids.toSet())?.window?.songs.orEmpty().take(10).map {
            val song = it.song
            AutoplaySong(song.id, song.title, song.artist, song.coverArtData, song.duration * 1000L)
        }
        localPicks = LocalPicks(ids, downloads, picks)
        return picks
    }

    suspend fun tools(session: String, query: String = "", offset: Int = 0) =
        queueRepository.tools(session, query, offset)

    suspend fun savePlaylist(session: String, name: String, scope: String) =
        queueRepository.savePlaylist(session, name, scope)

    fun jumpTo(position: Int) {
        viewModelScope.launch {
            runCatching { playbackStarter.playAtIndex(position) }
                .onFailure { messages.failure("Couldn't play that track", it) }
        }
    }

    /** Shuffle on/off; the pages reload once the engine reports the new order. */
    fun toggleShuffle() {
        val enabled = !playbackStarter.state.value.isShuffled
        viewModelScope.launch {
            runCatching { playbackStarter.setShuffle(enabled) }
                .onFailure { messages.failure(if (enabled) "Couldn't shuffle the queue" else "Couldn't turn off shuffle", it) }
        }
    }

    /** Repeat off → all → one → off, like the player's repeat button. */
    fun cycleRepeat() {
        val next = when (playbackStarter.state.value.repeatMode) {
            "off" -> "all"
            "all" -> "one"
            else -> "off"
        }
        viewModelScope.launch {
            runCatching { playbackStarter.setRepeatMode(next) }
                .onFailure { messages.failure("Couldn't change repeat", it) }
        }
    }

    fun remove(entry: QueueEntry, rollback: () -> Unit = {}) {
        mutate("Couldn't remove from queue", success = "Removed from queue", rollback = rollback) { session ->
            queueRepository.removeEntry(session, entry.position, entry.entryId)
        }
    }

    fun clear() {
        mutate("Couldn't clear the queue", success = "Cleared the queue") { session ->
            queueRepository.clear(session)
        }
    }

    /** Removes only the explicitly queued songs; the playlist keeps playing. */
    fun clearUpNext() {
        mutate("Couldn't clear up next", success = "Cleared up next") { session ->
            queueRepository.clearUpNext(session)
        }
    }

    /**
     * Moves [entry] to queue position [toPosition] (drag & drop or "Move to
     * position"); [toPosition] is its index after the move.
     */
    fun moveTo(entry: QueueEntry, toPosition: Long) {
        val target = toPosition.coerceAtLeast(0)
        if (target == entry.position) return

        // Any row can go anywhere: the server puts it in up next when it lands
        // right below the playing track or the last up-next song.
        mutate("Couldn't move the track", refreshInPlace = true) { session ->
            queueRepository.moveEntry(session, entry.position, target)
            null
        }
    }

    private fun mutate(
        failure: String,
        success: String? = null,
        refreshInPlace: Boolean = false,
        rollback: () -> Unit = {},
        block: suspend (String) -> String?,
    ) {
        val session = uiState.value.sessionId ?: playbackStarter.state.value.sessionId ?: return rollback()
        viewModelScope.launch {
            runCatching { block(session) }
                .onSuccess { token ->
                    if (success != null && token != null) {
                        playbackStarter.queueUndo.offer(session, token, success)
                    } else {
                        success?.let(messages::show)
                    }
                    if (refreshInPlace) _pageRefreshes.tryEmit(Unit) else reload()
                    // Don't wait for the server's queue event: skipping right
                    // after a move must play the new next track.
                    runCatching { playbackStarter.refreshQueue() }
                }
                .onFailure {
                    rollback()
                    messages.failure(failure, it)
                }
        }
    }
}

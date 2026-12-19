package com.ferrotune.feature.downloads.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.database.ContainerWithCount
import com.ferrotune.core.database.DownloadedContainerEntity
import com.ferrotune.core.database.DownloadedSongEntity
import com.ferrotune.core.media.PlaybackStarter
import com.ferrotune.feature.downloads.data.DownloadRepository
import com.ferrotune.feature.downloads.data.SongDownloadState
import com.ferrotune.feature.downloads.data.materializeOfflineQueue
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch

data class DownloadsUiState(
    val songs: List<DownloadedSongEntity> = emptyList(),
    val selected: DownloadedContainerEntity? = null,
    val containers: List<ContainerWithCount> = emptyList(),
    val states: Map<String, SongDownloadState> = emptyMap(),
) {
    val isEmpty: Boolean get() = songs.isEmpty() && containers.isEmpty()

    /** Total length of the downloaded songs, in seconds (like [DownloadedSongEntity.duration]). */
    val totalDurationSeconds: Long get() = songs.sumOf { it.duration }

    val readyCount: Int get() = songs.count { states[it.songId]?.isDownloaded == true }
}

internal fun List<DownloadedSongEntity>.matching(query: String): List<DownloadedSongEntity> {
    val term = query.trim()
    if (term.isEmpty()) return this
    return filter { song ->
        song.title.contains(term, true) || song.artist.contains(term, true) || song.album?.contains(term, true) == true
    }
}

/**
 * The Downloads page. Everything here plays from local storage, so it works
 * offline; queues are materialized from the download database.
 */
@HiltViewModel
class DownloadsViewModel @Inject constructor(
    private val repository: DownloadRepository,
    private val playbackStarter: PlaybackStarter,
    private val messages: UserMessages,
) : ViewModel() {

    private val selection = MutableStateFlow<String?>(null)

    fun browse(container: DownloadedContainerEntity?) {
        selection.value = container?.containerId
    }

    private val collection = combine(
        repository.downloadedSongs, repository.containersWithCount, selection,
    ) { all, containers, selectedId ->
        val selected = containers.find { it.container.containerId == selectedId }?.container
        val songs = if (selected == null) all else repository.containerSongs(selected.containerId)
        DownloadsUiState(songs = songs, containers = containers, selected = selected)
    }

    val uiState: StateFlow<DownloadsUiState> = combine(collection, repository.states) { page, states ->
        page.copy(states = states)
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), DownloadsUiState())

    /** Keep the visible collection and local search order when starting playback. */
    fun play(songId: String? = null, shuffle: Boolean = false, query: String = "") {
        val selected = uiState.value.selected
        launchPlayback {
            val rows = if (selected == null) repository.downloadedSongs.first()
                else repository.containerSongs(selected.containerId)
            val songs = rows.matching(query)
            startQueue(
                songs,
                selected?.type ?: "downloads",
                selected?.containerId?.substringAfter(':'),
                songId,
                shuffle || (songId != null && playbackStarter.state.value.isShuffled),
            )
        }
    }

    /** Plays a saved album or playlist in its saved order (or shuffled). */
    fun playContainer(container: DownloadedContainerEntity, shuffle: Boolean = false) {
        launchPlayback {
            val songs = repository.containerSongs(container.containerId)
            startQueue(
                songs,
                container.type,
                container.containerId.substringAfter(':'),
                null,
                shuffle,
            )
        }
    }

    fun keepSong(song: DownloadedSongEntity) {
        viewModelScope.launch {
            runCatching { repository.keepSong(song.songId) }
                .onSuccess { messages.show("Kept outside automatic downloads") }
                .onFailure { messages.failure("Couldn’t keep download", it) }
        }
    }

    fun removeSong(song: DownloadedSongEntity) {
        viewModelScope.launch {
            runCatching { repository.removeSong(song.songId) }
                .onSuccess { messages.show("Removed \"${song.title}\" from downloads") }
                .onFailure { messages.failure("Couldn't remove the download", it) }
        }
    }

    fun removeContainer(container: DownloadedContainerEntity) {
        viewModelScope.launch {
            runCatching { repository.removeContainer(container.containerId) }
                .onSuccess { messages.show("Removed \"${container.name}\" from downloads") }
                .onFailure { messages.failure("Couldn't remove the download", it) }
        }
    }

    fun pauseAll() {
        repository.pauseAll()
        messages.show("Downloads paused")
    }

    fun resumeAll() {
        repository.resumeAll()
        messages.show("Downloads resumed")
    }

    fun clearAll() {
        viewModelScope.launch {
            runCatching { repository.clearAll() }
                .onSuccess { messages.show("Downloads cleared") }
                .onFailure { messages.failure("Couldn't clear downloads", it) }
        }
    }

    private suspend fun startQueue(
        songs: List<DownloadedSongEntity>,
        sourceType: String,
        sourceId: String?,
        startSongId: String?,
        shuffle: Boolean,
    ) {
        val ready = repository.playable(songs)
        if (ready.isEmpty() || (startSongId != null && ready.none { it.songId == startSongId })) {
            messages.show("Download unavailable. Finish downloading before playing offline.")
            return
        }
        playbackStarter.startOfflineQueue(
            materializeOfflineQueue(ready, sourceType, sourceId, startSongId, shuffle),
            playWhenReady = true,
        )
    }

    private fun launchPlayback(block: suspend () -> Unit) {
        viewModelScope.launch {
            runCatching { block() }.onFailure { messages.failure("Couldn't play downloads", it) }
        }
    }
}

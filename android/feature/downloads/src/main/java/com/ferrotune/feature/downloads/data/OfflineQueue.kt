package com.ferrotune.feature.downloads.data

import com.ferrotune.core.actions.DisabledSongsStore
import com.ferrotune.core.database.DownloadContainerType
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import com.ferrotune.core.database.DownloadedSongEntity
import com.ferrotune.core.media.GetQueueResponse
import com.ferrotune.core.media.OfflineQueueSource
import com.ferrotune.core.media.QueueSong
import com.ferrotune.core.media.QueueWindow
import com.ferrotune.core.media.QueueWindowEntry
import dagger.Binds
import dagger.Module
import dagger.hilt.InstallIn
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Builds a queue window from persisted download metadata so playback keeps
 * working when the server is unreachable.
 */
fun materializeOfflineQueue(
    songs: List<DownloadedSongEntity>,
    sourceType: String,
    sourceId: String?,
    startSongId: String?,
    shuffle: Boolean = false,
): GetQueueResponse {
    val startIndex = startSongId
        ?.let { id -> songs.indexOfFirst { it.songId == id } }
        ?.takeIf { it >= 0 }
        ?: 0
    return GetQueueResponse(
        sourceType = sourceType,
        sourceId = sourceId,
        totalCount = songs.size,
        // Preserve source order for unshuffle. OfflineOrder anchors the
        // chosen occurrence (or a random one for Shuffle) at the front.
        currentIndex = if (shuffle && startSongId == null && songs.isNotEmpty()) songs.indices.random() else startIndex,
        positionMs = 0,
        isShuffled = shuffle,
        repeatMode = "off",
        window = QueueWindow(
            offset = 0,
            songs = songs.mapIndexed { index, song ->
                QueueWindowEntry(
                    entryId = "offline:${song.songId}",
                    position = index,
                    song = QueueSong(
                        id = song.songId,
                        title = song.title,
                        artist = song.artist,
                        album = song.album.orEmpty(),
                        coverArt = song.coverArtId,
                        coverArtData = song.coverArtData,
                        duration = song.duration.toInt(),
                        computedReplayGainTrackGain = null,
                        originalReplayGainTrackGain = null,
                        artistId = song.artistId,
                        albumId = song.albumId,
                        suffix = song.fileFormat,
                    ),
                )
            },
        ),
    )
}

@Singleton
class RoomOfflineQueueSource internal constructor(
    private val repository: DownloadRepository,
    private val disabledIds: () -> Set<String> = { emptySet() },
) : OfflineQueueSource {
    @Inject constructor(repository: DownloadRepository, disabled: DisabledSongsStore) :
        this(repository, { disabled.disabled.value })

    override suspend fun autoplayCandidates(exclude: Set<String>): GetQueueResponse? {
        val disabled = disabledIds()
        val picks = repository.playable(repository.downloadedSongs.first())
            // The queue sheet and playback engine independently read this order.
            .sortedBy { it.songId }
            .shuffled(kotlin.random.Random(0))
            .filterNot { it.songId in exclude || it.songId in disabled }
            .take(10)
        if (picks.isEmpty()) return null
        return materializeOfflineQueue(picks, "downloads", null, null)
    }

    override val available = repository.states.map { states ->
        states.filterValues { it.isDownloaded }.keys
    }.distinctUntilChanged()

    override suspend fun offlineQueue(
        sourceType: String,
        sourceId: String?,
        startSongId: String?,
        songIds: List<String>?,
        shuffle: Boolean,
    ): GetQueueResponse? {
        val songs = repository.downloadedSongs.first()
        val candidates = when {
            !songIds.isNullOrEmpty() -> {
                val byId = songs.associateBy { it.songId }
                songIds.mapNotNull(byId::get)
            }
            sourceType == "library" || sourceType == "downloads" -> songs
            sourceType == "artist" && sourceId != null -> songs.filter { it.artistId == sourceId }
            sourceType == "album" && sourceId != null ->
                repository.containerSongs(DownloadContainerType.id(sourceType, sourceId))
                    .ifEmpty { songs.filter { it.albumId == sourceId }.sortedBy { it.track } }
            sourceType in setOf("playlist", "smartPlaylist") && sourceId != null ->
                repository.containerSongs(DownloadContainerType.id(sourceType, sourceId))
                    .ifEmpty { repository.syncedSongs(OfflinePlaylist(sourceId, "", sourceType == "smartPlaylist").key) }
            sourceType == "favorites" -> repository.syncedSongs("favorites")
            sourceType == "history" -> repository.syncedSongs("recents")
            sourceType == "dailyRadio" && sourceId == "discover" -> repository.syncedSongs("discovery")
            else -> emptyList()
        }
        // Never substitute the first downloaded track when a specific song is missing.
        val ready = repository.playable(candidates)
        if (startSongId != null && ready.none { it.songId == startSongId }) {
            if (candidates.isNotEmpty() || songIds != null) return null
            val single = repository.playable(songs.filter { it.songId == startSongId })
            if (single.isEmpty()) return null
            return materializeOfflineQueue(single, "downloads", null, startSongId, shuffle)
        }
        if (ready.isEmpty()) return null
        return materializeOfflineQueue(ready, sourceType, sourceId, startSongId, shuffle)
    }
}

@Module
@InstallIn(SingletonComponent::class)
abstract class OfflineQueueModule {
    @Binds
    abstract fun bindOfflineQueueSource(impl: RoomOfflineQueueSource): OfflineQueueSource
}

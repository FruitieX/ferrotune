package com.ferrotune.feature.downloads.data

import com.ferrotune.core.database.AutoReservation
import com.ferrotune.core.database.DownloadedSongEntity
import com.ferrotune.core.database.toDownloadedSong
import com.ferrotune.core.network.generated.SongResponse
import kotlinx.serialization.Serializable

@Serializable
data class OfflinePlaylist(val id: String, val name: String, val smart: Boolean = false) {
    val key get() = if (smart) "smart:$id" else "playlist:$id"
}

@Serializable
data class OfflinePolicy(
    val playlists: List<OfflinePlaylist> = emptyList(),
    val favorites: Boolean = false,
    val recents: Boolean = false,
    val discovery: Boolean = false,
    val budgetMiB: Int = 1024,
) {
    val enabled get() = playlists.isNotEmpty() || favorites || recents || discovery
    val budget get() = budgetMiB * 1024L * 1024L
}

internal data class OfflineSource(val key: String, val name: String, val songs: List<SongResponse>)

internal data class OfflinePlan(
    val save: List<DownloadedSongEntity>,
    val remove: List<String>,
    val included: Set<String>,
)

private fun SongResponse.estimate(settings: DownloadSettings): Long {
    val rate = settings.maxBitRate
    // Reserve 10% for Opus VBR and container overhead until Media3 knows the size.
    return if (rate != null && duration > 0) (duration * rate * 137.5).toLong() else size
}

internal fun SongDownloadState?.storageBytes(estimate: Long): Long = when {
    this == null -> estimate
    isDownloaded && bytesDownloaded > 0 -> bytesDownloaded
    bytesTotal > 0 -> maxOf(bytesTotal, bytesDownloaded)
    else -> maxOf(bytesDownloaded, estimate)
}

/** Source order is priority order. A shared track consumes space only once. */
internal fun offlinePlan(
    owner: String,
    budget: Long,
    sources: List<OfflineSource>,
    existing: List<DownloadedSongEntity>,
    states: Map<String, SongDownloadState>,
    settings: DownloadSettings,
): OfflinePlan {
    val rows = existing.associateBy { it.songId }
    val included = mutableSetOf<String>()
    val seen = mutableSetOf<String>()
    val save = mutableListOf<DownloadedSongEntity>()
    var left = budget
    for (source in sources) for (song in source.songs) {
        if (!seen.add(song.id)) continue
        val row = rows[song.id]
        if (row != null && row.autoOwner != owner) {
            if (row.autoOwner == null) included += song.id
            continue
        }
        val bytes = states[song.id].storageBytes(row?.autoBytes ?: song.estimate(settings))
        if (bytes !in 1..left) continue
        left -= bytes
        included += song.id
        save += song.toDownloadedSong(row?.downloadedAt ?: System.currentTimeMillis()).copy(
            autoOwner = owner, autoRank = save.size, autoBytes = bytes, autoBudget = budget,
        )
    }
    val remove = existing.filter { it.autoOwner == owner && it.songId !in included }
        .sortedByDescending { it.autoRank }.map { it.songId }
    return OfflinePlan(save, remove, included)
}

/** Reservations arrive in priority order, without loading cover art or manual rows. */
internal fun overflow(
    songs: List<AutoReservation>,
    states: Map<String, SongDownloadState>,
): List<String> = songs.groupBy { it.autoOwner }.values.flatMap { group ->
    var left = group.first().autoBudget
    group.mapNotNull { song ->
        val bytes = states[song.songId].storageBytes(song.autoBytes)
        if (bytes > left) song.songId else {
            left -= bytes
            null
        }
    }.asReversed()
}

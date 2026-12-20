package com.ferrotune.feature.home.ui

import com.ferrotune.core.media.QueueStartSpec
import com.ferrotune.feature.home.data.HomeRepository
import com.ferrotune.feature.home.data.HomeTileActionMode
import com.ferrotune.feature.home.data.HomeTileConfig
import com.ferrotune.feature.home.data.HomeTileKind
import com.ferrotune.feature.home.data.mostPlayedRecentlySince
import kotlinx.serialization.json.JsonPrimitive

private fun dailyMix(id: String?) = dailyMixes.find { it.id == id } ?: dailyMixes.first { it.id == "blend" }
internal fun dailyMixName(id: String?) = dailyMix(id).title

// Resolve random choices and rolling dates when tapped, not when Home loads.
internal suspend fun HomeRepository.quickQueue(tile: HomeTileConfig): QueueStartSpec {
    val label = homeTileKindLabel(tile.kind)
    return when (tile.kind) {
        HomeTileKind.RANDOM_ALBUM -> {
            val album = randomAlbum() ?: error("No albums available")
            QueueStartSpec("album", album.id, album.name)
        }
        HomeTileKind.RANDOM_GENRE -> {
            val genre = randomGenre() ?: error("No genres available")
            QueueStartSpec("genre", genre, genre, shuffle = true)
        }
        HomeTileKind.SURPRISE_ME -> QueueStartSpec(
            "songRadio", randomFavorite() ?: error("Favorite a song first"), label,
        )
        HomeTileKind.DAILY_MIX -> dailyMix(tile.mixId).let { QueueStartSpec("dailyRadio", it.id, it.title) }
        HomeTileKind.DOWNLOADS -> QueueStartSpec("downloads", sourceName = label, shuffle = true)
        HomeTileKind.NEVER_PLAYED, HomeTileKind.REDISCOVER -> QueueStartSpec(
            "library", sourceName = label, shuffle = true,
            filters = if (tile.kind == HomeTileKind.NEVER_PLAYED) mapOf("maxPlayCount" to JsonPrimitive(0))
            else mapOf("lastPlayedBefore" to JsonPrimitive(mostPlayedRecentlySince(365).take(10))),
        )
        HomeTileKind.SAVED_SEARCH -> {
            val view = requireNotNull(tile.savedView)
            QueueStartSpec(
                "search", sourceName = view.name,
                filters = view.filters + ("query" to JsonPrimitive(view.query.trim().ifEmpty { "*" })),
                shuffle = tile.effectiveAction == HomeTileActionMode.SHUFFLE,
            )
        }
        else -> error("Unsupported quick tile")
    }
}

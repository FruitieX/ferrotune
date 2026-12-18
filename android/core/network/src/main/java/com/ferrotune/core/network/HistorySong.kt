package com.ferrotune.core.network

import com.ferrotune.core.network.generated.FerrotunePlayHistoryEntry
import com.ferrotune.core.network.generated.SongResponse

fun FerrotunePlayHistoryEntry.toSong() = SongResponse(
    id = id,
    parent = parent,
    title = title,
    album = album,
    albumId = albumId,
    artist = artist,
    artistId = artistId,
    track = track,
    discNumber = discNumber,
    year = year,
    genre = genre,
    coverArt = coverArt,
    coverArtData = coverArtData,
    coverArtWidth = coverArtWidth,
    coverArtHeight = coverArtHeight,
    size = size,
    contentType = contentType,
    suffix = suffix,
    duration = duration,
    bitRate = bitRate,
    path = path,
    fullPath = fullPath,
    starred = starred,
    userRating = userRating,
    created = created,
    type = type,
    playCount = playCount,
    lastPlayed = lastPlayed ?: playedAt,
    playStarts = playStarts,
    listeningSeconds = listeningSeconds,
)

package com.ferrotune.core.media

import android.util.Log
import androidx.media3.common.AdPlaybackState
import androidx.media3.common.C
import androidx.media3.common.ForwardingSimpleBasePlayer
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer.MediaItemData
import androidx.media3.common.SimpleBasePlayer.PeriodData
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import kotlinx.coroutines.CompletableDeferred

internal data class SessionSnapshot(
    val queue: List<TrackInfo>,
    val currentTrack: TrackInfo?,
    val seekTimeOffsetMs: Long,
    val isShuffled: Boolean,
    val repeatMode: String,
    val transcodingEnabled: Boolean,
) {
    fun mediaSessionRepeatMode(): Int = when (repeatMode) {
        "one" -> Player.REPEAT_MODE_ONE
        "all" -> Player.REPEAT_MODE_ALL
        else -> Player.REPEAT_MODE_OFF
    }

    fun resolveSessionTrack(
        mediaId: String,
        exoIndex: Int,
    ): TrackInfo? {
        val indexedTrack = queue.getOrNull(exoIndex)

        return when {
            indexedTrack?.id == mediaId -> indexedTrack
            currentTrack?.id == mediaId -> currentTrack
            else -> queue.firstOrNull { it.id == mediaId }
        }
    }
}

internal fun offsetSessionPositionMs(
    basePositionMs: Long,
    offsetMs: Long,
    track: TrackInfo?,
): Long {
    val base = if (basePositionMs == C.TIME_UNSET) 0 else basePositionMs
    val absolutePosition = (base + offsetMs).coerceAtLeast(0)
    val durationMs = track?.durationMs ?: 0

    return if (durationMs > 0) {
        absolutePosition.coerceAtMost(durationMs)
    } else {
        absolutePosition
    }
}


// Export one atomic timeline to Media3, including legacy Wear OS controllers.
internal class PlaybackSessionPlayer(
    player: Player,
    private val snapshot: () -> SessionSnapshot,
    private val metadata: (TrackInfo, MediaMetadata?) -> MediaMetadata,
    private val next: () -> Unit,
    private val previous: () -> Unit,
    private val seekToPosition: (Long) -> Unit,
    private val shuffle: (Boolean) -> CompletableDeferred<Unit>,
    private val repeat: (String) -> Unit,
) : ForwardingSimpleBasePlayer(player) {
    private var lastSessionExportLog: String? = null

    fun refresh() = invalidateState()

    override fun getState(): State {
        val state = super.getState()
        val session = snapshot()
        val offset = session.seekTimeOffsetMs
        val builder = state.buildUpon()
            .setAvailableCommands(
                state.availableCommands.buildUpon()
                    .add(COMMAND_SEEK_TO_NEXT)
                    .add(COMMAND_SEEK_TO_PREVIOUS)
                    .add(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)
                    .add(COMMAND_GET_TIMELINE)
                    .add(COMMAND_GET_CURRENT_MEDIA_ITEM)
                    .add(COMMAND_GET_METADATA)
                    .add(COMMAND_SET_SHUFFLE_MODE)
                    .add(COMMAND_SET_REPEAT_MODE)
                    .build()
            )
            .setShuffleModeEnabled(session.isShuffled)
            .setRepeatMode(session.mediaSessionRepeatMode())

        val currentIdx = state.currentMediaItemIndex
        val currentItem = state.playlist.getOrNull(currentIdx)
        val currentSessionTrack = currentItem?.let {
            session.resolveSessionTrack(it.mediaItem.mediaId, currentIdx)
        }

        // Adjust position for seek-by-reload offset so notification shows correct time
        if (offset > 0) {
            builder.setContentPositionMs {
                offsetSessionPositionMs(
                    state.contentPositionMsSupplier.get(),
                    offset,
                    currentSessionTrack,
                )
            }
            builder.setContentBufferedPositionMs {
                offsetSessionPositionMs(
                    state.contentBufferedPositionMsSupplier.get(),
                    offset,
                    currentSessionTrack,
                )
            }
        }
        // Override playlist items to set correct duration from metadata.
        // For transcoded streams, ExoPlayer reports C.TIME_UNSET for duration
        // which prevents the notification seekbar from being interactive.
        if (state.playlist.isNotEmpty()) {
            val fixedPlaylist = state.playlist.mapIndexed { idx, item ->
                val itemTrack = session.resolveSessionTrack(item.mediaItem.mediaId, idx)
                if (itemTrack != null && itemTrack.durationMs > 0) {
                    createSessionMediaItemData(item, itemTrack)
                } else {
                    item
                }
            }
            builder.setPlaylist(fixedPlaylist)

            if (currentIdx in fixedPlaylist.indices && currentSessionTrack != null) {
                val fixedCurrentItem = fixedPlaylist[currentIdx]
                val sessionExportLog =
                    "session export: current=$currentIdx durationMs=${currentSessionTrack.durationMs} " +
                        "playlistSize=${fixedPlaylist.size} seekable=${fixedCurrentItem.isSeekable} " +
                        "placeholder=${fixedCurrentItem.isPlaceholder} " +
                        "transcoding=${session.transcodingEnabled} " +
                        "dynamic=${fixedCurrentItem.isDynamic} " +
                        "live=${fixedCurrentItem.liveConfiguration != null} " +
                        "positionMs=${state.contentPositionMsSupplier.get()} " +
                        "bufferedMs=${state.contentBufferedPositionMsSupplier.get()} " +
                        "canReadCurrentItem=${state.availableCommands.contains(COMMAND_GET_CURRENT_MEDIA_ITEM)} " +
                        "canSeekCurrent=${state.availableCommands.contains(COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)}"
                if (sessionExportLog != lastSessionExportLog) {
                    Log.d("PlaybackSessionPlayer", sessionExportLog)
                    lastSessionExportLog = sessionExportLog
                }
            }
        }
        return builder.build()
    }

    override fun handleSeek(
        mediaItemIndex: Int,
        positionMs: Long,
        @Player.Command seekCommand: Int
    ): ListenableFuture<*> {
        when (seekCommand) {
            COMMAND_SEEK_TO_NEXT, COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> {
                next()
                return Futures.immediateVoidFuture()
            }
            COMMAND_SEEK_TO_PREVIOUS, COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM -> {
                previous()
                return Futures.immediateVoidFuture()
            }
            COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM -> {
                seekToPosition(positionMs)
                return Futures.immediateVoidFuture()
            }
            else -> return super.handleSeek(mediaItemIndex, positionMs, seekCommand)
        }
    }

    override fun handleSetShuffleModeEnabled(shuffleModeEnabled: Boolean): ListenableFuture<*> =
        futureFromDeferred(shuffle(shuffleModeEnabled))

    override fun handleSetRepeatMode(repeatMode: Int): ListenableFuture<*> {
        repeat(repeatModeFromMediaSession(repeatMode))
        return Futures.immediateVoidFuture()
    }

    private fun repeatModeFromMediaSession(mode: Int): String = when (mode) {
        Player.REPEAT_MODE_ONE -> "one"
        Player.REPEAT_MODE_ALL -> "all"
        else -> "off"
    }

    private fun futureFromDeferred(deferred: CompletableDeferred<Unit>): ListenableFuture<Void?> {
        val future = SettableFuture.create<Void?>()
        deferred.invokeOnCompletion { error ->
            if (error != null) {
                future.setException(error)
            } else {
                future.set(null)
            }
        }
        return future
    }

    private fun createSessionMediaItemData(
        item: MediaItemData,
        track: TrackInfo,
    ): MediaItemData {
        val durationUs = track.durationMs * 1000L
        val periodUid = item.periods.firstOrNull()?.uid ?: item.uid

        return item.buildUpon()
            .setMediaMetadata(
                metadata(
                    track,
                    item.mediaMetadata ?: item.mediaItem.mediaMetadata,
                )
            )
            .setDurationUs(durationUs)
            .setIsSeekable(true)
            .setIsDynamic(false)
            .setIsPlaceholder(false)
            .setLiveConfiguration(null)
            .setPresentationStartTimeMs(C.TIME_UNSET)
            .setWindowStartTimeMs(C.TIME_UNSET)
            .setElapsedRealtimeEpochOffsetMs(C.TIME_UNSET)
            .setPeriods(
                listOf(
                    PeriodData.Builder(periodUid)
                        .setDurationUs(durationUs)
                        .setIsPlaceholder(false)
                        .setAdPlaybackState(AdPlaybackState.NONE)
                        .build()
                )
            )
            .build()
    }
}

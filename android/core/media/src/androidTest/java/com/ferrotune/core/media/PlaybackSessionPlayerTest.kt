package com.ferrotune.core.media

import android.content.Context
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Test

class PlaybackSessionPlayerTest {
    @Test
    fun mediaControlsUseAbsoluteTimelineAndNoisyPauseRequiresExplicitResume() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val player = ExoPlayer.Builder(context).withPlaybackAudioFocus().build()
            val coordinator = PlaybackCoordinator()
            val focus = PlaybackAudioFocus(context, player, coordinator, player::pause) { _, _, _, _ -> }
            focus.registerAudioRouteCallbacks()
            try {
                val track = TrackInfo("song", "url", "title", "artist", "album", null, durationMs = 60_000)
                player.setMediaItem(MediaItem.Builder().setMediaId(track.id).setUri("https://example.com/song").build())
                var seek = -1L
                var next = false
                var repeat = ""
                var shuffled = false
                val session = PlaybackSessionPlayer(
                    player,
                    snapshot = { SessionSnapshot(listOf(track), track, 10_000, false, "off", true) },
                    metadata = { _, _ -> MediaMetadata.EMPTY },
                    next = { next = true },
                    previous = {},
                    seekToPosition = { seek = it },
                    shuffle = { shuffled = it; CompletableDeferred(Unit) },
                    repeat = { repeat = it },
                )
                assertEquals(60_000L, session.duration)
                assertEquals(10_000L, session.currentPosition)
                session.seekTo(23_000)
                session.seekToNext()
                session.repeatMode = Player.REPEAT_MODE_ALL
                session.shuffleModeEnabled = true
                assertEquals(23_000L, seek)
                assertTrue(next)
                assertEquals("all", repeat)
                assertTrue(shuffled)

                focus.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY, "noisy")
                assertTrue(coordinator.outputLost)
                focus.onPlayWhenReadyChanged(false, Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS, "focus")
                assertTrue(coordinator.outputLost)
                focus.onPlayWhenReadyChanged(true, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST, "user")
                assertFalse(coordinator.outputLost)
            } finally {
                focus.unregisterAudioRouteCallbacks()
                player.release()
            }
        }
    }
}

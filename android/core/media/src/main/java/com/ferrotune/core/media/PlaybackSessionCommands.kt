package com.ferrotune.core.media

import android.os.Bundle
import android.util.Log
import androidx.media3.common.Player
import androidx.media3.session.CommandButton
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionCommands
import androidx.media3.session.SessionResult
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture

/** Media3 controllers use the same favorite, shuffle and repeat actions as the app. */
internal class PlaybackSessionCommands(private val toggleStar: () -> Unit) : MediaSession.Callback {
    private companion object {
        const val TAG = "PlaybackSessionCommands"
        const val ACTION_TOGGLE_STAR = "com.ferrotune.TOGGLE_STAR"
    }

    private val starCommand = SessionCommand(ACTION_TOGGLE_STAR, Bundle.EMPTY)

    override fun onConnect(
        session: MediaSession,
        controller: MediaSession.ControllerInfo
    ): MediaSession.ConnectionResult {
        Log.d(TAG, "Controller connected: ${controller.packageName}")
        // Accept all connections with full player commands and our
        // custom session commands so external controllers (WearOS,
        // Android Auto) can see the queue and use custom actions.
        val sessionCommands = SessionCommands.Builder()
            .add(starCommand)
            .build()
        return MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
            .setAvailablePlayerCommands(
                MediaSession.ConnectionResult.DEFAULT_PLAYER_COMMANDS
            )
            .setAvailableSessionCommands(sessionCommands)
            .build()
    }

    override fun onCustomCommand(
        session: MediaSession,
        controller: MediaSession.ControllerInfo,
        customCommand: SessionCommand,
        args: Bundle
    ): ListenableFuture<SessionResult> {
        if (customCommand.customAction == ACTION_TOGGLE_STAR) {
            toggleStar()
            return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
        }
        return super.onCustomCommand(session, controller, customCommand, args)
    }

    fun updateButtons(mediaSession: MediaSession, isCurrentTrackStarred: Boolean, isShuffled: Boolean, repeatMode: String) {
        val starIcon = if (isCurrentTrackStarred)
            CommandButton.ICON_HEART_FILLED else CommandButton.ICON_HEART_UNFILLED
        val starButton = CommandButton.Builder(starIcon)
            .setSessionCommand(starCommand)
            .setDisplayName(if (isCurrentTrackStarred) "Unstar" else "Star")
            .setSlots(CommandButton.SLOT_OVERFLOW)
            .build()

        val shuffleIcon = if (isShuffled)
            CommandButton.ICON_SHUFFLE_ON else CommandButton.ICON_SHUFFLE_OFF
        val shuffleButton = CommandButton.Builder(shuffleIcon)
            .setPlayerCommand(Player.COMMAND_SET_SHUFFLE_MODE)
            .setDisplayName("Shuffle")
            .setSlots(CommandButton.SLOT_OVERFLOW)
            .build()

        val repeatIcon = when (repeatMode) {
            "one" -> CommandButton.ICON_REPEAT_ONE
            "all" -> CommandButton.ICON_REPEAT_ALL
            else -> CommandButton.ICON_REPEAT_OFF
        }
        val repeatButton = CommandButton.Builder(repeatIcon)
            .setPlayerCommand(Player.COMMAND_SET_REPEAT_MODE)
            .setDisplayName("Repeat")
            .setSlots(CommandButton.SLOT_OVERFLOW)
            .build()

        Log.d(
            TAG,
            "media button preferences: starred=$isCurrentTrackStarred shuffled=$isShuffled repeat=$repeatMode"
        )
        mediaSession.setMediaButtonPreferences(listOf(starButton, shuffleButton, repeatButton))
    }
}

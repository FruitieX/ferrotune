package com.ferrotune.core.media

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer

internal enum class DiagnosticLevel {
    DEBUG,
    INFO,
    WARN,
    ERROR,
}

// Media3 owns system focus acquisition, ducking and transient suppression.
internal fun ExoPlayer.Builder.withPlaybackAudioFocus(): ExoPlayer.Builder =
    this
        .setAudioAttributes(
            AudioAttributes.Builder()
                .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
                .setUsage(C.USAGE_MEDIA)
                .build(),
            true // handleAudioFocus
        )
        .setHandleAudioBecomingNoisy(true)
        // Wake/wifi locks are acquired when playback is active. We flip
        // between WAKE_MODE_NETWORK and WAKE_MODE_NONE in
        // onPlayWhenReadyChanged so we stop holding them while paused.
        .setWakeMode(C.WAKE_MODE_NONE)

internal class PlaybackAudioFocus(
    private val context: Context,
    private val player: ExoPlayer,
    private val coordinator: PlaybackCoordinator,
    private val pause: () -> Unit,
    private val logPlaybackDiagnostic: (DiagnosticLevel, String, String, Map<String, Any?>) -> Unit,
) {
    private companion object {
        const val TAG = "PlaybackAudioFocus"
        const val AUDIO_ROUTE_SETTLE_DELAY_MS = 500L
    }

    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    // Dedicated handler so route-settle callbacks cannot outlive this player.
    private val handler = Handler(Looper.getMainLooper())
    private var hadNoisyAudioOutput = false

    fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int, reasonName: String) {
        if (!playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY) {
            coordinator.loseOutput()
            Log.i(TAG, "ExoPlayer paused playback because audio is becoming noisy")
            logPlaybackDiagnostic(
                DiagnosticLevel.WARN,
                "exo_audio_becoming_noisy_pause",
                "ExoPlayer paused playback because audio is becoming noisy",
                mapOf("reason" to reasonName, "reasonCode" to reason),
            )
        } else if (playWhenReady && (
                reason == Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST ||
                    reason == Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE
                )
        ) {
            clearAudioOutputLossPause("playWhenReady=true reason=${reasonName}")
        }
        // Only hold the ExoPlayer wake/wifi lock while playback is intended
        // to play. This prevents background battery drain when paused.
        player.setWakeMode(
            if (playWhenReady) C.WAKE_MODE_NETWORK else C.WAKE_MODE_NONE
        )
    }

    private val noisyAudioReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action != AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                return
            }

            Log.i(TAG, "Received ACTION_AUDIO_BECOMING_NOISY")
            logPlaybackDiagnostic(
                DiagnosticLevel.WARN,
                "audio_becoming_noisy_broadcast",
                "Received Android audio becoming noisy broadcast",
                mapOf("remainingNoisyOutputs" to audioDeviceTypeNames(getNoisyAudioOutputDevices())),
            )
            // Let ExoPlayer's own becoming-noisy receiver handle the broadcast
            // first when it is active. If Media3 was not listening for some
            // reason, this posted fallback still pauses on the next loop turn.
            handler.post { pauseForAudioOutputLoss("ACTION_AUDIO_BECOMING_NOISY") }
        }
    }

    private val audioDeviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>) {
            logPlaybackDiagnostic(
                DiagnosticLevel.DEBUG,
                "audio_devices_added",
                "Audio output devices added",
                mapOf("addedDevices" to audioDeviceTypeNames(addedDevices.asList())),
            )
            refreshAudioOutputRouteSnapshot("devices added=${audioDeviceTypeNames(addedDevices.asList())}")
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>) {
            val removedNoisyOutputs = removedDevices.filter(::isNoisyAudioOutput)
            val hadNoisyOutputBeforeRemoval = hadNoisyAudioOutput
            val currentNoisyOutputs = getNoisyAudioOutputDevices()
            hadNoisyAudioOutput = currentNoisyOutputs.isNotEmpty()

            Log.d(
                TAG,
                "Audio devices removed: removed=${audioDeviceTypeNames(removedDevices.asList())}, " +
                    "removedNoisy=${audioDeviceTypeNames(removedNoisyOutputs)}, " +
                    "hadNoisyAudioOutput=$hadNoisyOutputBeforeRemoval, " +
                    "currentNoisyOutputs=${audioDeviceTypeNames(currentNoisyOutputs)}"
            )
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                "audio_devices_removed",
                "Audio output devices removed",
                mapOf(
                    "removedDevices" to audioDeviceTypeNames(removedDevices.asList()),
                    "removedNoisyDevices" to audioDeviceTypeNames(removedNoisyOutputs),
                    "hadNoisyOutputBeforeRemoval" to hadNoisyOutputBeforeRemoval,
                    "currentNoisyOutputs" to audioDeviceTypeNames(currentNoisyOutputs),
                ),
            )

            val decision = outputRemoval(
                removedNoisyOutputs.isNotEmpty(), hadNoisyOutputBeforeRemoval,
                canQueryMediaOutputRoute(), hadNoisyAudioOutput,
            )
            if (decision == OutputRemoval.IGNORE) return
            if (decision == OutputRemoval.PAUSE) {
                pauseForAudioOutputLoss(
                    "AudioDeviceCallback removed=${audioDeviceTypeNames(removedNoisyOutputs)}"
                )
            } else {
                val removedTypes = audioDeviceTypeNames(removedNoisyOutputs)
                Log.d(
                    TAG,
                    "Media route still reports noisy output after removal=$removedTypes; rechecking after settle"
                )
                handler.postDelayed({
                    val settledNoisyOutputs = getNoisyAudioOutputDevices()
                    hadNoisyAudioOutput = settledNoisyOutputs.isNotEmpty()
                    if (settledNoisyOutputs.isEmpty()) {
                        pauseForAudioOutputLoss("AudioDeviceCallback removed=$removedTypes after route settle")
                    } else {
                        Log.d(
                            TAG,
                            "Audio route still safe after settle: noisyOutputs=${audioDeviceTypeNames(settledNoisyOutputs)}"
                        )
                    }
                }, AUDIO_ROUTE_SETTLE_DELAY_MS)
            }
        }
    }

    fun registerAudioRouteCallbacks() {
        refreshAudioOutputRouteSnapshot("register callbacks")

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(noisyAudioReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            context.registerReceiver(noisyAudioReceiver, filter)
        }

        audioManager.registerAudioDeviceCallback(audioDeviceCallback, handler)
        Log.d(TAG, "Audio route callbacks registered")
    }

    fun unregisterAudioRouteCallbacks() {
        try {
            context.unregisterReceiver(noisyAudioReceiver)
        } catch (_: IllegalArgumentException) {
            // Receiver may not have been registered if service initialization failed early.
        }

        audioManager.unregisterAudioDeviceCallback(audioDeviceCallback)
        handler.removeCallbacksAndMessages(null)
    }

    fun refreshAudioOutputRouteSnapshot(reason: String) {
        val noisyOutputs = getNoisyAudioOutputDevices()
        hadNoisyAudioOutput = noisyOutputs.isNotEmpty()
        val noisyOutputNames = audioDeviceTypeNames(noisyOutputs)
        val routeQuery = if (canQueryMediaOutputRoute()) "media-route" else "connected-outputs"
        Log.d(
            TAG,
            "Audio route snapshot ($reason): hadNoisyAudioOutput=$hadNoisyAudioOutput, " +
                "noisyOutputs=$noisyOutputNames, " +
                "routeQuery=$routeQuery"
        )
        logPlaybackDiagnostic(
            DiagnosticLevel.DEBUG,
            "audio_route_snapshot",
            "Audio output route snapshot refreshed",
            mapOf(
                "reason" to reason,
                "hadNoisyAudioOutput" to hadNoisyAudioOutput,
                "noisyOutputs" to noisyOutputNames,
                "routeQuery" to routeQuery,
            ),
        )
    }

    private fun getNoisyAudioOutputDevices(): List<AudioDeviceInfo> {
        return getAudioOutputDevicesForMedia().filter(::isNoisyAudioOutput)
    }

    private fun getAudioOutputDevicesForMedia(): List<AudioDeviceInfo> {
        if (canQueryMediaOutputRoute()) {
            getAudioOutputDevicesForMediaAttributes()?.let { return it }
        }

        return audioManager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
    }

    private fun getAudioOutputDevicesForMediaAttributes(): List<AudioDeviceInfo>? {
        return try {
            val attributes = android.media.AudioAttributes.Builder()
                .setUsage(android.media.AudioAttributes.USAGE_MEDIA)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_MUSIC)
                .build()
            val devices: Any? = audioManager.javaClass
                .getMethod("getDevicesForAttributes", android.media.AudioAttributes::class.java)
                .invoke(audioManager, attributes)

            when (devices) {
                is List<*> -> devices.filterIsInstance<AudioDeviceInfo>()
                is Array<*> -> devices.filterIsInstance<AudioDeviceInfo>()
                else -> null
            }
        } catch (e: ReflectiveOperationException) {
            Log.d(TAG, "Media route query unavailable; falling back to connected outputs", e)
            null
        } catch (e: RuntimeException) {
            Log.d(TAG, "Media route query failed; falling back to connected outputs", e)
            null
        }
    }

    private fun canQueryMediaOutputRoute(): Boolean {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
    }

    private fun isNoisyAudioOutput(deviceInfo: AudioDeviceInfo) = isNoisyOutputType(deviceInfo.type)

    fun clearAudioOutputLossPause(reason: String) {
        if (coordinator.outputLost) {
            Log.i(TAG, "Clearing audio-output-loss pause guard: $reason")
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                "audio_output_loss_guard_cleared",
                "Clearing audio-output-loss pause guard",
                mapOf("reason" to reason),
            )
        }
        coordinator.restoreOutput()
    }

    private fun pauseForAudioOutputLoss(reason: String) {
        val noisyOutputs = getNoisyAudioOutputDevices()
        hadNoisyAudioOutput = noisyOutputs.isNotEmpty()

        if (!player.playWhenReady || player.playbackState == Player.STATE_ENDED) {
            Log.d(
                TAG,
                "Ignoring audio output loss while not actively playing: $reason, " +
                    "playWhenReady=${player.playWhenReady}, playbackState=${player.playbackState}, " +
                    "noisyOutputs=${audioDeviceTypeNames(noisyOutputs)}"
            )
            logPlaybackDiagnostic(
                DiagnosticLevel.DEBUG,
                "audio_output_loss_ignored",
                "Ignoring audio output loss while playback is not active",
                mapOf(
                    "reason" to reason,
                    "remainingNoisyOutputs" to audioDeviceTypeNames(noisyOutputs),
                ),
            )
            return
        }

        coordinator.loseOutput()
        Log.i(
            TAG,
            "Pausing playback after audio output loss: $reason, " +
                "remainingNoisyOutputs=${audioDeviceTypeNames(noisyOutputs)}"
        )
        logPlaybackDiagnostic(
            DiagnosticLevel.WARN,
            "audio_output_loss_pause",
            "Pausing playback after audio output loss",
            mapOf(
                "reason" to reason,
                "remainingNoisyOutputs" to audioDeviceTypeNames(noisyOutputs),
            ),
        )
        pause()
    }

    private fun audioDeviceTypeNames(devices: List<AudioDeviceInfo>): String {
        return if (devices.isEmpty()) "none" else devices.joinToString { audioDeviceTypeName(it.type) }
    }

    private fun audioDeviceTypeName(deviceType: Int): String {
        return when (deviceType) {
            AudioDeviceInfo.TYPE_BLE_BROADCAST -> "BLE_BROADCAST"
            AudioDeviceInfo.TYPE_BLE_HEADSET -> "BLE_HEADSET"
            AudioDeviceInfo.TYPE_BLE_SPEAKER -> "BLE_SPEAKER"
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "BLUETOOTH_A2DP"
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "BLUETOOTH_SCO"
            AudioDeviceInfo.TYPE_HEARING_AID -> "HEARING_AID"
            AudioDeviceInfo.TYPE_USB_ACCESSORY -> "USB_ACCESSORY"
            AudioDeviceInfo.TYPE_USB_DEVICE -> "USB_DEVICE"
            AudioDeviceInfo.TYPE_USB_HEADSET -> "USB_HEADSET"
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "WIRED_HEADPHONES"
            AudioDeviceInfo.TYPE_WIRED_HEADSET -> "WIRED_HEADSET"
            else -> "type=$deviceType"
        }
    }

}

internal fun isNoisyOutputType(type: Int): Boolean {
    return when (type) {
        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
        AudioDeviceInfo.TYPE_BLE_BROADCAST,
        AudioDeviceInfo.TYPE_BLE_HEADSET,
        AudioDeviceInfo.TYPE_BLE_SPEAKER,
        AudioDeviceInfo.TYPE_HEARING_AID,
        AudioDeviceInfo.TYPE_USB_ACCESSORY,
        AudioDeviceInfo.TYPE_USB_DEVICE,
        AudioDeviceInfo.TYPE_USB_HEADSET,
        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
        AudioDeviceInfo.TYPE_WIRED_HEADSET -> true
        else -> false
    }
}

internal enum class OutputRemoval { IGNORE, PAUSE, RECHECK }

// Before API 31 only connected devices are visible. A second connected device
// does not prove that the speaker is safe, so pause on a possible route loss.
internal fun outputRemoval(removedNoisy: Boolean, wasNoisy: Boolean, canQueryRoute: Boolean, stillNoisy: Boolean) = when {
    !removedNoisy || !wasNoisy -> OutputRemoval.IGNORE
    !canQueryRoute || !stillNoisy -> OutputRemoval.PAUSE
    else -> OutputRemoval.RECHECK
}

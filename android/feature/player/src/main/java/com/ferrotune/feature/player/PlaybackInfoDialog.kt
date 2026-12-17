package com.ferrotune.feature.player

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ferrotune.core.media.PlaybackInfo
import kotlinx.coroutines.delay

@Composable
internal fun PlaybackInfoDialog(viewModel: PlayerViewModel, songId: String?, remote: Boolean, dismiss: () -> Unit) {
    var snapshot by remember(songId, remote) { mutableStateOf<PlaybackInfo?>(null) }
    LaunchedEffect(songId, remote) {
        while (!remote && songId != null) {
            snapshot = viewModel.playbackInfo()?.takeIf { it.songId == songId }
            delay(1000)
        }
    }
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Playback information") },
        confirmButton = { TextButton(onClick = dismiss) { Text("Close") } },
        text = {
            val info = snapshot
            when {
                remote -> Text("Playing on another device. Check that device for stream details.")
                songId == null -> Text("Nothing playing")
                info == null -> Text("Waiting for local audio…")
                else -> Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text("Source · " + (info.source ?: "Unknown") + (info.sourceKbps?.let { " · $it kbps" } ?: ""))
                    Text(listOfNotNull("Stream", info.codec ?: "Unknown", info.sampleRate?.let { "$it Hz" },
                        info.channels?.let { "$it ch" }).joinToString(" · "))
                    Text(when {
                        info.streamKbps != null -> "Stream bitrate · ${info.streamKbps} kbps"
                        info.targetKbps != null -> "Target bitrate · ${info.targetKbps} kbps"
                        else -> "Stream bitrate · Unknown"
                    })
                    Text("ReplayGain · " + if (info.gainMode == "disabled") "Off"
                        else "${info.gainMode} · %.2f dB".format(info.appliedGainDb))
                    Text("Download · ${info.download}")
                    Text("Stream cache · ${info.streamCache}")
                }
            }
        },
    )
}

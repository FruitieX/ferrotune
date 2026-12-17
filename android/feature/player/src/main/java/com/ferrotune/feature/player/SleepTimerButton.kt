package com.ferrotune.feature.player

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Timer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.core.media.SleepTimer
import kotlinx.coroutines.delay

@Composable
internal fun SleepTimerButton(viewModel: PlayerViewModel, state: PlayerUiState) {
    var open by remember { mutableStateOf(false) }
    val timer by viewModel.sleepTimer.collectAsStateWithLifecycle()
    var now by remember(timer) { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(timer) {
        while (timer is SleepTimer.Deadline) {
            delay(1000)
            now = SystemClock.elapsedRealtime()
        }
    }
    val label = when (val value = timer) {
        is SleepTimer.Deadline -> formatClockDuration(value.remainingMs(now))
        SleepTimer.Track -> "End of track"
        SleepTimer.Album -> "End of album"
        null -> ""
    }
    fun choose(value: SleepTimer?) {
        viewModel.setSleepTimer(value)
        open = false
    }
    TextButton(onClick = { open = true }) {
        Icon(Icons.Filled.Timer, contentDescription = "Sleep timer")
        if (label.isNotEmpty()) Text(label, modifier = Modifier.padding(start = 4.dp))
    }
    if (!open) return
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("Sleep timer") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (state.remotePlayback) {
                    Text("Set a timer on the device playing the music.")
                } else {
                    Text("Pause on this phone. Moving playback to another device cancels the timer.")
                    listOf(5, 10, 15, 30, 45, 60).chunked(3).forEach { group ->
                        Row(Modifier.fillMaxWidth()) {
                            group.forEach { minutes ->
                                TextButton(
                                    onClick = { choose(SleepTimer.Deadline(SystemClock.elapsedRealtime() + minutes * 60_000L)) },
                                    modifier = Modifier.weight(1f),
                                ) { Text("$minutes min") }
                            }
                        }
                    }
                    TextButton(onClick = { choose(SleepTimer.Track) }) { Text("End of track") }
                    TextButton(onClick = { choose(SleepTimer.Album) }, enabled = state.track?.albumId != null) {
                        Text("End of album")
                    }
                    Text("Album mode stops before the next different album in queue order.", style = MaterialTheme.typography.bodySmall)
                }
                if (timer != null) TextButton(onClick = { choose(null) }) { Text("Cancel timer · $label") }
            }
        },
        confirmButton = { TextButton(onClick = { open = false }) { Text("Close") } },
    )
}

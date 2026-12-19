package com.ferrotune.feature.player

import android.os.SystemClock
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.core.media.SleepTimer
import kotlinx.coroutines.delay

@Composable
internal fun sleepTimerLabel(timer: SleepTimer?): String {
    var now by remember(timer) { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(timer) {
        while (timer is SleepTimer.Deadline) {
            delay(1000)
            now = SystemClock.elapsedRealtime()
        }
    }
    return when (val value = timer) {
        is SleepTimer.Deadline -> formatClockDuration(value.remainingMs(now))
        SleepTimer.Track -> "End of track"
        SleepTimer.Album -> "End of album"
        null -> ""
    }
}

@Composable
internal fun SleepTimerDialog(
    timer: SleepTimer?,
    remotePlayback: Boolean,
    hasAlbum: Boolean,
    onChoose: (SleepTimer?) -> Unit,
    onDismiss: () -> Unit,
) {
    val label = sleepTimerLabel(timer)
    fun choose(value: SleepTimer?) {
        onChoose(value)
        onDismiss()
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Sleep timer") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (remotePlayback) {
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
                    TextButton(onClick = { choose(SleepTimer.Album) }, enabled = hasAlbum) {
                        Text("End of album")
                    }
                    Text("Album mode stops before the next different album in queue order.", style = MaterialTheme.typography.bodySmall)
                }
                if (timer != null) TextButton(onClick = { choose(null) }) { Text("Cancel timer · $label") }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
    )
}

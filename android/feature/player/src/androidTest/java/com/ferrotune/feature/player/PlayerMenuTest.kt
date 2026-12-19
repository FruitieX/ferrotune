package com.ferrotune.feature.player

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.ferrotune.core.designsystem.components.MediaActionSheet
import com.ferrotune.core.media.SleepTimer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class PlayerMenuTest {
    @get:Rule val compose = createComposeRule()

    @Test fun playerActionsCloseSheetAndReflectLyricsAndTimerState() {
        val open = mutableStateOf(true)
        val lyrics = mutableStateOf(false)
        val timer = mutableStateOf<SleepTimer?>(null)
        val dialog = mutableStateOf(false)
        var info = false
        compose.setContent {
            MaterialTheme {
                MediaActionSheet(
                    expanded = open.value,
                    onDismiss = { open.value = false },
                    actions = emptyList(),
                    headerContent = {
                        NowPlayingMenuItems(
                            lyricsVisible = lyrics.value,
                            timer = timer.value,
                            onLyrics = { lyrics.value = !lyrics.value },
                            onTimer = { dialog.value = true },
                            onInfo = { info = true },
                        )
                    },
                )
                if (dialog.value) {
                    SleepTimerDialog(timer.value, false, true, { timer.value = it }, { dialog.value = false })
                }
            }
        }
        fun reopen() = compose.runOnIdle {
            assertTrue(!open.value)
            open.value = true
        }
        compose.onNodeWithText("Lyrics").performClick()
        reopen()
        compose.onNodeWithText("Hide lyrics").performClick()
        reopen()
        compose.onNodeWithText("Sleep timer").performClick()
        compose.onNodeWithText("End of track").performClick()
        reopen()
        compose.onNodeWithText("End of track").assertIsDisplayed()
        compose.onNodeWithText("Playback information").performClick()
        compose.runOnIdle {
            assertTrue(info && !open.value && !lyrics.value)
            assertEquals(SleepTimer.Track, timer.value)
        }
    }
}

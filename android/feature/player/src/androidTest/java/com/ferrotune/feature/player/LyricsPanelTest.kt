package com.ferrotune.feature.player

import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.unit.dp
import com.ferrotune.core.network.generated.LyricLine
import com.ferrotune.core.network.generated.LyricsSource
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class LyricsPanelTest {
    @get:Rule val compose = createComposeRule()

    @Test fun followsPlaybackAllowsReadingAndSeeksToExactTime() {
        val song = mutableStateOf("one")
        val position = mutableLongStateOf(1025L)
        val lines = List(40) { LyricLine(it * 1000L + 25, "Line $it") }
        val plain = LyricsSource("embedded", "A plain song", emptyList())
        val timed = LyricsSource("lrc", "", lines)
        var sought = -1L
        compose.setContent {
            MaterialTheme {
                LyricsPanel(
                    songId = song.value,
                    progress = PlaybackProgress(positionMs = position.longValue),
                    load = { if (it == "one") listOf(plain, timed) else listOf(plain) },
                    onSeek = { sought = it },
                    modifier = Modifier.height(400.dp),
                )
            }
        }
        compose.onNodeWithText("Line 1").assertIsSelected()
        compose.onNodeWithText("Line 2").performClick()
        compose.runOnIdle {
            assertEquals(2025L, sought)
            position.longValue = 20025L
        }
        compose.onNodeWithText("Line 20").assertIsDisplayed().assertIsSelected()
        compose.onNodeWithText("Line 20").performTouchInput { swipeUp() }
        compose.onNodeWithText("Follow").performClick()
        compose.onNodeWithText("Line 20").assertIsDisplayed()
        compose.onNodeWithText("2. LRC · Timed", substring = true).performClick()
        compose.onNodeWithText("1. Embedded · Plain").performClick()
        compose.onNodeWithText("A plain song").assertIsDisplayed()
        compose.runOnIdle { song.value = "two" }
        compose.onNodeWithText("A plain song").assertIsDisplayed()
        compose.onNodeWithText("2. LRC · Timed", substring = true).assertDoesNotExist()
    }
}

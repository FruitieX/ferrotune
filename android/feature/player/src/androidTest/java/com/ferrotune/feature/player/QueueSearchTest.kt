package com.ferrotune.feature.player

import androidx.compose.foundation.layout.Column
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import com.ferrotune.core.network.generated.QueueMatch
import com.ferrotune.core.network.generated.QueueToolsResponse
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class QueueSearchTest {
    @get:Rule val compose = createComposeRule()

    @Test fun inlineSearchFocusesPagesAndPlaysByQueuePosition() {
        val query = mutableStateOf("")
        var revealed = -1
        var played = -1
        var closed = false
        compose.setContent {
            MaterialTheme {
                Column {
                    QueueSearchBar(query.value, { query.value = it }, { closed = true })
                    if (query.value.isNotBlank()) key(query.value) {
                        QueueSearchResults(
                            query.value,
                            load = { text, offset ->
                                val matches = (offset until minOf(offset + 25, 26)).map {
                                    QueueMatch(100L + it, "$text $it", "Sam")
                                }
                                QueueToolsResponse(0, 0, 26, matches)
                            },
                            currentIndex = 0,
                            isPlaying = false,
                            onReveal = { revealed = it },
                            onPlay = { played = it },
                        )
                    }
                }
            }
        }
        compose.onNode(hasSetTextAction()).assertIsFocused().performTextInput("Song")
        // Paging loads on a worker dispatcher outside the Compose test clock.
        fun awaitMatch(title: String) = compose.waitUntil(5000) {
            compose.onAllNodesWithText(title).fetchSemanticsNodes().isNotEmpty()
        }
        awaitMatch("Song 0")
        compose.onNode(hasScrollAction() and !hasSetTextAction()).performScrollToIndex(24)
        compose.waitForIdle()
        compose.onNode(hasScrollAction() and !hasSetTextAction()).performScrollToIndex(25)
        awaitMatch("Song 25")
        compose.onNodeWithText("#126").assertExists()
        compose.onNodeWithText("Song 25").performClick()
        compose.runOnIdle {
            assertEquals(125, revealed)
            assertEquals(-1, played)
            revealed = -1
        }
        compose.onNodeWithContentDescription("Play Song 25").performClick()
        compose.runOnIdle { assertEquals(-1, revealed) }
        compose.onNodeWithContentDescription("Clear filter").performClick()
        compose.onNodeWithText("Song 25").assertDoesNotExist()
        compose.onNodeWithContentDescription("Close queue search").performClick()
        compose.runOnIdle {
            assertEquals(125, played)
            assertEquals(true, closed)
        }
    }
}

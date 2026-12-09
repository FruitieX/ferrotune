package com.ferrotune.core.designsystem.components

import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class TrackRowPlayZoneTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private var plays = 0
    private var clicks = 0
    private var menus = 0

    private fun showRow(showCover: Boolean = true, index: Int? = 3, selectionActive: Boolean = false) {
        compose.setContent {
            MaterialTheme {
                TrackRow(
                    title = "Test song",
                    subtitle = "Artist",
                    coverModel = null,
                    coverSeed = "seed",
                    index = index,
                    showCover = showCover,
                    selectionActive = selectionActive,
                    onClick = { clicks++ },
                    onPlay = { plays++ },
                    onLongClick = { menus++ },
                )
            }
        }
    }

    private fun counts() = Triple(plays, clicks, menus)

    @Test fun tapOnTitleDoesNotPlay() {
        showRow()
        compose.onNodeWithText("Test song").performClick()
        compose.waitForIdle()
        assertEquals(Triple(0, 0, 0), counts())
    }

    @Test fun tapOnPlayZonePlays() {
        showRow()
        compose.onNodeWithTag(PLAY_ZONE_TAG).performClick()
        compose.runOnIdle { assertEquals(Triple(1, 0, 0), counts()) }
    }

    @Test fun doubleTapOnTitlePlays() {
        showRow()
        compose.onNodeWithText("Test song").performTouchInput { doubleClick() }
        compose.runOnIdle { assertEquals(Triple(1, 0, 0), counts()) }
    }

    @Test fun longPressOnPlayZoneOpensMenu() {
        showRow()
        compose.onNodeWithTag(PLAY_ZONE_TAG).performTouchInput { longClick() }
        compose.runOnIdle { assertEquals(Triple(0, 0, 1), counts()) }
    }

    @Test fun rowWithoutIndexOrCoverPlaysOnTap() {
        showRow(showCover = false, index = null)
        compose.onNodeWithText("Test song").performClick()
        compose.runOnIdle { assertEquals(Triple(1, 0, 0), counts()) }
    }

    @Test fun selectingTapsAnywhereSelect() {
        showRow(selectionActive = true)
        compose.onNodeWithText("Test song").performClick()
        compose.runOnIdle { assertEquals(Triple(0, 1, 0), counts()) }
    }
}

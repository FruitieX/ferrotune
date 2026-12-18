package com.ferrotune.feature.player

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class QueueSlideTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test fun releaseSettlesInBothDirections() {
        lateinit var slide: QueueSlide
        var dismissed = false
        compose.setContent {
            val scope = rememberCoroutineScope()
            slide = remember { QueueSlide(scope) }
            LaunchedEffect(Unit) { slide.open() }
            Box(Modifier.fillMaxSize().testTag("panel").queueSlide(slide) { dismissed = true })
        }
        fun drag(fraction: Float) {
            compose.onNodeWithTag("panel").performTouchInput {
                down(Offset(width * 0.15f, height * 0.5f))
                repeat(12) { moveBy(Offset(width * fraction / 12, 0f), delayMillis = 24) }
                advanceEventTime(250)
                up()
            }
        }
        compose.waitForIdle()
        drag(0.15f)
        compose.runOnIdle {
            assertEquals(1f, slide.progress, 0.001f)
            assertFalse(dismissed)
        }
        drag(0.5f)
        compose.runOnIdle {
            assertEquals(0f, slide.progress, 0.001f)
            assertTrue(dismissed)
        }
    }

    @Test fun saveIsInQueueOptions() {
        var saved = false
        compose.setContent {
            QueueHeader(
                dropLabel = null, hasEntries = true, tools = {}, onSave = { saved = true },
                upNextCount = 1, onJumpToCurrent = {}, endlessAutoplay = true,
                onAutoplayChange = {}, onClearAll = {}, onClearUpNext = {}, onClose = {},
            )
        }
        compose.onNodeWithText("Save queue as playlist").assertDoesNotExist()
        compose.onNodeWithContentDescription("Queue options").performClick()
        compose.onNodeWithText("Save queue as playlist").performClick()
        compose.runOnIdle { assertTrue(saved) }
    }
}

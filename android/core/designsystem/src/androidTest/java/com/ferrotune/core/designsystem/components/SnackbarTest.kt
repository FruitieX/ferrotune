package com.ferrotune.core.designsystem.components

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.theme.FerrotuneTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class SnackbarTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun undoSnackbarStaysCenteredWithFeedbackButtonClearance() {
        val host = SnackbarHostState()
        compose.setContent {
            FerrotuneTheme(darkTheme = true) {
                Box(Modifier.fillMaxSize().background(Color.White).testTag("screen")) {
                    FerrotuneSnackbarHost(host, Modifier.align(Alignment.Center), horizontalInset = 60.dp)
                }
                LaunchedEffect(Unit) {
                    host.showSnackbar("Queue replaced", "Undo", duration = SnackbarDuration.Indefinite)
                }
            }
        }
        compose.waitForIdle()
        // Measure the visible surface, excluding the host's layout padding.
        val image = compose.onNodeWithTag("screen").captureToImage().toPixelMap()
        val bar = (0 until image.width).filter { image[it, image.height / 2].luminance() < 0.2f }
        val left = bar.first()
        val right = image.width - 1 - bar.last()
        assertEquals(left.toFloat(), right.toFloat(), 1f)
        assertTrue(right >= with(compose.density) { 60.dp.roundToPx() } - 1)
    }

    @Test
    fun swipesAndCloseDismissWithoutUndoingAndNextMessageStillWorks() {
        val host = SnackbarHostState()
        val results = mutableListOf<SnackbarResult>()
        compose.setContent {
            FerrotuneTheme(darkTheme = true) {
                FerrotuneSnackbarHost(host, Modifier.testTag("host"))
                LaunchedEffect(Unit) {
                    repeat(4) {
                        results += host.showSnackbar("Queue replaced", "Undo", duration = SnackbarDuration.Indefinite)
                    }
                }
            }
        }
        compose.waitForIdle()
        val bar = compose.onNodeWithTag("host")
        val image = bar.captureToImage().toPixelMap()
        assertTrue(image[image.width / 2, image.height / 8].luminance() < 0.2f)
        assertTrue(image.width < compose.activity.resources.displayMetrics.widthPixels)
        bar.performTouchInput { swipeLeft() }
        compose.waitForIdle()
        bar.performTouchInput { swipeRight() }
        compose.waitForIdle()
        compose.onNodeWithContentDescription("Dismiss").performClick()
        compose.onNodeWithText("Undo").performClick()
        compose.runOnIdle {
            assertEquals(List(3) { SnackbarResult.Dismissed } + SnackbarResult.ActionPerformed, results)
        }
    }
}

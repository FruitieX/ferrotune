package com.ferrotune.core.designsystem.components

import androidx.activity.ComponentActivity
import androidx.core.view.WindowCompat
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.recalculateWindowInsets
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Text
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import com.ferrotune.core.designsystem.theme.FerrotuneTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class DetailLayoutTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun uncheckedThumbContrastsInDarkMode() = checkThumb(true)

    @Test
    fun uncheckedThumbContrastsInLightMode() = checkThumb(false)

    private fun checkThumb(dark: Boolean) {
        compose.setContent {
            FerrotuneTheme(darkTheme = dark) {
                FerrotuneSwitch(false, {}, Modifier.testTag("switch"))
            }
        }
        val pixels = compose.onNodeWithTag("switch").captureToImage().toPixelMap()
        val thumb = pixels[pixels.width / 3, pixels.height / 2].luminance()
        val track = pixels[pixels.width * 2 / 3, pixels.height / 2].luminance()
        assertTrue((maxOf(thumb, track) + 0.05f) / (minOf(thumb, track) + 0.05f) >= 3f)
    }

    @Test
    fun filterKeepsResultsVisibleWithKeyboard() {
        compose.runOnUiThread { WindowCompat.setDecorFitsSystemWindows(compose.activity.window, false) }
        val imeHeight = java.util.concurrent.atomic.AtomicInteger()
        val query = mutableStateOf("")
        val windowHeight = java.util.concurrent.atomic.AtomicInteger()
        val status = java.util.concurrent.atomic.AtomicInteger()
        compose.setContent {
            FerrotuneTheme {
                imeHeight.set(WindowInsets.ime.getBottom(LocalDensity.current))
                status.set(WindowInsets.statusBars.getTop(LocalDensity.current))
                windowHeight.set(LocalWindowInfo.current.containerSize.height)
                // Model the player and bottom navigation outside the screen.
                Box(Modifier.fillMaxSize().padding(bottom = 160.dp).recalculateWindowInsets()) {
                    LazyColumn(Modifier.fillMaxSize().imePadding().testTag("results")) {
                        item {
                            DetailHeader(title = "Summer", label = "Album", subtitle = "Sam", meta = "2011 • 15 songs")
                        }
                        item(key = ACTION_BAR_ITEM_KEY) {
                            DetailActionBar(onPlayAll = {}, onShuffle = {}) {
                                FilterPill(query.value, { query.value = it }, modifier = Modifier.weight(1f))
                            }
                        }
                        items(15) { Text("Song $it", Modifier.height(56.dp)) }
                    }
                }
            }
        }
        val field = compose.onNode(hasSetTextAction())
        field.performClick()
        compose.waitUntil(5000) { imeHeight.get() > 0 }
        field.performTextInput("song")
        compose.waitForIdle()
        field.assertIsDisplayed()
        assertTrue(query.value == "song")
        val results = compose.onNodeWithTag("results").fetchSemanticsNode().boundsInRoot
        assertTrue("Results end at keyboard: $results", kotlin.math.abs(results.bottom - (windowHeight.get() - imeHeight.get())) < 3)
        val top = field.fetchSemanticsNode().boundsInRoot.top
        assertTrue("Field near status bar: $top", top >= status.get() && top <= status.get() + with(compose.density) { 48.dp.toPx() })
        val second = compose.onNodeWithText("Song 1").fetchSemanticsNode()
        assertTrue(second.boundsInRoot.bottom <= compose.onNodeWithTag("results").fetchSemanticsNode().boundsInRoot.bottom)
        compose.onNodeWithText("Song 1").assertIsDisplayed()
    }
}

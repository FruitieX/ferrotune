package com.ferrotune.feature.player

import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.network.FerrotuneApiException
import com.ferrotune.core.network.ShuffleSettingsRepository
import com.ferrotune.core.network.generated.GetPreferenceResponse
import com.ferrotune.core.network.generated.SetPreferenceRequest
import com.ferrotune.core.network.generated.ShuffleMode
import com.ferrotune.core.testing.FakeFerrotuneApi
import com.ferrotune.core.testing.FakePlaybackStarter
import com.ferrotune.core.testing.testServerPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ShuffleModeViewModelTest {
    private val starter = FakePlaybackStarter()
    private var reject = false

    /** Shuffles the player had started when the setting was saved. */
    private var shufflesWhenSaved = -1

    private val api = object : FakeFerrotuneApi() {
        override suspend fun setPreference(key: String, request: SetPreferenceRequest): GetPreferenceResponse {
            if (reject) throw FerrotuneApiException(503, "offline")
            assertEquals("shuffle", key)
            shufflesWhenSaved = starter.shuffleChanges.size
            return GetPreferenceResponse(key = key, value = request.value)
        }
    }

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel() =
        ShuffleModeViewModel(ShuffleSettingsRepository(testServerPreferences(api)), starter, UserMessages())

    @Test
    fun `a new mode is saved before the queue is shuffled with it`() {
        val viewModel = viewModel()
        starter.state.value = starter.state.value.copy(isShuffled = true)

        viewModel.change(viewModel.settings.value.copy(mode = ShuffleMode.DRIFT, driftDetours = 25))

        assertEquals(ShuffleMode.DRIFT, viewModel.settings.value.mode)
        assertEquals(25, viewModel.settings.value.driftDetours)
        assertEquals(0, shufflesWhenSaved)
        assertEquals(1, starter.reshuffles)
    }

    @Test
    fun `picking the current mode again only turns shuffle on`() {
        viewModel().pick()

        assertTrue(starter.state.value.isShuffled)
        assertEquals(0, starter.reshuffles)
        assertEquals(-1, shufflesWhenSaved)
    }

    @Test
    fun `the queue keeps its order when the mode could not be saved`() {
        reject = true
        val viewModel = viewModel()

        viewModel.change(viewModel.settings.value.copy(mode = ShuffleMode.SMOOTH))

        assertEquals(ShuffleMode.RANDOM, viewModel.settings.value.mode)
        assertEquals(emptyList<Boolean>(), starter.shuffleChanges)
    }
}

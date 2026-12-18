package com.ferrotune.feature.library.ui

import androidx.lifecycle.SavedStateHandle
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.network.generated.QueueSourceRequest
import com.ferrotune.core.network.generated.RadioResponse
import com.ferrotune.core.network.generated.RadioMatch
import kotlinx.serialization.json.JsonPrimitive
import com.ferrotune.core.testing.FakeApiProvider
import com.ferrotune.core.testing.FakePreferencesApi
import com.ferrotune.core.testing.FakePlaybackStarter
import com.ferrotune.feature.library.data.LibraryRepository
import com.ferrotune.feature.library.testSong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SongRadioViewModelTest {

    @Test
    fun explanationMenuUsesTheSelectedTrackAndRequiresReasons() {
        val matches = listOf(
            RadioMatch(testSong("a"), listOf("Similar sound")),
            RadioMatch(testSong("b"), listOf("A favorite artist")),
            RadioMatch(testSong("c"), emptyList()),
        )
        var opened: RadioMatch? = null
        val action = radioExplanationActions(matches, "b") { opened = it }.single()
        assertEquals("Why this song?", action.label)
        action.onClick()
        assertEquals(matches[1], opened)
        for (id in listOf("c", "missing")) {
            assertEquals(0, radioExplanationActions(matches, id) {}.size)
        }
    }

    private class RadioApi : FakePreferencesApi() {
        lateinit var requested: QueueSourceRequest
        override suspend fun radio(request: QueueSourceRequest): RadioResponse {
            requested = request
            return RadioResponse(listOf("seed", "a", "b", "c").map { RadioMatch(testSong(it), listOf("Similar sound")) })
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

    private fun viewModel(api: RadioApi, starter: FakePlaybackStarter, kind: String = "song", id: String = "seed") = SongRadioViewModel(
        repository = LibraryRepository(FakeApiProvider(api)),
        sessionStarter = starter,
        messages = UserMessages(),
        savedStateHandle = SavedStateHandle(mapOf("songId" to id, "kind" to kind)),
    )

    @Test
    fun `plays the listed songs after the seed, like the web radio page`() {
        val api = RadioApi()
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(api, starter)

        viewModel.play(startSongId = "b")

        val spec = starter.specs.single()
        assertEquals(JsonPrimitive(50), api.requested.filters?.get("familiarity"))
        assertEquals("songRadio", spec.sourceType)
        assertEquals(listOf("seed", "a", "b", "c"), spec.songIds)
        assertEquals("b", spec.startSongId)
        assertEquals(2, spec.startIndex)
    }

    @Test
    fun dailyMixAndCollectionSeedsPreserveControlsAndExplanations() {
        for (kind in listOf("daily", "album", "artist")) {
            val api = RadioApi()
            val starter = FakePlaybackStarter()
            val model = viewModel(api, starter, kind, "discover")
            assertEquals(if (kind == "daily") 10 else 50, model.uiState.value.familiarity)
            model.load(85)
            assertEquals(listOf("Similar sound"), model.uiState.value.matches.first().reasons)
            model.play()
            val spec = starter.specs.single()
            assertEquals("${kind}Radio", spec.sourceType)
            assertEquals("discover", spec.sourceId)
            assertEquals(JsonPrimitive(85), spec.filters["familiarity"])
            assertEquals(api.requested.filters, spec.filters)
        }
    }

    @Test
    fun `play all starts at the seed`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(RadioApi(), starter)

        viewModel.play(shuffle = true)

        val spec = starter.specs.single()
        assertEquals(0, spec.startIndex)
        assertEquals(true, spec.shuffle)
        assertEquals(listOf("seed", "a", "b", "c"), spec.songIds)
    }
}

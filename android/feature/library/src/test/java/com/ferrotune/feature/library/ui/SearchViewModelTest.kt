package com.ferrotune.feature.library.ui

import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.testing.FakeApiProvider
import com.ferrotune.core.testing.FakeFerrotuneApi
import com.ferrotune.core.testing.FakePlaybackStarter
import com.ferrotune.feature.library.data.LibraryRepository
import com.ferrotune.feature.library.data.LibraryFilters
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class SearchViewModelTest {

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun viewModel(starter: FakePlaybackStarter = FakePlaybackStarter()) =
        SearchViewModel(LibraryRepository(FakeApiProvider(FakeFerrotuneApi())), starter, UserMessages())

    @Test
    fun `query changes update state`() {
        val viewModel = viewModel()

        viewModel.onQueryChange("beach")

        assertEquals("beach", viewModel.uiState.value.query)
    }

    @Test
    fun `playSong ignores blank queries`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(starter)
        viewModel.onQueryChange("   ")

        viewModel.playSong("song-1", position = 0)

        assertTrue(starter.specs.isEmpty())
    }

    @Test
    fun `playSong starts a search queue with the trimmed query`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(starter)
        viewModel.onQueryChange("  beach house  ")

        viewModel.playSong("song-4", position = 3)

        val spec = starter.specs.single()
        assertEquals("search", spec.sourceType)
        assertEquals("song-4", spec.startSongId)
        assertEquals(3, spec.startIndex)
        assertEquals("beach house", (spec.filters["query"] as JsonPrimitive).content)
    }

    @Test
    fun `a saved filter without text applies to playback and suppresses unrelated tabs`() {
        val starter = FakePlaybackStarter()
        val model = viewModel(starter)
        model.applySaved("", LibraryFilters(minLikes = 2))
        assertEquals(listOf(SearchTab.ALL, SearchTab.SONGS), model.uiState.value.tabs)
        model.playSong("song-2", 0)
        assertEquals(JsonPrimitive(2), starter.specs.single().filters["minLikes"])
        assertEquals(JsonPrimitive("*"), starter.specs.single().filters["query"])
    }
}

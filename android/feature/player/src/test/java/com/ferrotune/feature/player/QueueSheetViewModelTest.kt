package com.ferrotune.feature.player

import androidx.paging.PagingSource
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.media.PlaybackState
import com.ferrotune.core.media.OfflineQueueSource
import com.ferrotune.core.media.TrackInfo
import com.ferrotune.core.media.GetQueueResponse
import com.ferrotune.core.media.QueueWindow
import kotlinx.coroutines.flow.flowOf
import com.ferrotune.core.media.PlaybackStatus
import com.ferrotune.core.testing.FakeApiProvider
import com.ferrotune.core.testing.FakePlaybackStarter
import com.ferrotune.feature.player.data.FakeQueueApi
import com.ferrotune.feature.player.data.QueueEntry
import com.ferrotune.feature.player.data.QueuePagingSource
import com.ferrotune.feature.player.data.QueueRepository
import com.ferrotune.feature.player.data.alignedQueueKey
import com.ferrotune.feature.player.data.testQueueResponse
import com.ferrotune.feature.player.data.testSong
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.launchIn
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class QueueSheetViewModelTest {

    @Before
    fun setUp() {
        Dispatchers.setMain(UnconfinedTestDispatcher())
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun starter(): FakePlaybackStarter = FakePlaybackStarter().apply {
        state.value = PlaybackState(
            sessionId = "session-1",
            queueIndex = 1,
            queueLength = 3,
            status = PlaybackStatus.PLAYING,
            sourceName = "Library",
            sourceType = "library",
        )
    }

    private val offline = object : OfflineQueueSource {
        override val available = flowOf(setOf("saved"))
        override suspend fun offlineQueue(
            sourceType: String, sourceId: String?, startSongId: String?, songIds: List<String>?, shuffle: Boolean,
        ): GetQueueResponse {
            assertEquals(listOf("saved"), songIds)
            assertEquals("saved", startSongId)
            return GetQueueResponse(totalCount = 1, currentIndex = 0, positionMs = 0, isShuffled = false,
                repeatMode = "off", window = QueueWindow(0, emptyList()))
        }
    }

    private fun viewModel(
        api: FakeQueueApi = FakeQueueApi(),
        starter: FakePlaybackStarter = starter(),
    ) = QueueSheetViewModel(QueueRepository(FakeApiProvider(api)), starter, UserMessages(), offline).also {
        it.uiState.launchIn(TestScope(UnconfinedTestDispatcher()))
    }

    @Test
    fun reopeningReusesPagesUntilTheQueueOrAutoplayChanges() = runBlocking {
        val playback = starter()
        val model = viewModel(starter = playback)
        val initial = model.entries.first()
        playback.state.value = playback.state.value.copy(positionMs = 1000)
        assertSame(initial, model.entries.first())
        playback.endlessAutoplay.value = true
        val enabled = model.entries.first()
        assertNotSame(initial, enabled)
        assertSame(enabled, model.entries.first())
        playback.state.value = playback.state.value.copy(queueRevision = 1)
        val edited = model.entries.first()
        assertNotSame(enabled, edited)
        playback.state.value = playback.state.value.copy(queueInstanceId = "replacement")
        assertNotSame(edited, model.entries.first())
    }

    @Test
    fun suggestionsTravelWithTheLastRowWithoutAddingQueuePositions() = runBlocking {
        val api = FakeQueueApi().apply {
            queueHandler = {
                val response = testQueueResponse()
                response.copy(window = response.window.copy(autoplay = listOf(testSong("next"))))
            }
        }
        val source = QueueRepository(FakeApiProvider(api)).queuePages("session", includeAutoplay = true)
        val page = source.load(
            PagingSource.LoadParams.Refresh(key = 0, loadSize = 50, placeholdersEnabled = true),
        ) as PagingSource.LoadResult.Page
        assertEquals("true", api.queueParams?.get("includeAutoplay"))
        assertEquals(3, page.data.size)
        assertNull(page.data.first().autoplay)
        assertEquals("Song next", page.data.last().autoplay?.single()?.title)
        assertNull(page.nextKey)
        assertTrue(viewModel(api).offlineSuggestions(emptyList(), emptySet()).isEmpty())
    }

    @Test
    fun localQueueTakesPrecedenceOverAnOldSessionAndSupportsWindowFallback() {
        val tracks = listOf(TrackInfo("saved", "", "Track", "Sam", "Album", null, durationMs = 5000))
        val starter = starter()
        starter.state.value = starter.state.value.copy(loadedWindow = tracks)
        val model = viewModel(starter = starter)
        model.playDownloadedWindow("saved")
        assertEquals(1, starter.offlineQueues.size)
        starter.state.value = starter.state.value.copy(offlineQueue = tracks)
        assertEquals(null, model.uiState.value.sessionId)
        assertEquals(tracks, model.uiState.value.offlineQueue)
    }

    private fun entry(position: Long) = QueueEntry(
        position = position,
        entryId = "entry-$position",
        origin = "source",
        song = testSong("song-$position"),
    )

    @Test
    fun `header mirrors the engine's session, index, and source`() {
        val viewModel = viewModel()

        val state = viewModel.uiState.value
        assertEquals("session-1", state.sessionId)
        assertEquals(1, state.currentIndex)
        assertTrue(state.isPlaying)
        assertEquals("Library", state.sourceName)
    }

    @Test
    fun `jump asks the engine to play the queue index`() {
        val starter = starter()
        val viewModel = viewModel(starter = starter)

        viewModel.jumpTo(2)

        assertEquals(listOf(2), starter.playedAtIndex)
    }

    @Test
    fun `shuffle toggles the engine's shuffle and the header follows`() {
        val starter = starter()
        val viewModel = viewModel(starter = starter)

        viewModel.toggleShuffle()
        assertTrue(viewModel.uiState.value.isShuffled)

        viewModel.toggleShuffle()
        assertEquals(listOf(true, false), starter.shuffleChanges)
        assertEquals(false, viewModel.uiState.value.isShuffled)
    }

    @Test
    fun rejectedRemovalRestoresTheRowWithoutWaitingForATimer() {
        val api = FakeQueueApi().apply { rejectRemoval = true }
        val model = viewModel(api)
        var restored = false
        model.remove(entry(2)) { restored = true }
        assertTrue(restored)
    }

    @Test
    fun `remove, clear, and move go through the API for the session`() {
        val api = FakeQueueApi()
        val starter = starter()
        val viewModel = viewModel(api, starter)
        val offers = mutableListOf<com.ferrotune.core.media.QueueUndo>()
        val observer = TestScope(UnconfinedTestDispatcher()).launch {
            starter.queueUndo.actions.collect { offers += it }
        }

        viewModel.remove(entry(1))
        assertEquals(1L, api.removedPosition)
        assertEquals("session-1", api.removeParams?.get("sessionId"))

        viewModel.moveTo(entry(2), 0)
        assertEquals(2L, api.moveRequest?.fromPosition)
        assertEquals(0L, api.moveRequest?.toPosition)

        viewModel.clear()
        assertTrue(api.cleared)
        assertEquals(listOf("remove-token", "clear-token"), offers.map { it.token })
        assertTrue(offers.all { it.sessionId == "session-1" })
        observer.cancel()
    }

    @Test
    fun `moves between up next and the source list go to the server`() {
        val api = FakeQueueApi()
        val viewModel = viewModel(api)

        viewModel.moveTo(entry(2).copy(origin = "upNext"), 0)
        assertEquals(2L, api.moveRequest?.fromPosition)
        assertEquals(0L, api.moveRequest?.toPosition)

        viewModel.moveTo(entry(0), 1)
        assertEquals(0L, api.moveRequest?.fromPosition)
        assertEquals(1L, api.moveRequest?.toPosition)
    }

    @Test
    fun `a move makes the player reload its upcoming tracks`() {
        val starter = starter()
        val viewModel = viewModel(starter = starter)
        var pageRefreshes = 0
        TestScope(UnconfinedTestDispatcher()).launch { viewModel.pageRefreshes.collect { pageRefreshes++ } }

        viewModel.moveTo(entry(5), 1)

        assertEquals(1, starter.queueRefreshes)
        // Moves refresh the shown pages in place instead of rebuilding the pager.
        assertEquals(1, pageRefreshes)
    }

    @Test
    fun `moving onto the same position is a no-op`() {
        val api = FakeQueueApi()
        val viewModel = viewModel(api)

        viewModel.moveTo(entry(0), -3)

        assertNull(api.moveRequest)
    }

    @Test
    fun `queue pages are aligned and report placeholders around them`() = runBlocking {
        val api = FakeQueueApi().apply {
            queueHandler = { params ->
                val offset = params["offset"]!!.toInt()
                val limit = params["limit"]!!.toInt()
                testQueueResponse(currentIndex = 0, totalCount = minOf(limit, 130 - offset), offset = offset)
                    .copy(totalCount = 130)
            }
        }
        val source = QueuePagingSource(FakeApiProvider(api), "session-1", pageSize = 50)

        val result = source.load(
            PagingSource.LoadParams.Refresh(key = 73, loadSize = 50, placeholdersEnabled = true),
        ) as PagingSource.LoadResult.Page

        assertEquals("50", api.queueParams?.get("offset"))
        assertEquals(50, result.itemsBefore)
        assertEquals(0, result.prevKey)
        assertEquals(50 + result.data.size, result.nextKey)
        assertEquals(130 - 50 - result.data.size, result.itemsAfter)
    }

    @Test
    fun `aligned keys round down to the page start`() {
        assertEquals(0, alignedQueueKey(-4))
        assertEquals(0, alignedQueueKey(49))
        assertEquals(50, alignedQueueKey(50))
        assertEquals(100, alignedQueueKey(149))
    }
}

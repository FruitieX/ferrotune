package com.ferrotune.feature.home.ui

import com.ferrotune.core.network.SavedLibraryView
import com.ferrotune.feature.home.data.createHomeTile
import com.ferrotune.feature.home.data.parseHomeTiles
import com.ferrotune.feature.home.data.HomeTileActionMode
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import com.ferrotune.core.actions.UserMessage
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.network.AccountSwitchResult
import com.ferrotune.core.network.FerrotuneApiException
import com.ferrotune.core.network.generated.AlbumResponse
import com.ferrotune.core.network.generated.AvailablePeriod
import com.ferrotune.core.network.generated.ContinueListeningEntry
import com.ferrotune.core.network.generated.ContinueListeningPlaylist
import com.ferrotune.core.network.generated.DiscoveryResponse
import com.ferrotune.core.network.generated.FerrotuneAlbumListResponse
import com.ferrotune.core.network.generated.GetPreferenceResponse
import com.ferrotune.core.network.generated.HomeContinueListeningSection
import com.ferrotune.core.network.generated.HomeForgottenFavoritesSection
import com.ferrotune.core.network.generated.MostLikedResponse
import com.ferrotune.core.network.generated.MostPlayedRecentlyResponse
import com.ferrotune.core.network.generated.PeriodReview
import com.ferrotune.core.network.generated.PeriodReviewResponse
import com.ferrotune.core.network.generated.PlaylistSongEntry
import com.ferrotune.core.network.generated.PlaylistSongsResponse
import com.ferrotune.core.network.generated.PreferencesResponse
import com.ferrotune.core.network.generated.RediscoverResponse
import com.ferrotune.core.network.generated.RediscoverSection
import com.ferrotune.core.network.generated.SetPreferenceRequest
import com.ferrotune.core.network.generated.SmartPlaylistSongsResponse
import com.ferrotune.core.network.generated.SongResponse
import com.ferrotune.core.testing.FakeAccountSwitcher
import com.ferrotune.core.testing.FakeAccounts
import com.ferrotune.core.testing.FakeApiProvider
import com.ferrotune.core.testing.FakeConnectivityMonitor
import com.ferrotune.core.testing.FakeFerrotuneApi
import com.ferrotune.core.testing.FakePlaybackStarter
import com.ferrotune.core.testing.testAccount
import com.ferrotune.core.testing.testServerPreferences
import com.ferrotune.feature.home.data.DEFAULT_HOME_SECTIONS
import com.ferrotune.feature.home.data.DEFAULT_HOME_TILES
import com.ferrotune.feature.home.data.ForgottenFavoritesSettings
import com.ferrotune.feature.home.data.ForgottenFavoritesSettingsRepository
import com.ferrotune.feature.home.data.HomeLayoutPreferencesRepository
import com.ferrotune.feature.home.data.HomePlaylistType
import com.ferrotune.feature.home.data.HomeRepository
import com.ferrotune.feature.home.data.HomeSectionConfig
import com.ferrotune.feature.home.data.HomeSectionKind
import com.ferrotune.feature.home.data.HomeSectionLoader
import com.ferrotune.feature.home.data.HomeTileConfig
import com.ferrotune.feature.home.data.HomeTileKind
import com.ferrotune.feature.home.data.encodeHomeSections
import com.ferrotune.feature.home.data.encodeHomeTiles
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.TestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonElement
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

internal fun testSong(id: String, title: String = "Song $id"): SongResponse = SongResponse(
    id = id,
    title = title,
    artist = "Artist",
    artistId = "artist-1",
    size = 1024,
    contentType = "audio/flac",
    suffix = "flac",
    duration = 1000,
    path = "Artist/Album/$id.flac",
    created = "2026-01-01T00:00:00.000Z",
    type = "music",
)

internal fun testAlbum(id: String, name: String = "Album $id"): AlbumResponse = AlbumResponse(
    id = id,
    name = name,
    artist = "Artist",
    artistId = "artist-1",
    songCount = 10,
    duration = 3600,
    created = "2026-01-01T00:00:00.000Z",
)

internal fun testContinueListening(): List<ContinueListeningEntry> = listOf(
    ContinueListeningEntry(
        type = "album",
        lastPlayed = "2026-01-01T00:00:00.000Z",
        album = testAlbum("album-1", "Bloom"),
    ),
    ContinueListeningEntry(
        type = "playlist",
        lastPlayed = "2026-01-01T00:00:00.000Z",
        playlist = ContinueListeningPlaylist(
            id = "playlist-1",
            name = "Road trip",
            playlistType = "playlist",
        ),
    ),
)

internal fun testReviewResponse(): PeriodReviewResponse = PeriodReviewResponse(
    review = PeriodReview(
        year = 2026,
        month = 1,
        totalListeningSecs = 3600,
        totalPlayCount = 10,
        uniqueTracks = 5,
        uniqueAlbums = 2,
        uniqueArtists = 1,
        topArtists = emptyList(),
        topAlbums = emptyList(),
        topTracks = emptyList(),
        totalLikes = 0,
        topLikedTracks = emptyList(),
    ),
    availablePeriods = listOf(
        AvailablePeriod(year = 2026, month = null, hasData = true),
        AvailablePeriod(year = 2026, month = 1, hasData = true),
    ),
)

internal open class FakeHomeApi(
    private val tiles: List<HomeTileConfig> = DEFAULT_HOME_TILES,
    private val sections: List<HomeSectionConfig> = DEFAULT_HOME_SECTIONS,
    private val review: PeriodReviewResponse = testReviewResponse(),
) : FakeFerrotuneApi() {
    var continueListeningCalls = 0
    var mostPlayedParams: Map<String, String>? = null
    var forgottenParams: Map<String, String>? = null
    var forgottenCalls = 0
    val albumParams = mutableListOf<Map<String, String>>()
    var similarTracksParams: Map<String, String>? = null
    var playlistSongsId: String? = null
    var playlistSongsParams: Map<String, String>? = null
    var smartPlaylistSongsId: String? = null
    var reviewParams: Map<String, String>? = null
    val preferenceValues = mutableMapOf<String, JsonElement>()
    var offline = false

    private fun failWhenOffline() {
        if (offline) throw FerrotuneApiException(0, "Can't reach the server")
    }

    override suspend fun preferences(): PreferencesResponse = PreferencesResponse(
        accentColor = "default",
        preferences = mapOf(
            HomeLayoutPreferencesRepository.KEY_TILES to encodeHomeTiles(tiles),
            HomeLayoutPreferencesRepository.KEY_SECTIONS to encodeHomeSections(sections),
        ),
    )

    override suspend fun setPreference(
        key: String,
        request: SetPreferenceRequest,
    ): GetPreferenceResponse {
        preferenceValues[key] = request.value
        return GetPreferenceResponse(key = key, value = request.value)
    }

    override suspend fun continueListening(
        params: Map<String, String>,
    ): HomeContinueListeningSection {
        failWhenOffline()
        continueListeningCalls++
        return HomeContinueListeningSection(entries = testContinueListening(), total = 2)
    }

    override suspend fun mostPlayedRecently(
        params: Map<String, String>,
    ): MostPlayedRecentlyResponse {
        failWhenOffline()
        mostPlayedParams = params
        return MostPlayedRecentlyResponse(song = listOf(testSong("song-1")), total = 1)
    }

    override suspend fun mostLiked(params: Map<String, String>): MostLikedResponse {
        failWhenOffline()
        return MostLikedResponse(song = emptyList(), total = 0)
    }

    override suspend fun forgottenFavorites(
        params: Map<String, String>,
    ): HomeForgottenFavoritesSection {
        failWhenOffline()
        forgottenParams = params
        forgottenCalls++
        return HomeForgottenFavoritesSection(
            song = listOf(testSong("song-2")),
            total = 1,
            seed = 42,
        )
    }

    override suspend fun albums(params: Map<String, String>): FerrotuneAlbumListResponse {
        failWhenOffline()
        albumParams.add(params)
        return FerrotuneAlbumListResponse(
            album = listOf(testAlbum("album-${params["type"]}")),
            total = 1,
            seed = 7,
        )
    }

    override suspend fun discoverySimilarSongs(params: Map<String, String>): DiscoveryResponse {
        failWhenOffline()
        similarTracksParams = params
        return DiscoveryResponse(
            song = listOf(testSong("song-3")),
            total = 1,
            seed = 1,
            count = 1,
            excludeRecentDays = 0,
        )
    }

    override suspend fun playlistSongs(
        id: String,
        params: Map<String, String>,
    ): PlaylistSongsResponse {
        failWhenOffline()
        playlistSongsId = id
        playlistSongsParams = params
        return PlaylistSongsResponse(
            id = id,
            name = "Road trip",
            owner = "tester",
            public = false,
            totalEntries = 1,
            matchedCount = 1,
            missingCount = 0,
            duration = 1000,
            filteredCount = 1,
            created = "2026-01-01T00:00:00.000Z",
            changed = "2026-01-01T00:00:00.000Z",
            sharedWithMe = false,
            canEdit = true,
            entries = listOf(
                PlaylistSongEntry(
                    entryId = "entry-1",
                    position = 0,
                    entryType = "song",
                    song = testSong("song-4"),
                ),
            ),
        )
    }

    override suspend fun smartPlaylistSongs(
        id: String,
        params: Map<String, String>,
    ): SmartPlaylistSongsResponse {
        failWhenOffline()
        smartPlaylistSongsId = id
        return SmartPlaylistSongsResponse(
            id = id,
            name = "Smart",
            totalCount = 1,
            totalDuration = 1000,
            offset = 0,
            songs = listOf(testSong("song-5")),
        )
    }

    override suspend fun periodReview(params: Map<String, String>): PeriodReviewResponse {
        reviewParams = params
        return review
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class HomeViewModelTest {

    private lateinit var mainDispatcher: TestDispatcher

    @Before
    fun setUp() {
        mainDispatcher = UnconfinedTestDispatcher()
        Dispatchers.setMain(mainDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun drain() = mainDispatcher.scheduler.advanceUntilIdle()

    private fun viewModel(
        api: FakeHomeApi = FakeHomeApi(),
        starter: FakePlaybackStarter = FakePlaybackStarter(),
        switcher: FakeAccountSwitcher = FakeAccountSwitcher(),
        connectivity: FakeConnectivityMonitor = FakeConnectivityMonitor(),
    ): HomeViewModel {
        val provider = FakeApiProvider(api)
        val account = testAccount()
        return HomeViewModel(
            repository = HomeRepository(provider),
            layoutRepository = HomeLayoutPreferencesRepository(testServerPreferences(provider.api)),
            forgottenFavoritesSettings = ForgottenFavoritesSettingsRepository(
                testServerPreferences(provider.api),
            ),
            sectionLoader = HomeSectionLoader(HomeRepository(provider)),
            sessionStarter = starter,
            accounts = FakeAccounts(listOf(account), account.id),
            accountSwitcher = switcher,
            messages = messages,
            connectivity = connectivity,
        ).also { drain() }
    }

    private val messages = UserMessages()
    private val receivedMessages = mutableListOf<UserMessage>()

    @Before
    fun recordMessages() {
        CoroutineScope(UnconfinedTestDispatcher()).launch {
            messages.messages.collect { receivedMessages += it }
        }
    }

    @Test
    fun `quick tiles persist criteria and resolve their playback sources on tap`() = runTest {
        val repo = HomeRepository(FakeApiProvider(FakeHomeApi()))
        val view = SavedLibraryView("songs", "Jazz", "", JsonObject(mapOf("genre" to JsonPrimitive("Jazz"))))
        val tiles = listOf(
            createHomeTile(HomeTileKind.SAVED_SEARCH, HomeTileActionMode.SHUFFLE).copy(savedView = view),
            createHomeTile(HomeTileKind.DAILY_MIX).copy(mixId = "familiar"),
        )
        assertEquals(tiles, parseHomeTiles(encodeHomeTiles(tiles)))
        val saved = repo.quickQueue(tiles.first())
        assertTrue(saved.shuffle)
        assertEquals(view.filters["genre"], saved.filters["genre"])
        assertEquals(JsonPrimitive("*"), saved.filters["query"])
        assertEquals("familiar", repo.quickQueue(tiles.last()).sourceId)
        assertEquals("album-random", repo.quickQueue(createHomeTile(HomeTileKind.RANDOM_ALBUM)).sourceId)
        assertEquals(JsonPrimitive(0), repo.quickQueue(createHomeTile(HomeTileKind.NEVER_PLAYED)).filters["maxPlayCount"])
        assertNotNull(repo.quickQueue(createHomeTile(HomeTileKind.REDISCOVER)).filters["lastPlayedBefore"])
        val downloads = repo.quickQueue(createHomeTile(HomeTileKind.DOWNLOADS))
        assertTrue(downloads.shuffle)
        assertEquals("downloads", downloads.sourceType)
    }

    @Test
    fun `load populates tiles, sections, and server url`() {
        val api = FakeHomeApi()

        val viewModel = viewModel(api)
        val state = viewModel.uiState.value

        assertEquals("http://localhost:4040", state.serverUrl)
        assertEquals(2, state.tiles.size)
        assertEquals(1, api.continueListeningCalls)
        assertEquals("15", api.mostPlayedParams?.get("size"))
        assertEquals("medium", api.mostPlayedParams?.get("inlineImages"))
        val mixes = state.sections.single { it.config.kind == HomeSectionKind.DAILY_MIXES }
        assertFalse(mixes.isEmpty)
        assertEquals("daily-mixes", mixes.config.id)
        assertEquals("Daily mixes", homeSectionLabel(mixes.config))
        val continueListening = state.sections
            .first { it.config.kind == HomeSectionKind.CONTINUE_LISTENING }
        assertEquals(2, continueListening.entries.size)
        val mostPlayed = state.sections
            .first { it.config.kind == HomeSectionKind.MOST_PLAYED_RECENTLY }
        assertEquals(1, mostPlayed.songs.size)
    }

    @Test
    fun `offline failures show the offline state and reload once back online`() {
        val api = FakeHomeApi().apply { offline = true }
        val connectivity = FakeConnectivityMonitor(online = false)

        val viewModel = viewModel(api, connectivity = connectivity)
        assertTrue(viewModel.uiState.value.offline)
        assertEquals("Can't reach the server", viewModel.uiState.value.error)
        assertTrue(viewModel.uiState.value.sections.isEmpty())

        api.offline = false
        connectivity.isOnline.value = true
        drain()

        val state = viewModel.uiState.value
        assertFalse(state.offline)
        assertNull(state.error)
        assertTrue(state.sections.isNotEmpty())
    }

    @Test
    fun `most played recently uses the configured period`() {
        val api = FakeHomeApi(
            sections = listOf(
                HomeSectionConfig(
                    id = "most-played-recently",
                    kind = HomeSectionKind.MOST_PLAYED_RECENTLY,
                    mostPlayedRecentlyDays = 7,
                ),
            ),
        )

        viewModel(api)

        val since = api.mostPlayedParams?.get("since")
        assertNotNull(since)
        val format = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        val expected = System.currentTimeMillis() - 7L * 24 * 60 * 60 * 1000
        assertTrue(abs(format.parse(since!!)!!.time - expected) < 60_000)
    }

    @Test
    fun `forgotten favorites leaves thresholds to the server`() {
        val api = FakeHomeApi(
            sections = listOf(
                HomeSectionConfig(id = "forgotten-favorites", kind = HomeSectionKind.FORGOTTEN_FAVORITES),
            ),
        )

        viewModel(api)

        assertNotNull(api.forgottenParams)
        assertNull(api.forgottenParams?.get("minPlays"))
        assertNull(api.forgottenParams?.get("notPlayedSinceDays"))
    }

    @Test
    fun `saving forgotten favorites settings refetches home`() {
        val api = FakeHomeApi(
            sections = listOf(
                HomeSectionConfig(id = "forgotten-favorites", kind = HomeSectionKind.FORGOTTEN_FAVORITES),
            ),
        )
        val provider = FakeApiProvider(api)
        val settings = ForgottenFavoritesSettingsRepository(testServerPreferences(provider.api))
        HomeViewModel(
            repository = HomeRepository(provider),
            layoutRepository = HomeLayoutPreferencesRepository(testServerPreferences(provider.api)),
            forgottenFavoritesSettings = settings,
            sectionLoader = HomeSectionLoader(HomeRepository(provider)),
            sessionStarter = FakePlaybackStarter(),
            accounts = FakeAccounts(listOf(testAccount()), testAccount().id),
            accountSwitcher = FakeAccountSwitcher(),
            messages = UserMessages(),
            connectivity = FakeConnectivityMonitor(),
        )
        drain()
        val callsBefore = api.forgottenCalls

        runBlocking { settings.set(ForgottenFavoritesSettings(minPlays = 3, notPlayedSinceDays = 30)) }
        drain()

        assertEquals(callsBefore + 1, api.forgottenCalls)
        assertEquals(ForgottenFavoritesSettings(3, 30), settings.settings.value)
    }

    @Test
    fun `rediscover batches enabled sections and links the queue back to its shelf`() {
        val calls = mutableListOf<String>()
        val api = object : FakeHomeApi(
            sections = DEFAULT_HOME_SECTIONS.map { it.copy(enabled = it.kind.rediscoverId != null && it.kind != HomeSectionKind.DEEP_CUTS) },
        ) {
            override suspend fun rediscover(sections: String): RediscoverResponse {
                calls += sections
                return RediscoverResponse(
                    sections.split(",").map { kind ->
                        when (kind) {
                            "forgottenAlbums" -> RediscoverSection(kind, emptyList(), listOf(testAlbum("old")))
                            "finishAlbum" -> RediscoverSection(kind, listOf(testSong("next")), emptyList())
                            else -> RediscoverSection(kind, emptyList(), emptyList())
                        }
                    },
                )
            }
        }
        val starter = FakePlaybackStarter()
        val model = viewModel(api, starter)
        assertEquals(7, calls.single().split(",").size)
        assertFalse("deepCuts" in calls.single())
        val sections = model.uiState.value.sections
        assertEquals("old", sections.first { it.config.id == "forgotten-albums" }.albums.single().id)
        val finish = sections.first { it.config.id == "finish-album" }
        model.playSong(finish, finish.songs.single(), position = 0)
        drain()
        val spec = starter.specs.single()
        assertEquals("next", spec.startSongId)
        assertEquals("rediscover", spec.sourceType)
        assertEquals("finishAlbum", spec.sourceId)
        assertEquals(HomeLinkTarget.Section("finish-album"), queueSourceLinkTarget(spec.sourceType, spec.sourceId, null))
    }

    @Test
    fun `disabled sections are skipped`() {
        val api = FakeHomeApi(
            sections = listOf(
                HomeSectionConfig("daily-mixes", HomeSectionKind.DAILY_MIXES, enabled = false),
                HomeSectionConfig(
                    id = "continue-listening",
                    kind = HomeSectionKind.CONTINUE_LISTENING,
                    enabled = false,
                ),
            ),
        )

        val viewModel = viewModel(api)
        val state = viewModel.uiState.value

        assertFalse(state.sections.any { it.config.kind == HomeSectionKind.DAILY_MIXES })
        assertEquals(0, api.continueListeningCalls)
        assertNull(
            state.sections
                .firstOrNull { it.config.kind == HomeSectionKind.CONTINUE_LISTENING },
        )
    }

    @Test
    fun `playlist section loads its songs`() {
        val api = FakeHomeApi(
            sections = listOf(
                HomeSectionConfig(
                    id = "playlist-section",
                    kind = HomeSectionKind.PLAYLIST_SONGS,
                    playlistId = "playlist-1",
                    playlistName = "Road trip",
                    playlistType = HomePlaylistType.PLAYLIST,
                ),
            ),
        )

        val viewModel = viewModel(api)
        val state = viewModel.uiState.value

        assertEquals("playlist-1", api.playlistSongsId)
        val section = state.sections
            .first { it.config.kind == HomeSectionKind.PLAYLIST_SONGS }
        assertEquals(1, section.songs.size)
    }

    @Test
    fun `playSection starts the section queue with its filters`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(starter = starter)
        val section = viewModel.uiState.value.sections
            .first { it.config.kind == HomeSectionKind.MOST_PLAYED_RECENTLY }

        viewModel.playSection(section, shuffle = true)
        drain()

        val spec = starter.specs.single()
        assertEquals("mostPlayedRecently", spec.sourceType)
        assertNull(spec.sourceId)
        assertTrue(spec.shuffle)
        assertNotNull(spec.filters["since"])
    }

    @Test
    fun `playContinueListening starts album and playlist queues`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(starter = starter)
        val entries = viewModel.uiState.value.sections
            .first { it.config.kind == HomeSectionKind.CONTINUE_LISTENING }
            .entries

        viewModel.playContinueListening(entries[0])
        viewModel.playContinueListening(entries[1])
        drain()

        assertEquals("album", starter.specs[0].sourceType)
        assertEquals("album-1", starter.specs[0].sourceId)
        assertEquals("playlist", starter.specs[1].sourceType)
        assertEquals("playlist-1", starter.specs[1].sourceId)
    }

    @Test
    fun `playback failure is reported as a message`() {
        val viewModel = viewModel(starter = FakePlaybackStarter(failure = "offline"))
        val section = viewModel.uiState.value.sections
            .first { it.config.kind == HomeSectionKind.SIMILAR_TRACKS }

        viewModel.playSong(section, section.songs.single(), position = 0)
        drain()

        assertEquals(UserMessage("Couldn't start playback: offline", isError = true), receivedMessages.single())
    }

    @Test
    fun `playing a section song keeps the section's discovery seed`() {
        val starter = FakePlaybackStarter()
        val viewModel = viewModel(starter = starter)
        val section = viewModel.uiState.value.sections
            .first { it.config.kind == HomeSectionKind.SIMILAR_TRACKS }
        val song = section.songs.single()

        viewModel.playSong(section, song, position = 0)
        drain()

        val spec = starter.specs.single()
        assertEquals("similarTracks", spec.sourceType)
        assertEquals(song.id, spec.startSongId)
        assertEquals(0, spec.startIndex)
        assertNotNull(spec.filters["seed"])
        assertNotNull(spec.filters["count"])
    }

    @Test
    fun `layout changes refresh home tiles`() {
        val api = FakeHomeApi()
        val provider = FakeApiProvider(api)
        val layoutRepository = HomeLayoutPreferencesRepository(testServerPreferences(provider.api))
        val viewModel = HomeViewModel(
            repository = HomeRepository(provider),
            layoutRepository = layoutRepository,
            forgottenFavoritesSettings = ForgottenFavoritesSettingsRepository(
                testServerPreferences(provider.api),
            ),
            sectionLoader = HomeSectionLoader(HomeRepository(provider)),
            sessionStarter = FakePlaybackStarter(),
            accounts = FakeAccounts(listOf(testAccount()), testAccount().id),
            accountSwitcher = FakeAccountSwitcher(),
            messages = UserMessages(),
            connectivity = FakeConnectivityMonitor(),
        )
        drain()
        assertEquals(DEFAULT_HOME_TILES.size, viewModel.uiState.value.tiles.size)

        runBlocking {
            layoutRepository.setTiles(
                listOf(
                    HomeTileConfig(
                        id = "switch",
                        kind = HomeTileKind.ACCOUNT_SWITCH,
                        accountKey = "other@http://localhost:4040",
                        accountLabel = "Other",
                    ),
                ),
            )
        }
        drain()

        val tiles = viewModel.uiState.value.tiles
        assertEquals(1, tiles.size)
        assertEquals(HomeTileAction.SwitchAccount("other@http://localhost:4040"), tiles.single().action)
    }

    @Test
    fun `account switch tile delegates to the switcher`() {
        val switcher = FakeAccountSwitcher()
        val api = FakeHomeApi(
            tiles = listOf(
                HomeTileConfig(
                    id = "switch",
                    kind = HomeTileKind.ACCOUNT_SWITCH,
                    accountKey = "other@http://localhost:4040",
                    accountLabel = "Other",
                ),
            ),
        )

        val viewModel = viewModel(api, switcher = switcher)
        viewModel.onTileAction(viewModel.uiState.value.tiles.single().action)
        drain()

        assertEquals(listOf("other@http://localhost:4040"), switcher.switchedTo)
        assertTrue(receivedMessages.isEmpty())
    }

    @Test
    fun `switch account tiles show only for accounts signed in on this device`() {
        val api = FakeHomeApi(
            tiles = listOf(
                HomeTileConfig(id = "favorites", kind = HomeTileKind.FAVORITES),
                HomeTileConfig(id = "known", kind = HomeTileKind.ACCOUNT_SWITCH, accountKey = testAccount().id),
                HomeTileConfig(id = "unknown", kind = HomeTileKind.ACCOUNT_SWITCH, accountKey = "7@http://elsewhere:4040"),
            ),
        )

        val state = viewModel(api).uiState.value

        assertEquals(3, state.tiles.size)
        assertEquals(listOf("favorites", "known"), state.visibleTiles.map { it.id })
    }

    @Test
    fun `switch failure surfaces an error`() {
        val switcher = FakeAccountSwitcher(
            result = AccountSwitchResult.Failure("token expired"),
        )
        val api = FakeHomeApi(
            tiles = listOf(
                HomeTileConfig(
                    id = "switch",
                    kind = HomeTileKind.ACCOUNT_SWITCH,
                    accountKey = "other@http://localhost:4040",
                ),
            ),
        )

        val viewModel = viewModel(api, switcher = switcher)
        val state = viewModel.uiState.value
        viewModel.onTileAction(state.tiles.single().action)
        drain()

        assertEquals(UserMessage("token expired", isError = true), receivedMessages.single())
    }
}

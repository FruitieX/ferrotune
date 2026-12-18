package com.ferrotune.feature.downloads.data

import com.ferrotune.core.database.toDownloadedSong
import com.ferrotune.core.media.DownloadInfo
import com.ferrotune.core.media.DownloadStateEventPayload
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import com.ferrotune.core.network.generated.FerrotunePlayHistoryEntry
import com.ferrotune.core.network.generated.FerrotunePlayHistoryResponse
import com.ferrotune.core.network.generated.FerrotuneStarredResponse
import com.ferrotune.core.network.generated.QueueSourceRequest
import com.ferrotune.core.network.generated.RadioMatch
import com.ferrotune.core.network.generated.RadioResponse
import com.ferrotune.core.testing.FakeApiProvider
import com.ferrotune.core.testing.testServerPreferences
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AutomaticDownloadsTest {
    private val engine = FakeDownloadEngine()
    private val dao = FakeDownloadDao()
    private var daily = "today"
    private val api = object : FakeDownloadApi() {
        override suspend fun starred() = FerrotuneStarredResponse(songs = listOf(testSongResponse("favorite")))

        override suspend fun history(params: Map<String, String>): FerrotunePlayHistoryResponse {
            assertEquals("50", params["size"])
            val entry = FerrotunePlayHistoryEntry(
                playedAt = "now", id = "recent", title = "Track", artist = "Artist", artistId = "artist",
                size = 100, contentType = "audio/flac", suffix = "flac", duration = 12,
                path = "track.flac", created = "now", type = "music",
            )
            return FerrotunePlayHistoryResponse(listOf(entry, entry))
        }

        override suspend fun radio(request: QueueSourceRequest): RadioResponse {
            assertEquals("dailyRadio", request.sourceType)
            assertEquals("discover", request.sourceId)
            assertEquals(JsonPrimitive(30), request.filters?.get("count"))
            check(daily.isNotEmpty())
            return RadioResponse(listOf(RadioMatch(testSongResponse(daily), emptyList())))
        }
    }
    private val repo = DownloadRepository(
        engine, dao, FakeApiProvider(api), DownloadSettingsRepository(testServerPreferences(api), engine),
    )
    private val policy = OfflinePolicy(
        listOf(OfflinePlaylist("p", "Playlist")), favorites = true, recents = true, discovery = true,
    )

    @Test
    fun offlineSourcesUseOnlyCompleteCopiesIncludingSyncedPlaylistsAndRepeatedIds() = runTest {
        val local = DownloadRepository(
            completedEngine("p-1", "recent", "today"), dao, FakeApiProvider(api),
            DownloadSettingsRepository(testServerPreferences(api), engine),
        )
        local.syncAutomatic("test", policy)
        val source = RoomOfflineQueueSource(local) { setOf("recent") }
        val candidates = source.autoplayCandidates(setOf("p-1"))
        assertEquals("today", candidates?.window?.songs?.single()?.song?.id)
        assertEquals(null, source.autoplayCandidates(setOf("p-1", "today")))
        assertEquals("p-1", source.offlineQueue("playlist", "p", null)!!.window.songs.single().song.id)
        assertEquals("recent", source.offlineQueue("history", null, null)!!.window.songs.single().song.id)
        assertEquals("today", source.offlineQueue("dailyRadio", "discover", null)!!.window.songs.single().song.id)
        assertEquals(null, source.offlineQueue("favorites", null, "favorite"))
        val queue = source.offlineQueue("other", null, "recent", listOf("p-1", "favorite", "recent", "p-1"))!!
        assertEquals(listOf("p-1", "recent", "p-1"), queue.window.songs.map { it.song.id })
        assertEquals(1, queue.currentIndex)
    }

    @Test
    fun completionReconcilesActualBytesAndKeepsExplicitCopies() = runTest {
        repo.syncAutomatic("test", policy.copy(budgetMiB = 10))
        repo.keepSong("recent")
        withContext(Dispatchers.Default) {
            withTimeout(5000) {
                engine.events.subscriptionCount.first { it > 0 }
                val info = DownloadInfo(
                    contentId = "audio:p-1", songId = "p-1", kind = "audio", status = "completed",
                    percent = 100f, bytesDownloaded = 9000000L, bytesTotal = 9000000L,
                )
                engine.events.emit(DownloadStateEventPayload(listOf(info), paused = false, notMetRequirements = 0))
                dao.songs.first { rows -> rows.size == 2 }
            }
        }
        assertEquals(setOf("p-1", "recent"), dao.songIds().toSet())
    }

    @Test
    fun priorityAndSharedTracksRespectStorageAndOwnership() = runTest {
        val sources = listOf(
            OfflineSource("p", "P", listOf("manual", "a", "huge").map(::testSongResponse)),
            OfflineSource("f", "F", listOf("a", "b", "c").map(::testSongResponse)),
        )
        val old = testSongResponse("old").toDownloadedSong().copy(autoOwner = "test")
        val plan = offlinePlan(
            "test", 2048, sources, listOf(old, old.copy(songId = "other", autoOwner = "another"),
                testSongResponse("manual").toDownloadedSong()),
            mapOf("huge" to SongDownloadState("completed", 100f, 9000L, 9000L, null)),
            DownloadSettings(format = "original"),
        )
        assertEquals(listOf("a", "b"), plan.save.map { it.songId })
        assertEquals(setOf("manual", "a", "b"), plan.included)
        assertEquals(listOf("old"), plan.remove)
        dao.upsertSongs(plan.save)
        assertEquals(listOf("b"), overflow(dao.reservations(), mapOf("a" to SongDownloadState("completed", 100f, 1200, 1200, null))))
    }

    @Test
    fun rotatesDailyMixAndPreservesManualAndPromotedSongs() = runTest {
        assertEquals(policy, Json.decodeFromString<OfflinePolicy>(Json.encodeToString(policy)))
        repo.downloadPlaylist("p", "Manual", null)
        repo.syncAutomatic("test", policy)
        assertEquals(listOf("p-1", "favorite", "recent", "today"), engine.enqueued.map { it.first })
        assertEquals(5, dao.containersOnce().size)
        repo.keepSong("recent")
        daily = "tomorrow"
        repo.syncAutomatic("test", policy, background = true)
        assertEquals(listOf("today"), engine.cancelled)
        assertEquals("tomorrow", engine.enqueued.last().first)
        repo.syncAutomatic("test", OfflinePolicy())
        assertEquals(setOf("p-1", "recent"), dao.songIds().toSet())
        assertEquals("Manual", dao.containersOnce().single().name)
        assertEquals(setOf("today", "tomorrow", "favorite"), engine.cancelled.toSet())
    }

    @Test
    fun failedSourceOrStaleRefreshLeavesOldDownloadsIntact() = runTest {
        repo.syncAutomatic("test", policy)
        val before = dao.songsOnce()
        daily = ""
        assertTrue(runCatching { repo.syncAutomatic("test", policy) }.isFailure)
        assertTrue(runCatching { repo.syncAutomatic("test", OfflinePolicy()) { false } }.isFailure)
        assertTrue(runCatching { repo.syncAutomatic("other", OfflinePolicy()) }.isFailure)
        assertEquals(before, dao.songsOnce())
        assertTrue(engine.cancelled.isEmpty())
    }

    @Test
    fun reducingBudgetKeepsFirstFittingSongAndManualPlaylistPromotion() = runTest {
        repo.syncAutomatic("test", policy)
        repo.downloadPlaylist("p", "Keep playlist", null)
        repo.syncAutomatic("test", policy.copy(budgetMiB = 4))
        assertEquals(setOf("favorite", "recent", "p-1"), dao.songIds().toSet())
        assertEquals(listOf("today"), engine.cancelled)
        repo.syncAutomatic("test", OfflinePolicy())
        assertEquals(listOf("p-1"), dao.songIds())
    }
}

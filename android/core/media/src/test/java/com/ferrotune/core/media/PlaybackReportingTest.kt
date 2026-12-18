package com.ferrotune.core.media

import java.io.IOException
import java.util.concurrent.Executor
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class PlaybackReportingTest {
    @get:Rule val folder = TemporaryFolder()
    private val outbox by lazy { PlayReportOutbox(folder.newFile()) }
    private var time = 0L
    private var account = SessionConfig("https://example.com", username = "Sam")
    private var connected = true
    private val delivered = mutableListOf<Pair<SessionConfig, JSONObject>>()
    private val events = mutableListOf<String>()
    private val failures = mutableListOf<Int>()
    private val track = TrackInfo("a", "", "Song", "Sam", "", null, durationMs = 10000)
    private val reporting = PlaybackReporting(
        { outbox }, Executor { it.run() }, { account },
        send = { _, body, config ->
            if (!connected) throw IOException("Disconnected")
            delivered += config to JSONObject(body)
            200
        },
        onScrobbled = { events += it },
        onFailure = { count, _ -> failures += count },
        elapsed = { time },
        now = { 100000 + time },
    )

    @Test
    fun pauseTimeIsExcludedAndPendingScrobbleKeepsItsAccountAndSource() {
        val original = account
        reporting.accrue(true)
        time = 4000
        reporting.accrue(false)
        time = 24000
        reporting.accrue(true)
        reporting.checkThreshold(track, 0.5f, "album", "wrong")
        reporting.flushPending()
        assertTrue(delivered.isEmpty())
        time += 1000
        reporting.accrue(false)
        reporting.checkThreshold(track, 0.5f, "album", "saved")
        assertTrue(delivered.isEmpty())
        account = account.copy(username = "Alex")
        reporting.flushPending()
        reporting.checkThreshold(track, 0.5f, null, null)
        reporting.flushPending()
        assertEquals(original, delivered.single().first)
        assertEquals("saved", delivered.single().second.getString("queueSourceId"))
        assertEquals(listOf("a"), events)
    }

    @Test
    fun checkpointAndCastReportWaitForConnectivityAndReplayOnlyOnce() {
        reporting.report(NativeListeningUpdate("a", 100, 30, false), sendNow = false)
        assertTrue(delivered.isEmpty())
        connected = false
        reporting.cast("b", 200, null, null)
        assertEquals(listOf(2), failures)
        connected = true
        reporting.reconnect(account.copy(username = "Alex"))
        assertTrue(delivered.isEmpty())
        reporting.reconnect(account)
        reporting.reconnect(account)
        assertEquals(2, delivered.size)
        assertEquals(30, delivered.first().second.getInt("durationSeconds"))
        assertEquals(listOf("b"), events)
    }
}

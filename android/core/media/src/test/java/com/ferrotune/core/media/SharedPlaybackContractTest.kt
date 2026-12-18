package com.ferrotune.core.media

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class SharedPlaybackContractTest {
    private val cases = JSONObject(requireNotNull(javaClass.getResourceAsStream("/contracts.json"))
        .bufferedReader().use { it.readText() })

    @Test
    fun skipWithShuffleAndRepeat() {
        val rows = cases.getJSONArray("skipNext")
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val actual = skipNext(row.getInt("current"), row.getInt("total"), row.getString("repeat"), row.getBoolean("shuffle"))
            assertEquals(row.toString(), if (row.isNull("next")) null else row.getInt("next"), actual?.index)
            assertEquals(row.toString(), row.getBoolean("reshuffle"), actual?.reshuffle ?: false)
        }
    }

    @Test
    fun listeningThresholdAndRounding() {
        val rows = cases.getJSONArray("listening")
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val elapsed = row.getLong("elapsedMs")
            val tracker = NativeListeningSessionLifecycle(now = { 1000L + elapsed })
            tracker.changeTrack("played")
            tracker.addProgress(elapsed)
            if (row.getBoolean("skipped")) tracker.markSkipped()
            val expected = if (row.isNull("seconds")) null else
                NativeListeningUpdate("played", 1000L, row.getLong("seconds"), row.getBoolean("skipped"))
            assertEquals(row.toString(), expected, tracker.finish())
        }
    }
}

package com.ferrotune.core.media

import com.ferrotune.core.network.generated.QueueSongEntry
import com.ferrotune.core.network.generated.QueueSourceInfo
import com.ferrotune.core.network.generated.QueueWindow as StartWindow
import com.ferrotune.core.network.generated.StartQueueResponse
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class InitialQueueTest {
    @Test
    fun `uses the supplied page only when it contains the playing song`() {
        val song = Json.parseToJsonElement("""{"id":"a","title":"One","duration":180,"computedReplayGainTrackGain":-3.5}""")
        val response = StartQueueResponse(
            totalCount = 50000, currentIndex = 42, isShuffled = true, repeatMode = "off", upNextCount = 0,
            source = QueueSourceInfo(type = "library", instanceId = "queue"),
            window = StartWindow(42, listOf(QueueSongEntry("entry", position = 42, origin = "source", song = song))),
        )
        val api = FerrotuneApiClient()
        val page = requireNotNull(api.initialWindow(response))
        assertEquals("queue", page.instanceId)
        assertEquals(42, page.currentIndex)
        assertEquals(50000, page.totalCount)
        assertEquals(-3.5f, page.window.songs.single().song.computedReplayGainTrackGain)
        assertNull(api.initialWindow(response.copy(currentIndex = 43)))
    }
}

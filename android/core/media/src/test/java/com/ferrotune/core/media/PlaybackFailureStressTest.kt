package com.ferrotune.core.media

import android.media.AudioDeviceInfo
import androidx.media3.common.PlaybackException
import org.junit.Assert.*
import org.junit.Test

class PlaybackFailureStressTest {
    @Test
    fun reconnectCannotReviveLostBluetoothRoutesOrAnOldOwner() {
        val tasks = mutableListOf<Runnable>()
        // Keep removed callbacks to simulate work already dispatched to the looper.
        val recovery = PlaybackRecovery({ task, _ -> tasks += task }, {})
        val coordinator = PlaybackCoordinator()
        val owner = PlaybackOwnership { recovery.cancel() }
        val sse = SseConnectionGeneration()
        val entry = PlaybackRecovery.Entry("song", 4, "entry-4")
        var resumed = 0
        val routes = listOf(
            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            AudioDeviceInfo.TYPE_BLE_HEADSET,
            AudioDeviceInfo.TYPE_BLE_SPEAKER,
        )
        assertFalse(isNoisyOutputType(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER))
        repeat(100) { cycle ->
            owner.claim("phone", cycle.toLong())
            coordinator.restoreOutput()
            recovery.reset()
            val oldStream = sse.advance()
            val intent = coordinator.intent
            repeat(PlaybackRecovery.MAX_RETRIES) { attempt ->
                val error = classifyPlaybackError(PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED,
                    listOf(null, 408, 429, 502, 503)[attempt], null)
                assertTrue(recovery.beginRetry(error.retryable, offline = false))
                recovery.schedule(entry, 500, { entry }, { 600 }, { 900 }) {
                    assertEquals(900L, it)
                    if (coordinator.blockedBy(intent) == null) resumed++
                }
            }
            assertFalse(recovery.beginRetry(true, offline = false))
            val removed = isNoisyOutputType(routes[(cycle / 4) % routes.size])
            assertEquals(OutputRemoval.IGNORE, outputRemoval(removed, false, true, false))
            assertEquals(OutputRemoval.RECHECK, outputRemoval(removed, true, true, true))
            assertEquals(OutputRemoval.PAUSE, outputRemoval(removed, true, false, true))
            when (cycle % 4) {
                0 -> if (outputRemoval(removed, true, true, false) == OutputRemoval.PAUSE) coordinator.loseOutput()
                1 -> owner.takeOver("desktop")
                2 -> coordinator.pause()
                else -> Unit
            }
            val fresh = sse.advance()
            assertFalse(sse.isCurrent(oldStream))
            assertTrue(sse.isCurrent(fresh))
            tasks.asReversed().forEach { it.run() }
            tasks.clear()
            assertNull(recovery.pendingTrackId)
            assertEquals((cycle + 1) / 4, resumed)
        }
    }

    @Test
    fun expiredSessionAndOfflinePlaybackNeverEnterNetworkBackoff() {
        val recovery = PlaybackRecovery({ _, _ -> fail("unexpected retry") }, {})
        repeat(100) {
            for (status in listOf(401, 403)) {
                val error = classifyPlaybackError(PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS, status, null)
                assertEquals(PlaybackErrorCategory.AUTH, error.category)
                assertFalse(recovery.beginRetry(error.retryable, offline = false))
                assertNull(transcodedStreamRetryDelayMs(it + 1, status))
            }
            assertFalse(recovery.beginRetry(true, offline = true))
        }
        assertEquals(0, recovery.attempts)
    }
}

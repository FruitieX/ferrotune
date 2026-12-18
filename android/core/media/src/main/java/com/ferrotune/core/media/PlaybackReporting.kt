package com.ferrotune.core.media

import java.io.IOException
import java.util.concurrent.Executor
import org.json.JSONObject

/** Player-thread accounting with ordered, account-bound writes on the service's IO executor. */
internal class PlaybackReporting(
    outboxProvider: () -> PlayReportOutbox,
    private val executor: Executor,
    private val session: () -> SessionConfig?,
    private val send: (String, String, SessionConfig) -> Int,
    private val onScrobbled: (String) -> Unit,
    private val onFailure: (Int, IOException) -> Unit,
    private val elapsed: () -> Long,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val outbox by lazy(outboxProvider)
    val listening = NativeListeningSessionLifecycle(now = now)
    private var since: Long? = null
    private var listened = 0L
    private var reached = false
    private var pending: Pair<SessionConfig, PlayReport>? = null

    fun accrue(stillPlaying: Boolean) {
        val time = elapsed()
        since?.let {
            val delta = (time - it).coerceAtLeast(0)
            listened += delta
            listening.addProgress(delta)
        }
        since = time.takeIf { stillPlaying }
    }

    fun resetThreshold() {
        listened = 0
        reached = false
    }

    fun checkThreshold(track: TrackInfo?, fraction: Float, sourceType: String?, sourceId: String?) {
        if (reached || track == null || track.durationMs <= 0 || listened.toFloat() / track.durationMs < fraction) return
        val config = session() ?: return
        reached = true
        flushPending()
        // Wait for a pause or transition to avoid waking the radio mid-song.
        pending = config to scrobble(config, track.id, now(), sourceType, sourceId)
    }

    fun flushPending() {
        val (config, report) = pending ?: return
        pending = null
        store(config, report, true)
    }

    fun cast(songId: String, timestamp: Long, sourceType: String?, sourceId: String?) {
        val config = session() ?: return
        store(config, scrobble(config, songId, timestamp, sourceType, sourceId), true)
    }

    private fun scrobble(config: SessionConfig, id: String, timestamp: Long, type: String?, source: String?) =
        PlayReport(
            account = playReportAccount(config),
            path = SCROBBLE_PATH,
            key = "scrobble:$id:$timestamp",
            body = JSONObject().put("id", id).put("time", timestamp).put("submission", true)
                .put("queueSourceType", type).put("queueSourceId", source).toString(),
        )

    fun report(update: NativeListeningUpdate, sendNow: Boolean = true) {
        val config = session() ?: return
        store(config, listeningReport(playReportAccount(config), update), sendNow)
    }

    private fun store(config: SessionConfig, report: PlayReport, sendNow: Boolean) {
        executor.execute {
            outbox.add(report)
            if (sendNow) flush(config)
        }
    }

    fun reconnect(config: SessionConfig) = executor.execute { flush(config) }

    private fun flush(config: SessionConfig) {
        val account = playReportAccount(config)
        try {
            outbox.flush(
                account,
                send = { send(it.path, it.body, config) },
                onSent = {
                    if (it.path == SCROBBLE_PATH) onScrobbled(JSONObject(it.body).getString("id"))
                },
            )
        } catch (e: IOException) {
            onFailure(outbox.pending(account).size, e)
        }
    }

    private companion object {
        const val SCROBBLE_PATH = "/api/scrobbles"
    }
}

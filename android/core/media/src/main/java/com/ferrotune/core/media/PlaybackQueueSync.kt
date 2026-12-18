package com.ferrotune.core.media

import java.util.concurrent.Executor

/** Coalesce pending events on the serial API executor. Never read player state on that thread. */
internal class PlaybackQueueSync(
    private val executor: Executor,
    position: (Position) -> Unit,
    heartbeat: (Heartbeat) -> Unit,
    private val failed: (Exception) -> Unit,
) {
    data class Position(val index: Int, val positionMs: Long)
    data class Heartbeat(val index: Int, val positionMs: Long, val playing: Boolean, val track: TrackInfo?)

    private val positions = Latest(position)
    private val heartbeats = Latest(heartbeat)

    fun position(index: Int, positionMs: Long) = positions.submit(Position(index, positionMs))
    fun heartbeat(index: Int, positionMs: Long, playing: Boolean, track: TrackInfo?) =
        heartbeats.submit(Heartbeat(index, positionMs, playing, track))

    fun clear() {
        positions.clear()
        heartbeats.clear()
    }

    private class Batch<T>(var value: T)

    private inner class Latest<T : Any>(private val send: (T) -> Unit) {
        // A cleared task still in the executor must not steal a new account's update.
        private var pending: Batch<T>? = null

        @Synchronized
        fun clear() { pending = null }

        @Synchronized
        fun submit(value: T) {
            pending?.let {
                it.value = value
                return
            }
            val batch = Batch(value)
            pending = batch
            executor.execute {
                val latest = synchronized(this) {
                    if (pending !== batch) return@execute
                    pending = null
                    batch.value
                }
                try {
                    send(latest)
                } catch (error: Exception) {
                    failed(error)
                }
            }
        }
    }
}

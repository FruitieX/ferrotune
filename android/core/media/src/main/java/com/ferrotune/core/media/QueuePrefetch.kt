package com.ferrotune.core.media

/** A late completion must never unlock a newer window fetch, even at the same bounds. */
internal class QueuePrefetch {
    data class Request(val ahead: Boolean, val behind: Boolean, val generation: Int)

    private var pending: Request? = null

    fun begin(index: Int, remaining: Int, start: Int, end: Int, total: Int, generation: Int): Request? {
        if (pending?.generation == generation) return null
        val ahead = remaining <= THRESHOLD && end < total
        val behind = index <= THRESHOLD && start > 0
        if (!ahead && !behind) return null
        return Request(ahead, behind, generation).also { pending = it }
    }

    fun finish(request: Request, generation: Int): Boolean {
        if (pending !== request) return false
        reset()
        return request.generation == generation
    }

    fun reset() { pending = null }

    private companion object {
        const val THRESHOLD = 5
    }
}

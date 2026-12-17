package com.ferrotune.feature.player

/** One-based Up Next slot, or zero for a source row. Mirrors the server's move_target. */
internal fun upNextSlot(from: Int, to: Int, current: Int, upNext: Int): Int {
    if (from == current) return 0
    val currentWithout = if (from < current) current - 1 else current
    val remaining = if (from > current && from <= current + upNext) upNext - 1 else upNext
    val slot = to - currentWithout
    return if (slot in 1..(remaining + 1)) slot else 0
}

internal fun queueDropLabel(from: Int, to: Int, current: Int, upNext: Int): String? {
    if (from == to || current < 0) return null
    if (from == current) return when {
        to > current && to <= current + upNext -> "No change"
        upNext > 0 -> "Move with Up Next"
        else -> "Move playing track"
    }
    val slot = upNextSlot(from, to, current, upNext)
    return when {
        slot > 0 -> "Up Next · #$slot"
        from > current && from <= current + upNext -> "Out of Up Next"
        else -> "Source list"
    }
}

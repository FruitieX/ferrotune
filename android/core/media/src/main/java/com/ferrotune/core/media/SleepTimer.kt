package com.ferrotune.core.media

sealed interface SleepTimer {
    data class Deadline(val elapsedMs: Long) : SleepTimer {
        fun remainingMs(now: Long) = (elapsedMs - now).coerceAtLeast(0)
    }
    data object Track : SleepTimer
    data object Album : SleepTimer
}

internal fun SleepTimer?.stopsAfterItem(album: String?, nextAlbum: String?, repeatOne: Boolean): Boolean =
    this == SleepTimer.Track ||
        (this == SleepTimer.Album && (repeatOne || album == null || album != nextAlbum))

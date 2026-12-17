package com.ferrotune.core.media

import androidx.media3.common.C
import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.ContentMetadata

/** No stream URLs or credentials leave the playback service. */
data class PlaybackInfo(
    val songId: String,
    val source: String?,
    val sourceKbps: Int?,
    val codec: String?,
    val sampleRate: Int?,
    val channels: Int?,
    val streamKbps: Int?,
    val targetKbps: Int?,
    val gainMode: String,
    val appliedGainDb: Float,
    val download: String,
    val streamCache: String,
)

internal fun cacheLabel(bytes: Long, length: Long): String = when {
    bytes <= 0 -> "Empty"
    length > 0 && bytes >= length -> "Complete"
    else -> "${(bytes + 1023) / 1024} KiB cached"
}

internal data class Coverage(val bytes: Long, val length: Long) {
    val label get() = cacheLabel(bytes, length)
}

internal fun Cache?.coverage(key: String): Coverage? {
    val cache = this ?: return null
    return runCatching {
        val length = ContentMetadata.getContentLength(cache.getContentMetadata(key))
        val bytes = cache.getCachedBytes(key, 0, C.LENGTH_UNSET.toLong())
        Coverage(bytes, length)
    }.getOrNull()
}

internal fun codecLabel(mime: String?): String? = when (mime) {
    "audio/mpeg" -> "MP3"
    "audio/mp4a-latm" -> "AAC"
    "audio/raw" -> "PCM"
    else -> mime?.removePrefix("audio/")?.uppercase()
}

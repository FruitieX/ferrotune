package com.ferrotune.core.media

import androidx.media3.datasource.cache.Cache
import androidx.media3.datasource.cache.CacheDataSource

/** Local queues have no upstream. A cache miss must never start a network stream. */
internal fun offlineAudioSource(cache: Cache) = CacheDataSource.Factory()
    .setCache(cache)
    .setCacheKeyFactory(FerrotuneCacheKeyFactory())
    .setFlags(CacheDataSource.FLAG_BLOCK_ON_CACHE)

/** Android can reclaim cache files while Media3's persistent index still says completed. */
internal fun Cache.hasDownload(key: String, length: Long, downloaded: Long): Boolean {
    val size = length.takeIf { it > 0 } ?: downloaded
    return size > 0 && isCached(key, 0, size)
}

package com.ferrotune.core.media

import android.content.Context
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSourceUtil
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.cache.CacheDataSink
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.IOException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineAudioTest {
    @Test
    fun reopenedDownloadServesSeeksAndRejectsMissingBytesWithoutUpstream() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val dir = File(context.cacheDir, "offline-test")
        val db = StandaloneDatabaseProvider(context)
        val audio = ByteArray(8192) { it.toByte() }
        val spec = DataSpec.Builder().setUri("https://example.com/api/stream?id=a").setLength(audio.size.toLong()).build()
        val key = "audio:a"
        var cache = SimpleCache(dir, NoOpCacheEvictor(), db)
        try {
            val sink = CacheDataSink.Factory().setCache(cache).createDataSink()
            val hole = cache.startReadWrite(key, 0, audio.size.toLong())
            sink.open(spec.buildUpon().setKey(key).build())
            try {
                sink.write(audio, 0, audio.size)
            } finally {
                sink.close()
                cache.releaseHoleSpan(hole)
            }
            cache.release()
            cache = SimpleCache(dir, NoOpCacheEvictor(), db)
            fun read(): ByteArray {
                val source = offlineAudioSource(cache).createDataSource()
                return try {
                    source.open(spec.subrange(2048))
                    DataSourceUtil.readToEnd(source)
                } finally {
                    source.close()
                }
            }
            assertTrue(cache.hasDownload(key, -1, 8192))
            assertFalse(cache.hasDownload(key, 8193, 8192))
            assertArrayEquals(audio.copyOfRange(2048, audio.size), read())
            cache.removeResource(key)
            assertFalse(cache.hasDownload(key, 8192, 8192))
            assertThrows(IOException::class.java) { read() }
        } finally {
            cache.release()
            SimpleCache.delete(dir, db)
            db.close()
        }
    }
}

package com.ferrotune.core.media

import android.content.Context
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.flow.SharedFlow

/**
 * Thin surface over [DownloadManagerHolder] so download UI state can be
 * driven and tested without the Media3 singleton.
 */
interface DownloadEngine {
    val events: SharedFlow<DownloadStateEventPayload>

    fun initialize()
    fun idle(): Boolean = true

    /**
     * Points downloads at [serverUrl] with the account's [sessionToken]. Kept
     * separate from the playback session so downloads work before (or
     * without) one.
     */
    fun setServer(serverUrl: String, sessionToken: String)

    fun snapshot(): List<DownloadInfo>

    fun enqueue(songId: String, format: String, maxBitRate: Int?)

    fun cancel(songId: String)

    // JobScheduler already owns the background lifetime. Starting a foreground
    // service from a job is restricted on Android 12+.
    fun addAutomatic(songId: String, format: String, maxBitRate: Int?) = enqueue(songId, format, maxBitRate)
    fun removeAutomatic(songId: String) = cancel(songId)

    fun pauseAll()

    fun resumeAll()

    fun removeAll()

    fun setWifiOnly(wifiOnly: Boolean)
}

@Singleton
class Media3DownloadEngine @Inject constructor(
    @ApplicationContext private val context: Context,
) : DownloadEngine {
    override val events: SharedFlow<DownloadStateEventPayload>
        get() = DownloadManagerHolder.events

    override fun idle(): Boolean = DownloadManagerHolder.manager?.isIdle != false

    override fun initialize() {
        DownloadManagerHolder.initialize(context)
    }

    override fun setServer(serverUrl: String, sessionToken: String) {
        DownloadManagerHolder.initialize(context)
        DownloadManagerHolder.setSessionConfig(SessionConfig(serverUrl = serverUrl, sessionToken = sessionToken))
    }

    override fun snapshot(): List<DownloadInfo> = DownloadManagerHolder.snapshot()

    override fun enqueue(songId: String, format: String, maxBitRate: Int?) {
        DownloadManagerHolder.enqueueDownload(context, songId, format, maxBitRate)
    }

    override fun addAutomatic(songId: String, format: String, maxBitRate: Int?) {
        checkNotNull(DownloadManagerHolder.manager).addDownload(
            DownloadManagerHolder.downloadRequest(songId, format, maxBitRate),
        )
    }

    override fun removeAutomatic(songId: String) {
        val manager = checkNotNull(DownloadManagerHolder.manager)
        android.os.Handler(manager.applicationLooper).post { manager.removeDownload("audio:$songId") }
    }

    override fun cancel(songId: String) {
        DownloadManagerHolder.cancelDownload(context, songId)
    }

    override fun pauseAll() {
        DownloadManagerHolder.pauseAll(context)
    }

    override fun resumeAll() {
        DownloadManagerHolder.resumeAll(context)
    }

    override fun removeAll() {
        DownloadManagerHolder.removeAll(context)
    }

    override fun setWifiOnly(wifiOnly: Boolean) {
        DownloadManagerHolder.setWifiOnly(wifiOnly)
    }
}

@Module
@InstallIn(SingletonComponent::class)
object DownloadEngineModule {
    @Provides
    @Singleton
    fun provideDownloadEngine(engine: Media3DownloadEngine): DownloadEngine = engine
}

package com.ferrotune.core.media

import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Timeline
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.WrappingMediaSource
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.extractor.DefaultExtractorsFactory
import kotlin.math.roundToLong

internal class KnownDurationMediaSourceFactory(
    private val delegate: MediaSource.Factory,
    private val dataSourceFactory: DataSource.Factory,
) : MediaSource.Factory {
    private var drmSessionManagerProvider: DrmSessionManagerProvider? = null
    private var loadErrorHandlingPolicy: LoadErrorHandlingPolicy? = null

    override fun createMediaSource(mediaItem: MediaItem): MediaSource {
        val durationMs = mediaItem.mediaMetadata.durationMs?.takeIf { it > 0 }

        if (durationMs == null || !isTranscodedMediaItem(mediaItem)) {
            return delegate.createMediaSource(mediaItem)
        }

        val streamDurationMs = transcodedStreamDurationMs(mediaItem, durationMs)
        // Tell the extractor the duration so a dropped connection resumes
        // from the byte it reached instead of restarting the item from 0.
        val progressiveFactory = ProgressiveMediaSource.Factory(
            dataSourceFactory,
            KnownDurationExtractorsFactory(DefaultExtractorsFactory(), streamDurationMs * 1000L),
        )
        drmSessionManagerProvider?.let(progressiveFactory::setDrmSessionManagerProvider)
        loadErrorHandlingPolicy?.let(progressiveFactory::setLoadErrorHandlingPolicy)
        return KnownDurationMediaSource(
            progressiveFactory.createMediaSource(mediaItem),
            streamDurationMs,
        )
    }

    override fun getSupportedTypes(): IntArray = delegate.supportedTypes

    override fun setDrmSessionManagerProvider(
        drmSessionManagerProvider: DrmSessionManagerProvider,
    ): MediaSource.Factory {
        this.drmSessionManagerProvider = drmSessionManagerProvider
        delegate.setDrmSessionManagerProvider(drmSessionManagerProvider)
        return this
    }

    override fun setLoadErrorHandlingPolicy(
        loadErrorHandlingPolicy: LoadErrorHandlingPolicy,
    ): MediaSource.Factory {
        this.loadErrorHandlingPolicy = loadErrorHandlingPolicy
        delegate.setLoadErrorHandlingPolicy(loadErrorHandlingPolicy)
        return this
    }

    private fun isTranscodedMediaItem(mediaItem: MediaItem): Boolean {
        val uri = mediaItem.localConfiguration?.uri ?: return false

        return uri.getQueryParameter("format") == "opus" ||
            uri.getQueryParameter("maxBitRate") != null ||
            uri.getQueryParameter("timeOffset") != null
    }

    private fun transcodedStreamDurationMs(mediaItem: MediaItem, trackDurationMs: Long): Long {
        val uri = mediaItem.localConfiguration?.uri ?: return trackDurationMs
        val timeOffsetMs = uri.getQueryParameter("timeOffset")
            ?.toDoubleOrNull()
            ?.takeIf { it.isFinite() }
            ?.let { (it * 1000).roundToLong().coerceAtLeast(0L) }
            ?: return trackDurationMs

        return (trackDurationMs - timeOffsetMs).coerceAtLeast(1L)
    }
}

private class KnownDurationMediaSource(
    mediaSource: MediaSource,
    durationMs: Long,
) : WrappingMediaSource(mediaSource) {
    private val durationUs = durationMs * 1000L

    override fun getInitialTimeline(): Timeline? {
        return super.getInitialTimeline()?.let(::wrapTimeline)
    }

    override fun onChildSourceInfoRefreshed(newTimeline: Timeline) {
        refreshSourceInfo(wrapTimeline(newTimeline))
    }

    private fun wrapTimeline(timeline: Timeline): Timeline {
        return if (timeline.isEmpty) timeline else KnownDurationTimeline(timeline, durationUs)
    }
}

private class KnownDurationTimeline(
    private val delegate: Timeline,
    private val durationUs: Long,
) : Timeline() {
    override fun getWindowCount(): Int = delegate.windowCount

    override fun getPeriodCount(): Int = delegate.periodCount

    override fun getWindow(
        windowIndex: Int,
        window: Window,
        defaultPositionProjectionUs: Long,
    ): Window {
        delegate.getWindow(windowIndex, window, defaultPositionProjectionUs)
        if (windowIndex == 0) {
            window.durationUs = durationUs
            window.isSeekable = true
            window.isDynamic = false
            window.isPlaceholder = false
            window.liveConfiguration = null
            window.presentationStartTimeMs = C.TIME_UNSET
            window.windowStartTimeMs = C.TIME_UNSET
            window.elapsedRealtimeEpochOffsetMs = C.TIME_UNSET
        }
        return window
    }

    override fun getPeriod(
        periodIndex: Int,
        period: Period,
        setIds: Boolean,
    ): Period {
        delegate.getPeriod(periodIndex, period, setIds)
        if (periodIndex == 0) {
            period.durationUs = durationUs
            period.isPlaceholder = false
        }
        return period
    }

    override fun getIndexOfPeriod(uid: Any): Int = delegate.getIndexOfPeriod(uid)

    override fun getUidOfPeriod(periodIndex: Int): Any = delegate.getUidOfPeriod(periodIndex)
}

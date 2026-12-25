package com.ferrotune.core.media

import com.ferrotune.core.network.generated.StartQueueResponse
import android.app.ForegroundServiceStartNotAllowedException
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Binder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.util.Log
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.Timeline
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.Util
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.LeastRecentlyUsedCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import androidx.media3.session.CommandButton
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaStyleNotificationHelper
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.MediaNotification
import androidx.core.app.NotificationCompat
import com.google.common.collect.ImmutableList
import com.ferrotune.core.media.cast.CastMediaItem
import com.ferrotune.core.media.cast.CastQueueSlice
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * MediaSessionService for handling audio playback.
 * This service enables:
 * - Background playback (screen off, app minimized)
 * - Lock screen controls
 * - Notification controls
 * - Bluetooth/headphone controls
 */
class PlaybackService : MediaSessionService() {

    companion object {
        private const val TAG = "PlaybackService"
        // Keep a wider native window loaded so external controllers like Wear OS
        // can show more than one upcoming item from the active queue.
        private const val QUEUE_WINDOW_RADIUS = 50
        // Treat playback as stalled when neither the playback position nor the
        // buffered position advances for this long while we intend to play and
        // ExoPlayer never reported an error. Kept comfortably above
        // STREAM_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS so a legitimate rebuffer
        // (where the buffered position keeps advancing) is not misread as a stall.
        private const val STALL_THRESHOLD_MS = 15_000L
        // Minimum position/buffer delta (ms) that counts as forward progress.
        private const val STALL_POSITION_EPSILON_MS = 500L
        // How many silent-stall reloads to attempt before skipping the track.
        private const val MAX_STALL_RECOVERIES = 2
        // How many ms before track end to pre-apply next track's ReplayGain.
        // This should be long enough to cover ExoPlayer's gapless pre-decode buffer
        // but short enough that the volume difference on the current track's tail is inaudible.
        private const val REPLAYGAIN_PRE_APPLY_LEAD_MS = 500L
        // Only treat an internal transcoded stream restart as a natural end
        // when the absolute track position is already at the end. Wider
        // thresholds can turn mobile network resets into silent skips.
        private const val TRANSCODED_STREAM_RESTART_END_GRACE_MS = 750L
        // Keep a large rolling buffer for mobile playback so brief coverage
        // drops are absorbed from cache instead of forcing a restart.
        private const val STREAM_MIN_BUFFER_MS = 10 * 60 * 1000
        private const val STREAM_MAX_BUFFER_MS = 20 * 60 * 1000
        private const val STREAM_BUFFER_FOR_PLAYBACK_MS = 5_000
        private const val STREAM_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS = 15_000
        private const val STREAM_TARGET_BUFFER_BYTES = 64 * 1024 * 1024
        private const val TRANSCODED_STREAM_LOAD_RETRY_COUNT = 10
        // Longer than the server's wait for a transcode to finish before it
        // answers a resumed range request.
        private const val STREAM_READ_TIMEOUT_MS = 20_000
        // Stop the started service after this many ms of inactivity (paused).
        // The app's own binding keeps the service alive after this, so it
        // doesn't release the session stream; that has its own idle delay.
        private const val INACTIVITY_TIMEOUT_MS = 60L * 1000
        // Release the session stream this long after the app went off screen
        // with playback paused. Handler delays only count while the CPU is
        // awake, so a longer delay stretches to minutes in a pocket.
        private const val SESSION_SSE_IDLE_RELEASE_MS = 5_000L
        // How long the service stays in the foreground after playback pauses
        // (Media3's default is 10 minutes, also counted only while the CPU is
        // awake). Resuming later still works: media buttons and notification
        // actions let the app start the foreground service again.
        private const val FOREGROUND_GRACE_AFTER_PAUSE_MS = 60_000L
        // How long a just-requested playback may take to load before the
        // foreground hold for it lapses.
        private const val PENDING_PLAYBACK_FOREGROUND_HOLD_MS = 30_000L
        // Cache size for transcoded audio streams (200 MB)
        private const val STREAM_CACHE_MAX_BYTES = 200L * 1024 * 1024
        private const val MEDIA_NOTIFICATION_ID = 1001
        private const val MEDIA_NOTIFICATION_CHANNEL_ID = "default_channel_id"
        private const val MEDIA_NOTIFICATION_GROUP_KEY = "media3_group_key"
        private const val NOTIFICATION_ARTWORK_MAX_DIMENSION_PX = 1024
        private const val NOTIFICATION_ARTWORK_JPEG_QUALITY = 92
        private const val NOTIFICATION_ARTWORK_CACHE_MAX_FILES = 8
        private const val WEAR_ARTWORK_FALLBACK_DIMENSION_PX = 256
        private const val WEAR_ARTWORK_FALLBACK_MAX_BYTES = 128 * 1024
        // SimpleCache is a singleton — only one instance may exist per cache directory.
        // We keep it in the companion object so it survives service re-creation.
        private var streamCache: SimpleCache? = null
    }

    private val binder = LocalBinder()
    private val serviceInstanceId = UUID.randomUUID().toString()
    private lateinit var player: ExoPlayer
    private lateinit var mediaSession: MediaSession
    private var sessionPlayer: PlaybackSessionPlayer? = null
    private var notificationBitmapLoader: BitmapLoader? = null
    private val handler = Handler(Looper.getMainLooper())
    // Background executor for API calls (no main thread blocking). Queue
    // reads/edits, position syncs, and heartbeats stay ordered on it.
    private val apiExecutor = Executors.newSingleThreadExecutor()
    // Work that must not hold up queue loads behind a slow mobile network:
    // notification artwork, listening sessions, scrobbles, diagnostics.
    private val backgroundExecutor = Executors.newSingleThreadExecutor()
    private val queueSync = PlaybackQueueSync(
        apiExecutor,
        position = { apiClient.updatePosition(it.index, it.positionMs) },
        heartbeat = {
            apiClient.sendHeartbeat(
                isPlaying = it.playing,
                currentIndex = it.index,
                positionMs = it.positionMs,
                currentSongId = it.track?.id,
                currentSongTitle = it.track?.title,
                currentSongArtist = it.track?.artist,
            )
        },
        failed = { Log.w(TAG, "Queue sync failed", it) },
    )

    private val _events = MutableSharedFlow<PlaybackEvent>(extraBufferCapacity = 64)
    val events: SharedFlow<PlaybackEvent> = _events.asSharedFlow()
    private var currentTrack: TrackInfo? = null
    private var queue: List<TrackInfo> = emptyList()
    private var queueIndex: Int = -1
    private lateinit var audioFocus: PlaybackAudioFocus
    private val coordinator = PlaybackCoordinator()
    private val pausedForAudioOutputLoss get() = coordinator.outputLost
    private val playbackIntentGeneration get() = coordinator.intent
    // Offset of the first item in ExoPlayer's queue relative to the server queue
    private var queueOffset: Int = 0
    private val autoplayScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @Volatile private var offlineOrder: OfflineOrder? = null
    private val isOfflinePlaybackQueue get() = offlineOrder != null

    // Volume saved during track transitions (muted to prevent old track audio bleed)
    private var transitionSavedVolume: Float? = null
    // Separate user volume and ReplayGain gain, combined via applyVolume()
    private var userVolume: Float = 1f
    private var replayGainLinear: Float = 1f
    // Custom session command for starring the current track
    private val sessionCommands = PlaybackSessionCommands {
        currentTrack?.id?.let { trackId ->
            val previousStarred = isCurrentTrackStarred
            updateStarredState(!previousStarred)
            _events.tryEmit(PlaybackEvent.StarToggled(trackId = trackId, isStarred = previousStarred))
        }
    }

    // Whether the currently playing track is starred (for WearOS button icon)
    private var isCurrentTrackStarred = false

    // Custom AudioProcessor for ReplayGain (supports boost > 0 dB and clipping detection)
    private val replayGainProcessor = ReplayGainAudioProcessor()
    private val trackGain = TrackGain(
        enqueue = { apply -> player.createMessage { _, _ -> apply() }.send() },
        applyGain = { db ->
            replayGainProcessor.setGainDb(db)
            replayGainProcessor.resetPeakTracker()
        },
    )

    // === Queue management state ===
    // Kotlin handles queue fetching, skip, repeat, shuffle, and scrobbling
    // whenever it has an active session and loaded media
    val apiClient = FerrotuneApiClient()
    private var playbackSettings = PlaybackSettings()
    // Stored reference to update auth headers when session config changes
    private var httpDataSourceFactory: DefaultHttpDataSource.Factory? = null
    private var artworkDataSourceFactory: DefaultHttpDataSource.Factory? = null
    // Stream-cache-backed data source for the MediaSession bitmap loader, so
    // recent cover art loads from disk. Set in onCreate. Falls back to
    // artworkDataSourceFactory.
    private var artworkLoaderDataSourceFactory: DataSource.Factory? = null
    private data class NotificationArtworkData(
        val trackId: String,
        val artworkKey: String,
        val bitmap: Bitmap,
        val contentUri: Uri?,
        val wearFallbackArtworkData: ByteArray?,
    )
    private data class PreparedNotificationArtwork(
        val contentUri: Uri?,
        val wearFallbackArtworkData: ByteArray?,
    )
    private var notificationArtworkData: NotificationArtworkData? = null
    private var notificationArtworkLoadGeneration: Int = 0
    private var notificationArtworkLoadingKey: String? = null
    // Server queue state
    private var serverQueueIndex: Int = 0
    private var serverTotalCount: Int = 0
    private var isShuffled: Boolean = false
    private var repeatMode: String = "off"
    // Queue source info for scrobbling (so "Continue Listening" can show playlists)
    private var queueInstanceId: String? = null
    private var queueSourceType: String? = null
    private var queueSourceId: String? = null
    private var queueSourceName: String? = null
    // Range of server positions currently loaded in ExoPlayer
    // e.g. if positions 10-30 are loaded: loadedRangeStart=10, loadedRangeEnd=30
    private var loadedRangeStart: Int = 0
    private var loadedRangeEnd: Int = -1 // exclusive
    // Map from ExoPlayer index to server queue position
    private var exoIndexToServerPosition: MutableList<Int> = mutableListOf()
    // Raw QueueSong data for each ExoPlayer index (for recomputing gain on settings change)
    private var exoIndexToQueueSong: MutableList<QueueSong?> = mutableListOf()
    private val prefetch = QueuePrefetch()
    // Monotonically increasing counter bumped by invalidateQueue().
    // SSE QueueUpdated skips full-reload when an invalidation is pending
    // (the invalidateQueue path preserves player.currentPosition correctly).
    private var invalidateVersion = 0
    // A library play starts a new server queue and also asks the native player
    // to reload it. The server broadcasts QueueChanged for the same mutation,
    // so remember the explicit play until one of those reloads applies it.
    // This matters after audio focus loss, when ExoPlayer is paused while the
    // explicit native invalidation is still in flight.
    private var explicitQueuePlayPending = false
    private val reporting by lazy {
        PlaybackReporting(
            { PlayReportOutbox.get(this) }, backgroundExecutor,
            session = apiClient::getSessionConfigSnapshot,
            send = apiClient::postPlayReport,
            onScrobbled = { _events.tryEmit(PlaybackEvent.Scrobbled(trackId = it)) },
            onFailure = { count, error ->
                NativeAudioLogger.warn(TAG, "play_reports_queued", "Play reports stay queued", mapOf("pending" to count), error)
            },
            elapsed = SystemClock::elapsedRealtime,
        )
    }
    // Offset (ms) applied when seeking in transcoded streams via seek-by-reload.
    // The server starts the stream at this offset, so ExoPlayer position is relative.
    // Added to player.currentPosition for correct absolute position reporting.
    private var seekTimeOffsetMs: Long = 0
    // Furthest known-good absolute playback position for the current track.
    // Used to recover transcoded streams when ExoPlayer reports a transient 0ms
    // position during network failures.
    private var lastKnownGoodPositionMs: Long = 0
    // True when we've pre-applied the next track's ReplayGain before a gapless transition.
    // Reset on each track change so we only pre-apply once per transition.
    private var hasPreAppliedNextGain = false

    private val networkRetryCount get() = recovery.attempts
    private val recovery = PlaybackRecovery(
        post = { task, delay -> handler.postDelayed(task, delay) },
        remove = { handler.removeCallbacks(it) },
    )

    // Detects silent playback stalls (no progress, no ExoPlayer error) so the
    // watchdog can reload or skip instead of leaving the user with frozen audio.
    private val stallMonitor = PlaybackStallMonitor(
        stallThresholdMs = STALL_THRESHOLD_MS,
        positionEpsilonMs = STALL_POSITION_EPSILON_MS,
        maxRecoveries = MAX_STALL_RECOVERIES,
    )

    // SSE remote control
    private var sseConnected = false
    private var sseReconnectRunnable: Runnable? = null
    private val sseListenerGeneration = SseConnectionGeneration()
    // Whether any of the app's activities is started. Off screen and not
    // playing, the session stream is released (see shouldHoldSessionSse).
    private var appVisible = false
    private val releaseIdleSessionSseRunnable = Runnable { releaseIdleSessionSse() }
    private val appVisibilityObserver = object : DefaultLifecycleObserver {
        override fun onStart(owner: LifecycleOwner) {
            appVisible = true
            // Handler delays use uptime, which excludes deep sleep.
            if (timer.value is SleepTimer.Deadline) sleepDeadline.run()
            updateSessionSseDemand("app visible")
        }

        override fun onStop(owner: LifecycleOwner) {
            appVisible = false
            updateSessionSseDemand("app hidden")
        }
    }
    private val SSE_RECONNECT_DELAY_MS = 3000L
    private val ownership = PlaybackOwnership {
        queueSync.clear()
        if (timer.value != null) setSleepTimer(null)
    }
    private val nativeOwnsSession get() = ownership.local
    private val sessionOwnerClientId get() = ownership.id
    private val sessionOwnerClientName get() = ownership.name
    private val remotePlayback get() = ownership.remote
    private val queueLoadGeneration get() = coordinator.queueGeneration
    private var activeSessionIdentity: String? = null

    // Whether the service is actively managing playback
    // (has session config for API calls and has loaded media)
    private val isActive: Boolean
        get() = apiClient.hasSessionConfig() && player.mediaItemCount > 0

    // Set by holdForegroundForPendingPlayback() until the requested playback
    // starts (playWhenReady keeps it foreground from then on) or times out.
    private var holdForegroundForPendingPlayback = false
    private val releaseForegroundHoldRunnable = Runnable { releaseForegroundHold() }
    private var lastForegroundDecision: Boolean? = null

    // Timeout to stop service after extended inactivity (paused)
    private val inactivityTimeoutRunnable = Runnable {
        Log.d(TAG, "Inactivity timeout - stopping service")
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "service_inactivity_timeout",
            "PlaybackService inactivity timeout fired",
        )
        if (!player.isPlaying) {
            stopSelf()
        }
    }

    private lateinit var readAhead: ReadAheadLoadControl

    private val ticks = PlaybackTicks(
        post = { task, delay -> handler.postDelayed(task, delay) },
        remove = { handler.removeCallbacks(it) },
        progress = ::sampleProgress,
        watchdog = ::sampleStall,
    )

    private fun sampleProgress(): Boolean {
        if (!player.isPlaying) return false
        readAhead.onPlaybackProgress(player.currentMediaItemIndex, player.currentPosition)
        updateLastKnownGoodPosition()
        emitProgressEvent()
        // Track accumulated listen time for scrobbling and history.
        reporting.accrue(stillPlaying = true)
        reporting.checkThreshold(currentTrack, playbackSettings.scrobbleThreshold, queueSourceType, queueSourceId)
        reporting.listening.checkpoint()?.let { reporting.report(it, sendNow = false) }
        return player.isPlaying
    }

    private fun sampleStall(): Boolean {
        if (!player.playWhenReady) {
            stallMonitor.reset()
            return false
        }
        val state = player.playbackState
        val intendsToPlay = nativeOwnsSession &&
            !isOfflinePlaybackQueue &&
            !pausedForAudioOutputLoss &&
            // A call or another app's transient audio focus holds playback
            // without pausing it; that is not a stall to reload.
            player.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            player.mediaItemCount > 0 &&
            // Let the dedicated error-retry path own recovery when it is active.
            recovery.pendingTrackId == null &&
            (state == Player.STATE_READY || state == Player.STATE_BUFFERING)
        val trackKey = player.currentMediaItem?.mediaId ?: currentTrack?.id
        val positionMs = getAbsolutePlaybackPositionMs()
        val bufferedMs = (player.bufferedPosition + seekTimeOffsetMs).coerceAtLeast(0)

        when (
            stallMonitor.evaluate(
                SystemClock.elapsedRealtime(),
                trackKey,
                intendsToPlay,
                positionMs,
                bufferedMs,
            )
        ) {
            PlaybackStallMonitor.Action.RECOVER -> recoverFromPlaybackStall(positionMs)
            PlaybackStallMonitor.Action.SKIP -> skipAfterPlaybackStall()
            PlaybackStallMonitor.Action.NONE -> {}
        }

        return player.playWhenReady
    }

    inner class LocalBinder : Binder() {
        fun getService(): PlaybackService = this@PlaybackService
    }

    override fun onBind(intent: Intent?): IBinder? {
        val binder = super.onBind(intent)
        return binder ?: this.binder
    }

    override fun onCreate() {
        super.onCreate()
        setForegroundServiceTimeoutMs(FOREGROUND_GRACE_AFTER_PAUSE_MS)
        NativeAudioLogger.initialize(applicationContext)
        Log.d(TAG, "PlaybackService created")
        NativeAudioLogger.info(
            TAG,
            "service_created",
            "PlaybackService created",
            mapOf("serviceInstanceId" to serviceInstanceId),
        )

        // Set up clipping detection callback (posts to main thread for event emission)
        replayGainProcessor.setClippingCallback { peakOverDb ->
            handler.post { emitClippingEvent(peakOverDb) }
        }

        // Create ExoPlayer with ReplayGainAudioProcessor in the audio pipeline
        val renderersFactory = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioTrackPlaybackParams: Boolean
            ): AudioSink {
                Log.i(TAG, "buildAudioSink called: enableFloatOutput=$enableFloatOutput, " +
                    "enableAudioTrackPlaybackParams=$enableAudioTrackPlaybackParams")
                return DefaultAudioSink.Builder(context)
                    .setAudioProcessorChain(
                        DefaultAudioSink.DefaultAudioProcessorChain(replayGainProcessor)
                    )
                    .setEnableFloatOutput(enableFloatOutput)
                    .setEnableAudioOutputPlaybackParameters(enableAudioTrackPlaybackParams)
                    .build()
            }
        }

        // Initialize the stream cache (singleton — only one per directory)
        if (streamCache == null) {
            val cacheDir = File(cacheDir, "exo-stream-cache")
            val evictor = LeastRecentlyUsedCacheEvictor(STREAM_CACHE_MAX_BYTES)
            val databaseProvider = StandaloneDatabaseProvider(this)
            streamCache = SimpleCache(cacheDir, evictor, databaseProvider)
        }

        // Ensure the offline DownloadManager singleton is initialized so its
        // download cache can be chained in front of the streaming cache and
        // its event emitter is wired before any downloads are enqueued.
        DownloadManagerHolder.initialize(applicationContext)
        DownloadManagerHolder.setStreamCache(streamCache)

        // CacheDataSource wraps the default HTTP data source: bytes are written
        // to the local cache as they arrive and served from there on re-reads.
        // This means ExoPlayer can resume from the cache after a network blip
        // without re-requesting already-received data from the server.
        // A resumed transcode request (`Range: bytes=N-`) can wait on the
        // server until the transcode finishes, so allow more than Media3's
        // default 8s before treating a quiet connection as dead.
        httpDataSourceFactory = DefaultHttpDataSource.Factory()
            .setReadTimeoutMs(STREAM_READ_TIMEOUT_MS)
        artworkDataSourceFactory = DefaultHttpDataSource.Factory()

        // Chained CacheDataSource: downloaded bytes (pinned, never evicted)
        // win over transient streaming-cache bytes (LRU, 200 MB) which win
        // over the network. The same FerrotuneCacheKeyFactory is used by the
        // DownloadManager so the two caches agree on per-song keys: a song
        // requested at transcoding bitrate X will be served from cached bytes
        // downloaded at bitrate Y (the downloaded version is always preferred
        // even when the player asks for a different transcode profile).
        // Playback only reads the download cache: only the DownloadManager
        // writes it, so streamed songs never get pinned there. The stream
        // cache keys streams by bitrate too and also keeps streams of unknown
        // length, so skips and previous-track reuse what was downloaded.
        val streamCacheFactory = CacheDataSource.Factory()
            .setCache(streamCache!!)
            .setUpstreamDataSourceFactory(httpDataSourceFactory!!)
            .setCacheKeyFactory(StreamCacheKeyFactory())
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
        val streamOnlyCacheFactory = DataSource.Factory {
            CacheableStreamDataSource(streamCacheFactory.createDataSource())
        }

        val downloadCache = DownloadManagerHolder.downloadCache
        val cacheDataSourceFactory: DataSource.Factory = if (downloadCache != null) {
            CacheDataSource.Factory()
                .setCache(downloadCache)
                .setUpstreamDataSourceFactory(streamOnlyCacheFactory)
                .setCacheWriteDataSinkFactory(null)
                .setCacheKeyFactory(DownloadManagerHolder.cacheKeyFactory())
                .setFlags(
                    CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR or
                        CacheDataSource.FLAG_BLOCK_ON_CACHE
                )
        } else {
            streamOnlyCacheFactory
        }

        val offlineCacheDataSourceFactory = downloadCache?.let(::offlineAudioSource)

        val playbackDataSourceFactory = DataSource.Factory {
            if (isOfflinePlaybackQueue) {
                offlineCacheDataSourceFactory?.createDataSource() ?: androidx.media3.datasource.PlaceholderDataSource.INSTANCE
            } else {
                cacheDataSourceFactory.createDataSource()
            }
        }

        // Notification artwork goes through the LRU stream cache, so recent
        // covers load from disk (also offline) without being pinned forever;
        // downloads keep their covers inline. We keep the inner
        // DefaultHttpDataSource.Factory intact so auth-header updates can
        // still be pushed via setDefaultRequestProperties.
        this.artworkLoaderDataSourceFactory = CacheDataSource.Factory()
            .setCache(streamCache!!)
            .setUpstreamDataSourceFactory(artworkDataSourceFactory!!)
            .setCacheKeyFactory(DownloadManagerHolder.cacheKeyFactory())
            .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)

        // Custom load error policy: keep transient network failures inside
        // ExoPlayer so Media3 can resume with byte-range requests while
        // already-buffered audio continues. If the upstream cannot recover,
        // onPlayerError still falls back to a timeOffset reload.
        val loadErrorPolicy = object : DefaultLoadErrorHandlingPolicy() {
            override fun getMinimumLoadableRetryCount(dataType: Int): Int {
                return if (playbackSettings.transcodingEnabled) {
                    TRANSCODED_STREAM_LOAD_RETRY_COUNT
                } else {
                    super.getMinimumLoadableRetryCount(dataType)
                }
            }

            override fun getRetryDelayMsFor(
                loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo,
            ): Long {
                if (!playbackSettings.transcodingEnabled) {
                    val retryDelayMs = super.getRetryDelayMsFor(loadErrorInfo)
                    logLoadErrorDecision(loadErrorInfo, retryDelayMs)
                    return retryDelayMs
                }

                val retryDelayMs = transcodedStreamRetryDelayMs(
                    errorCount = loadErrorInfo.errorCount,
                    httpStatus = (loadErrorInfo.exception as? InvalidResponseCodeException)?.responseCode,
                    quickRetries = TRANSCODED_STREAM_LOAD_RETRY_COUNT,
                ) ?: C.TIME_UNSET
                logLoadErrorDecision(loadErrorInfo, retryDelayMs)
                return retryDelayMs
            }
        }

        val mediaSourceFactory = KnownDurationMediaSourceFactory(
            DefaultMediaSourceFactory(playbackDataSourceFactory),
            playbackDataSourceFactory,
        )
            .setLoadErrorHandlingPolicy(loadErrorPolicy)

        // Allow ExoPlayer to buffer the full track into the cache in a burst
        // instead of the default ~50 s ceiling. This avoids hammering the
        // network with repeated small fetches and makes brief outages
        // invisible to the user because the audio is already on disk.
        val loadControl = ReadAheadLoadControl(DefaultLoadControl.Builder()
            .setBufferDurationsMs(
                /* minBufferMs  */ STREAM_MIN_BUFFER_MS,
                /* maxBufferMs  */ STREAM_MAX_BUFFER_MS,
                /* bufferForPlaybackMs */ STREAM_BUFFER_FOR_PLAYBACK_MS,
                /* bufferForPlaybackAfterRebufferMs */ STREAM_BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS,
            )
            .setTargetBufferBytes(STREAM_TARGET_BUFFER_BYTES)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build())
        readAhead = loadControl

        player = ExoPlayer.Builder(this, renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
            .withPlaybackAudioFocus()
            .build()

        // Add player listener
        player.addListener(PlayerListener())

        audioFocus = PlaybackAudioFocus(this, player, coordinator, ::pause, ::logPlaybackDiagnostic)
        audioFocus.registerAudioRouteCallbacks()
        ProcessLifecycleOwner.get().lifecycle.addObserver(appVisibilityObserver)

        val forwardingPlayer = PlaybackSessionPlayer(
            player,
            snapshot = {
                SessionSnapshot(queue, currentTrack, seekTimeOffsetMs, isShuffled, repeatMode, playbackSettings.transcodingEnabled)
            },
            metadata = ::createTrackMetadata,
            next = ::nextTrack,
            previous = { previousTrack() },
            seekToPosition = ::seek,
            shuffle = { autonomousToggleShuffle(it, emitQueueState = true) },
            repeat = { setRepeatMode(it, emitQueueState = true) },
        )
        sessionPlayer = forwardingPlayer

        // Create a launch intent that tells the WebView to open the full-screen
        // Now Playing player when the user taps the media notification.
        val notificationLaunchIntent = packageManager
            .getLaunchIntentForPackage(packageName)
            ?.apply {
                putExtra(PlaybackNotificationIntent.EXTRA_OPEN_NOW_PLAYING, true)
                addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
        val pendingIntent = PendingIntent.getActivity(
            this,
            0,
            notificationLaunchIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val bitmapLoader = DataSourceBitmapLoader.Builder(this)
            .setDataSourceFactory(artworkLoaderDataSourceFactory ?: artworkDataSourceFactory!!)
            .setMaximumOutputDimension(NOTIFICATION_ARTWORK_MAX_DIMENSION_PX)
            .build()
        notificationBitmapLoader = bitmapLoader

        setMediaNotificationProvider(HighResolutionArtworkNotificationProvider())

        // Create media session using ForwardingPlayer for notification controls
        mediaSession = MediaSession.Builder(this, forwardingPlayer)
            .setSessionActivity(pendingIntent)
            .setBitmapLoader(bitmapLoader)
            .setCallback(sessionCommands)
            .build()

        // The Activity used to create a MediaController solely as a side effect
        // of registering this session with MediaSessionService. Playback must
        // not depend on an Activity-owned controller: without any controller,
        // Media3 does not manage the notification or promote this service to a
        // foreground media-playback service. Register our single session
        // directly so notification/background playback survives Activity and
        // WebView teardown without introducing another playback owner.
        addSession(mediaSession)
        Log.d(TAG, "Media session registered with PlaybackService")
        NativeAudioLogger.info(
            TAG,
            "media_session_registered",
            "Media session registered for notification and foreground playback",
            mapOf("serviceInstanceId" to serviceInstanceId),
        )

        updateMediaButtonPreferences()
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession {
        return mediaSession
    }

    override fun onDestroy() {
        autoplayScope.cancel()
        setSleepTimer(null)
        val finalSessionConfig = apiClient.getSessionConfigSnapshot()
        Log.d(TAG, "PlaybackService destroyed")
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "service_destroyed",
            "PlaybackService destroyed",
        )
        audioFocus.unregisterAudioRouteCallbacks()
        ProcessLifecycleOwner.get().lifecycle.removeObserver(appVisibilityObserver)
        handler.removeCallbacks(releaseIdleSessionSseRunnable)
        ticks.stopProgress()
        handler.removeCallbacks(inactivityTimeoutRunnable)
        handler.removeCallbacks(preApplyGainRunnable)
        ticks.stopWatchdog()
        handler.removeCallbacks(releaseForegroundHoldRunnable)
        stallMonitor.reset()
        clearPendingNetworkRetry("service destroy")
        sseReconnectRunnable?.let { handler.removeCallbacks(it) }
        sseListenerGeneration.advance()
        apiClient.disconnectSSE()
        // Explicitly disconnect this client so the server removes it from the
        // connected-clients list immediately, instead of waiting for the
        // ~90s heartbeat grace period to elapse after the SSE stream drops.
        // Fire-and-forget on a daemon thread so it cannot block service
        // teardown; the OkHttp client has its own network timeouts. The JVM
        // keeps running until the app process is actually killed, so a normal
        // service stop gives the request time to complete in the background.
        try {
            Thread {
                try {
                    apiClient.disconnectClient(finalSessionConfig)
                } catch (e: Exception) {
                    Log.w(TAG, "disconnectClient failed during service destroy", e)
                }
            }.apply { isDaemon = true; name = "ferrotune-disconnect" }.start()
        } catch (e: Exception) {
            Log.w(TAG, "Failed to start disconnectClient thread during service destroy", e)
        }
        replayGainProcessor.setClippingCallback(null)
        apiExecutor.shutdownNow()
        // Report the track playing right now and let queued reports finish;
        // whatever doesn't go through is sent on the next start.
        reporting.accrue(stillPlaying = false)
        reporting.listening.finish()?.let(reporting::report)
        reporting.flushPending()
        backgroundExecutor.shutdown()
        mediaSession.release()
        player.release()
        // Release the stream cache so its file locks are freed.
        // The null-check in onCreate will re-create it if the service restarts.
        streamCache?.release()
        streamCache = null
        super.onDestroy()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "task_removed",
            "PlaybackService task removed",
            mapOf("willStopSelf" to (!player.playWhenReady || player.mediaItemCount == 0)),
        )
        // Use playWhenReady instead of isPlaying. When a track naturally ends
        // (STATE_ENDED), isPlaying is false but playWhenReady is still true.
        // This gives the JS side time to advance to the next track.
        if (!player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) {
        if (isCastSessionOwner()) {
            hideLocalMediaNotificationForCastOwner("onUpdateNotification")
            return
        }

        // Keep the service foreground while playback is intended, including
        // buffering and ended-but-advancing states where isPlaying is false.
        val keepForeground = PlaybackNotificationLifecycle.shouldKeepServiceForeground(
            startInForegroundRequired = startInForegroundRequired,
            playWhenReady = player.playWhenReady,
            mediaItemCount = player.mediaItemCount,
            holdForPendingPlayback = holdForegroundForPendingPlayback,
        )
        if (keepForeground != lastForegroundDecision) {
            lastForegroundDecision = keepForeground
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                "foreground_decision",
                "Media notification foreground state changed",
                mapOf(
                    "keepForeground" to keepForeground,
                    "mediaRequested" to startInForegroundRequired,
                    "playWhenReady" to player.playWhenReady,
                    "playbackState" to playbackStateName(player.playbackState),
                    "mediaItemCount" to player.mediaItemCount,
                    "holdForPendingPlayback" to holdForegroundForPendingPlayback,
                ),
            )
        }
        try {
            super.onUpdateNotification(session, keepForeground)
        } catch (e: IllegalStateException) {
            if (!keepForeground || !isForegroundStartNotAllowed(e)) throw e
            // Android refuses to enter the foreground while the app is in the
            // background. Without it the process may be frozen or killed, so
            // record it, and still post the notification: the user sees what
            // is playing and its controls can bring playback back.
            Log.e(TAG, "Foreground service start not allowed", e)
            logPlaybackDiagnostic(
                DiagnosticLevel.ERROR,
                "foreground_start_denied",
                "Android refused to start the playback foreground service",
                mapOf(
                    "playWhenReady" to player.playWhenReady,
                    "playbackState" to playbackStateName(player.playbackState),
                    "holdForPendingPlayback" to holdForegroundForPendingPlayback,
                ),
            )
            lastForegroundDecision = false
            super.onUpdateNotification(session, false)
        }
    }

    private fun isForegroundStartNotAllowed(error: IllegalStateException): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            error is ForegroundServiceStartNotAllowedException

    /**
     * Enters the foreground right away for a playback the user just asked for,
     * before the queue loads over the network. Android only allows that while
     * the app is visible; if the phone is locked before the queue arrives, a
     * later attempt would be refused and playback would run without a
     * foreground service until the system froze the app.
     */
    fun holdForegroundForPendingPlayback() {
        if (player.mediaItemCount == 0 || isCastSessionOwner()) return
        holdForegroundForPendingPlayback = true
        handler.removeCallbacks(releaseForegroundHoldRunnable)
        handler.postDelayed(releaseForegroundHoldRunnable, PENDING_PLAYBACK_FOREGROUND_HOLD_MS)
        onUpdateNotification(mediaSession, false)
        updateSessionSseDemand("pending playback")
    }

    private fun releaseForegroundHold() {
        handler.removeCallbacks(releaseForegroundHoldRunnable)
        if (!holdForegroundForPendingPlayback) return
        holdForegroundForPendingPlayback = false
        onUpdateNotification(mediaSession, false)
        updateSessionSseDemand("pending playback released")
    }

    fun play() {
        Log.d(TAG, "play()")
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "play_requested",
            "Explicit native play requested",
        )
        claimNativeSessionOwnership("explicit play", getAbsolutePlaybackPositionMs(), serverQueueIndex)
        audioFocus.clearAudioOutputLossPause("explicit play()")
        if (player.mediaItemCount == 0 && apiClient.hasSessionConfig()) {
            Log.d(TAG, "play(): no media loaded, bootstrapping from server queue")
            offlineOrder = null
            handler.removeCallbacks(inactivityTimeoutRunnable)
            val generation = nextQueueLoadGeneration("play bootstrap")
            apiExecutor.execute {
                try {
                    val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                    handler.post {
                        if (!isQueueLoadGenerationCurrent(generation, "play bootstrap")) return@post
                        if (response.totalCount == 0 || response.window.songs.isEmpty()) {
                            Log.w(TAG, "play(): server queue is empty, nothing to play")
                            emitStateChange()
                            return@post
                        }

                        response.sourceType?.let { queueSourceType = it }
                        response.sourceName?.let { queueSourceName = it }
                        response.sourceId?.let { queueSourceId = it }
                        serverQueueIndex = response.currentIndex
                        resetScrobbleState()

                        handleQueueWindowResponse(
                            response,
                            response.currentIndex,
                            response.positionMs,
                            true,
                        )

                    }
                } catch (e: Exception) {
                    Log.e(TAG, "play(): failed to bootstrap queue from server", e)
                    NativeAudioLogger.error(
                        TAG,
                        "queue_bootstrap_failed",
                        "play() failed to bootstrap queue from server",
                        mapOf("queueIndex" to serverQueueIndex),
                        e,
                    )
                    handler.post {
                        emitError("Failed to load queue: ${e.message}", null)
                    }
                }
            }
            return
        }

        player.playWhenReady = true

        // player.play() only flips playWhenReady; it cannot resume a player that
        // finished its loaded window (STATE_ENDED) or was reset by an error/stop
        // (STATE_IDLE). Rapidly switching tracks via the queue can leave the
        // player in one of those states, which makes pressing play appear to do
        // nothing. Re-prepare here, mirroring playAtIndex()/autonomousSkipNext().
        if (player.mediaItemCount > 0 &&
            PlaybackResumeLogic.requiresReprepareToResume(player.playbackState)
        ) {
            val playerState = player.playbackState
            val currentIndex = player.currentMediaItemIndex
            Log.d(
                TAG,
                "play(): re-preparing player from state=${playbackStateName(playerState)} " +
                    "at index=$currentIndex"
            )
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                "play_reprepare",
                "Re-preparing player on explicit play from a non-resumable state",
                mapOf(
                    "playbackState" to playbackStateName(playerState),
                    "currentIndex" to currentIndex,
                ),
            )
            if (PlaybackResumeLogic.shouldResetToItemStartBeforeReprepare(playerState) &&
                currentIndex != C.INDEX_UNSET
            ) {
                player.seekTo(currentIndex, 0)
                seekTimeOffsetMs = 0
            }
            player.prepare()
        }
    }

    // Owned by the service so the timer also runs with the screen off.
    private val timer = MutableStateFlow<SleepTimer?>(null)
    val sleepTimer = timer.asStateFlow()
    private val sleepDeadline = object : Runnable {
        override fun run() {
            val deadline = timer.value as? SleepTimer.Deadline ?: return
            handler.removeCallbacks(this)
            val left = deadline.remainingMs(SystemClock.elapsedRealtime())
            if (left > 0) {
                handler.postDelayed(this, left)
            } else {
                setSleepTimer(null)
                pause()
            }
        }
    }

    suspend fun playbackInfo(): PlaybackInfo? {
        val song = exoIndexToQueueSong.getOrNull(player.currentMediaItemIndex) ?: return null
        if (song.id != currentTrack?.id) return null
        val item = player.currentMediaItem?.localConfiguration ?: return null
        val spec = DataSpec.Builder().setUri(item.uri).setKey(item.customCacheKey).build()
        val downloadKey = DownloadManagerHolder.cacheKeyFactory().buildCacheKey(spec)
        val format = player.audioFormat
        val offline = isOfflinePlaybackQueue
        val gain = replayGainProcessor.appliedGainDb
        val mode = playbackSettings.replayGainMode
        val download = DownloadManagerHolder.downloadCache.coverage(downloadKey)
        val streamed = if (offline) "Offline" else {
            streamCache.coverage(StreamCacheKeyFactory().buildCacheKey(spec))?.label ?: "Unavailable"
        }
        // Pinned downloads can have a different bitrate than the requested stream.
        val target = when {
            format?.sampleMimeType != "audio/opus" || format.bitrate > 0 -> null
            download != null && download.bytes > 0 -> withContext(Dispatchers.IO) {
                runCatching {
                    DownloadManagerHolder.manager?.downloadIndex?.getDownload(downloadKey)
                        ?.request?.uri?.getQueryParameter("maxBitRate")?.toIntOrNull()
                }.getOrNull()
            }
            offline -> null
            else -> item.uri.getQueryParameter("maxBitRate")?.toIntOrNull()
        }
        return PlaybackInfo(
            songId = song.id,
            source = song.suffix?.uppercase(),
            sourceKbps = song.bitRate,
            codec = codecLabel(format?.sampleMimeType),
            sampleRate = format?.sampleRate?.takeIf { it > 0 },
            channels = format?.channelCount?.takeIf { it > 0 },
            streamKbps = format?.bitrate?.takeIf { it > 0 }?.div(1000),
            targetKbps = target,
            gainMode = mode,
            appliedGainDb = gain,
            download = download?.label ?: "Unavailable",
            streamCache = streamed,
        )
    }

    fun setSleepTimer(value: SleepTimer?) {
        handler.removeCallbacks(sleepDeadline)
        timer.value = value
        refreshSleepBoundary()
        if (value is SleepTimer.Deadline) sleepDeadline.run()
    }

    private fun refreshSleepBoundary() {
        if (!::player.isInitialized) return
        val stop = timer.value.stopsAfterItem(
            currentTrack?.albumId,
            queue.getOrNull(player.currentMediaItemIndex + 1)?.albumId,
            repeatMode == "one",
        )
        if (player.pauseAtEndOfMediaItems != stop) player.pauseAtEndOfMediaItems = stop
    }

    fun pause() {
        Log.d(TAG, "pause()")
        explicitQueuePlayPending = false
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "pause_requested",
            "Explicit native pause requested",
        )
        markPlaybackPauseIntent("explicit pause()")
        clearPendingNetworkRetry("explicit pause()")
        player.pause()
        releaseForegroundHold()
    }

    fun stop() {
        setSleepTimer(null)
        Log.d(TAG, "stop()")
        explicitQueuePlayPending = false
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "stop_requested",
            "Explicit native stop requested",
        )
        markPlaybackPauseIntent("explicit stop()")
        nextQueueLoadGeneration("stop")
        clearPendingNetworkRetry("stop")
        player.stop()
        player.clearMediaItems()
        setCurrentTrack(null)
        seekTimeOffsetMs = 0
        lastKnownGoodPositionMs = 0
        queue = emptyList()
        queueIndex = -1
        queueInstanceId = null
        offlineOrder = null
        queueSourceType = null
        queueSourceName = null
        queueSourceId = null
        handler.removeCallbacks(preApplyGainRunnable)
        ticks.stopWatchdog()
        stallMonitor.reset()
        replayGainProcessor.clearPendingGain()
        // Schedule service shutdown so we don't keep the foreground service,
        // ExoPlayer wake/wifi locks, and the SSE connection alive indefinitely
        // after an explicit stop from the JS side.
        handler.removeCallbacks(inactivityTimeoutRunnable)
        handler.postDelayed(inactivityTimeoutRunnable, INACTIVITY_TIMEOUT_MS)
        invalidateSessionExport()
        emitStateChange()
    }

    fun resetSession() {
        resetSessionBoundary("explicit session reset", clearConfig = true)
    }

    private fun resetSessionBoundary(reason: String, clearConfig: Boolean) {
        val previousConfig = apiClient.getSessionConfigSnapshot()
        Log.d(TAG, "resetSessionBoundary: $reason")
        NativeAudioLogger.info(
            TAG,
            "session_reset",
            "Resetting native playback session boundary",
            mapOf(
                "reason" to reason,
                "clearConfig" to clearConfig,
                "currentTrackId" to currentTrack?.id,
                "queueIndex" to serverQueueIndex,
                "positionMs" to getAbsolutePlaybackPositionMs(),
            ),
        )
        // While the account that listened is still configured.
        reporting.accrue(stillPlaying = false)
        reporting.listening.finish()?.let(reporting::report)
        reporting.flushPending()
        markPlaybackPauseIntent(reason)
        explicitQueuePlayPending = false
        nextQueueLoadGeneration(reason)
        clearPendingNetworkRetry(reason)
        ownership.reset()
        sseConnected = false
        sseReconnectRunnable?.let { handler.removeCallbacks(it) }
        sseReconnectRunnable = null
        sseListenerGeneration.advance()
        apiClient.disconnectSSE()
        disconnectSessionClient(previousConfig, reason)
        if (clearConfig) {
            apiClient.clearSessionConfig()
            activeSessionIdentity = null
        }
        handler.removeCallbacks(preApplyGainRunnable)
        handler.removeCallbacks(inactivityTimeoutRunnable)
        player.stop()
        player.clearMediaItems()
        setCurrentTrack(null)
        seekTimeOffsetMs = 0
        lastKnownGoodPositionMs = 0
        serverTotalCount = 0
        serverQueueIndex = 0
        queue = emptyList()
        queueIndex = -1
        queueInstanceId = null
        offlineOrder = null
        queueSourceType = null
        queueSourceName = null
        queueSourceId = null
        exoIndexToServerPosition.clear()
        exoIndexToQueueSong.clear()
        loadedRangeStart = 0
        loadedRangeEnd = 0
        prefetch.reset()
        resetScrobbleState()
        replayGainProcessor.clearPendingGain()
        invalidateSessionExport()
        emitStateChange()
    }

    fun seek(positionMs: Long) {
        Log.d(TAG, "seek($positionMs) transcoding=${playbackSettings.transcodingEnabled}")
        clearPendingNetworkRetry("seek")

        if (playbackSettings.transcodingEnabled && currentTrack != null && !isOfflinePlaybackQueue) {
            // Transcoded streams now support byte ranges, but user seeks are
            // time-based. Reload with timeOffset so the server starts the
            // encoded stream at the requested playback position.
            val track = currentTrack!!
            val newUrl = apiClient.buildStreamUrl(track.id, playbackSettings, positionMs)
            seekTimeOffsetMs = positionMs
            lastKnownGoodPositionMs = positionMs.coerceAtLeast(0)

            val newMediaItem = createMediaItem(track, newUrl)

            val currentIndex = player.currentMediaItemIndex
            val wasPlaying = player.playWhenReady
            player.replaceMediaItem(currentIndex, newMediaItem)
            player.seekTo(currentIndex, 0)
            player.playWhenReady = wasPlaying

            Log.d(TAG, "seek-by-reload: seekTimeOffsetMs=$seekTimeOffsetMs")
        } else {
            seekTimeOffsetMs = 0
            lastKnownGoodPositionMs = positionMs.coerceAtLeast(0)
            player.seekTo(positionMs)
        }
        invalidateSessionExport()
        // Reschedule pre-apply since position changed
        hasPreAppliedNextGain = false
        replayGainProcessor.clearPendingGain()
        scheduleReplayGainPreApply()

        // Persist the new queue position and notify followers immediately.
        syncPositionToServer()
        sendPlaybackStateHeartbeat(player.playWhenReady)
    }

    // === Autonomous queue management ===

    /**
     * Initialize session config for direct API calls.
     */
    fun initSession(config: SessionConfig) {
        val previousConfig = apiClient.getSessionConfigSnapshot()
        val sessionIdentity = sessionIdentity(config)
        if (activeSessionIdentity != null && activeSessionIdentity != sessionIdentity) {
            Log.d(TAG, "initSession: session identity changed; clearing loaded media")
            resetSessionBoundary("initSession identity changed", clearConfig = false)
        } else {
            nextQueueLoadGeneration("initSession")
        }
        activeSessionIdentity = sessionIdentity
        val shouldReconnectSSE = previousConfig != config || !apiClient.isSSEActive()
        apiClient.setSessionConfig(config)
        // Set auth headers on Media3 HTTP data sources so streaming and
        // notification artwork use headers instead of URL query params.
        val authHeaders = apiClient.getAuthHeaders()
        httpDataSourceFactory?.setDefaultRequestProperties(authHeaders)
        artworkDataSourceFactory?.setDefaultRequestProperties(authHeaders)
        // Propagate the session config + auth headers to the offline
        // DownloadManager singleton so its HTTP data source uses the same
        // bearer-token authentication when fetching `/api/stream` bytes.
        DownloadManagerHolder.initialize(applicationContext)
        DownloadManagerHolder.setStreamCache(streamCache)
        DownloadManagerHolder.setSessionConfig(config)
        Log.d(TAG, "initSession: updated Media3 auth headers, hasAuthorization=${authHeaders.containsKey("Authorization")}")
        NativeAudioLogger.info(
            TAG,
            "session_initialized",
            "PlaybackService session initialized",
            mapOf(
                "serverUrl" to config.serverUrl,
                "username" to config.username,
                "hasSessionToken" to (config.sessionToken != null),
                "hasSessionExpiresAt" to (config.sessionExpiresAt != null),
                "sessionId" to config.sessionId,
                "clientId" to config.clientId,
                "hasAuthorization" to authHeaders.containsKey("Authorization"),
            ),
        )
        // Keep an existing healthy/connecting stream when Activity recreation
        // merely re-applies the same immutable config. Cancelling it here used
        // to produce a stale onDisconnected callback and competing reconnect.
        if (shouldReconnectSSE && config.sessionId != null) {
            connectSessionSSE()
        }
        updateSessionSseDemand("session initialized")
        // Plays from before (offline, or the app died) go out now.
        reporting.reconnect(config)
    }

    /**
     * Connect to the SSE stream for remote control when the JS WebView is backgrounded.
     * Handles PlaybackCommand (play/pause/skip/seek), QueueChanged/Updated (refetch),
     * VolumeChange, ClientListChanged, and OwnerChanged events.
     */
    private fun connectSessionSSE() {
        sseReconnectRunnable?.let { handler.removeCallbacks(it) }
        sseReconnectRunnable = null
        val generation = sseListenerGeneration.advance()
        apiClient.connectSSE(object : SessionEventListener {
            override fun onConnected() {
                if (!sseListenerGeneration.isCurrent(generation)) return
                handler.post {
                    if (!sseListenerGeneration.isCurrent(generation)) return@post
                    sseReconnectRunnable?.let { handler.removeCallbacks(it) }
                    sseReconnectRunnable = null
                    sseConnected = true
                    Log.d(TAG, "SSE remote control connected")
                    NativeAudioLogger.info(TAG, "sse_connected", "SSE remote control connected")
                }
            }

            override fun onEvent(event: SessionEvent) {
                if (!sseListenerGeneration.isCurrent(generation)) return
                handler.post {
                    if (!sseListenerGeneration.isCurrent(generation)) return@post
                    handleSessionEvent(event)
                }
            }

            override fun onDisconnected() {
                if (!sseListenerGeneration.isCurrent(generation)) return
                // Must post to main thread — isActive accesses player which
                // requires main-thread access, but this callback runs on OkHttp thread
                handler.post {
                    if (!sseListenerGeneration.isCurrent(generation)) return@post
                    sseConnected = false
                    val shouldReconnect = holdsSessionSse()
                    NativeAudioLogger.warn(
                        TAG,
                        "sse_disconnected",
                        "SSE remote control disconnected",
                        mapOf(
                            "nativeOwnsSession" to nativeOwnsSession,
                            "isActive" to isActive,
                            "hasSessionConfig" to apiClient.hasSessionConfig(),
                            "willReconnect" to shouldReconnect,
                            "reconnectDelayMs" to
                                if (shouldReconnect) SSE_RECONNECT_DELAY_MS else null,
                        ),
                    )
                    // Stay reachable while playing or on screen (a web client
                    // can then send Play here); updateSessionSseDemand
                    // reconnects when either starts again.
                    if (shouldReconnect) {
                        sseReconnectRunnable?.let { handler.removeCallbacks(it) }
                        sseReconnectRunnable = Runnable { connectSessionSSE() }
                        handler.postDelayed(sseReconnectRunnable!!, SSE_RECONNECT_DELAY_MS)
                    }
                }
            }
        })
    }

    private fun holdsSessionSse(): Boolean = shouldHoldSessionSse(
        hasSessionConfig = apiClient.hasSessionConfig(),
        appVisible = appVisible,
        playbackIntended = player.playWhenReady || holdForegroundForPendingPlayback,
    )

    /**
     * Connects the session stream when the app comes on screen or playback is
     * requested, and releases it [SESSION_SSE_IDLE_RELEASE_MS] after neither
     * holds. Its keep-alives would otherwise wake the radio all day.
     */
    private fun updateSessionSseDemand(reason: String) {
        handler.removeCallbacks(releaseIdleSessionSseRunnable)
        if (!holdsSessionSse()) {
            handler.postDelayed(releaseIdleSessionSseRunnable, SESSION_SSE_IDLE_RELEASE_MS)
            return
        }
        if (!apiClient.isSSEActive() && sseReconnectRunnable == null) {
            NativeAudioLogger.info(
                TAG,
                "sse_resumed",
                "Reconnecting the session stream",
                mapOf("reason" to reason),
            )
            connectSessionSSE()
        }
    }

    private fun releaseIdleSessionSse() {
        if (holdsSessionSse()) return
        if (!apiClient.isSSEActive() && sseReconnectRunnable == null) return
        NativeAudioLogger.info(
            TAG,
            "sse_released_idle",
            "Released the session stream while idle off screen",
        )
        sseReconnectRunnable?.let { handler.removeCallbacks(it) }
        sseReconnectRunnable = null
        sseListenerGeneration.advance()
        apiClient.disconnectSSE()
        sseConnected = false
    }

    private fun disconnectSessionClient(config: SessionConfig?, reason: String) {
        if (config?.sessionId == null || config.clientId == null) return
        NativeAudioLogger.info(
            TAG,
            "disconnect_previous_session_client",
            "Disconnecting superseded native session client",
            mapOf(
                "reason" to reason,
                "sessionId" to config.sessionId,
                "clientId" to config.clientId,
            ),
        )
        try {
            backgroundExecutor.execute {
                apiClient.disconnectClient(config)
            }
        } catch (error: RuntimeException) {
            Log.w(TAG, "Could not schedule previous session client disconnect", error)
        }
    }

    private fun handleSessionEvent(event: SessionEvent) {
        when (event) {
            is SessionEvent.PlaybackCommand -> {
                Log.d(TAG, "SSE PlaybackCommand: action=${event.action}, clientId=${event.clientId}, positionMs=${event.positionMs}")
                if (event.action == "takeOver") {
                    val myClientId = apiClient.getClientId()
                    if (myClientId != null && event.clientId == myClientId) {
                        Log.d(TAG, "Ignoring self takeOver echo")
                        return
                    }

                    Log.d(TAG, "Remote takeOver received; pausing native playback")
                    markPlaybackPauseIntent("remote takeover")
                    ownership.takeOver(event.clientId)
                    clearPendingNetworkRetry("remote takeover")
                    handler.removeCallbacks(preApplyGainRunnable)
                    if (player.playWhenReady || player.isPlaying) {
                        player.pause()
                    }
                    hideLocalMediaNotificationForCastOwner("remote takeover")
                    emitStateChange()
                    return
                }
                if (!nativeOwnsSession) {
                    Log.d(TAG, "Ignoring playback command while not session owner")
                    return
                }
                when (event.action) {
                    "play" -> {
                        audioFocus.clearAudioOutputLossPause("SSE play command")
                        player.playWhenReady = true
                    }
                    "pause" -> {
                        markPlaybackPauseIntent("SSE pause command")
                        clearPendingNetworkRetry("SSE pause command")
                        player.playWhenReady = false
                    }
                    "next" -> {
                        audioFocus.clearAudioOutputLossPause("SSE next command")
                        reporting.listening.markSkipped()
                        if (!tryEndlessAutoplay(manual = true)) autonomousSkipNext()
                    }
                    "previous" -> {
                        audioFocus.clearAudioOutputLossPause("SSE previous command")
                        autonomousSkipPrevious()
                    }
                    "playAtIndex" -> event.currentIndex?.let {
                        audioFocus.clearAudioOutputLossPause("SSE playAtIndex command")
                        playAtIndex(it)
                    }
                    "seek" -> event.positionMs?.let { seek(it) }
                }
            }
            is SessionEvent.QueueChanged -> {
                if (isOfflinePlaybackQueue) return
                if (!nativeOwnsSession) {
                    Log.d(TAG, "Ignoring QueueChanged while not session owner")
                    return
                }
                Log.d(TAG, "SSE QueueChanged: refetching queue")
                val generation = nextQueueLoadGeneration("SSE QueueChanged")
                val playbackIntentGenerationAtStart = playbackIntentGeneration
                val explicitPlayPending = explicitQueuePlayPending
                val shouldContinuePlayback = QueuePlaybackIntent.shouldContinuePlayback(
                    explicitPlayPending,
                    player.playWhenReady,
                    player.isPlaying,
                )
                apiExecutor.execute {
                    try {
                        val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                        handler.post {
                            if (!isQueueLoadGenerationCurrent(generation, "SSE QueueChanged")) return@post
                            // Update source info from the new queue
                            response.sourceType?.let { queueSourceType = it }
                            response.sourceName?.let { queueSourceName = it }
                            response.sourceId?.let { queueSourceId = it }

                            // Check if the currently playing track is the same as
                            // the track at the new queue's current position. If so,
                            // avoid restarting playback (e.g. song radio
                            // started for the currently playing song).
                            if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                                syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                                if (shouldContinuePlayback && !player.playWhenReady) {
                                    player.playWhenReady = shouldStartPlaybackAfterAudioOutputLoss(
                                        true,
                                        "SSE QueueChanged explicit play",
                                        playbackIntentGenerationAtStart,
                                    )
                                }
                            } else {
                                // Different track: keep the current paused/playing state,
                                // unless this refresh races an explicit local queue play.
                                handleQueueWindowResponse(
                                    response,
                                    response.currentIndex,
                                    response.positionMs,
                                    shouldContinuePlayback,
                                    playbackIntentGenerationAtStart,
                                )
                            }
                            if (explicitPlayPending) {
                                explicitQueuePlayPending = false
                            }
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "SSE: failed to refetch queue after QueueChanged", e)
                    }
                }
            }
            is SessionEvent.QueueUpdated -> {
                if (!nativeOwnsSession) {
                    Log.d(TAG, "Ignoring QueueUpdated while not session owner")
                    return
                }
                // The echo of this app's own position report: it already has
                // that queue state, and refetching the window cost a request
                // on every track change.
                if (event.sourceClientId != null && event.sourceClientId == apiClient.getClientId()) return
                refreshQueueAfterEdit("SSE QueueUpdated")
            }
            is SessionEvent.VolumeChange -> {
                if (!nativeOwnsSession) {
                    Log.d(TAG, "Ignoring VolumeChange while not session owner")
                    return
                }
                Log.d(TAG, "SSE VolumeChange: volume=${event.volume}, muted=${event.isMuted}")
                userVolume = event.volume
                applyVolume()
            }
            is SessionEvent.PositionUpdate -> {
                // The owner's own updates echo back; only followers mirror them.
                if (nativeOwnsSession) return
                val previousIndex = remotePlayback?.queueIndex ?: serverQueueIndex
                ownership.remote = RemotePlayback(
                    isPlaying = event.isPlaying,
                    positionMs = event.positionMs,
                    reportedAtElapsedMs = SystemClock.elapsedRealtime(),
                    queueIndex = event.currentIndex,
                )
                if (event.currentIndex != previousIndex || event.currentIndex != serverQueueIndex) {
                    // Show the owner's track: move the paused local cursor there.
                    loadCurrentQueueFromServer(
                        playWhenReady = false,
                        reason = "follower track change",
                        startPositionOverrideMs = event.positionMs,
                    )
                }
                emitStateChange()
            }
            is SessionEvent.ClientListChanged -> {
                Log.d(TAG, "SSE ClientListChanged: ignoring on Android")
            }
            is SessionEvent.OwnerChanged -> {
                handleOwnerChanged(event)
            }
            is SessionEvent.DiagnosticsRequest -> {
                if (event.clientId != apiClient.getClientId()) {
                    return
                }
                Log.i(TAG, "SSE diagnostics request received: ${event.requestId}")
                NativeAudioLogger.info(
                    TAG,
                    "diagnostics_request_received",
                    "Diagnostics request received from server",
                    mapOf("requestId" to event.requestId),
                )
                backgroundExecutor.execute {
                    apiClient.uploadDiagnostics(event.requestId, event.maxBytes)
                }
            }
        }
    }

    private fun handleOwnerChanged(event: SessionEvent.OwnerChanged) {
        val myClientId = apiClient.getClientId()
        val isCurrentClientOwner = myClientId != null && event.ownerClientId == myClientId
        val wasOwner = nativeOwnsSession
        val nowElapsedRealtimeMs = SystemClock.elapsedRealtime()
        val ignoreDuringLocalClaim = ownership.ignoreSnapshot(
            isCurrentClientOwner, nowElapsedRealtimeMs, event.resumePlayback,
        )

        Log.d(
            TAG,
            "SSE OwnerChanged: owner=${event.ownerClientId}, myClientId=$myClientId, " +
                "resume=${event.resumePlayback}, positionMs=${event.positionMs}"
        )
        logPlaybackDiagnostic(
            if (ignoreDuringLocalClaim) DiagnosticLevel.WARN else DiagnosticLevel.INFO,
            "owner_changed",
            "SSE ownership snapshot received",
            mapOf(
                "ownerClientId" to event.ownerClientId,
                "ownerClientName" to event.ownerClientName,
                "myClientId" to myClientId,
                "resumePlayback" to event.resumePlayback,
                "positionMs" to event.positionMs,
                "wasOwner" to wasOwner,
                "isCurrentClientOwner" to isCurrentClientOwner,
                "ignoreDuringLocalClaim" to ignoreDuringLocalClaim,
                "lastLocalOwnershipClaimElapsedRealtimeMs" to ownership.claimedAt,
                "nowElapsedRealtimeMs" to nowElapsedRealtimeMs,
            ),
        )

        if (ignoreDuringLocalClaim) {
            Log.d(TAG, "Ignoring non-owner snapshot during local ownership claim grace period")
            return
        }

        val shouldReclaimClearedOwnership = OwnershipClaimGuard.shouldReclaimClearedOwnership(
            ownerClientId = event.ownerClientId,
            myClientId = myClientId,
            wasOwner = wasOwner,
            playWhenReady = player.playWhenReady,
            isPlaying = player.isPlaying,
        )
        if (shouldReclaimClearedOwnership) {
            Log.w(TAG, "Session owner cleared during active native playback; reclaiming ownership")
            claimNativeSessionOwnership(
                reason = "owner cleared during active playback",
                positionMs = player.currentPosition,
                currentIndex = serverQueueIndex,
            )
            return
        }

        ownership.applyOwner(event.ownerClientId, event.ownerClientName, isCurrentClientOwner)
        emitStateChange()

        if (isCurrentClientOwner) {
            if (event.resumePlayback && (!wasOwner || !player.playWhenReady)) {
                loadCurrentQueueFromServer(
                    playWhenReady = true,
                    reason = "ownerChanged resume",
                    startPositionOverrideMs = event.positionMs,
                )
            }
            return
        }

        if (player.playWhenReady || player.isPlaying) {
            Log.d(TAG, "Lost session ownership; pausing native playback")
            markPlaybackPauseIntent("ownership lost")
            clearPendingNetworkRetry("ownership lost")
            handler.removeCallbacks(preApplyGainRunnable)
            player.pause()
            hideLocalMediaNotificationForCastOwner("ownership lost")
            emitStateChange()
        } else if (wasOwner) {
            Log.d(TAG, "Session owner cleared while native playback is inactive")
            markPlaybackPauseIntent("ownership cleared while inactive")
            hideLocalMediaNotificationForCastOwner("ownership cleared while inactive")
            emitStateChange()
        } else {
            hideLocalMediaNotificationForCastOwner("owner changed")
        }
        // Show the owner's track. Position updates only arrive while the stream
        // is open, so after a reconnect (screen on) the paused cursor can be
        // songs behind; this is a no-op when it is already there.
        if (event.ownerClientId != null) {
            loadCurrentQueueFromServer(
                playWhenReady = false,
                reason = "following ${event.ownerClientName ?: "remote owner"}",
                startPositionOverrideMs = event.positionMs,
            )
        }
    }

    /** Whether account credentials are configured (needed for streaming and offline playback). */
    fun hasSessionConfig(): Boolean = apiClient.hasSessionConfig()

    /**
     * Applies a hand-over of playback to this app that arrived as a push
     * message because its session stream was closed: the same as the
     * OwnerChanged event a connected app receives. Enters the foreground first,
     * while the push still lets a background app do that.
     */
    fun applyRemoteTakeOver(positionMs: Long?, resumePlayback: Boolean) {
        val myClientId = apiClient.getClientId() ?: return
        if (resumePlayback) holdForegroundForPendingPlayback()
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "push_take_over",
            "Playback handed to this app by push",
            mapOf("positionMs" to positionMs, "resumePlayback" to resumePlayback),
        )
        handleOwnerChanged(
            SessionEvent.OwnerChanged(
                ownerClientId = myClientId,
                ownerClientName = "ferrotune-mobile",
                resumePlayback = resumePlayback,
                positionMs = positionMs,
            ),
        )
    }

    /**
     * Applies a remote command (play, seek, ...) that arrived as a push
     * because this app, the session owner, was asleep with its session stream
     * closed: the same as the PlaybackCommand event it would have received.
     */
    fun applyRemoteCommand(action: String, positionMs: Long?, currentIndex: Int?) {
        if (action == "play" || action == "playAtIndex") holdForegroundForPendingPlayback()
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "push_command",
            "Remote command delivered by push",
            mapOf("action" to action, "positionMs" to positionMs, "currentIndex" to currentIndex),
        )
        handleSessionEvent(
            SessionEvent.PlaybackCommand(
                action = action,
                clientId = null,
                positionMs = positionMs,
                currentIndex = currentIndex,
            ),
        )
    }

    /**
     * Seeds the session owner reported by `POST /sessions/connect` when the app
     * reattaches to an existing session, without claiming ownership. A paused
     * restore must not heartbeat over another client that is still playing;
     * explicit play() claims ownership as usual.
     */
    fun applyConnectedSessionOwner(ownerClientId: String?, ownerClientName: String?) {
        val myClientId = apiClient.getClientId()
        ownership.applyOwner(ownerClientId, ownerClientName, myClientId != null && ownerClientId == myClientId)
        emitStateChange()
    }

    private fun claimNativeSessionOwnership(
        reason: String,
        positionMs: Long? = null,
        currentIndex: Int? = null,
    ) {
        if (isOfflinePlaybackQueue) return
        if (!apiClient.hasSessionConfig()) {
            Log.w(TAG, "Cannot claim session ownership for $reason: session is not configured")
            return
        }
        if (!nativeOwnsSession) {
            Log.d(TAG, "Claiming session ownership for $reason")
        }
        ownership.claim(apiClient.getClientId(), SystemClock.elapsedRealtime())
        handler.removeCallbacks(inactivityTimeoutRunnable)
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "ownership_claim_requested",
            "Native session ownership claim requested",
            mapOf(
                "reason" to reason,
                "positionMs" to positionMs,
                "currentIndex" to currentIndex,
                "lastLocalOwnershipClaimElapsedRealtimeMs" to ownership.claimedAt,
            ),
        )
        apiExecutor.execute {
            try {
                apiClient.takeOver(positionMs, currentIndex)
            } catch (e: Exception) {
                Log.w(TAG, "Failed to claim session ownership for $reason", e)
            }
        }
    }

    private fun isCastSessionOwner() = ownership.isCast

    private fun hideLocalMediaNotificationForCastOwner(reason: String) {
        if (!isCastSessionOwner()) return
        Log.d(TAG, "Hiding local media notification while Cast owns the session: $reason")
        stopForeground(STOP_FOREGROUND_REMOVE)
        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        notificationManager.cancel(MEDIA_NOTIFICATION_ID)
    }

    private fun loadCurrentQueueFromServer(
        playWhenReady: Boolean,
        reason: String,
        startPositionOverrideMs: Long? = null,
    ) {
        if (!isNetworkAvailable()) return
        val generation = nextQueueLoadGeneration(reason)
        apiExecutor.execute {
            try {
                val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, reason)) return@post
                    response.sourceType?.let { queueSourceType = it }
                    response.sourceName?.let { queueSourceName = it }
                    response.sourceId?.let { queueSourceId = it }
                    val startPositionMs = startPositionOverrideMs ?: response.positionMs

                    if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                        Log.d(TAG, "$reason: target track already loaded, syncing without restart")
                        syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                        seekLoadedCurrentTrackTo(startPositionMs, reason)
                        if (playWhenReady && !player.playWhenReady) {
                            player.playWhenReady = shouldStartPlaybackAfterAudioOutputLoss(
                                true,
                                reason
                            )
                        }
                    } else {
                        handleQueueWindowResponse(
                            response,
                            response.currentIndex,
                            startPositionMs,
                            playWhenReady,
                        )
                    }

                    if (playWhenReady) {
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "$reason: failed to fetch queue window", e)
            }
        }
    }

    /**
     * Update playback settings (ReplayGain, transcoding, scrobble threshold).
     */
    fun updateSettings(settings: PlaybackSettings) {
        Log.d(TAG, "updateSettings: replayGainMode=${settings.replayGainMode}, " +
            "replayGainOffset=${settings.replayGainOffset}, " +
            "transcodingEnabled=${settings.transcodingEnabled}")
        playbackSettings = settings
        // Re-apply ReplayGain to current track with new settings
        applyTrackReplayGain(currentTrack)
        invalidateSessionExport()
    }

    /**
     * Start playback: Kotlin takes over queue management.
     * JS calls this after starting a queue on the server. Kotlin fetches
     * the initial window and manages everything from here.
     */
    fun startPlayback(
        totalCount: Int,
        currentIndex: Int,
        isShuffled: Boolean,
        repeatMode: String,
        playWhenReady: Boolean,
        startPositionMs: Long = 0,
        sessionId: String? = null,
        sourceType: String? = null,
        sourceId: String? = null,
        sourceName: String? = null,
        initialQueue: StartQueueResponse? = null,
    ) {
        Log.d(TAG, "startPlayback(total=$totalCount, index=$currentIndex, " +
            "shuffled=$isShuffled, repeat=$repeatMode, play=$playWhenReady, sessionId=$sessionId, " +
            "sourceType=$sourceType, sourceId=$sourceId)")
        offlineOrder = null
        NativeAudioLogger.info(
            TAG,
            "start_playback",
            "Native startPlayback requested",
            mapOf(
                "totalCount" to totalCount,
                "currentIndex" to currentIndex,
                "isShuffled" to isShuffled,
                "repeatMode" to repeatMode,
                "playWhenReady" to playWhenReady,
                "startPositionMs" to startPositionMs,
                "sessionId" to sessionId,
                "sourceType" to sourceType,
                "sourceId" to sourceId,
            ),
        )
        if (!apiClient.hasSessionConfig()) {
            Log.w(TAG, "startPlayback ignored: session is not configured yet")
            NativeAudioLogger.warn(TAG, "start_playback_ignored", "startPlayback ignored: session is not configured yet")
            return
        }
        queueSync.clear()
        if (sessionId != null) {
            apiClient.updateSessionId(sessionId)
        }
        explicitQueuePlayPending = false
        if (playWhenReady) {
            claimNativeSessionOwnership("startPlayback", startPositionMs, currentIndex)
        }
        clearPendingNetworkRetry("startPlayback")

        if (playWhenReady) {
            audioFocus.clearAudioOutputLossPause("startPlayback(playWhenReady=true)")
        }

        queueSourceType = sourceType
        queueSourceId = sourceId
        queueSourceName = sourceName
        serverTotalCount = totalCount
        serverQueueIndex = currentIndex
        this.isShuffled = isShuffled
        this.repeatMode = repeatMode
        player.shuffleModeEnabled = false
        player.repeatMode = exoRepeatMode(repeatMode)
        prefetch.reset()
        resetScrobbleState()

        handler.removeCallbacks(inactivityTimeoutRunnable)
        val generation = nextQueueLoadGeneration("startPlayback")
        val playbackIntentGenerationAtStart = playbackIntentGeneration

        // Fetch initial window and start playback
        apiExecutor.execute {
            try {
                val response = initialQueue?.let(apiClient::initialWindow)
                    ?: apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, "startPlayback")) return@post
                    val effectiveStartPositionMs = if (response.currentIndex == currentIndex) {
                        startPositionMs
                    } else {
                        response.positionMs
                    }
                    if (player.mediaItemCount > 0 &&
                        isCurrentTrackAtTarget(response, response.currentIndex)) {
                        Log.d(TAG, "startPlayback: target track already loaded, syncing queue without restart")
                        syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                        seekLoadedCurrentTrackTo(effectiveStartPositionMs, "startPlayback existing target")
                        if (playWhenReady && !player.playWhenReady) {
                            player.playWhenReady = shouldStartPlaybackAfterAudioOutputLoss(
                                true,
                                "startPlayback existing target",
                                playbackIntentGenerationAtStart,
                            )
                        }
                    } else {
                        // Use response.currentIndex (server truth) instead of JS-passed
                        // currentIndex to avoid stale data from race conditions
                        handleQueueWindowResponse(
                            response,
                            response.currentIndex,
                            effectiveStartPositionMs,
                            playWhenReady,
                            playbackIntentGenerationAtStart,
                        )
                    }
                    // Start position sync
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to fetch initial queue window", e)
                NativeAudioLogger.error(
                    TAG,
                    "initial_queue_window_failed",
                    "Failed to fetch initial queue window",
                    mapOf(
                        "requestedIndex" to currentIndex,
                        "totalCount" to totalCount,
                    ),
                    e,
                )
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, "startPlayback error")) return@post
                    emitError("Failed to load queue: ${e.message}", null)
                }
            }
        }
    }

    /**
     * Start playback from a queue window supplied by the WebView.
     * Used for offline playback: JS can materialize downloaded songs locally,
     * while Kotlin still owns Media3 playback and cache resolution.
     */
    fun startOfflinePlayback(
        response: GetQueueResponse,
        downloads: OfflineQueueSource,
        playWhenReady: Boolean,
        startPositionMs: Long = 0,
        sessionId: String? = null,
        sourceType: String? = null,
        sourceId: String? = null,
    ) {
        Log.d(TAG, "startOfflinePlayback(total=${response.totalCount}, index=${response.currentIndex}, play=$playWhenReady)")
        NativeAudioLogger.info(
            TAG,
            "start_offline_playback",
            "Native startOfflinePlayback requested",
            mapOf(
                "totalCount" to response.totalCount,
                "currentIndex" to response.currentIndex,
                "playWhenReady" to playWhenReady,
                "startPositionMs" to startPositionMs,
                "sessionId" to sessionId,
                "sourceType" to sourceType,
                "sourceId" to sourceId,
            ),
        )
        if (!apiClient.hasSessionConfig()) {
            Log.w(TAG, "startOfflinePlayback ignored: session is not configured yet")
            NativeAudioLogger.warn(TAG, "start_offline_playback_ignored", "startOfflinePlayback ignored: session is not configured yet")
            return
        }
        queueSync.clear()
        if (sessionId != null) {
            apiClient.updateSessionId(sessionId)
        }
        explicitQueuePlayPending = false
        if (playWhenReady) {
            ownership.claim(apiClient.getClientId(), SystemClock.elapsedRealtime())
            handler.removeCallbacks(inactivityTimeoutRunnable)
        }
        val initial = OfflineOrder(response, downloads).also { offlineOrder = it }.initial()
        clearPendingNetworkRetry("startOfflinePlayback")

        if (playWhenReady) {
            audioFocus.clearAudioOutputLossPause("startOfflinePlayback(playWhenReady=true)")
        }

        queueSourceType = sourceType ?: initial.sourceType
        queueSourceName = initial.sourceName
        queueSourceId = sourceId ?: initial.sourceId
        queueInstanceId = initial.instanceId
        serverTotalCount = initial.totalCount
        serverQueueIndex = initial.currentIndex
        this.isShuffled = initial.isShuffled
        this.repeatMode = initial.repeatMode
        player.shuffleModeEnabled = false
        player.repeatMode = exoRepeatMode(initial.repeatMode)
        prefetch.reset()
        resetScrobbleState()

        handler.removeCallbacks(inactivityTimeoutRunnable)
        val generation = nextQueueLoadGeneration("startOfflinePlayback")
        val playbackIntentGenerationAtStart = playbackIntentGeneration
        handler.post {
            if (!isQueueLoadGenerationCurrent(generation, "startOfflinePlayback")) return@post
            handleQueueWindowResponse(
                initial,
                initial.currentIndex,
                startPositionMs,
                playWhenReady,
                playbackIntentGenerationAtStart,
            )
        }
    }

    private fun sessionIdentity(config: SessionConfig): String {
        return listOf(
            config.serverUrl,
            config.username ?: "",
            config.sessionId ?: "",
            config.clientId ?: "",
        ).joinToString("\u0000")
    }

    private fun nextQueueLoadGeneration(reason: String): Int {
        coordinator.nextQueue()
        Log.d(TAG, "queue generation $queueLoadGeneration: $reason")
        return queueLoadGeneration
    }

    private fun isQueueLoadGenerationCurrent(generation: Int, reason: String): Boolean {
        if (generation == queueLoadGeneration) return true
        Log.d(TAG, "Ignoring stale queue response for $reason: generation=$generation current=$queueLoadGeneration")
        return false
    }

    /**
     * Process a queue window response and load tracks into ExoPlayer.
     */
    private fun handleQueueWindowResponse(
        response: GetQueueResponse,
        targetIndex: Int,
        startPositionMs: Long,
        playWhenReady: Boolean,
        playbackIntentGenerationAtRequest: Int = playbackIntentGeneration,
    ) {
        clearPendingNetworkRetry("queue window reload")
        val effectivePlayWhenReady = shouldStartPlaybackAfterAudioOutputLoss(
            playWhenReady,
            "queue window load target=$targetIndex",
            playbackIntentGenerationAtRequest,
        )
        queueInstanceId = response.instanceId
        serverTotalCount = response.totalCount
        this.isShuffled = response.isShuffled
        this.repeatMode = response.repeatMode
        player.shuffleModeEnabled = false
        player.repeatMode = exoRepeatMode(response.repeatMode)

        val sortedEntries = response.window.songs.sortedBy { it.position }
        if (sortedEntries.isEmpty()) {
            if (response.totalCount == 0) {
                // A clear keeps the session alive so the owner can undo it.
                serverQueueIndex = 0
                exoIndexToServerPosition.clear()
                exoIndexToQueueSong.clear()
                stop()
                return
            }
            Log.w(TAG, "Empty queue window received")
            return
        }

        // Convert to TrackInfo and store raw song data for gain recomputation
        val tracks = sortedEntries.map { entry ->
            apiClient.songToTrackInfo(entry.song, playbackSettings)
        }

        // Build position mapping and raw song data
        exoIndexToServerPosition = sortedEntries.map { it.position }.toMutableList()
        exoIndexToQueueSong = sortedEntries.map<QueueWindowEntry, QueueSong?> { it.song }.toMutableList()
        loadedRangeStart = sortedEntries.first().position
        loadedRangeEnd = sortedEntries.last().position + 1

        // Find ExoPlayer start index for the target server position
        val exoStartIndex = exoIndexToServerPosition.indexOf(targetIndex)
            .let { if (it < 0) 0 else it }

        queue = tracks
        queueOffset = loadedRangeStart
        queueIndex = targetIndex
        serverQueueIndex = targetIndex
        setCurrentTrack(tracks.getOrNull(exoStartIndex))
        lastKnownGoodPositionMs = startPositionMs.coerceAtLeast(0)

        val mediaItems = tracks.map { createMediaItem(it) }.toMutableList()

        // Transcoded streams can be retried with byte ranges, but initial
        // queue restores need a playback-time seek. Use seek-by-reload:
        // rebuild the current track's URL with a timeOffset parameter so the
        // server sends audio starting from the right position.
        if (startPositionMs > 0 && playbackSettings.transcodingEnabled && currentTrack != null && !isOfflinePlaybackQueue) {
            val track = currentTrack!!
            val newUrl = apiClient.buildStreamUrl(track.id, playbackSettings, startPositionMs)
            seekTimeOffsetMs = startPositionMs

            val newMediaItem = createMediaItem(track, newUrl)

            mediaItems[exoStartIndex] = newMediaItem

            player.setMediaItems(mediaItems, exoStartIndex, 0)
            applyTrackReplayGain(currentTrack, exoStartIndex, afterSeek = true)
            player.playWhenReady = effectivePlayWhenReady
            player.prepare()
            invalidateSessionExport()

            Log.d(TAG, "Loaded ${tracks.size} tracks with seek-by-reload: offset=${startPositionMs}ms, " +
                "positions $loadedRangeStart..${loadedRangeEnd - 1}, " +
                "exoStartIndex=$exoStartIndex, serverIndex=$targetIndex")
        } else {
            seekTimeOffsetMs = 0

            player.setMediaItems(mediaItems, exoStartIndex, startPositionMs)
            applyTrackReplayGain(currentTrack, exoStartIndex, afterSeek = true)
            player.playWhenReady = effectivePlayWhenReady
            player.prepare()
            invalidateSessionExport()

            Log.d(TAG, "Loaded ${tracks.size} tracks, positions $loadedRangeStart..${loadedRangeEnd - 1}, " +
                "exoStartIndex=$exoStartIndex, serverIndex=$targetIndex")
        }

        emitTrackChange()
        emitQueueStateChanged()
    }

    /**
     * Check if we need to fetch more tracks and do so if needed.
     */
    private fun maybePrefetchMore() {
        if (isOfflinePlaybackQueue) return
        if (!isNetworkAvailable()) return

        val exoIndex = player.currentMediaItemIndex
        val itemsRemaining = player.mediaItemCount - exoIndex - 1
        val serverPos = exoIndexToServerPosition.getOrNull(exoIndex) ?: return

        val request = prefetch.begin(
            exoIndex, itemsRemaining, loadedRangeStart, loadedRangeEnd, serverTotalCount, queueLoadGeneration,
        ) ?: return
        val (needsMoreAhead, needsMoreBehind) = request
        Log.d(TAG, "Prefetching: ahead=$needsMoreAhead, behind=$needsMoreBehind, " +
            "serverPos=$serverPos, loaded=$loadedRangeStart..${loadedRangeEnd - 1}")
        NativeAudioLogger.debug(
            TAG,
            "queue_prefetch_start",
            "Prefetching queue window",
            mapOf(
                "needsMoreAhead" to needsMoreAhead,
                "needsMoreBehind" to needsMoreBehind,
                "serverPosition" to serverPos,
                "loadedRangeStart" to loadedRangeStart,
                "loadedRangeEnd" to loadedRangeEnd,
            ),
        )
        apiExecutor.execute {
            try {
                val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!prefetch.finish(request, queueLoadGeneration)) return@post
                    handlePrefetchResponse(response)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Prefetch failed", e)
                NativeAudioLogger.error(
                    TAG,
                    "queue_prefetch_failed",
                    "Prefetch failed",
                    mapOf(
                        "queueIndex" to serverQueueIndex,
                        "loadedRangeStart" to loadedRangeStart,
                        "loadedRangeEnd" to loadedRangeEnd,
                    ),
                    e,
                )
                handler.post { prefetch.finish(request, queueLoadGeneration) }
            }
        }
    }

    /**
     * Handle a prefetch response: append/prepend new songs to ExoPlayer's queue.
     */
    private fun handlePrefetchResponse(response: GetQueueResponse) {
        queueInstanceId = response.instanceId
        serverTotalCount = response.totalCount

        val sortedEntries = response.window.songs.sortedBy { it.position }
        if (sortedEntries.isEmpty()) return

        // Find entries that are not yet loaded
        val newAheadEntries = sortedEntries.filter { it.position >= loadedRangeEnd }
        val newBehindEntries = sortedEntries.filter { it.position < loadedRangeStart }

        if (newAheadEntries.isNotEmpty()) {
            val newTracks = newAheadEntries.map { apiClient.songToTrackInfo(it.song, playbackSettings) }
            val newMediaItems = newTracks.map { createMediaItem(it) }

            queue = queue + newTracks
            exoIndexToServerPosition.addAll(newAheadEntries.map { it.position })
            exoIndexToQueueSong.addAll(newAheadEntries.map { it.song })
            player.addMediaItems(newMediaItems)
            loadedRangeEnd = newAheadEntries.last().position + 1

            Log.d(TAG, "Appended ${newTracks.size} tracks, range now $loadedRangeStart..${loadedRangeEnd - 1}")
        }

        if (newBehindEntries.isNotEmpty()) {
            val newTracks = newBehindEntries.map { apiClient.songToTrackInfo(it.song, playbackSettings) }
            val newMediaItems = newTracks.map { createMediaItem(it) }
            val newPositions = newBehindEntries.map { it.position }

            // Prepend to ExoPlayer and our tracking structures
            queue = newTracks + queue
            exoIndexToServerPosition.addAll(0, newPositions)
            exoIndexToQueueSong.addAll(0, newBehindEntries.map { it.song })
            for (i in newMediaItems.indices) {
                player.addMediaItem(i, newMediaItems[i])
            }
            loadedRangeStart = newBehindEntries.first().position
            // Update queueOffset
            queueOffset = loadedRangeStart

            Log.d(TAG, "Prepended ${newTracks.size} tracks, range now $loadedRangeStart..${loadedRangeEnd - 1}")
        }

        if (newAheadEntries.isNotEmpty() || newBehindEntries.isNotEmpty()) {
            invalidateSessionExport()
        }
    }

    // A user jump includes every suggestion up to the one they tapped.
    fun playAutoplay(through: List<String>) {
        if (through.isEmpty()) return
        audioFocus.clearAudioOutputLossPause("play autoplay suggestion")
        claimNativeSessionOwnership("play autoplay suggestion")
        reporting.listening.markSkipped()
        tryEndlessAutoplay(manual = true, through = through)
    }

    private var pendingAutoplay: Int? = null

    private fun tryEndlessAutoplay(manual: Boolean = false, through: List<String> = emptyList()): Boolean {
        if (!playbackSettings.endlessAutoplay || !nativeOwnsSession || repeatMode != "off" || pausedForAudioOutputLoss) return false
        val song = currentTrack?.id ?: return false
        val index = serverQueueIndex
        if (through.isEmpty() && !PlaybackResumeLogic.canExtend(index, serverTotalCount, repeatMode, nativeOwnsSession)) return false
        if (!manual && !player.playWhenReady) return false
        val generation = queueLoadGeneration
        if (pendingAutoplay == generation) return true
        val intent = playbackIntentGeneration
        val local = offlineOrder
        val instance = queueInstanceId
        if (local == null && instance == null) return false
        pendingAutoplay = generation
        fun finish(loaded: GetQueueResponse?) {
            if (pendingAutoplay == generation) pendingAutoplay = null
            if (generation != queueLoadGeneration || intent != playbackIntentGeneration ||
                !nativeOwnsSession || pausedForAudioOutputLoss || serverQueueIndex != index ||
                currentTrack?.id != song || offlineOrder !== local || queueInstanceId != instance ||
                !playbackSettings.endlessAutoplay || repeatMode != "off" ||
                (!manual && (!player.playWhenReady || player.playbackState != Player.STATE_ENDED))) return
            val response = if (local == null) loaded else loaded?.let { local.extend(it, isShuffled, through) }
            if (response == null) {
                if (through.isEmpty()) autonomousSkipNext()
                return
            }
            nextQueueLoadGeneration("autoplay")
            prefetch.reset()
            resetScrobbleState()
            handleQueueWindowResponse(response, response.currentIndex, 0L, true, intent)
        }

        if (local != null) {
            val exclude = local.songIds()
            autoplayScope.launch {
                val available = withContext(Dispatchers.IO) {
                    runCatching { local.downloads?.autoplayCandidates(exclude) }
                        .onFailure { Log.w(TAG, "Offline autoplay unavailable", it) }.getOrNull()
                }
                finish(available)
            }
        } else {
            apiExecutor.execute {
                val response = runCatching {
                    val added = apiClient.extendEndedQueue(requireNotNull(instance), index, song, through)
                    if (added == 0) null else apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                        .takeIf { it.instanceId == instance && it.currentIndex == it.totalCount - 1 }
                }.onFailure { Log.w(TAG, "Autoplay unavailable", it) }.getOrNull()
                handler.post { finish(response) }
            }
        }
        return true
    }

    /**
     * Handle skip-next in autonomous mode.
     */
    private fun autonomousSkipNext() {
        seekTimeOffsetMs = 0
        Log.d(TAG, "autonomousSkipNext: serverIndex=$serverQueueIndex, total=$serverTotalCount")
        clearPendingNetworkRetry("autonomousSkipNext")
        if (pausedForAudioOutputLoss) {
            Log.i(TAG, "Suppressing automatic skip next after audio-output loss")
            return
        }
        val continuePlayback = shouldStartPlaybackAfterAudioOutputLoss(true, "autonomous skip next")
        val advance = skipNext(serverQueueIndex, serverTotalCount, repeatMode, isShuffled)
        if (advance == null) {
            syncPositionToServer()
            player.pause()
            emitStateChange()
            return
        }
        val nextIndex = advance.index
        if (nextIndex == 0) {
            if (isOfflinePlaybackQueue) {
                val exoIndex = exoIndexToServerPosition.indexOf(0)
                if (exoIndex >= 0) {
                    serverQueueIndex = 0
                    queueIndex = 0
                    setCurrentTrack(queue.getOrNull(exoIndex))
                    resetScrobbleState()
                    player.seekTo(exoIndex, 0)
                    player.playWhenReady = continuePlayback
                    if (PlaybackResumeLogic.requiresReprepareToResume(player.playbackState)) {
                        player.prepare()
                    }
                    invalidateSessionExport()
                    emitTrackChange()
                    emitQueueStateChanged()
                    emitProgressEvent()
                }
                return
            }
            // Wrap around, reshuffle if needed
            Log.d(TAG, "Repeat-all wrap: back to 0, reshuffle=$isShuffled")
            serverQueueIndex = 0
            resetScrobbleState()
            val generation = nextQueueLoadGeneration("skip next wrap")
            apiExecutor.execute {
                try {
                    val response = apiClient.jumpWindow(0, QUEUE_WINDOW_RADIUS, reshuffle = advance.reshuffle)
                    handler.post {
                        if (!isQueueLoadGenerationCurrent(generation, "skip next wrap")) return@post
                        handleQueueWindowResponse(response, response.currentIndex, 0, continuePlayback)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to wrap queue", e)
                }
            }
            return
        }

        serverQueueIndex = nextIndex
        resetScrobbleState()

        // Check if the next track is already loaded in ExoPlayer
        val exoIndex = exoIndexToServerPosition.indexOf(nextIndex)
        if (exoIndex >= 0) {
            nextQueueLoadGeneration("skip next loaded")
            player.seekTo(exoIndex, 0)
            player.playWhenReady = continuePlayback
            reprepareAfterSeekIfStopped("autonomousSkipNext")
            invalidateSessionExport()
            maybePrefetchMore()
        } else {
            // Not loaded, fetch a new window
            Log.d(TAG, "Next track not loaded, fetching window for position $nextIndex")
            val generation = nextQueueLoadGeneration("skip next fetch")
            apiExecutor.execute {
                try {
                    val response = apiClient.jumpWindow(nextIndex, QUEUE_WINDOW_RADIUS)
                    handler.post {
                        if (!isQueueLoadGenerationCurrent(generation, "skip next fetch")) return@post
                        handleQueueWindowResponse(response, response.currentIndex, 0, continuePlayback)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to fetch window for skip next", e)
                }
            }
        }
    }

    /**
     * Handle skip-previous in autonomous mode.
     *
     * [force] skips the "restart current track" shortcut so swipe gestures
     * always land on the previous queue entry (web `previousForce`).
     */
    private fun autonomousSkipPrevious(force: Boolean = false) {
        Log.d(TAG, "autonomousSkipPrevious(force=$force): serverIndex=$serverQueueIndex, pos=${player.currentPosition}")
        clearPendingNetworkRetry("autonomousSkipPrevious")
        if (pausedForAudioOutputLoss) {
            Log.i(TAG, "Suppressing automatic skip previous after audio-output loss")
            return
        }
        val continuePlayback = shouldStartPlaybackAfterAudioOutputLoss(true, "autonomous skip previous")

        // If more than 3 seconds in, restart current track
        if (!force && player.currentPosition > 3000) {
            player.playWhenReady = continuePlayback
            seek(0) // Use seek() to properly reload transcoded streams from beginning
            reporting.resetThreshold()
            return
        }

        reporting.listening.markSkipped()
        seekTimeOffsetMs = 0
        val prevIndex = serverQueueIndex - 1
        if (prevIndex < 0) {
            if (repeatMode == "all") {
                if (isOfflinePlaybackQueue) {
                    val targetIndex = serverTotalCount - 1
                    val exoIndex = exoIndexToServerPosition.indexOf(targetIndex)
                    if (exoIndex >= 0) {
                        serverQueueIndex = targetIndex
                        queueIndex = targetIndex
                        setCurrentTrack(queue.getOrNull(exoIndex))
                        resetScrobbleState()
                        player.seekTo(exoIndex, 0)
                        player.playWhenReady = continuePlayback
                        if (PlaybackResumeLogic.requiresReprepareToResume(player.playbackState)) {
                            player.prepare()
                        }
                        invalidateSessionExport()
                        emitTrackChange()
                        emitQueueStateChanged()
                        emitProgressEvent()
                    }
                    return
                }
                serverQueueIndex = serverTotalCount - 1
                resetScrobbleState()
                val generation = nextQueueLoadGeneration("skip previous wrap")
                apiExecutor.execute {
                    try {
                        val response = apiClient.jumpWindow(serverTotalCount - 1, QUEUE_WINDOW_RADIUS)
                        handler.post {
                            if (!isQueueLoadGenerationCurrent(generation, "skip previous wrap")) return@post
                            handleQueueWindowResponse(response, response.currentIndex, 0, continuePlayback)
                        }
                    } catch (e: Exception) {
                        Log.e(TAG, "Failed to wrap queue backward", e)
                    }
                }
            } else {
                player.seekTo(0)
            }
            return
        }

        serverQueueIndex = prevIndex
        resetScrobbleState()

        val exoIndex = exoIndexToServerPosition.indexOf(prevIndex)
        if (exoIndex >= 0) {
            nextQueueLoadGeneration("skip previous loaded")
            player.seekTo(exoIndex, 0)
            player.playWhenReady = continuePlayback
            reprepareAfterSeekIfStopped("autonomousSkipPrevious")
            invalidateSessionExport()
            maybePrefetchMore()
        } else {
            val generation = nextQueueLoadGeneration("skip previous fetch")
            apiExecutor.execute {
                try {
                    val response = apiClient.jumpWindow(prevIndex, QUEUE_WINDOW_RADIUS)
                    handler.post {
                        if (!isQueueLoadGenerationCurrent(generation, "skip previous fetch")) return@post
                        handleQueueWindowResponse(response, response.currentIndex, 0, continuePlayback)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to fetch window for skip previous", e)
                }
            }
        }
    }

    /**
     * Toggle shuffle, or with [reshuffle] also shuffle an already shuffled queue again.
     * Surgically updates surrounding tracks without interrupting the currently playing track.
     */
    fun autonomousToggleShuffle(
        enabled: Boolean,
        emitQueueState: Boolean = false,
        reshuffle: Boolean = false,
    ): CompletableDeferred<Unit> {
        val deferred = CompletableDeferred<Unit>()
        Log.d(TAG, "autonomousToggleShuffle($enabled, emitQueueState=$emitQueueState)")
        val again = enabled && isShuffled && reshuffle
        if (enabled == isShuffled && !again) {
            updateMediaButtonPreferences()
            invalidateSessionExport()
            if (emitQueueState) {
                emitQueueStateChanged()
            }
            deferred.complete(Unit)
            return deferred
        }
        val currentPositionMs = getAbsolutePlaybackPositionMs()
        offlineOrder?.let { local ->
            val reordered = local.reorder(enabled, serverQueueIndex, repeatMode)
            serverQueueIndex = reordered.currentIndex
            handleShuffleQueueUpdate(reordered, serverQueueIndex)
            emitStateChange()
            if (emitQueueState) emitQueueStateChanged()
            deferred.complete(Unit)
            return deferred
        }
        val generation = nextQueueLoadGeneration("toggle shuffle")
        apiExecutor.execute {
            try {
                val shuffleResponse = apiClient.toggleShuffle(enabled, currentPositionMs)
                val newIndex = shuffleResponse.newIndex ?: serverQueueIndex
                // Fetch the reordered queue window
                val queueResponse = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    // A new revision is all that tells the queue panel about an
                    // order that changed while shuffle stayed on.
                    if (again) {
                        invalidateVersion++
                        emitStateChange()
                    }
                    if (!isQueueLoadGenerationCurrent(generation, "toggle shuffle")) {
                        // A newer load (usually the server's QueueUpdated echo of
                        // this toggle) applies the queue and publishes the state.
                        deferred.complete(Unit)
                        return@post
                    }
                    isShuffled = enabled
                    serverQueueIndex = newIndex
                    handleShuffleQueueUpdate(queueResponse, newIndex)
                    player.shuffleModeEnabled = false
                    updateMediaButtonPreferences()
                    invalidateSessionExport()
                    if (emitQueueState) {
                        emitQueueStateChanged()
                    }
                    emitStateChange()
                    deferred.complete(Unit)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to toggle shuffle", e)
                deferred.completeExceptionally(e)
            }
        }
        return deferred
    }

    /**
     * Handle a queue window update without interrupting playback.
     *
     * Replace only the items surrounding the current media item so ExoPlayer can
     * keep streaming the currently playing track in place.
     */
    private fun handleShuffleQueueUpdate(
        response: GetQueueResponse,
        targetIndex: Int,
    ) {
        queueInstanceId = response.instanceId
        serverTotalCount = response.totalCount
        this.isShuffled = response.isShuffled
        this.repeatMode = response.repeatMode
        player.shuffleModeEnabled = false
        player.repeatMode = exoRepeatMode(response.repeatMode)

        val sortedEntries = response.window.songs.sortedBy { it.position }
        if (sortedEntries.isEmpty()) return

        val tracks = sortedEntries.map { entry ->
            apiClient.songToTrackInfo(entry.song, playbackSettings)
        }
        val newPositions = sortedEntries.map { it.position }

        // Find which entry in the new window corresponds to the current track
        val targetExoIndex = newPositions.indexOf(targetIndex)
            .let { if (it < 0) 0 else it }

        // Get current ExoPlayer state before modifications
        val currentExoIndex = player.currentMediaItemIndex
        val itemCount = player.mediaItemCount
        if (currentExoIndex == C.INDEX_UNSET || currentExoIndex >= itemCount) {
            Log.w(TAG, "Queue sync: invalid currentExoIndex=$currentExoIndex, falling back to full reload")
            handleQueueWindowResponse(
                response,
                targetIndex,
                getAbsolutePlaybackPositionMs(),
                player.playWhenReady,
            )
            return
        }

        val beforeItems = if (targetExoIndex > 0) {
            tracks.subList(0, targetExoIndex).map { createMediaItem(it) }
        } else {
            emptyList()
        }
        val afterItems = if (targetExoIndex + 1 < tracks.size) {
            tracks.subList(targetExoIndex + 1, tracks.size).map { createMediaItem(it) }
        } else {
            emptyList()
        }

        // Edit tracks after the current item first so the current index stays
        // stable. Only changed items are touched: this runs on every refresh
        // after a track change or position sync, and replacing the whole tail
        // made ExoPlayer download its buffered tracks again.
        editMediaItems(currentExoIndex + 1, itemCount, afterItems)

        val currentIndexAfterTailUpdate = player.currentMediaItemIndex
        if (currentIndexAfterTailUpdate == C.INDEX_UNSET) {
            Log.w(TAG, "Queue sync: lost current item after tail update, falling back to full reload")
            handleQueueWindowResponse(
                response,
                targetIndex,
                getAbsolutePlaybackPositionMs(),
                player.playWhenReady,
            )
            return
        }

        editMediaItems(0, currentIndexAfterTailUpdate, beforeItems)

        // Update tracking structures
        exoIndexToServerPosition = newPositions.toMutableList()
        exoIndexToQueueSong = sortedEntries.map<QueueWindowEntry, QueueSong?> { it.song }.toMutableList()
        loadedRangeStart = sortedEntries.first().position
        loadedRangeEnd = sortedEntries.last().position + 1

        queue = tracks
        queueOffset = loadedRangeStart
        queueIndex = targetIndex
        setCurrentTrack(tracks.getOrNull(targetExoIndex) ?: currentTrack)
        invalidateSessionExport()
        // Don't emit track change — the same track is still playing.
        // Don't emit queue-state-changed here: the JS toggleShuffleAtom updates both
        // serverQueueStateAtom and queueWindowAtom atomically after nativeToggleShuffle
        // resolves. Emitting the event here would cause a transient mismatch where
        // currentIndex points to a different song in the old window.

        Log.d(TAG, "Shuffle update: ${tracks.size} tracks, positions $loadedRangeStart..${loadedRangeEnd - 1}, " +
            "targetExoIndex=$targetExoIndex, serverIndex=$targetIndex")
    }

    /**
     * Turns the player's items in [fromIndex, toIndex) into [items], keeping the
     * ones already loaded (same song and stream URL) so their buffers survive.
     */
    private fun editMediaItems(fromIndex: Int, toIndex: Int, items: List<MediaItem>) {
        val loaded = (fromIndex until toIndex).map { mediaItemKey(player.getMediaItemAt(it)) }
        for (edit in playlistEdits(loaded, items.map(::mediaItemKey))) {
            when (edit) {
                is PlaylistEdit.Remove ->
                    player.removeMediaItems(fromIndex + edit.fromIndex, fromIndex + edit.toIndex)
                is PlaylistEdit.Insert ->
                    player.addMediaItems(
                        fromIndex + edit.index,
                        items.subList(edit.newFromIndex, edit.newToIndex),
                    )
            }
        }
    }

    private fun mediaItemKey(item: MediaItem): Pair<String, Uri?> =
        item.mediaId to item.localConfiguration?.uri

    private fun exoRepeatMode(mode: String): Int = if (mode == "one") {
        Player.REPEAT_MODE_ONE
    } else {
        Player.REPEAT_MODE_OFF
    }

    fun setRepeatMode(mode: String, emitQueueState: Boolean = false) {
        Log.d(TAG, "setRepeatMode($mode)")

        repeatMode = mode
        // Set ExoPlayer repeat mode for repeat-one
        player.repeatMode = exoRepeatMode(mode)

        if (!isOfflinePlaybackQueue) apiExecutor.execute {
            try {
                apiClient.setRepeatMode(mode)
            } catch (e: Exception) {
                Log.e(TAG, "Failed to set repeat mode on server", e)
            }
        }

        updateMediaButtonPreferences()
        invalidateSessionExport()
        if (emitQueueState) {
            emitQueueStateChanged()
        }
        _events.tryEmit(PlaybackEvent.RepeatModeChanged(mode = mode))
    }

    fun updateStarredState(starred: Boolean) {
        Log.d(TAG, "updateStarredState($starred)")
        isCurrentTrackStarred = starred
        updateMediaButtonPreferences()
        invalidateSessionExport()
    }

    private fun updateMediaButtonPreferences() {
        if (!::mediaSession.isInitialized) return

        sessionCommands.updateButtons(mediaSession, isCurrentTrackStarred, isShuffled, repeatMode)
    }

    /**
     * Re-reads the queue window after an edit (move, remove, add, clear)
     * without restarting the current track. Runs for the server's
     * QueueUpdated event and directly after this app's own edits, so the
     * upcoming tracks are right even when the SSE event is late or lost.
     */
    fun refreshQueueAfterEdit(reason: String, restored: Boolean = false) {
        if (!nativeOwnsSession || isOfflinePlaybackQueue) return
        val versionAtStart = invalidateVersion
        val generation = nextQueueLoadGeneration(reason)
        apiExecutor.execute {
            try {
                val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, reason)) return@post
                    if (restored || response.totalCount == 0) {
                        // Undo selects the saved cursor even when the song we
                        // just replaced is also somewhere in the restored list.
                        queueSourceType = response.sourceType
                        queueSourceName = response.sourceName
                        queueSourceId = response.sourceId
                        if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                            syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                        } else {
                            handleQueueWindowResponse(response, response.currentIndex, response.positionMs, player.playWhenReady)
                        }
                        return@post
                    }
                    // Check if the currently playing track is still the track
                    // at the target position. If not (e.g., current track was
                    // removed), do a full reload to start the new current track.
                    if (!isCurrentTrackAtTarget(response, response.currentIndex)) {
                        val currentPlaybackPosition = currentPlaybackPositionInResponse(response)
                        if (currentPlaybackPosition != null) {
                            Log.d(
                                TAG,
                                "$reason: preserving active track at position $currentPlaybackPosition " +
                                    "instead of stale target ${response.currentIndex}"
                            )
                            syncQueueWithoutRestart(response, currentPlaybackPosition, emitQueueState = false)
                            syncPositionToServer()
                            updateMediaButtonPreferences()
                            emitStateChange()
                            return@post
                        }

                        // If invalidateQueue() was called since we started this
                        // fetch, skip the full reload — invalidateQueue already
                        // handles it with the correct absolute playback position.
                        if (invalidateVersion != versionAtStart) {
                            Log.d(TAG, "$reason: skipping full reload, invalidateQueue pending")
                            handleShuffleQueueUpdate(response, response.currentIndex)
                        } else {
                            Log.d(TAG, "$reason: current track removed, doing full reload")
                            // Use the local absolute position instead of response.positionMs
                            // because the DB value may be stale during queue edits.
                            handleQueueWindowResponse(
                                response, response.currentIndex,
                                getAbsolutePlaybackPositionMs(), player.playWhenReady)
                        }
                    } else {
                        // Surgically update ExoPlayer's queue without restarting
                        // the currently playing track. This handles follower-initiated
                        // changes (shuffle, repeat, add/remove/move) gracefully.
                        syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = false)
                    }
                    // Publish shuffle/repeat/length changes made elsewhere (the
                    // web client, or this app's own shuffle toggle, whose result
                    // this refresh supersedes); the queue panel reloads on them.
                    updateMediaButtonPreferences()
                    emitStateChange()
                }
            } catch (e: Exception) {
                Log.e(TAG, "$reason: failed to refetch queue", e)
            }
        }
    }

    /**
     * Invalidate the queue window and refetch from server.
     * Called when JS modifies the queue (add/remove/reorder).
     */
    fun invalidateQueue(playWhenReady: Boolean? = null) {
        val explicitPlay = playWhenReady == true
        val playbackIntentGenerationAtRequest = playbackIntentGeneration
        if (explicitPlay) {
            explicitQueuePlayPending = true
            claimNativeSessionOwnership("invalidateQueue explicit play", 0, serverQueueIndex)
            audioFocus.clearAudioOutputLossPause("invalidateQueue explicit play")
        }
        invalidateVersion++
        Log.d(TAG, "invalidateQueue: refetching at position $serverQueueIndex (version=$invalidateVersion, explicitPlay=$playWhenReady)")
        val generation = nextQueueLoadGeneration("invalidateQueue")
        apiExecutor.execute {
            try {
                val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, "invalidateQueue")) return@post
                    val explicitPlayStillCurrent = explicitPlay &&
                        playbackIntentGenerationAtRequest == playbackIntentGeneration
                    val shouldPlay = explicitPlayStillCurrent || player.playWhenReady

                    // Check if the currently playing track is still the track
                    // at the target position. If so, update the surrounding
                    // items to avoid restarting playback.
                    if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                        syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                        if (shouldPlay && !player.playWhenReady) {
                            player.playWhenReady = true
                        }
                    } else {
                        Log.d(TAG, "invalidateQueue: current track changed, full reload")
                        handleQueueWindowResponse(response, response.currentIndex,
                            response.positionMs,
                            shouldPlay,
                            playbackIntentGenerationAtRequest)
                        if (explicitPlayStillCurrent && !player.playWhenReady) {
                            player.playWhenReady = true
                        }
                    }
                    if (explicitPlay) {
                        explicitQueuePlayPending = false
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to invalidate queue", e)
                if (explicitPlay) {
                    handler.post { explicitQueuePlayPending = false }
                }
            }
        }
    }

    private fun isCurrentTrackAtTarget(
        response: GetQueueResponse,
        targetIndex: Int,
    ): Boolean {
        val targetSongId = queueWindowSongIdAt(response, targetIndex)
        val currentMediaId = if (player.mediaItemCount > 0) {
            player.currentMediaItem?.mediaId
        } else null

        return currentMediaId != null && targetSongId != null && currentMediaId == targetSongId
    }

    private fun queueWindowSongIdAt(response: GetQueueResponse, targetIndex: Int): String? {
        return response.window.songs.find { it.position == targetIndex }?.song?.id
    }

    private fun currentServerPositionFromPlayer(): Int? {
        val currentExoIndex = player.currentMediaItemIndex
        if (currentExoIndex == C.INDEX_UNSET) return null

        return exoIndexToServerPosition.getOrNull(currentExoIndex)
    }

    private fun currentPlaybackPositionInResponse(response: GetQueueResponse): Int? {
        val currentMediaId = player.currentMediaItem?.mediaId ?: return null
        val currentServerPosition = currentServerPositionFromPlayer()

        if (currentServerPosition != null &&
            queueWindowSongIdAt(response, currentServerPosition) == currentMediaId
        ) {
            return currentServerPosition
        }

        return response.window.songs
            .firstOrNull { it.song.id == currentMediaId }
            ?.position
    }

    private fun seekLoadedCurrentTrackTo(positionMs: Long, reason: String) {
        val targetPositionMs = positionMs.coerceAtLeast(0)
        val currentPositionMs = getAbsolutePlaybackPositionMs().coerceAtLeast(0)
        if (abs(currentPositionMs - targetPositionMs) < 750) {
            lastKnownGoodPositionMs = targetPositionMs
            return
        }

        Log.d(
            TAG,
            "$reason: seeking loaded track from ${currentPositionMs}ms to ${targetPositionMs}ms"
        )
        seek(targetPositionMs)
        lastKnownGoodPositionMs = targetPositionMs
    }

    private fun syncQueueWithoutRestart(
        response: GetQueueResponse,
        targetIndex: Int,
        emitQueueState: Boolean,
    ) {
        serverQueueIndex = targetIndex
        handleShuffleQueueUpdate(response, targetIndex)
        player.shuffleModeEnabled = false
        player.repeatMode = exoRepeatMode(response.repeatMode)

        if (emitQueueState) {
            emitQueueStateChanged()
        }
    }

    /**
     * Soft invalidate: refetch the authoritative queue window and update the
     * loaded ExoPlayer playlist around the current item without restarting it.
     * Used for "play next" / "add to queue" as a local backstop when SSE is late.
     */
    fun softInvalidateQueue(newTotalCount: Int) {
        if (!nativeOwnsSession) {
            Log.d(TAG, "Ignoring softInvalidateQueue while not session owner")
            return
        }
        invalidateVersion++
        Log.d(TAG, "softInvalidateQueue: totalCount $serverTotalCount -> $newTotalCount (version=$invalidateVersion)")
        serverTotalCount = newTotalCount
        val generation = nextQueueLoadGeneration("softInvalidateQueue")
        apiExecutor.execute {
            try {
                val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                handler.post {
                    if (!isQueueLoadGenerationCurrent(generation, "softInvalidateQueue")) return@post
                    val shouldPlay = player.playWhenReady

                    if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                        syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                        if (shouldPlay && !player.playWhenReady) {
                            player.playWhenReady = shouldStartPlaybackAfterAudioOutputLoss(
                                true,
                                "softInvalidateQueue existing target"
                            )
                        }
                    } else {
                        Log.d(TAG, "softInvalidateQueue: current track changed, full reload")
                        handleQueueWindowResponse(
                            response,
                            response.currentIndex,
                            getAbsolutePlaybackPositionMs(),
                            shouldPlay,
                        )
                    }
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to soft-invalidate queue", e)
                handler.post {
                    if (isQueueLoadGenerationCurrent(generation, "softInvalidateQueue error")) {
                        maybePrefetchMore()
                    }
                }
            }
        }
    }

    private fun startProgressUpdates() {
        reporting.accrue(stillPlaying = player.isPlaying)
        ticks.startProgress()
    }

    private fun resetScrobbleState() {
        reporting.accrue(stillPlaying = player.isPlaying)
        reporting.resetThreshold()
        lastKnownGoodPositionMs = 0
    }

    internal fun reportCastListening(update: NativeListeningUpdate) = reporting.report(update)

    internal fun reportCastScrobble(songId: String, timestampMs: Long) {
        reporting.cast(songId, timestampMs, queueSourceType, queueSourceId)
    }

    private fun syncPositionToServer() {
        if (isOfflinePlaybackQueue) return
        if (!nativeOwnsSession) return
        if (!isActive) return
        if (!isNetworkAvailable()) return
        queueSync.position(serverQueueIndex, getAbsolutePlaybackPositionMs())
    }

    /**
     * Reports play state, track, and position to the server, which relays them
     * to followers. Sent only when they change (play, pause, seek, track
     * change), never on a timer: followers interpolate the position between
     * reports, and every report wakes the radio.
     */
    private fun sendPlaybackStateHeartbeat(isPlaying: Boolean) {
        if (isOfflinePlaybackQueue) return
        if (!nativeOwnsSession) return
        if (!isNetworkAvailable()) return
        queueSync.heartbeat(serverQueueIndex, getAbsolutePlaybackPositionMs(), isPlaying, currentTrack)
    }

    private fun getAbsolutePlaybackPositionMs(): Long {
        return (player.currentPosition + seekTimeOffsetMs).coerceAtLeast(0)
    }

    private fun invalidateSessionExport() {
        sessionPlayer?.refresh()
    }

    private fun updateLastKnownGoodPosition() {
        if (currentTrack == null) return

        val absolutePositionMs = getAbsolutePlaybackPositionMs()
        if (absolutePositionMs <= 0) return

        if (absolutePositionMs > lastKnownGoodPositionMs) {
            lastKnownGoodPositionMs = absolutePositionMs
        }
    }

    /**
     * Evict any cached stream data for the currently loaded media item from
     * ExoPlayer's [SimpleCache]. This prevents stale, truncated data from
     * being served on retry after a mid-stream network interruption: without
     * eviction, ExoPlayer reads from the cache and stops at the exact byte
     * where the original connection dropped.
     */
    private fun evictCachedStreamForCurrentItem() {
        val cache = streamCache ?: return
        val uri = player.currentMediaItem?.localConfiguration?.uri ?: return
        val cacheKey = StreamCacheKeyFactory().buildCacheKey(DataSpec(uri))
        try {
            val removedBytes = cache.getCacheSpace().let { before ->
                cache.removeResource(cacheKey)
                before - cache.getCacheSpace()
            }
            if (removedBytes > 0) {
                Log.d(TAG, "Evicted ${removedBytes} cached bytes for stream: $cacheKey")
                NativeAudioLogger.info(
                    TAG,
                    "cache_evict",
                    "Evicted truncated cache entry for current stream",
                    mapOf(
                        "cacheKey" to cacheKey,
                        "evictedBytes" to removedBytes,
                        "trackId" to currentTrack?.id,
                    ),
                )
            }
        } catch (e: Exception) {
            Log.w(TAG, "Failed to evict cached stream: $cacheKey", e)
        }
    }

    /**
     * Reload/re-prepare the current track at the given absolute position.
     *
     * Shared by the network-error retry path and the silent-stall watchdog.
     * For transcoded streams this rebuilds the stream URL with a server-side
     * time offset; for direct streams it re-seeks and re-prepares in place.
     */
    private fun reloadCurrentItemAtPosition(
        track: TrackInfo,
        positionMs: Long,
        playWhenReady: Boolean,
    ) {
        // Evict any partially cached data so the reload fetches fresh bytes
        // instead of replaying truncated data from a broken connection.
        if (!isOfflinePlaybackQueue) {
            evictCachedStreamForCurrentItem()
        }
        val currentIndex = player.currentMediaItemIndex
        if (playbackSettings.transcodingEnabled && !isOfflinePlaybackQueue) {
            seekTimeOffsetMs = positionMs
            lastKnownGoodPositionMs = positionMs
            val newUrl = apiClient.buildStreamUrl(track.id, playbackSettings, positionMs)
            val newMediaItem = createMediaItem(track, newUrl)
            player.replaceMediaItem(currentIndex, newMediaItem)
            player.seekTo(currentIndex, 0)
        } else {
            seekTimeOffsetMs = 0
            lastKnownGoodPositionMs = positionMs
            if (currentIndex != C.INDEX_UNSET && currentIndex < player.mediaItemCount) {
                player.seekTo(currentIndex, positionMs)
            } else {
                player.seekTo(positionMs)
            }
        }
        player.playWhenReady = playWhenReady
        player.prepare()
        invalidateSessionExport()
    }

    /**
     * Recover from a silent playback stall by reloading the current track at
     * the furthest known-good position. Triggered by the stall watchdog when
     * playback froze without ExoPlayer raising an error.
     */
    private fun recoverFromPlaybackStall(positionMs: Long) {
        val track = currentTrack ?: return
        if (player.mediaItemCount == 0) return
        // Evict any truncated cached data — a silent stall can be caused by
        // ExoPlayer reading from a cache entry that will never grow further.
        evictCachedStreamForCurrentItem()
        val recoverPositionMs = PlaybackRecovery.resumePosition(positionMs, 0, lastKnownGoodPositionMs)
        NativeAudioLogger.warn(
            TAG,
            "playback_stall_recovery",
            "Playback stalled with no progress; reloading current track",
            mapOf(
                "trackId" to track.id,
                "queueIndex" to serverQueueIndex,
                "positionMs" to recoverPositionMs,
                "playbackState" to playbackStateName(player.playbackState),
                "transcoding" to playbackSettings.transcodingEnabled,
            ),
        )
        reloadCurrentItemAtPosition(track, recoverPositionMs, playWhenReady = true)
    }

    /**
     * Last-resort recovery: a stall persisted through repeated reloads, so skip
     * to the next track instead of leaving the user stuck on dead audio.
     */
    private fun skipAfterPlaybackStall() {
        val track = currentTrack
        NativeAudioLogger.warn(
            TAG,
            "playback_stall_skip",
            "Playback stall persisted after recovery attempts; skipping to next track",
            mapOf(
                "trackId" to track?.id,
                "queueIndex" to serverQueueIndex,
            ),
        )
        stallMonitor.reset()
        autonomousSkipNext()
    }

    private fun clearPendingNetworkRetry(reason: String) {
        recovery.pendingTrackId?.let { Log.d(TAG, "Cleared pending network retry for $it: $reason") }
        recovery.cancel()
    }

    private fun scheduleNetworkRetry(
        trackAtError: TrackInfo,
        queueIndexAtError: Int,
        mediaIdAtError: String?,
        positionMsAtError: Long,
    ) {
        val generation = playbackIntentGeneration
        val delayMs = recovery.schedule(
            PlaybackRecovery.Entry(trackAtError.id, queueIndexAtError, mediaIdAtError),
            positionMsAtError,
            current = {
                currentTrack?.let { PlaybackRecovery.Entry(it.id, serverQueueIndex, player.currentMediaItem?.mediaId) }
            },
            livePosition = ::getAbsolutePlaybackPositionMs,
            lastGoodPosition = { lastKnownGoodPositionMs },
        ) { position ->
            val track = currentTrack ?: return@schedule
            val play = shouldStartPlaybackAfterAudioOutputLoss(true, "network retry for ${track.id}", generation)
            reloadCurrentItemAtPosition(track, position, play)
            NativeAudioLogger.info(
                TAG, "network_retry_execute", "Reloaded stream for network retry",
                mapOf("trackId" to track.id, "queueIndex" to serverQueueIndex, "retryPositionMs" to position,
                    "errorPositionMs" to positionMsAtError, "networkRetryCount" to networkRetryCount,
                    "transcoding" to playbackSettings.transcodingEnabled),
            )
        }
        NativeAudioLogger.warn(
            TAG, "network_retry_scheduled", "Scheduling network retry",
            mapOf("trackId" to trackAtError.id, "queueIndex" to queueIndexAtError, "mediaId" to mediaIdAtError,
                "positionMs" to positionMsAtError, "delayMs" to delayMs, "networkRetryCount" to networkRetryCount,
                "maxNetworkRetries" to PlaybackRecovery.MAX_RETRIES, "transcoding" to playbackSettings.transcodingEnabled),
        )
    }

    private fun handleTranscodedStreamRestart(
        oldPosition: Player.PositionInfo,
        newPosition: Player.PositionInfo,
        reason: Int,
    ): Boolean {
        if (isOfflinePlaybackQueue) return false
        if (!playbackSettings.transcodingEnabled) return false
        if (reason != Player.DISCONTINUITY_REASON_INTERNAL) return false
        if (oldPosition.mediaItemIndex != newPosition.mediaItemIndex) return false
        if (oldPosition.positionMs <= 1_000 || newPosition.positionMs > 1_000) return false

        val track = currentTrack ?: return false
        val absoluteOldPositionMs = maxOf(
            (oldPosition.positionMs + seekTimeOffsetMs).coerceAtLeast(0),
            lastKnownGoodPositionMs,
        )
        val streamDurationMs = player.duration.let { if (it == C.TIME_UNSET) 0 else it }
        val trackRemainingMs = if (track.durationMs > 0) {
            (track.durationMs - absoluteOldPositionMs).coerceAtLeast(0)
        } else {
            Long.MAX_VALUE
        }
        val streamRemainingMs = if (streamDurationMs > 0) {
            (streamDurationMs - oldPosition.positionMs).coerceAtLeast(0)
        } else {
            Long.MAX_VALUE
        }
        val closestRemainingMs = minOf(trackRemainingMs, streamRemainingMs)
        val isConfirmedTrackEnd = track.durationMs > 0 &&
            trackRemainingMs <= TRANSCODED_STREAM_RESTART_END_GRACE_MS
        lastKnownGoodPositionMs = maxOf(lastKnownGoodPositionMs, absoluteOldPositionMs)
        Log.d(
            TAG,
            "Transcoded stream restarted at ${newPosition.positionMs}ms " +
                "after ${oldPosition.positionMs}ms stream playback " +
                "(absolute=$absoluteOldPositionMs, remaining=$closestRemainingMs, " +
                "offset=$seekTimeOffsetMs, repeat=$repeatMode)"
        )
        NativeAudioLogger.warn(
            TAG,
            "transcoded_stream_restart",
            "Transcoded stream restarted internally",
            mapOf(
                "trackId" to track.id,
                "oldPositionMs" to oldPosition.positionMs,
                "newPositionMs" to newPosition.positionMs,
                "absoluteOldPositionMs" to absoluteOldPositionMs,
                "trackRemainingMs" to trackRemainingMs,
                "streamRemainingMs" to streamRemainingMs,
                "isConfirmedTrackEnd" to isConfirmedTrackEnd,
                "seekTimeOffsetMs" to seekTimeOffsetMs,
                "lastKnownGoodPositionMs" to lastKnownGoodPositionMs,
                "repeatMode" to repeatMode,
            ),
        )

        // Evict any truncated cached data before recovery so ExoPlayer
        // fetches a fresh stream instead of replaying stale bytes.
        evictCachedStreamForCurrentItem()

        if (repeatMode == "one") {
            if (seekTimeOffsetMs > 0) {
                seek(0)
                return true
            }
            return false
        } else if (!isConfirmedTrackEnd) {
            seek(absoluteOldPositionMs)
        } else {
            if (!tryEndlessAutoplay(manual = true)) autonomousSkipNext()
        }
        return true
    }

    private fun findHttpStatusCode(error: Throwable): Int? {
        var current: Throwable? = error
        while (current != null) {
            if (current is InvalidResponseCodeException) {
                return current.responseCode
            }
            current = current.cause
        }
        return null
    }

    private fun logPlaybackIncident(
        error: PlaybackException,
        classification: PlaybackErrorClassification,
        httpStatusCode: Int?,
        track: TrackInfo?,
        positionMs: Long,
    ) {
        val durationMs = track?.durationMs ?: 0
        val remainingMs = if (durationMs > 0) durationMs - positionMs else null
        Log.e(
            TAG,
            "Playback incident: category=${classification.category.jsValue}, " +
                "retryable=${classification.retryable}, httpStatus=$httpStatusCode, " +
                "errorCode=${error.errorCode}, trackId=${track?.id}, " +
                "queueIndex=$serverQueueIndex, positionMs=$positionMs, " +
                "durationMs=$durationMs, remainingMs=$remainingMs, " +
                "seekTimeOffsetMs=$seekTimeOffsetMs, lastKnownGoodPositionMs=$lastKnownGoodPositionMs, " +
                "transcoding=${playbackSettings.transcodingEnabled}, " +
                "bitrate=${playbackSettings.transcodingBitrate}, " +
                "networkRetryCount=$networkRetryCount/${PlaybackRecovery.MAX_RETRIES}",
            error,
        )
        NativeAudioLogger.error(
            TAG,
            "playback_incident",
            "Playback incident",
            mapOf(
                "category" to classification.category.jsValue,
                "retryable" to classification.retryable,
                "httpStatus" to httpStatusCode,
                "errorCode" to error.errorCode,
                "trackId" to track?.id,
                "queueIndex" to serverQueueIndex,
                "positionMs" to positionMs,
                "durationMs" to durationMs,
                "remainingMs" to remainingMs,
                "seekTimeOffsetMs" to seekTimeOffsetMs,
                "lastKnownGoodPositionMs" to lastKnownGoodPositionMs,
                "transcoding" to playbackSettings.transcodingEnabled,
                "bitrate" to playbackSettings.transcodingBitrate,
                "networkRetryCount" to networkRetryCount,
                "maxNetworkRetries" to PlaybackRecovery.MAX_RETRIES,
            ),
            error,
        )
    }

    fun nextTrack() {
        Log.d(TAG, "nextTrack()")
        val nextIndex = (serverQueueIndex + 1).takeIf { serverTotalCount <= 0 || it < serverTotalCount }
        claimNativeSessionOwnership("explicit nextTrack", 0, nextIndex)
        audioFocus.clearAudioOutputLossPause("explicit nextTrack()")
        reporting.listening.markSkipped()
        if (!tryEndlessAutoplay(manual = true)) autonomousSkipNext()
    }

    /**
     * Jump to a specific queue index.
     * Handles server position update + queue refetch + playback atomically.
     */
    fun playAtIndex(index: Int) {
        Log.d(TAG, "playAtIndex($index): serverTotal=$serverTotalCount")
        audioFocus.clearAudioOutputLossPause("explicit playAtIndex()")
        clearPendingNetworkRetry("playAtIndex")
        if (index < 0) {
            Log.w(TAG, "playAtIndex: negative index $index")
            return
        }
        if (serverTotalCount > 0 && index >= serverTotalCount) {
            Log.w(TAG, "playAtIndex: index $index out of range [0, $serverTotalCount)")
            return
        }
        if (serverTotalCount == 0) {
            Log.d(TAG, "playAtIndex: bootstrapping without known serverTotalCount")
        }

        if (isOfflinePlaybackQueue) {
            val exoIndex = exoIndexToServerPosition.indexOf(index)
            if (exoIndex < 0) {
                Log.w(TAG, "playAtIndex: offline index $index is not loaded")
                return
            }

            ownership.claim(apiClient.getClientId(), SystemClock.elapsedRealtime())
            handler.removeCallbacks(inactivityTimeoutRunnable)
            seekTimeOffsetMs = 0
            serverQueueIndex = index
            queueIndex = index
            setCurrentTrack(queue.getOrNull(exoIndex))
            resetScrobbleState()
            player.seekTo(exoIndex, 0)
            player.playWhenReady = true
            if (PlaybackResumeLogic.requiresReprepareToResume(player.playbackState)) {
                Log.d(TAG, "playAtIndex: re-preparing offline player from state=${playbackStateName(player.playbackState)}")
                player.prepare()
            }
            invalidateSessionExport()
            emitTrackChange()
            emitQueueStateChanged()
            emitProgressEvent()
            return
        }

        if (!nativeOwnsSession) claimNativeSessionOwnership("playAtIndex", 0, index)
        handler.removeCallbacks(inactivityTimeoutRunnable)
        val generation = nextQueueLoadGeneration("playAtIndex")
        val exoIndex = exoIndexToServerPosition.indexOf(index)
        if (exoIndex >= 0) {
            seekTimeOffsetMs = 0
            serverQueueIndex = index
            resetScrobbleState()
            // Sync position to server in the background. Jumping past the
            // up-next rows reflows them below the new current track, so the
            // server's returned index can differ from the clicked one; reload
            // the window in that case instead of leaving the UI on the old
            // display position.
            apiExecutor.execute {
                try {
                    val position = apiClient.updatePosition(index, 0)
                    val serverIndex = position.newIndex ?: index
                    if (serverIndex != index) {
                        val response = apiClient.getQueueWindow(QUEUE_WINDOW_RADIUS)
                        handler.post {
                            if (!isQueueLoadGenerationCurrent(generation, "playAtIndex")) return@post
                            if (isCurrentTrackAtTarget(response, response.currentIndex)) {
                                syncQueueWithoutRestart(response, response.currentIndex, emitQueueState = true)
                            } else {
                                handleQueueWindowResponse(response, response.currentIndex, 0, player.playWhenReady)
                            }
                        }
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to sync position for playAtIndex", e)
                }
            }
            coordinator.seekForQueueJump { player.seekTo(exoIndex, 0) }
            player.playWhenReady = true
            reprepareAfterSeekIfStopped("playAtIndex")
            invalidateSessionExport()
            maybePrefetchMore()
        } else {
            // Not loaded, update server position and fetch a new window
            Log.d(TAG, "playAtIndex: track not loaded, fetching window for position $index")
            apiExecutor.execute {
                try {
                    val response = apiClient.jumpWindow(index, QUEUE_WINDOW_RADIUS)
                    handler.post {
                        if (!isQueueLoadGenerationCurrent(generation, "playAtIndex")) return@post
                        resetScrobbleState()
                        handleQueueWindowResponse(response, response.currentIndex, 0, true)
                    }
                } catch (e: Exception) {
                    Log.e(TAG, "Failed to fetch window for playAtIndex", e)
                }
            }
        }
    }

    /**
     * A seek to a loaded item doesn't restart a player that finished its window
     * (STATE_ENDED) or was stopped by an error (STATE_IDLE). The latter is common
     * after a long idle: Android reclaims the paused codec and the renderer
     * fails (4006) as the app returns, so a queue jump or skip would move to the
     * track and stay silent until play is pressed.
     */
    private fun reprepareAfterSeekIfStopped(reason: String) {
        val state = player.playbackState
        if (!PlaybackResumeLogic.requiresReprepareToResume(state)) return
        Log.d(TAG, "$reason: re-preparing player from state=${playbackStateName(state)}")
        logPlaybackDiagnostic(
            DiagnosticLevel.INFO,
            "seek_reprepare",
            "Re-preparing player after a seek from a non-resumable state",
            mapOf("reason" to reason, "playbackState" to playbackStateName(state)),
        )
        player.prepare()
    }

    fun previousTrack(force: Boolean = false) {
        Log.d(TAG, "previousTrack(force=$force)")
        val previousIndex = (serverQueueIndex - 1).takeIf { it >= 0 }
        claimNativeSessionOwnership("explicit previousTrack", 0, previousIndex)
        audioFocus.clearAudioOutputLossPause("explicit previousTrack()")
        autonomousSkipPrevious(force)
    }

    fun setVolume(volume: Float) {
        Log.d(TAG, "setVolume($volume)")
        userVolume = volume.coerceIn(0f, 1f)
        applyVolume()
    }

    /**
     * Set ReplayGain boost/attenuation in millibels.
     * Gain is applied exclusively via ReplayGainAudioProcessor at the PCM level.
     */
    fun setReplayGain(gainMb: Int) {
        val gainDb = gainMb.toFloat() / 100f
        replayGainLinear = if (gainDb == 0f) 1f else 10f.pow(gainDb / 20f)
        Log.d(TAG, "setReplayGain($gainMb mB -> ${String.format("%.2f", gainDb)} dB, linear=${String.format("%.4f", replayGainLinear)})")
        trackGain.update(gainDb)
    }

    /**
     * Pre-apply the next track's ReplayGain when approaching the end of the current track.
     * This prevents a brief volume spike during gapless transitions, because ExoPlayer
     * pre-decodes audio from the next track before onMediaItemTransition fires.
     * Instead of changing the gain immediately (which would affect the current track's
     * remaining audio), we set a pending gain on the processor that activates at the
     * exact PCM boundary between tracks (via onQueueEndOfStream/onFlush).
     *
     * Called by a scheduled handler callback before the current track ends.
     */
    private fun preApplyNextTrackGain() {
        if (hasPreAppliedNextGain) return

        val nextExoIndex = player.currentMediaItemIndex + 1
        if (nextExoIndex >= player.mediaItemCount) return

        val nextQueueSong = exoIndexToQueueSong.getOrNull(nextExoIndex)
        val nextTrack = queue.getOrNull(nextExoIndex)

        val gainDb = if (nextQueueSong != null) {
            apiClient.computeReplayGainDb(nextQueueSong, playbackSettings) ?: 0f
        } else {
            nextTrack?.replayGainDb ?: 0f
        }

        hasPreAppliedNextGain = true
        Log.d(TAG, "Pre-applying next track ReplayGain (pending): ${String.format("%.2f", gainDb)} dB " +
            "(nextExoIndex=$nextExoIndex)")
        replayGainProcessor.setPendingGainDb(gainDb)
    }

    private val preApplyGainRunnable = Runnable { preApplyNextTrackGain() }

    /**
     * Schedule pre-application of the next track's ReplayGain at a precise time
     * before the current track ends. Uses Handler.postDelayed based on the player's
     * current position and the track's duration for accurate scheduling.
     */
    private fun scheduleReplayGainPreApply(currentExoIndex: Int = player.currentMediaItemIndex) {
        handler.removeCallbacks(preApplyGainRunnable)
        val track = currentTrack ?: return
        if (track.durationMs <= 0) return
        if (currentExoIndex + 1 >= player.mediaItemCount) return

        val currentPos = player.currentPosition + seekTimeOffsetMs
        val remaining = track.durationMs - currentPos
        val delay = remaining - REPLAYGAIN_PRE_APPLY_LEAD_MS

        if (delay <= 0) {
            // Already past the pre-apply point, apply immediately
            preApplyNextTrackGain()
        } else {
            handler.postDelayed(preApplyGainRunnable, delay)
        }
    }

    private fun applyTrackReplayGain(track: TrackInfo?, exoIndexOverride: Int? = null, afterSeek: Boolean = false) {
        // Reset pre-apply flag so it can trigger again for the next transition
        hasPreAppliedNextGain = false
        // Clear any pending gain from a previous pre-apply (e.g., manual skip)
        replayGainProcessor.clearPendingGain()
        // In autonomous mode, recompute gain fresh from QueueSong + current playbackSettings
        // instead of relying on the stale TrackInfo.replayGainDb baked at queue-creation time.
        val exoIndex = exoIndexOverride ?: player.currentMediaItemIndex
        val queueSong = exoIndexToQueueSong.getOrNull(exoIndex)
        val gainDb = if (queueSong != null) {
            apiClient.computeReplayGainDb(queueSong, playbackSettings) ?: 0f
        } else {
            track?.replayGainDb ?: 0f
        }
        Log.d(TAG, "applyTrackReplayGain: gainDb=${String.format("%.2f", gainDb)} dB " +
            "(fromQueueSong=${queueSong != null}, exoIndex=$exoIndex, " +
            "queueSongListSize=${exoIndexToQueueSong.size}, " +
            "mode=${playbackSettings.replayGainMode}, " +
            "offset=${playbackSettings.replayGainOffset}, " +
            "trackReplayGainDb=${track?.replayGainDb})")
        replayGainLinear = if (gainDb == 0f) 1f else 10f.pow(gainDb / 20f)
        trackGain.update(gainDb, afterSeek)
        // Schedule pre-application of next track's gain before this track ends
        scheduleReplayGainPreApply(exoIndex)
    }

    /**
     * Apply user volume to ExoPlayer.
     * ReplayGain is handled exclusively by ReplayGainAudioProcessor at the PCM level,
     * so player.volume only reflects the user's volume setting.
     */
    private fun applyVolume() {
        // If we're in a transition, update the saved volume too
        if (transitionSavedVolume != null) {
            transitionSavedVolume = userVolume
        } else {
            player.volume = userVolume
        }
    }

    /**
     * Check if network connectivity is available.
     * Used to skip background API calls when offline.
     */
    private fun isNetworkAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return true // Assume available if we can't check
        val network = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(network) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
    }

    private fun logPlaybackDiagnostic(
        level: DiagnosticLevel,
        event: String,
        message: String,
        fields: Map<String, Any?> = emptyMap(),
    ) {
        val diagnosticFields = playbackDiagnosticFields(fields)
        when (level) {
            DiagnosticLevel.DEBUG -> NativeAudioLogger.debug(TAG, event, message, diagnosticFields)
            DiagnosticLevel.INFO -> NativeAudioLogger.info(TAG, event, message, diagnosticFields)
            DiagnosticLevel.WARN -> NativeAudioLogger.warn(TAG, event, message, diagnosticFields)
            DiagnosticLevel.ERROR -> NativeAudioLogger.error(TAG, event, message, diagnosticFields)
        }
    }

    private fun playbackDiagnosticFields(extraFields: Map<String, Any?> = emptyMap()): Map<String, Any?> {
        val fields = linkedMapOf<String, Any?>()
        val playerInitialized = ::player.isInitialized
        val trackDurationMs = currentTrack?.durationMs?.takeIf { it > 0 }

        fields["playerInitialized"] = playerInitialized
        fields["serviceInstanceId"] = serviceInstanceId
        fields["currentTrackId"] = currentTrack?.id
        fields["currentTrackDurationMs"] = trackDurationMs
        fields["queueIndex"] = serverQueueIndex
        fields["localQueueIndex"] = queueIndex
        fields["queueLength"] = queue.size
        fields["serverTotalCount"] = serverTotalCount
        fields["sourceType"] = queueSourceType
        fields["sourceId"] = queueSourceId
        fields["nativeOwnsSession"] = nativeOwnsSession
        fields["sseConnected"] = sseConnected
        fields["hasSessionConfig"] = apiClient.hasSessionConfig()
        fields["networkRetryCount"] = networkRetryCount
        fields["pendingNetworkRetryTrackId"] = recovery.pendingTrackId
        fields["transcoding"] = playbackSettings.transcodingEnabled
        fields["pausedForAudioOutputLoss"] = pausedForAudioOutputLoss
        fields["networkAvailable"] = runCatching { isNetworkAvailable() }.getOrNull()

        if (playerInitialized) {
            val playerDurationMs = diagnosticTimeMs(player.duration)
            val playerBufferedPositionMs = diagnosticTimeMs(player.bufferedPosition)
            val playbackState = player.playbackState

            fields["mediaId"] = player.currentMediaItem?.mediaId
            fields["exoIndex"] = player.currentMediaItemIndex
            fields["mediaItemCount"] = player.mediaItemCount
            fields["positionMs"] = getAbsolutePlaybackPositionMs()
            fields["playerPositionMs"] = diagnosticTimeMs(player.currentPosition)
            fields["durationMs"] = trackDurationMs ?: playerDurationMs
            fields["playerDurationMs"] = playerDurationMs
            fields["bufferedPositionMs"] = playerBufferedPositionMs?.let { it + seekTimeOffsetMs }
            fields["playerBufferedPositionMs"] = playerBufferedPositionMs
            fields["bufferedPercentage"] = player.bufferedPercentage
            fields["seekTimeOffsetMs"] = seekTimeOffsetMs
            fields["lastKnownGoodPositionMs"] = lastKnownGoodPositionMs
            fields["playbackState"] = playbackStateName(playbackState)
            fields["playbackStateCode"] = playbackState
            fields["playWhenReady"] = player.playWhenReady
            fields["isPlaying"] = player.isPlaying
            fields["isLoading"] = player.isLoading
            fields["isActive"] = isActive
        }

        fields.putAll(extraFields)
        return fields
    }

    private fun diagnosticTimeMs(value: Long): Long? {
        return if (value == C.TIME_UNSET || value < 0) null else value
    }

    private fun logLoadErrorDecision(
        loadErrorInfo: LoadErrorHandlingPolicy.LoadErrorInfo,
        retryDelayMs: Long,
    ) {
        val httpError = loadErrorInfo.exception as? InvalidResponseCodeException
        val willRetry = retryDelayMs != C.TIME_UNSET
        NativeAudioLogger.warn(
            TAG,
            if (willRetry) "media_load_retry" else "media_load_failure_terminal",
            if (willRetry) "Media load error will be retried" else "Media load error will not be retried",
            mapOf(
                "currentTrackId" to currentTrack?.id,
                "queueIndex" to serverQueueIndex,
                "errorCount" to loadErrorInfo.errorCount,
                "dataType" to loadErrorInfo.mediaLoadData.dataType,
                "trackType" to loadErrorInfo.mediaLoadData.trackType,
                "httpStatus" to httpError?.responseCode,
                "willRetry" to willRetry,
                "retryDelayMs" to diagnosticTimeMs(retryDelayMs),
                "transcoding" to playbackSettings.transcodingEnabled,
                "networkAvailable" to runCatching { isNetworkAvailable() }.getOrNull(),
            ),
            loadErrorInfo.exception,
        )
    }

    private fun markPlaybackPauseIntent(reason: String) {
        coordinator.pause()
        Log.d(TAG, "Playback pause intent generation=$playbackIntentGeneration: $reason")
        logPlaybackDiagnostic(
            DiagnosticLevel.DEBUG,
            "playback_pause_intent_marked",
            "Playback pause intent generation advanced",
            mapOf(
                "reason" to reason,
                "playbackIntentGeneration" to playbackIntentGeneration,
            ),
        )
    }

    private fun shouldStartPlaybackAfterAudioOutputLoss(
        requestedPlayWhenReady: Boolean,
        reason: String,
        playbackIntentGenerationAtRequest: Int = playbackIntentGeneration,
    ): Boolean {
        val blocked = coordinator.blockedBy(playbackIntentGenerationAtRequest)
        if (requestedPlayWhenReady && blocked != null) {
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                blocked.event,
                "Suppressing automatic playback after ${blocked.description}",
                mapOf(
                    "reason" to reason,
                    "requestGeneration" to playbackIntentGenerationAtRequest,
                    "currentGeneration" to playbackIntentGeneration,
                ),
            )
        }
        return requestedPlayWhenReady && blocked == null
    }
    private fun playbackStateName(playbackState: Int): String {
        return when (playbackState) {
            Player.STATE_IDLE -> "IDLE"
            Player.STATE_BUFFERING -> "BUFFERING"
            Player.STATE_READY -> "READY"
            Player.STATE_ENDED -> "ENDED"
            else -> "UNKNOWN($playbackState)"
        }
    }

    private fun playWhenReadyChangeReasonName(reason: Int): String {
        return when (reason) {
            Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST -> "USER_REQUEST"
            Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS -> "AUDIO_FOCUS_LOSS"
            Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY -> "AUDIO_BECOMING_NOISY"
            Player.PLAY_WHEN_READY_CHANGE_REASON_REMOTE -> "REMOTE"
            Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM -> "END_OF_MEDIA_ITEM"
            else -> "UNKNOWN($reason)"
        }
    }

    private fun mediaItemTransitionReasonName(reason: Int): String {
        return when (reason) {
            Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT -> "REPEAT"
            Player.MEDIA_ITEM_TRANSITION_REASON_AUTO -> "AUTO"
            Player.MEDIA_ITEM_TRANSITION_REASON_SEEK -> "SEEK"
            Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED -> "PLAYLIST_CHANGED"
            else -> "UNKNOWN($reason)"
        }
    }

    private fun timelineChangeReasonName(reason: Int): String {
        return when (reason) {
            Player.TIMELINE_CHANGE_REASON_PLAYLIST_CHANGED -> "PLAYLIST_CHANGED"
            Player.TIMELINE_CHANGE_REASON_SOURCE_UPDATE -> "SOURCE_UPDATE"
            else -> "UNKNOWN($reason)"
        }
    }

    private fun positionDiscontinuityReasonName(reason: Int): String {
        return when (reason) {
            Player.DISCONTINUITY_REASON_AUTO_TRANSITION -> "AUTO_TRANSITION"
            Player.DISCONTINUITY_REASON_SEEK -> "SEEK"
            Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT -> "SEEK_ADJUSTMENT"
            Player.DISCONTINUITY_REASON_SKIP -> "SKIP"
            Player.DISCONTINUITY_REASON_REMOVE -> "REMOVE"
            Player.DISCONTINUITY_REASON_INTERNAL -> "INTERNAL"
            else -> "UNKNOWN($reason)"
        }
    }

    fun getState(): PlaybackState {
        val exoIndex = if (player.mediaItemCount > 0) player.currentMediaItemIndex else -1
        return PlaybackState(
            queueInstanceId = queueInstanceId,
            queueRevision = invalidateVersion,
            status = mapPlaybackState(player.playbackState, player.playWhenReady),
            positionMs = getAbsolutePlaybackPositionMs(),
            durationMs = currentTrack?.durationMs?.takeIf { it > 0 }
                ?: player.duration.let { if (it == C.TIME_UNSET) 0 else it },
            volume = userVolume,
            muted = userVolume == 0f,
            track = currentTrack,
            previousTrack = queue.getOrNull(exoIndex - 1),
            nextTrack = queue.getOrNull(exoIndex + 1),
            queueIndex = queueIndex,
            // The whole server queue, not the loaded window: the queue panel
            // pages by it, and QueueStateChanged reports the same total.
            queueLength = serverTotalCount.takeIf { it > 0 } ?: queue.size,
            sessionId = apiClient.currentSessionId(),
            isShuffled = isShuffled,
            repeatMode = repeatMode,
            sourceType = queueSourceType,
            sourceId = queueSourceId,
            sourceName = queueSourceName,
            ownsSession = nativeOwnsSession,
            sessionOwnerClientName = sessionOwnerClientName,
            sessionOwnerClientId = sessionOwnerClientId,
            remote = remotePlayback.takeIf { !nativeOwnsSession },
            offlineQueue = queue.takeIf { isOfflinePlaybackQueue },
            loadedWindow = queue,
        )
    }

    private inner class HighResolutionArtworkNotificationProvider : MediaNotification.Provider {
        private val actionDelegate = NotificationActionDelegate()

        override fun createNotification(
            session: MediaSession,
            customLayout: ImmutableList<CommandButton>,
            actionFactory: MediaNotification.ActionFactory,
            callback: MediaNotification.Provider.Callback,
        ): MediaNotification {
            ensureMediaNotificationChannel()

            val player = session.player
            val notificationBuilder = NotificationCompat.Builder(
                this@PlaybackService,
                MEDIA_NOTIFICATION_CHANNEL_ID,
            )
            val mediaStyle = MediaStyleNotificationHelper.MediaStyle(session)
            val mediaButtons = actionDelegate.mediaButtons(
                session,
                player.availableCommands,
                customLayout,
                !Util.shouldShowPlayButton(player),
            )
            val compactViewIndices = actionDelegate.addActions(
                session,
                mediaButtons,
                notificationBuilder,
                actionFactory,
            )
            mediaStyle.setShowActionsInCompactView(*compactViewIndices)

            if (player.isCommandAvailable(Player.COMMAND_GET_METADATA)) {
                val metadata = player.mediaMetadata
                notificationBuilder
                    .setContentTitle(metadata.title)
                    .setContentText(metadata.artist)
            }

            val artworkBitmap = notificationArtworkBitmapFor(currentTrack)
            if (artworkBitmap != null) {
                notificationBuilder.setLargeIcon(artworkBitmap)
            }

            val playbackStartTimeMs = notificationPlaybackStartTimeMs(player)
            notificationBuilder
                .setWhen(playbackStartTimeMs ?: 0L)
                .setShowWhen(playbackStartTimeMs != null)
                .setUsesChronometer(playbackStartTimeMs != null)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                notificationBuilder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            }

            val notification = notificationBuilder
                .setContentIntent(session.sessionActivity)
                .setDeleteIntent(actionFactory.createNotificationDismissalIntent(session))
                .setOnlyAlertOnce(true)
                .setSmallIcon(androidx.media3.session.R.drawable.media3_notification_small_icon)
                .setStyle(mediaStyle)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(false)
                .setGroup(MEDIA_NOTIFICATION_GROUP_KEY)
                .build()

            return MediaNotification(MEDIA_NOTIFICATION_ID, notification)
        }

        override fun handleCustomCommand(
            session: MediaSession,
            action: String,
            extras: Bundle,
        ): Boolean {
            return false
        }

        override fun getNotificationChannelInfo(): MediaNotification.Provider.NotificationChannelInfo {
            return MediaNotification.Provider.NotificationChannelInfo(
                MEDIA_NOTIFICATION_CHANNEL_ID,
                mediaNotificationChannelName(),
            )
        }
    }

    private inner class NotificationActionDelegate : DefaultMediaNotificationProvider(this@PlaybackService) {
        fun mediaButtons(
            session: MediaSession,
            playerCommands: Player.Commands,
            mediaButtonPreferences: ImmutableList<CommandButton>,
            showPauseButton: Boolean,
        ): ImmutableList<CommandButton> {
            return getMediaButtons(session, playerCommands, mediaButtonPreferences, showPauseButton)
        }

        fun addActions(
            session: MediaSession,
            mediaButtons: ImmutableList<CommandButton>,
            builder: NotificationCompat.Builder,
            actionFactory: MediaNotification.ActionFactory,
        ): IntArray {
            return addNotificationActions(session, mediaButtons, builder, actionFactory)
        }
    }

    private fun notificationPlaybackStartTimeMs(player: Player): Long? {
        return if (player.isPlaying && !player.isPlayingAd && !player.isCurrentMediaItemDynamic &&
            player.playbackParameters.speed == 1f
        ) {
            System.currentTimeMillis() - player.contentPosition
        } else {
            null
        }
    }

    private fun mediaNotificationChannelName(): String =
        getString(androidx.media3.session.R.string.default_notification_channel_name)

    private fun ensureMediaNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return

        val notificationManager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (notificationManager.getNotificationChannel(MEDIA_NOTIFICATION_CHANNEL_ID) != null) return

        notificationManager.createNotificationChannel(
            NotificationChannel(
                MEDIA_NOTIFICATION_CHANNEL_ID,
                mediaNotificationChannelName(),
                NotificationManager.IMPORTANCE_LOW,
            )
        )
    }

    /**
     * Server queue entries at display positions offset until offset + limit,
     * as Cast receiver items. Stream and cover URLs carry a freshly issued
     * media URL token: the receiver fetches each URL only when that track
     * starts, so a cached token near its expiry would 401 a few songs in.
     */
    suspend fun castQueueRange(offset: Int, limit: Int): CastQueueSlice {
        val settings = playbackSettings
        return withContext(Dispatchers.IO) {
            val urlToken = apiClient.ensureMediaUrlToken(forceRefresh = true)
            apiClient.getQueueRange(offset, limit).toCastQueueSlice(settings, urlToken)
        }
    }

    /** Up to [behind] entries before the server's current one, it, and up to [ahead] after it. */
    suspend fun castQueueAroundCurrent(behind: Int, ahead: Int): CastQueueSlice {
        val settings = playbackSettings
        return withContext(Dispatchers.IO) {
            val head = apiClient.getQueueRange(0, 0)
            val start = (head.currentIndex - behind).coerceAtLeast(0)
            val urlToken = apiClient.ensureMediaUrlToken(forceRefresh = true)
            apiClient.getQueueRange(start, head.currentIndex - start + 1 + ahead)
                .toCastQueueSlice(settings, urlToken)
        }
    }

    private fun GetQueueResponse.toCastQueueSlice(settings: PlaybackSettings, urlToken: String?) = CastQueueSlice(
        items = window.songs.map { entry ->
            val track = apiClient.songToTrackInfo(entry.song, settings)
            CastMediaItem(
                songId = track.id,
                url = appendUrlToken(track.url, urlToken),
                contentType = castContentType(track.url),
                title = track.title,
                artist = track.artist,
                album = track.album,
                coverArtUrl = track.coverArtUrl?.let { appendUrlToken(it, urlToken) },
                durationMs = track.durationMs,
                position = entry.position,
            )
        },
        totalCount = totalCount,
        currentIndex = currentIndex,
        positionMs = positionMs,
        repeatMode = repeatMode,
        version = version,
    )

    /** A session event stream for another client of this session (the Cast receiver). */
    fun openSessionEventStream(clientId: String, clientName: String, keepAliveSecs: Long, listener: SessionEventListener) =
        apiClient.openSessionEventStream(clientId, clientName, keepAliveSecs, listener)

    private fun setCurrentTrack(track: TrackInfo?) {
        if (currentTrack?.id != track?.id) {
            reporting.accrue(stillPlaying = player.isPlaying)
            reporting.listening.changeTrack(track?.id)?.let(reporting::report)
            reporting.flushPending()
        }
        currentTrack = track
        preloadNotificationArtwork(track)
    }

    private fun buildCoverArtRequestUrl(track: TrackInfo, size: Int): String? {
        val coverArtUrl = track.coverArtUrl ?: return null
        if (!apiClient.hasSessionConfig()) return null

        val coverArtId = try {
            Uri.parse(coverArtUrl).getQueryParameter("id")
        } catch (exception: Exception) {
            Log.w(TAG, "cover artwork: failed to parse cover art URL for track=${track.id}", exception)
            null
        }

        if (coverArtId.isNullOrBlank()) return null

        return try {
            apiClient.buildCoverArtUrl(coverArtId, size)
        } catch (exception: Exception) {
            Log.w(TAG, "cover artwork: failed to build thumbnail URL for track=${track.id}", exception)
            null
        }
    }

    private fun preloadNotificationArtwork(track: TrackInfo?) {
        if (track == null) {
            notificationArtworkLoadGeneration += 1
            notificationArtworkLoadingKey = null
            notificationArtworkData = null
            return
        }

        val artworkKey = notificationArtworkKey(track) ?: run {
            notificationArtworkLoadGeneration += 1
            notificationArtworkLoadingKey = null
            notificationArtworkData = null
            return
        }

        val existingArtwork = notificationArtworkData
        if (existingArtwork != null &&
            existingArtwork.trackId == track.id &&
            existingArtwork.artworkKey == artworkKey
        ) {
            return
        }

        val loadingKey = "${track.id}\n$artworkKey"
        if (notificationArtworkLoadingKey == loadingKey) return

        notificationArtworkLoadGeneration += 1
        val generation = notificationArtworkLoadGeneration
        notificationArtworkLoadingKey = loadingKey
        notificationArtworkData = null

        backgroundExecutor.execute {
            val bitmap = if (isOfflinePlaybackQueue) {
                decodeInlineNotificationArtworkBitmap(track.coverArtData, track.id)
            } else {
                fetchNotificationArtworkBitmap(artworkKey, track.id)
            }
            val preparedArtwork = bitmap?.let {
                prepareNotificationArtwork(track.id, artworkKey, it)
            }
            handler.post {
                if (generation != notificationArtworkLoadGeneration) return@post
                notificationArtworkLoadingKey = null

                if (currentTrack?.id != track.id || notificationArtworkKey(currentTrack) != artworkKey) {
                    return@post
                }

                notificationArtworkData = bitmap?.let {
                    NotificationArtworkData(
                        track.id,
                        artworkKey,
                        it,
                        preparedArtwork?.contentUri,
                        preparedArtwork?.wearFallbackArtworkData,
                    )
                }
                if (bitmap != null) {
                    Log.d(TAG, "notification artwork loaded: track=${track.id} ${bitmap.width}x${bitmap.height}")
                    invalidateSessionExport()
                    triggerNotificationUpdate()
                }
            }
        }
    }

    private fun notificationArtworkKey(track: TrackInfo?): String? {
        if (track == null) return null
        if (isOfflinePlaybackQueue) {
            val coverArtData = track.coverArtData?.takeIf { it.isNotBlank() } ?: return null
            return "inline:${track.id}:${coverArtData.length}:${coverArtData.hashCode()}"
        }
        return buildCoverArtRequestUrl(track, NOTIFICATION_ARTWORK_MAX_DIMENSION_PX)
    }

    private fun fetchNotificationArtworkBitmap(requestUrl: String, trackId: String): Bitmap? {
        val loader = notificationBitmapLoader ?: return null
        return try {
            loader.loadBitmap(Uri.parse(requestUrl)).get()
        } catch (exception: Exception) {
            Log.w(TAG, "notification artwork load failed: track=$trackId", exception)
            null
        }
    }

    private fun decodeInlineNotificationArtworkBitmap(coverArtData: String?, trackId: String): Bitmap? {
        val encoded = coverArtData?.takeIf { it.isNotBlank() } ?: return null
        return try {
            val payload = encoded.substringAfter(',', encoded)
            val bytes = Base64.decode(payload, Base64.DEFAULT)
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (exception: Exception) {
            Log.w(TAG, "notification inline artwork decode failed: track=$trackId", exception)
            null
        }
    }

    private fun notificationArtworkBitmapFor(track: TrackInfo?): Bitmap? {
        if (track == null) return null
        val artwork = notificationArtworkData ?: return null
        return if (artwork.trackId == track.id && artwork.artworkKey == notificationArtworkKey(track)) {
            artwork.bitmap
        } else {
            null
        }
    }

    private fun notificationArtworkFor(track: TrackInfo): NotificationArtworkData? {
        val artwork = notificationArtworkData ?: return null
        return if (artwork.trackId == track.id && artwork.artworkKey == notificationArtworkKey(track)) {
            artwork
        } else {
            null
        }
    }

    private fun prepareNotificationArtwork(
        trackId: String,
        requestUrl: String,
        bitmap: Bitmap,
    ): PreparedNotificationArtwork {
        return PreparedNotificationArtwork(
            contentUri = cacheNotificationArtwork(trackId, requestUrl, bitmap),
            wearFallbackArtworkData = encodeWearFallbackArtwork(bitmap),
        )
    }

    private fun cacheNotificationArtwork(trackId: String, requestUrl: String, bitmap: Bitmap): Uri? {
        return try {
            val artworkCacheDir = File(cacheDir, ArtworkContentProvider.ARTWORK_CACHE_DIR_NAME).apply { mkdirs() }
            val fileName = notificationArtworkFileName(trackId, requestUrl)
            val artworkFile = File(artworkCacheDir, fileName)

            FileOutputStream(artworkFile).use { output ->
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, NOTIFICATION_ARTWORK_JPEG_QUALITY, output)) {
                    return null
                }
            }
            cleanupNotificationArtworkCache(artworkCacheDir)

            Uri.Builder()
                .scheme("content")
                .authority(ArtworkContentProvider.authority(this))
                .appendPath(ArtworkContentProvider.ARTWORK_CACHE_DIR_NAME)
                .appendPath(fileName)
                .build()
        } catch (exception: Exception) {
            Log.w(TAG, "notification artwork cache failed: track=$trackId", exception)
            null
        }
    }

    private fun cleanupNotificationArtworkCache(cacheDir: File) {
        val files = cacheDir.listFiles()
            ?.filter { it.isFile && it.name.endsWith(".jpg") }
            ?.sortedByDescending { it.lastModified() }
            ?: return

        files.drop(NOTIFICATION_ARTWORK_CACHE_MAX_FILES).forEach { file ->
            if (!file.delete()) {
                Log.d(TAG, "notification artwork cache cleanup skipped: ${file.name}")
            }
        }
    }

    private fun notificationArtworkFileName(trackId: String, requestUrl: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("$trackId\n$requestUrl".toByteArray(StandardCharsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it.toInt() and 0xff) } + ".jpg"
    }

    private fun encodeWearFallbackArtwork(bitmap: Bitmap): ByteArray? {
        val scaledBitmap = scaleBitmapToMaxDimension(bitmap, WEAR_ARTWORK_FALLBACK_DIMENSION_PX)
        try {
            for (quality in intArrayOf(85, 75, 65, 55)) {
                val output = ByteArrayOutputStream()
                if (!scaledBitmap.compress(Bitmap.CompressFormat.JPEG, quality, output)) continue

                val bytes = output.toByteArray()
                if (bytes.size <= WEAR_ARTWORK_FALLBACK_MAX_BYTES) {
                    return bytes
                }
            }

            Log.w(TAG, "wear artwork fallback exceeded ${WEAR_ARTWORK_FALLBACK_MAX_BYTES} bytes")
            return null
        } finally {
            if (scaledBitmap !== bitmap) {
                scaledBitmap.recycle()
            }
        }
    }

    private fun scaleBitmapToMaxDimension(bitmap: Bitmap, maxDimensionPx: Int): Bitmap {
        val largestDimension = maxOf(bitmap.width, bitmap.height)
        if (largestDimension <= maxDimensionPx) return bitmap

        val scale = maxDimensionPx.toFloat() / largestDimension.toFloat()
        val targetWidth = (bitmap.width * scale).roundToInt().coerceAtLeast(1)
        val targetHeight = (bitmap.height * scale).roundToInt().coerceAtLeast(1)
        return Bitmap.createScaledBitmap(bitmap, targetWidth, targetHeight, true)
    }

    private fun createTrackMetadata(
        track: TrackInfo,
        baseMetadata: MediaMetadata? = null,
    ): MediaMetadata {
        val artwork = notificationArtworkFor(track)
        val metadataBuilder = baseMetadata?.buildUpon() ?: MediaMetadata.Builder()
        metadataBuilder
            .setTitle(track.title)
            .setArtist(track.artist)
            .setAlbumTitle(track.album)
            .setDurationMs(track.durationMs)
            .setArtworkData(null, null)

        if (artwork?.contentUri != null) {
            metadataBuilder.setArtworkUri(artwork.contentUri)
        } else if (track.coverArtUrl != null && !isOfflinePlaybackQueue) {
            metadataBuilder.setArtworkUri(Uri.parse(track.coverArtUrl))
        }

        if (artwork?.wearFallbackArtworkData != null) {
            metadataBuilder.setArtworkData(
                artwork.wearFallbackArtworkData,
                MediaMetadata.PICTURE_TYPE_FRONT_COVER,
            )
        }

        return metadataBuilder.build()
    }

    private fun createMediaItem(track: TrackInfo, streamUrl: String = track.url): MediaItem {
        val builder = MediaItem.Builder()
            .setMediaId(track.id)
            .setUri(Uri.parse(streamUrl))
            .setMediaMetadata(createTrackMetadata(track))

        if (isOfflinePlaybackQueue) {
            builder.setCustomCacheKey("audio:${track.id}")
        }

        return builder
            .build()
    }

    private fun mapPlaybackState(state: Int, playWhenReady: Boolean): PlaybackStatus {
        return when (state) {
            Player.STATE_IDLE -> PlaybackStatus.IDLE
            Player.STATE_BUFFERING -> PlaybackStatus.BUFFERING
            Player.STATE_READY -> if (playWhenReady) PlaybackStatus.PLAYING else PlaybackStatus.PAUSED
            Player.STATE_ENDED -> PlaybackStatus.ENDED
            else -> PlaybackStatus.IDLE
        }
    }

    private fun emitStateChange() {
        _events.tryEmit(PlaybackEvent.StateChanged(state = getState()))
    }

    private fun emitProgressEvent() {
        val rawPosition = player.currentPosition
        val duration = currentTrack?.durationMs ?: player.duration.let { if (it == C.TIME_UNSET) 0 else it }
        val buffered = player.bufferedPosition

        _events.tryEmit(
            PlaybackEvent.Progress(
                positionMs = rawPosition + seekTimeOffsetMs,
                durationMs = duration,
                bufferedMs = buffered + seekTimeOffsetMs,
            ),
        )
    }

    private fun emitTrackChange() {
        _events.tryEmit(PlaybackEvent.TrackChanged(track = currentTrack, queueIndex = queueIndex))
    }

    private fun emitError(
        message: String,
        trackId: String?,
        classification: PlaybackErrorClassification? = null,
        httpStatusCode: Int? = null,
        errorCode: Int? = null,
    ) {
        NativeAudioLogger.error(
            TAG,
            "playback_error_emitted",
            message,
            mapOf(
                "trackId" to trackId,
                "category" to classification?.category?.jsValue,
                "retryable" to classification?.retryable,
                "httpStatusCode" to httpStatusCode,
                "errorCode" to errorCode,
                "queueIndex" to serverQueueIndex,
                "positionMs" to getAbsolutePlaybackPositionMs(),
                "transcoding" to playbackSettings.transcodingEnabled,
                "networkRetryCount" to networkRetryCount,
                "maxNetworkRetries" to PlaybackRecovery.MAX_RETRIES,
            ),
        )
        _events.tryEmit(
            PlaybackEvent.PlaybackError(
                message = message,
                trackId = trackId,
                category = classification?.category?.jsValue,
                retryable = classification?.retryable ?: false,
                httpStatusCode = httpStatusCode,
                errorCode = errorCode,
            ),
        )
    }

    private fun emitQueueStateChanged() {
        _events.tryEmit(
            PlaybackEvent.QueueStateChanged(
                totalCount = serverTotalCount,
                currentIndex = serverQueueIndex,
                isShuffled = isShuffled,
                repeatMode = repeatMode,
            ),
        )
    }

    private fun emitClippingEvent(peakOverDb: Float) {
        _events.tryEmit(
            PlaybackEvent.Clipping(
                peakOverDb = peakOverDb.toDouble(),
                timestampMs = System.currentTimeMillis(),
            ),
        )
    }

    private inner class PlayerListener : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            // Prefetch can reveal that the next item belongs to the same album.
            if (timer.value != null && events.containsAny(
                    Player.EVENT_TIMELINE_CHANGED, Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_REPEAT_MODE_CHANGED,
                )
            ) refreshSleepBoundary()
        }

        // Also covers holds that change neither play intent nor state: a call or
        // another app's sound suppresses playback and later lets it continue.
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (isPlaying) startProgressUpdates() else reporting.accrue(stillPlaying = false)
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            Log.d(TAG, "onPlaybackStateChanged: $playbackState")
            logPlaybackDiagnostic(
                when (playbackState) {
                    Player.STATE_IDLE, Player.STATE_ENDED -> DiagnosticLevel.INFO
                    else -> DiagnosticLevel.DEBUG
                },
                "player_state_changed",
                "ExoPlayer playback state changed",
                mapOf(
                    "newPlaybackState" to playbackStateName(playbackState),
                    "newPlaybackStateCode" to playbackState,
                ),
            )

            // Restore volume after track transition completes
            if (playbackState == Player.STATE_READY) {
                audioFocus.refreshAudioOutputRouteSnapshot("playback ready")

                // Reset network retry counter on successful playback
                recovery.reset()

                transitionSavedVolume?.let { savedVol ->
                    Log.d(TAG, "Restoring volume after transition: $savedVol")
                    player.volume = savedVol
                    transitionSavedVolume = null
                }
                // Force the forwarding player to re-emit state so the
                // notification picks up our duration/placeholder overrides
                // (important for transcoded streams where ExoPlayer reports
                // TIME_UNSET until the source is prepared).
                invalidateSessionExport()
            }

            emitStateChange()

            // Start/stop progress updates and inactivity timeout
            if (playbackState == Player.STATE_READY && player.playWhenReady) {
                startProgressUpdates()
                handler.removeCallbacks(inactivityTimeoutRunnable)
                ticks.startWatchdog()
                // Send heartbeat when playback becomes ready (e.g., after buffering)
                if (isActive) {
                    sendPlaybackStateHeartbeat(true)
                }
            } else {
                reporting.accrue(stillPlaying = player.isPlaying)
                ticks.stopProgress()
            }

            // If the player has gone idle (no media loaded or explicit stop),
            // schedule a service shutdown so we don't keep wake/wifi locks and
            // the SSE connection alive in the background.
            if (playbackState == Player.STATE_IDLE) {
                handler.removeCallbacks(inactivityTimeoutRunnable)
                handler.postDelayed(inactivityTimeoutRunnable, INACTIVITY_TIMEOUT_MS)
            }

            // Handle end-of-loaded-queue
            if (playbackState == Player.STATE_ENDED) {
                if (timer.value == SleepTimer.Track || timer.value == SleepTimer.Album) {
                    setSleepTimer(null)
                    pause()
                    return
                }
                // Verify serverQueueIndex matches ExoPlayer's current position.
                // onMediaItemTransition updates serverQueueIndex as ExoPlayer auto-advances,
                // so by the time STATE_ENDED fires, serverQueueIndex should reflect the
                // last track played — if it doesn't, sync it.
                val lastExoIndex = player.currentMediaItemIndex
                val lastServerPos = exoIndexToServerPosition.getOrNull(lastExoIndex)
                if (lastServerPos != null && lastServerPos != serverQueueIndex) {
                    Log.d(TAG, "STATE_ENDED: syncing serverQueueIndex from $serverQueueIndex to $lastServerPos")
                    serverQueueIndex = lastServerPos
                }
                // A loaded window may end before the server queue does.
                if (!tryEndlessAutoplay()) autonomousSkipNext()
                handler.postDelayed(inactivityTimeoutRunnable, INACTIVITY_TIMEOUT_MS)
            }
        }

        override fun onTimelineChanged(timeline: Timeline, reason: Int) {
            val reasonStr = timelineChangeReasonName(reason)
            val window = Timeline.Window()
            val currentIndex = player.currentMediaItemIndex
            val currentWindow = if (currentIndex in 0 until timeline.windowCount) {
                timeline.getWindow(currentIndex, window)
            } else {
                null
            }
            val durationMs = currentWindow?.durationUs?.let {
                if (it == C.TIME_UNSET) C.TIME_UNSET else it / 1000L
            } ?: C.TIME_UNSET

            Log.d(
                TAG,
                "onTimelineChanged: windowCount=${timeline.windowCount}, reason=$reasonStr, " +
                    "current=$currentIndex, durationMs=$durationMs, " +
                    "seekable=${currentWindow?.isSeekable}, dynamic=${currentWindow?.isDynamic}, " +
                    "live=${currentWindow?.liveConfiguration != null}, " +
                    "placeholder=${currentWindow?.isPlaceholder}"
            )
            logPlaybackDiagnostic(
                DiagnosticLevel.DEBUG,
                "timeline_changed",
                "ExoPlayer timeline changed",
                mapOf(
                    "reason" to reasonStr,
                    "reasonCode" to reason,
                    "windowCount" to timeline.windowCount,
                    "timelineCurrentIndex" to currentIndex,
                    "timelineDurationMs" to diagnosticTimeMs(durationMs),
                    "isSeekable" to currentWindow?.isSeekable,
                    "isDynamic" to currentWindow?.isDynamic,
                    "isLive" to (currentWindow?.liveConfiguration != null),
                    "isPlaceholder" to currentWindow?.isPlaceholder,
                ),
            )
        }

        override fun onAvailableCommandsChanged(commands: Player.Commands) {
            Log.d(TAG, "onAvailableCommandsChanged: " +
                "GET_TIMELINE=${commands.contains(Player.COMMAND_GET_TIMELINE)}, " +
                "SEEK_TO_NEXT=${commands.contains(Player.COMMAND_SEEK_TO_NEXT)}, " +
                "SEEK_TO_MEDIA_ITEM=${commands.contains(Player.COMMAND_SEEK_TO_MEDIA_ITEM)}, " +
                "GET_CURRENT_ITEM=${commands.contains(Player.COMMAND_GET_CURRENT_MEDIA_ITEM)}, " +
                "SEEK_IN_CURRENT=${commands.contains(Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM)}")
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            val deadline = timer.value
            if (playWhenReady && deadline is SleepTimer.Deadline) {
                // Rebase after a suspended pause. A timer that elapsed while
                // already paused must not stop a new play request.
                if (deadline.remainingMs(SystemClock.elapsedRealtime()) == 0L) setSleepTimer(null)
                else sleepDeadline.run()
            }
            if (!playWhenReady && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM &&
                player.playbackState != Player.STATE_ENDED &&
                (timer.value == SleepTimer.Track || timer.value == SleepTimer.Album)
            ) {
                setSleepTimer(null)
            }
            val reasonName = playWhenReadyChangeReasonName(reason)
            Log.d(TAG, "onPlayWhenReadyChanged: $playWhenReady, reason: $reasonName")
            logPlaybackDiagnostic(
                if (playWhenReady) DiagnosticLevel.DEBUG else DiagnosticLevel.INFO,
                "play_when_ready_changed",
                "ExoPlayer playWhenReady changed",
                mapOf(
                    "newPlayWhenReady" to playWhenReady,
                    "reason" to reasonName,
                    "reasonCode" to reason,
                ),
            )
            if (playWhenReady && !nativeOwnsSession) {
                if (isCastSessionOwner()) {
                    Log.d(TAG, "Suppressing media-session play while Cast owns the session")
                    logPlaybackDiagnostic(
                        DiagnosticLevel.INFO,
                        "play_suppressed_cast_owner",
                        "Suppressing native media-session play because Cast owns the session",
                        mapOf(
                            "reason" to reasonName,
                            "reasonCode" to reason,
                            "sessionOwnerClientId" to sessionOwnerClientId,
                            "sessionOwnerClientName" to sessionOwnerClientName,
                        ),
                    )
                    player.playWhenReady = false
                    emitStateChange()
                    return
                }
                if (apiClient.hasSessionConfig()) {
                    Log.d(TAG, "Claiming ownership for media-session play while not owner")
                    logPlaybackDiagnostic(
                        DiagnosticLevel.INFO,
                        "play_claimed_not_owner",
                        "Claiming session ownership for play while native was not owner",
                        mapOf("reason" to reasonName, "reasonCode" to reason),
                    )
                    claimNativeSessionOwnership(
                        "media session play",
                        getAbsolutePlaybackPositionMs(),
                        serverQueueIndex,
                    )
                } else {
                    Log.d(TAG, "Suppressing playWhenReady while not session owner")
                    logPlaybackDiagnostic(
                        DiagnosticLevel.WARN,
                        "play_suppressed_not_owner",
                        "Suppressing playWhenReady because native does not own the session",
                        mapOf("reason" to reasonName, "reasonCode" to reason),
                    )
                    player.playWhenReady = false
                    emitStateChange()
                    return
                }
            }
            audioFocus.onPlayWhenReadyChanged(playWhenReady, reason, reasonName)
            emitStateChange()
            updateSessionSseDemand("playWhenReady=$playWhenReady")

            if (playWhenReady) {
                // Watch for silent stalls from the moment playback is intended,
                // including the initial buffering phase before STATE_READY.
                ticks.startWatchdog()
            } else {
                ticks.stopWatchdog()
                stallMonitor.reset()
            }

            if (playWhenReady && player.playbackState == Player.STATE_READY) {
                audioFocus.refreshAudioOutputRouteSnapshot("playWhenReady=true")
                startProgressUpdates()
                handler.removeCallbacks(inactivityTimeoutRunnable)
                if (isActive) {
                    // Send immediate heartbeat so followers see is_playing=true
                    sendPlaybackStateHeartbeat(true)
                }
            } else {
                reporting.accrue(stillPlaying = false)
                reporting.listening.snapshot()?.let(reporting::report)
                reporting.flushPending()
                markPlaybackPauseIntent(
                    "playWhenReady=false reason=$reasonName"
                )
                clearPendingNetworkRetry(
                    "playWhenReady=false reason=$reasonName"
                )
                ticks.stopProgress()
                handler.postDelayed(inactivityTimeoutRunnable, INACTIVITY_TIMEOUT_MS)
                if (isActive) {
                    // Sync final position to server so it stays up-to-date on pause
                    syncPositionToServer()
                    // Send immediate heartbeat so followers see is_playing=false
                    sendPlaybackStateHeartbeat(false)
                }
            }
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            val reasonName = mediaItemTransitionReasonName(reason)
            val previousTrackId = currentTrack?.id
            Log.d(TAG, "onMediaItemTransition: ${mediaItem?.mediaId}, reason: $reason, exoIndex: ${player.currentMediaItemIndex}")
            logPlaybackDiagnostic(
                DiagnosticLevel.INFO,
                "media_item_transition",
                "ExoPlayer media item transition",
                mapOf(
                    "previousTrackId" to previousTrackId,
                    "newMediaId" to mediaItem?.mediaId,
                    "reason" to reasonName,
                    "reasonCode" to reason,
                    "newExoIndex" to player.currentMediaItemIndex,
                    "newServerQueueIndex" to exoIndexToServerPosition.getOrNull(player.currentMediaItemIndex),
                ),
            )
            clearPendingNetworkRetry("media item transition")
            // A skip or a new queue: hold back read-ahead until playback settles.
            // Queue refreshes keep the same item and natural advances keep it settled.
            if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK ||
                (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED && mediaItem?.mediaId != previousTrackId)
            ) {
                readAhead.unsettle(player.currentMediaItemIndex)
            }

            if (reason == Player.MEDIA_ITEM_TRANSITION_REASON_PLAYLIST_CHANGED &&
                mediaItem?.mediaId != null &&
                mediaItem.mediaId == currentTrack?.id
            ) {
                Log.d(TAG, "Ignoring playlist-only transition for unchanged media item: ${mediaItem.mediaId}")
                invalidateSessionExport()
                emitStateChange()
                emitProgressEvent()
                return
            }

            // Reset network retry counter on track change
            recovery.reset()

            // Reset seek offset when the actual track changes (different mediaId).
            // Don't reset on seek-by-reload (same mediaId, REASON_PLAYLIST_CHANGED).
            if (mediaItem?.mediaId != currentTrack?.id) {
                seekTimeOffsetMs = 0
            }

            val exoIndex = player.currentMediaItemIndex

            val serverPos = exoIndexToServerPosition.getOrNull(exoIndex)
            if (serverPos != null) {
                serverQueueIndex = serverPos
                queueIndex = serverPos
            } else {
                queueIndex = queueOffset + exoIndex
            }
            val nextTrack = queue.getOrNull(exoIndex)
            if (nextTrack != null && nextTrack.id == currentTrack?.id) {
                // Repeat one, or the same song queued twice in a row.
                reporting.accrue(stillPlaying = player.isPlaying)
                reporting.listening.repeatTrack()?.let(reporting::report)
                reporting.flushPending()
            }
            setCurrentTrack(nextTrack)
            applyTrackReplayGain(currentTrack, afterSeek = reason == Player.MEDIA_ITEM_TRANSITION_REASON_SEEK)
            resetScrobbleState()
            invalidateSessionExport()
            emitTrackChange()
            emitStateChange()

            // Sync position to server, send heartbeat for followers, and prefetch
            if (!coordinator.sendingQueueJump) syncPositionToServer()
            sendPlaybackStateHeartbeat(player.playWhenReady)
            if (!coordinator.sendingQueueJump) maybePrefetchMore()
        }

        override fun onPlayerError(error: PlaybackException) {
            val trackAtError = currentTrack
            val queueIndexAtError = serverQueueIndex
            val mediaIdAtError = player.currentMediaItem?.mediaId ?: trackAtError?.id
            val livePositionMsAtError = getAbsolutePlaybackPositionMs()
            val positionMsAtError = maxOf(livePositionMsAtError, lastKnownGoodPositionMs)
            val httpStatusCode = findHttpStatusCode(error)
            val classification = classifyPlaybackError(
                error.errorCode,
                httpStatusCode,
                error.message,
            )
            logPlaybackIncident(
                error,
                classification,
                httpStatusCode,
                trackAtError,
                positionMsAtError,
            )

            if (trackAtError != null && recovery.beginRetry(classification.retryable, isOfflinePlaybackQueue)) {
                // Evict any partially cached stream data so the retry
                // fetches fresh bytes instead of replaying truncated data
                // from the broken connection.
                evictCachedStreamForCurrentItem()
                Log.d(
                    TAG,
                    "Network error retry $networkRetryCount/${PlaybackRecovery.MAX_RETRIES} for track ${trackAtError.id} " +
                        "at ${positionMsAtError}ms (queueIndex=$queueIndexAtError, " +
                        "category=${classification.category.jsValue}, httpStatus=$httpStatusCode, " +
                        "transcoding=${playbackSettings.transcodingEnabled})"
                )
                scheduleNetworkRetry(
                    trackAtError,
                    queueIndexAtError,
                    mediaIdAtError,
                    positionMsAtError,
                )
                return
            }

            val terminalMessage = if (isOfflinePlaybackQueue) {
                "Downloaded audio is unavailable. Download this track again."
            } else if (classification.retryable && recovery.exhausted) {
                "Network interrupted while streaming after ${PlaybackRecovery.MAX_RETRIES} retries."
            } else {
                classification.message
            }
            emitError(
                terminalMessage,
                currentTrack?.id,
                classification,
                httpStatusCode,
                error.errorCode,
            )
            emitStateChange()
        }

        override fun onVolumeChanged(volume: Float) {
            Log.d(TAG, "onVolumeChanged: $volume")
            emitStateChange()
        }

        override fun onShuffleModeEnabledChanged(shuffleModeEnabled: Boolean) {
            Log.d(TAG, "onShuffleModeEnabledChanged: $shuffleModeEnabled")
            updateMediaButtonPreferences()
        }

        override fun onRepeatModeChanged(repeatMode: Int) {
            val mode = when (repeatMode) {
                Player.REPEAT_MODE_ONE -> "one"
                Player.REPEAT_MODE_ALL -> "all"
                else -> "off"
            }
            Log.d(TAG, "onRepeatModeChanged: $mode")
            updateMediaButtonPreferences()
        }

        override fun onPositionDiscontinuity(
            oldPosition: Player.PositionInfo,
            newPosition: Player.PositionInfo,
            reason: Int
        ) {
            val reasonName = positionDiscontinuityReasonName(reason)
            Log.d(
                TAG,
                "onPositionDiscontinuity: old=${oldPosition.positionMs}, new=${newPosition.positionMs}, " +
                    "reason=$reason, offset=$seekTimeOffsetMs"
            )
            logPlaybackDiagnostic(
                DiagnosticLevel.DEBUG,
                "position_discontinuity",
                "ExoPlayer position discontinuity",
                mapOf(
                    "reason" to reasonName,
                    "reasonCode" to reason,
                    "oldPositionMs" to diagnosticTimeMs(oldPosition.positionMs),
                    "newPositionMs" to diagnosticTimeMs(newPosition.positionMs),
                    "oldMediaItemIndex" to oldPosition.mediaItemIndex,
                    "newMediaItemIndex" to newPosition.mediaItemIndex,
                    "oldMediaItemId" to oldPosition.mediaItem?.mediaId,
                    "newMediaItemId" to newPosition.mediaItem?.mediaId,
                    "seekTimeOffsetMs" to seekTimeOffsetMs,
                ),
            )
            if (handleTranscodedStreamRestart(oldPosition, newPosition, reason)) return

            invalidateSessionExport()
            emitProgressEvent()
        }
    }
}

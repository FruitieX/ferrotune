package com.ferrotune.feature.downloads.data

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import androidx.core.content.edit
import com.ferrotune.core.media.DownloadEngine
import com.ferrotune.core.network.FerrotuneApiProvider
import dagger.hilt.android.AndroidEntryPoint
import dagger.hilt.android.qualifiers.ApplicationContext
import java.util.concurrent.TimeUnit
import javax.inject.Inject
import javax.inject.Singleton
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json

private const val SYNC_JOB = 57321

@Singleton
class OfflineSync @Inject constructor(
    @ApplicationContext private val context: Context,
    private val api: FerrotuneApiProvider,
    private val repository: DownloadRepository,
) {
    // Device storage limits and subscriptions are local to this device and account.
    private val prefs = context.getSharedPreferences("offline-sync", Context.MODE_PRIVATE)
    private val scheduler = checkNotNull(context.getSystemService(JobScheduler::class.java))
    private val refresh = Mutex()

    suspend fun owner() = api.requireAccount().id

    fun policy(owner: String): OfflinePolicy =
        prefs.getString(owner, null)?.let { Json.decodeFromString<OfflinePolicy>(it) } ?: OfflinePolicy()

    suspend fun playlists(): List<OfflinePlaylist> = api.requireApi().allPlaylists().items.mapNotNull { item ->
        item.playlist?.let { OfflinePlaylist(it.id, it.name) }
            ?: item.smartPlaylist?.let { OfflinePlaylist(it.id, it.name, smart = true) }
    }

    fun save(owner: String, policy: OfflinePolicy) {
        if (policy.enabled) {
            val job = JobInfo.Builder(SYNC_JOB, ComponentName(context, OfflineSyncJob::class.java))
                .setPeriodic(TimeUnit.HOURS.toMillis(6))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                .setPersisted(true)
                .build()
            check(scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS)
            prefs.edit { putString(owner, Json.encodeToString(policy)) }
        } else {
            prefs.edit { remove(owner) }
            if (prefs.all.isEmpty()) scheduler.cancel(SYNC_JOB)
        }
    }

    suspend fun run(owner: String, background: Boolean) = refresh.withLock {
        val current = policy(owner)
        if (background && !current.enabled) return@withLock
        check(owner == owner())
        repository.syncAutomatic(owner, current, background) { current == policy(owner) }
    }
}

@AndroidEntryPoint
class OfflineSyncJob : JobService() {
    @Inject lateinit var sync: OfflineSync
    @Inject lateinit var engine: DownloadEngine
    private var running: Job? = null

    override fun onStartJob(params: JobParameters): Boolean {
        running = CoroutineScope(Dispatchers.Main).launch {
            try {
                sync.run(sync.owner(), background = true)
                // Keep the process alive for the queued Media3 work within Android's job quota.
                while (!engine.idle()) delay(1000)
                jobFinished(params, false)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                jobFinished(params, true)
            }
        }
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        running?.cancel()
        return true
    }
}

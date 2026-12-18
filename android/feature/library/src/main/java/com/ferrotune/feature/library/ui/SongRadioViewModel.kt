package com.ferrotune.feature.library.ui

import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.media.PlaybackStarter
import com.ferrotune.core.media.QueueStartSpec
import com.ferrotune.core.media.PlaybackSettingsRepository
import com.ferrotune.core.network.generated.QueueSourceRequest
import com.ferrotune.core.network.generated.RadioMatch
import com.ferrotune.core.network.mapState
import com.ferrotune.feature.library.data.LibraryRepository
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonPrimitive

data class SongRadioUiState(
    val familiarity: Int,
    val title: String,
    val matches: List<RadioMatch> = emptyList(),
    val loading: Boolean = true,
    val error: String? = null,
)

@HiltViewModel
class SongRadioViewModel @Inject constructor(
    private val repository: LibraryRepository,
    private val sessionStarter: PlaybackStarter,
    private val messages: UserMessages,
    private val preferences: PlaybackSettingsRepository,
    savedStateHandle: SavedStateHandle,
) : ViewModel() {
    private val id: String = checkNotNull(savedStateHandle["songId"])
    private val kind: String = savedStateHandle["kind"] ?: "song"
    private val initial = when (if (kind == "daily") id else null) {
        "discover" -> 10
        "familiar" -> 90
        else -> 50
    }
    private val state = MutableStateFlow(SongRadioUiState(initial, savedStateHandle["name"] ?: ""))
    val uiState = state.asStateFlow()
    val autoplay = preferences.settings.mapState { it.endlessAutoplay }
    private var request: Job? = null

    init {
        viewModelScope.launch { preferences.ensureLoaded() }
        load(initial)
    }

    fun setAutoplay(enabled: Boolean) {
        viewModelScope.launch {
            runCatching { preferences.setEndlessAutoplay(enabled) }
                .onFailure { messages.failure("Could not update autoplay", it) }
        }
    }

    private fun filters(level: Int) = mapOf("familiarity" to JsonPrimitive(level))

    fun load(level: Int) {
        request?.cancel()
        state.update { it.copy(familiarity = level, matches = emptyList(), loading = true, error = null) }
        request = viewModelScope.launch {
            try {
                val matches = repository.radio(QueueSourceRequest("${kind}Radio", id, filters(level))).matches
                state.update {
                    it.copy(
                        title = it.title.ifEmpty { matches.firstOrNull()?.let { match -> "${match.song.title} Radio" } ?: "Radio" },
                        matches = matches,
                        loading = false,
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                state.update { it.copy(loading = false, error = e.message ?: "Failed to load radio") }
            }
        }
    }

    fun play(startSongId: String? = null, shuffle: Boolean = false) {
        val current = state.value
        val ids = current.matches.map { it.song.id }
        if (ids.isEmpty()) return
        viewModelScope.launch {
            runCatching {
                sessionStarter.startQueue(
                    QueueStartSpec(
                        sourceType = "${kind}Radio",
                        sourceId = id,
                        sourceName = current.title,
                        filters = filters(current.familiarity),
                        songIds = ids,
                        startSongId = startSongId,
                        startIndex = startSongId?.let { ids.indexOf(it).coerceAtLeast(0) } ?: 0,
                        shuffle = shuffle,
                    ),
                )
            }.onFailure { messages.failure("Couldn't start playback", it) }
        }
    }
}

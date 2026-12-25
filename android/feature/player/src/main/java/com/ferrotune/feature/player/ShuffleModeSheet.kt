package com.ferrotune.feature.player

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import com.ferrotune.core.actions.ShuffleModePicker
import com.ferrotune.core.actions.UserMessages
import com.ferrotune.core.designsystem.components.SheetDragHandle
import com.ferrotune.core.media.PlaybackStarter
import com.ferrotune.core.network.ShuffleSettingsRepository
import com.ferrotune.core.network.generated.ShuffleSettings
import dagger.hilt.android.lifecycle.HiltViewModel
import javax.inject.Inject
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/** The player's shuffle mode picker: a pick also shuffles the playing queue with it. */
@HiltViewModel
class ShuffleModeViewModel @Inject constructor(
    private val repository: ShuffleSettingsRepository,
    private val playbackStarter: PlaybackStarter,
    private val messages: UserMessages,
) : ViewModel() {
    val settings: StateFlow<ShuffleSettings> = repository.settings

    init {
        viewModelScope.launch { runCatching { repository.ensureLoaded() } }
    }

    fun change(settings: ShuffleSettings) = shuffle {
        // The server shuffles by its saved settings, so it needs them first.
        repository.set(settings)
        playbackStarter.setShuffle(true, reshuffle = true)
    }

    /** The current mode was picked again: only turn shuffle on. */
    fun pick() = shuffle { playbackStarter.setShuffle(true) }

    private fun shuffle(block: suspend () -> Unit) {
        viewModelScope.launch {
            runCatching { block() }.onFailure { messages.failure("Couldn't change the shuffle mode", it) }
        }
    }
}

/** Opened by holding down the shuffle button. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ShuffleModeSheet(onDismiss: () -> Unit, viewModel: ShuffleModeViewModel = hiltViewModel()) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberBottomSheetState(
            SheetValue.Hidden,
            setOf(SheetValue.Hidden, SheetValue.Expanded),
        ),
        modifier = Modifier.statusBarsPadding(),
        dragHandle = { SheetDragHandle() },
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(start = 12.dp, end = 12.dp, bottom = 16.dp),
        ) {
            Column(modifier = Modifier.padding(start = 12.dp, end = 12.dp, bottom = 12.dp)) {
                Text("Shuffle mode", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                Text(
                    "Picking a mode shuffles what plays next.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            ShuffleModePicker(settings = settings, onChange = viewModel::change, onPick = viewModel::pick)
        }
    }
}

package com.ferrotune.feature.library.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material.icons.filled.HelpOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.ferrotune.core.network.generated.RadioMatch
import androidx.compose.material.icons.filled.ViewColumn
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.foundation.layout.Spacer
import com.ferrotune.core.actions.SongColumnsSheet
import com.ferrotune.core.actions.SongColumnsMenuRow
import com.ferrotune.core.actions.rememberSongColumnsState
import com.ferrotune.core.network.SongListView
import com.ferrotune.core.actions.SongColumnsHeader
import com.ferrotune.core.designsystem.components.rememberActionBarPinned
import com.ferrotune.core.designsystem.components.PinnedActionBar
import com.ferrotune.core.designsystem.components.ACTION_BAR_ITEM_KEY
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Radio
import androidx.compose.material3.Scaffold
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.ferrotune.core.actions.SongActionsViewModel
import com.ferrotune.core.actions.SongListRow
import com.ferrotune.core.actions.SongMenuSheet
import com.ferrotune.core.actions.SongSelectionActionBar
import com.ferrotune.core.actions.SongSelectionTopBar
import com.ferrotune.core.actions.rememberNowPlaying
import com.ferrotune.core.actions.rememberSongMenuState
import com.ferrotune.core.actions.rememberSongSelectionState
import com.ferrotune.core.designsystem.components.DetailActionBar
import com.ferrotune.core.designsystem.components.DetailHeader
import com.ferrotune.core.designsystem.components.DetailHero
import com.ferrotune.core.designsystem.components.EmptyState
import com.ferrotune.core.designsystem.components.ErrorState
import com.ferrotune.core.designsystem.components.MediaRowSkeletonList
import com.ferrotune.core.designsystem.components.formatCount
import com.ferrotune.core.designsystem.components.formatTotalDuration
import com.ferrotune.core.designsystem.components.inlineCoverModel
import com.ferrotune.core.designsystem.theme.seedBackdropColor

/** Preview the exact list that will be queued. */
@Composable
fun SongRadioScreen(
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    viewModel: SongRadioViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val actionsViewModel: SongActionsViewModel = hiltViewModel()
    val selection = rememberSongSelectionState()
    val songMenu = rememberSongMenuState()
    val songColumns = rememberSongColumnsState(SongListView.SONG_RADIO)
    val nowPlaying = rememberNowPlaying()
    val seed = state.matches.firstOrNull()?.song
    val autoplay by viewModel.autoplay.collectAsStateWithLifecycle()
    var explanation by remember { mutableStateOf<RadioMatch?>(null) }
    var level by remember(state.familiarity) { mutableStateOf(state.familiarity.toFloat()) }

    Scaffold(
        modifier = modifier,
        contentWindowInsets = WindowInsets(0),
        topBar = {
            if (selection.isActive) {
                SongSelectionTopBar(
                    selectedCount = selection.count,
                    onClose = selection::clear,
                    onSelectAll = { selection.replace(state.matches.map { it.song.id }) },
                )
            }
        },
        bottomBar = {
            if (selection.isActive) {
                SongSelectionActionBar(
                    selectedIds = selection.selectedIds.toList(),
                    onClearSelection = selection::clear,
                    viewModel = actionsViewModel,
                )
            }
        },
    ) { padding ->
        val actionBar: @Composable () -> Unit = {
            DetailActionBar(
                onPlayAll = { viewModel.play() },
                onShuffle = { viewModel.play(shuffle = true) },
                playEnabled = state.matches.isNotEmpty(),
                actions = {
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = songColumns::openPicker) {
                        Icon(Icons.Filled.ViewColumn, contentDescription = "Columns")
                    }
                },
            )
        }
        val listState = rememberLazyListState()
        val actionBarPinned by rememberActionBarPinned(listState)
        Box(modifier = Modifier.fillMaxSize()) {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .fillMaxSize()
                    .padding(padding),
            ) {
                item(key = "hero") {
                    DetailHero(backdropColor = seedBackdropColor(seed?.title.orEmpty())) {
                        DetailHeader(
                            title = state.title,
                            label = "Radio",
                            subtitle = seed?.let { "Starts with ${it.title} by ${it.artist}" },
                            meta = state.matches.takeIf { it.isNotEmpty() }?.let { similar ->
                                "${formatCount(similar.size, "song")} • ${formatTotalDuration(similar.sumOf { it.song.duration })}"
                            },
                            seed = seed?.album ?: seed?.title,
                            coverModel = inlineCoverModel(seed?.coverArtData),
                            coverPlaceholder = Icons.Filled.Radio,
                            showBackButton = !selection.isActive,
                            onBack = onBack,
                        )
                    }
                }
                item(key = "radio-controls") {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                        Text("Familiarity · ${level.toInt()}%")
                        Slider(
                            value = level,
                            onValueChange = { level = it },
                            onValueChangeFinished = {
                                selection.clear()
                                viewModel.load(level.toInt())
                            },
                            valueRange = 0f..100f,
                            modifier = Modifier.semantics { contentDescription = "Familiarity" },
                        )
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Endless autoplay after any queue", Modifier.weight(1f))
                            Switch(
                                checked = autoplay,
                                onCheckedChange = viewModel::setAutoplay,
                                modifier = Modifier.semantics { contentDescription = "Endless autoplay" })
                        }
                    }
                }
                item(key = ACTION_BAR_ITEM_KEY) { actionBar() }
                when {
                    state.loading -> item(key = "loading") { MediaRowSkeletonList(count = 8) }
                    state.error != null -> item(key = "error") {
                        ErrorState(message = state.error!!, onRetry = { viewModel.load(state.familiarity) })
                    }
                    state.matches.isEmpty() -> item(key = "empty") {
                        EmptyState("No similar songs available", icon = Icons.Filled.Radio)
                    }

                    else -> {
                        item(key = "columns") { SongColumnsHeader(songColumns) }
                        itemsIndexed(state.matches, key = { _, match -> match.song.id }) { index, match ->
                            val song = match.song
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.weight(1f)) {
                                    SongListRow(
                                        song = song,
                                        nowPlaying = nowPlaying,
                                        menu = songMenu,
                                        selection = selection,
                                        index = index + 1,
                                        onPlay = { viewModel.play(song.id) },
                                        columns = songColumns.visible,
                                    )
                                }
                                IconButton(onClick = { explanation = match }) {
                                    Icon(Icons.Filled.HelpOutline, contentDescription = "Why this song? ${song.title}")
                                }
                            }
                        }
                    }
                }
            }
            PinnedActionBar(visible = actionBarPinned) { actionBar() }
        }
    }

    explanation?.let { match ->
        AlertDialog(
            onDismissRequest = { explanation = null },
            title = { Text("Why this song?") },
            text = { Text(match.song.title + "\n\n" + match.reasons.joinToString("\n")) },
            confirmButton = { TextButton(onClick = { explanation = null }) { Text("Close") } },
        )
    }
    SongColumnsSheet(songColumns)
    SongMenuSheet(
        state = songMenu,
        onPlay = { viewModel.play(it.id) },
        onStartSelection = { selection.select(it.id) },
    )
}

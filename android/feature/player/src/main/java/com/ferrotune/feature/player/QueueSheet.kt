package com.ferrotune.feature.player

import com.ferrotune.core.designsystem.components.FerrotuneSwitch
import com.ferrotune.core.designsystem.components.TrackRow
import com.ferrotune.core.designsystem.components.ListReorderState
import com.ferrotune.core.designsystem.components.ReorderPreview
import com.ferrotune.core.designsystem.components.reorderAutoScrollSpeed
import androidx.activity.compose.BackHandler
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.paging.LoadState
import androidx.compose.material.icons.filled.DownloadDone
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animate
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.runtime.MutableFloatState
import androidx.compose.runtime.mutableStateMapOf
import kotlinx.coroutines.Job
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.QueueMusic
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.DeleteSweep
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material.icons.filled.SwapVert
import androidx.compose.material.icons.filled.VerticalAlignCenter
import androidx.compose.material3.AlertDialog
import androidx.compose.material.icons.filled.AllInclusive
import androidx.compose.material.icons.automirrored.filled.PlaylistAdd
import androidx.compose.ui.graphics.vector.ImageVector
import com.ferrotune.core.designsystem.components.MediaActionSheet
import com.ferrotune.core.designsystem.components.MediaActionRow
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import androidx.hilt.lifecycle.viewmodel.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.paging.compose.collectAsLazyPagingItems
import com.ferrotune.core.actions.CoverSize
import com.ferrotune.core.actions.LocalMediaActions
import com.ferrotune.core.actions.SongMenuSheet
import com.ferrotune.core.actions.closingBeforeNavigation
import com.ferrotune.core.actions.coverModel
import com.ferrotune.core.actions.rememberSongMenuState
import com.ferrotune.core.actions.toMenuTarget
import com.ferrotune.core.designsystem.components.CoverArt
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.layout.fillMaxHeight
import com.ferrotune.core.designsystem.components.rememberPlayHintState
import com.ferrotune.core.designsystem.components.PlayHintOverlay
import com.ferrotune.core.designsystem.components.playZone
import com.ferrotune.core.designsystem.components.EmptyState
import com.ferrotune.core.designsystem.components.MediaAction
import com.ferrotune.core.designsystem.components.NowPlayingBars
import com.ferrotune.core.designsystem.components.ShimmerBox
import com.ferrotune.core.designsystem.components.formatClockDuration
import com.ferrotune.feature.player.data.QueueEntry
import kotlin.math.roundToInt
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitHorizontalTouchSlopOrCancellation
import androidx.compose.foundation.gestures.horizontalDrag
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.draw.clip
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import com.ferrotune.core.designsystem.components.formatCount
import com.ferrotune.core.designsystem.components.inlineCoverModel
import com.ferrotune.core.media.TrackInfo
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.Shape

internal val QueueRowHeight = 60.dp
private val QueueRowGap = 0.dp

/** Opens the app-wide queue panel; provided by the app shell via [LocalQueuePanel]. */
@Stable
class QueuePanelState {
    var isOpen by mutableStateOf(false)
        private set

    fun open() {
        isOpen = true
    }

    fun close() {
        isOpen = false
    }
}

val LocalQueuePanel = staticCompositionLocalOf { QueuePanelState() }

/**
 * Web mobile queue: a full-screen panel that slides in from the right (swipe
 * right or press back to close) over the Now Playing backdrop: "Queue" with a
 * ⋯ menu (jump to now playing, clear), the playing track with shuffle and
 * repeat chips, then the virtualized queue (played songs folded). The app
 * shell draws it above the player so the mini player and Now Playing share it.
 */
@Composable
fun QueuePanelHost(
    state: QueuePanelState,
    viewModel: QueueSheetViewModel = hiltViewModel(),
    playerViewModel: PlayerViewModel = hiltViewModel(),
) {
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { viewModel.reload() }
    if (state.isOpen) {
        QueuePanel(onDismiss = state::close, viewModel = viewModel, playerViewModel = playerViewModel)
    }
}

/**
 * Only tracks before the playing track fold under Played. The current row
 * remains a drag source and drop target even with no history.
 * Sections start with sticky header items, so list
 * indices map to queue positions through [positionOf] / [listIndexOf].
 */
internal data class QueueListLayout(
    /** Queue position of the first entry row. */
    val firstShown: Int,
    val itemCount: Int,
    /** Section headers, ascending: each sits right above the entry at its queue position. */
    val headers: List<QueueHeaderItem> = emptyList(),
) {
    val entryRows: Int get() = (itemCount - firstShown).coerceAtLeast(0)

    /** Queue position of the entry at [listIndex]; a header maps to the entry below it. */
    fun positionOf(listIndex: Int): Int {
        headers.forEachIndexed { i, header ->
            val headerIndex = header.position - firstShown + i
            if (listIndex <= headerIndex) return if (listIndex == headerIndex) header.position else listIndex - i + firstShown
        }
        return listIndex - headers.size + firstShown
    }

    /** List index of the entry at queue [position]. */
    fun listIndexOf(position: Int): Int = position - firstShown + headers.count { it.position <= position }

    /** List index of the header above queue [position], or the entry when it has none. */
    fun headerIndexOf(position: Int): Int = position - firstShown + headers.count { it.position < position }

    /**
     * Where to scroll so the entry at [position] shows in full: its header, or
     * the item above it, which the section's sticky header covers.
     */
    fun scrollTargetFor(position: Int): Int {
        val header = headerIndexOf(position)
        return if (header < listIndexOf(position)) header else (header - 1).coerceAtLeast(0)
    }
}

internal data class QueueHeaderItem(val position: Int, val section: QueueSection)

/** The Played toggle handles every row before the playing track. */
internal enum class QueueSection { NOW_PLAYING, UP_NEXT, SOURCE }

internal fun queueListLayout(
    itemCount: Int,
    currentIndex: Int,
    upNextCount: Int,
    historyExpanded: Boolean,
): QueueListLayout {
    if (currentIndex !in 0 until itemCount) return QueueListLayout(firstShown = 0, itemCount = itemCount)
    val headers = buildList {
        add(QueueHeaderItem(currentIndex, QueueSection.NOW_PLAYING))
        val upNextStart = currentIndex + 1
        if (upNextCount > 0 && upNextStart < itemCount) add(QueueHeaderItem(upNextStart, QueueSection.UP_NEXT))
        val sourceStart = upNextStart + upNextCount
        if (sourceStart < itemCount) add(QueueHeaderItem(sourceStart, QueueSection.SOURCE))
    }
    return QueueListLayout(
        firstShown = if (historyExpanded) 0 else currentIndex,
        itemCount = itemCount,
        headers = headers,
    )
}

@Composable
private fun QueuePanel(onDismiss: () -> Unit, viewModel: QueueSheetViewModel, playerViewModel: PlayerViewModel) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val available by viewModel.available.collectAsStateWithLifecycle()
    val player by playerViewModel.uiState.collectAsStateWithLifecycle()
    val entries = viewModel.entries.collectAsLazyPagingItems()
    // Leave paging indices untouched until the authoritative page replaces
    // them. Stable entry IDs distinguish multiple copies of the same song.
    val removing = remember(state.sessionId) { mutableStateMapOf<String, Int>() }
    LaunchedEffect(entries.itemSnapshotList) {
        removing.entries.removeAll { (id, index) ->
            index !in 0 until entries.itemCount || entries.peek(index)?.entryId != id
        }
    }
    fun removeRow(entry: QueueEntry) {
        if (removing.put(entry.entryId, entry.position.toInt()) != null) return
        viewModel.remove(entry) { removing.remove(entry.entryId) }
    }
    val listState = rememberLazyListState()
    val reorder = remember { ListReorderState<QueueEntry>() }
    val scope = rememberCoroutineScope()
    val songMenu = rememberSongMenuState()
    var menuEntry by remember { mutableStateOf<QueueEntry?>(null) }
    var moveEntry by remember { mutableStateOf<QueueEntry?>(null) }
    var confirmClear by remember { mutableStateOf(false) }
    var shuffleModes by remember { mutableStateOf(false) }
    var historyExpanded by remember { mutableStateOf(false) }
    var autoplayExpanded by remember { mutableStateOf(true) }
    var saveQueue by remember(state.sessionId) { mutableStateOf(false) }
    val slide = remember { QueueSlide(scope) }
    val density = LocalDensity.current

    val layout = queueListLayout(
        itemCount = entries.itemCount,
        currentIndex = state.currentIndex,
        upNextCount = state.upNextCount,
        historyExpanded = historyExpanded,
    )
    val sourceLabel = state.sourceName?.takeIf { state.sourceType != "other" }
    // Long-running effects (edge scrolling) read the layout of the latest composition.
    val currentLayout by rememberUpdatedState(layout)

    fun close() = slide.close(onDismiss)

    val appActions = LocalMediaActions.current
    val actions = remember(appActions) { appActions.closingBeforeNavigation(onDismiss) }

    LaunchedEffect(Unit) { slide.open() }
    LaunchedEffect(Unit) { viewModel.pageRefreshes.collect { entries.refresh() } }
    LaunchedEffect(state.sessionId, entries.itemCount) { reorder.cancel() }
    // A settled move leaves the preview up until the reloaded rows show it;
    // clear it then, or after a while when the move failed.
    val preview = reorder.visiblePreview { entries.peek(it)?.entryId }
    val pendingMove = reorder.preview?.takeIf { it.settled }

    // Scroll while a held row is near the list's top or bottom edge; the row
    // follows the content by the scrolled distance so it stays under the finger.
    var listTop by remember { mutableFloatStateOf(0f) }
    var listBottom by remember { mutableFloatStateOf(0f) }

    // Section headers make row heights variable, so drag targets come from the
    // rows actually laid out under the finger rather than uniform slot math.
    // Returns a queue position; folded played songs can't be targets.
    fun queueIndexAtPointer(pointerRootY: Float): Int? {
        val rows = listState.layoutInfo.visibleItemsInfo.filter { it.contentType == QUEUE_ENTRY_TYPE }
        if (rows.isEmpty()) return null
        val localY = pointerRootY - listTop
        val index = rows.firstOrNull { localY < it.offset + it.size }?.index ?: rows.last().index
        val positions = currentLayout
        return positions.positionOf(index).coerceIn(positions.firstShown, (positions.itemCount - 1).coerceAtLeast(0))
    }

    val holding = reorder.preview?.settled == false
    LaunchedEffect(holding) {
        if (!holding) return@LaunchedEffect
        val slotPx = with(density) { (QueueRowHeight + QueueRowGap).toPx() }
        val edgePx = with(density) { 72.dp.toPx() }
        val maxSpeed = with(density) { 18.dp.toPx() }
        while (reorder.preview?.settled == false) {
            withFrameNanos { }
            val speed = reorderAutoScrollSpeed(reorder.pointerY, listTop, listBottom, edgePx, maxSpeed)
            if (speed != 0f) {
                val scrolled = listState.scrollBy(speed)
                if (scrolled != 0f) {
                    reorder.dragBy(
                        scrolled,
                        slotPx,
                        entries.itemCount,
                        queueIndexAtPointer(reorder.pointerY),
                    )
                }
            }
        }
    }
    // The list keeps its first visible row in place by key when the reloaded
    // rows arrive. If the preview had shifted that row to make room, undo the
    // shift by scrolling, so nothing moves when the move lands.
    var anchorShift by remember { mutableIntStateOf(0) }
    LaunchedEffect(pendingMove) {
        anchorShift = pendingMove?.displacement(layout.positionOf(listState.firstVisibleItemIndex)) ?: 0
    }
    LaunchedEffect(pendingMove, preview == null) {
        if (pendingMove == null) return@LaunchedEffect
        if (preview == null) {
            if (anchorShift != 0) {
                listState.scrollBy(-anchorShift * with(density) { (QueueRowHeight + QueueRowGap).toPx() })
            }
            reorder.cancel()
        } else {
            delay(5_000)
            reorder.cancel()
        }
    }
    val searchSession = state.sessionId?.takeIf { entries.itemCount > 0 }
    var search by remember(searchSession) { mutableStateOf<String?>(null) }
    BackHandler { if (search != null) search = null else close() }

    var revealed by remember(searchSession) { mutableStateOf<Int?>(null) }
    LaunchedEffect(revealed) {
        if (revealed != null) {
            delay(2200)
            revealed = null
        }
    }

    fun reveal(position: Int) {
        if (position !in 0 until entries.itemCount) return
        if (position < state.currentIndex) historyExpanded = true
        val target = queueListLayout(entries.itemCount, state.currentIndex, state.upNextCount, historyExpanded)
        listState.requestScrollToItem(target.scrollTargetFor(position))
        revealed = position
        search = null
    }

    CompositionLocalProvider(
        LocalMediaActions provides actions,
        LocalContentColor provides MaterialTheme.colorScheme.onSurface,
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color.Black.copy(alpha = 0.5f * slide.progress)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .queueSlide(slide, onDismiss)
                    .background(MaterialTheme.colorScheme.background),
            ) {
                // The Now Playing backdrop, washed further so rows stay legible.
                NowPlayingBackground(state.track, wash = 0.82f)
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .statusBarsPadding()
                        .navigationBarsPadding()
                        .imePadding(),
                ) {
                    val query = search
                    if (query != null && searchSession != null) {
                        QueueSearchBar(query, onChange = { search = it }, onClose = { search = null })
                        if (query.isNotBlank()) {
                            androidx.compose.runtime.key(searchSession, query.trim(), entries.itemCount, state.sourceId, state.isShuffled, state.upNextCount) {
                                QueueSearchResults(
                                    query = query.trim(),
                                    load = { text, offset -> viewModel.tools(searchSession, text, offset) },
                                    currentIndex = state.currentIndex,
                                    isPlaying = state.isPlaying,
                                    onReveal = ::reveal,
                                    onPlay = { position ->
                                        viewModel.jumpTo(position)
                                        search = null
                                    },
                                )
                            }
                            return@Column
                        }
                    } else QueueHeader(
                        dropLabel = preview?.takeUnless { it.settled }?.let {
                            queueDropLabel(it.from, it.target, state.currentIndex, state.upNextCount)
                        },
                        hasEntries = state.sessionId != null && entries.itemCount > 0,
                        tools = {
                            state.sessionId?.takeIf { entries.itemCount > 0 }?.let { session ->
                                androidx.compose.runtime.key(session) {
                                    QueueToolsBar(session, entries.itemCount, state, viewModel, playerViewModel) { search = "" }
                                }
                            }
                        },
                        onSave = { saveQueue = true },
                        upNextCount = state.upNextCount,
                        onJumpToCurrent = {
                            scope.launch {
                                val target = layout.scrollTargetFor((state.currentIndex - 2).coerceAtLeast(layout.firstShown))
                                listState.animateScrollToItem(target)
                            }
                        },
                        endlessAutoplay = player.endlessAutoplay,
                        onAutoplayChange = playerViewModel::setEndlessAutoplay,
                        onClearUpNext = viewModel::clearUpNext,
                        onClearAll = { confirmClear = true },
                        onClose = ::close,
                    )
                    val unavailable = entries.loadState.refresh is LoadState.Error && state.offlineQueue == null
                    val local = if (unavailable) state.loadedWindow.filter { it.id in available } else state.offlineQueue
                    if (unavailable) {
                        TextButton(onClick = entries::retry) { Text("Queue unavailable · Retry") }
                    }
                    if (local != null) {
                        Text(
                            if (unavailable) "Downloaded in the loaded queue window · ${local.size}"
                            else "On this device · ${local.size} tracks",
                            Modifier.padding(horizontal = 16.dp),
                        )
                        val localList = rememberLazyListState()
                        LaunchedEffect(local, state.currentIndex) {
                            if (!unavailable) localList.scrollToItem((state.currentIndex - 2).coerceAtLeast(0))
                        }
                        LazyColumn(state = localList) {
                            items(local.size) { index ->
                                val track = local[index]
                                val ready = track.id in available
                                TrackRow(
                                    title = track.title,
                                    subtitle = if (ready) track.artist else "Unavailable offline · ${track.artist}",
                                    coverModel = inlineCoverModel(track.coverArtData),
                                    coverSeed = track.albumId ?: track.id,
                                    duration = formatClockDuration(track.durationMs),
                                    isCurrent = !unavailable && state.currentIndex == index,
                                    isPlaying = !unavailable && state.currentIndex == index && state.isPlaying,
                                    onPlay = when {
                                        !ready -> null
                                        unavailable -> ({ viewModel.playDownloadedWindow(track.id) })
                                        else -> ({ viewModel.jumpTo(index) })
                                    },
                                )
                            }
                            if (!unavailable && player.endlessAutoplay && state.repeatMode == "off") {
                                item(key = "offline-autoplay") {
                                    OfflineAutoplayPreview(viewModel, local, available, autoplayExpanded,
                                        { autoplayExpanded = !autoplayExpanded }, playerViewModel::playAutoplay)
                                }
                            }
                        }
                    } else if (entries.itemCount == 0) {
                        EmptyState(
                            message = "Queue is empty",
                            icon = Icons.AutoMirrored.Filled.QueueMusic,
                            description = "Play something to fill the queue.",
                        )
                    } else {
                        if (saveQueue) state.sessionId?.let { session ->
                            SaveQueue(session, entries.itemCount, state, viewModel) { saveQueue = false }
                        }
                        QueueNowPlaying(
                            track = state.track,
                            isPlaying = state.isPlaying,
                            sourceName = sourceLabel,
                            player = player,
                            onToggleShuffle = viewModel::toggleShuffle,
                            onShuffleMode = { shuffleModes = true },
                            onPrevious = { playerViewModel.previous() },
                            onPlayPause = playerViewModel::togglePlayPause,
                            onNext = playerViewModel::next,
                            onCycleRepeat = viewModel::cycleRepeat,
                            onLongPress = {
                                entries.peek(state.currentIndex)?.let { entry ->
                                    menuEntry = entry
                                    songMenu.open(entry.song.toMenuTarget())
                                }
                            },
                        )
                        val historyStart = state.historyStart
                        if (state.currentIndex in 1 until entries.itemCount) {
                            QueueSectionToggle(
                                label = "Played",
                                detail = formatCount(state.currentIndex, "song"),
                                expanded = historyExpanded,
                                onToggle = {
                                    historyExpanded = !historyExpanded
                                    val target = if (historyExpanded) (state.currentIndex - 3).coerceAtLeast(0) else state.currentIndex
                                    val next = queueListLayout(entries.itemCount, state.currentIndex, state.upNextCount, historyExpanded)
                                    listState.requestScrollToItem(next.scrollTargetFor(target))
                                },
                            )
                        }
                        val entryRow: @Composable LazyItemScope.(Int) -> Unit = { index ->
                            val entry = entries[index]
                            if (entry == null) {
                                ShimmerBox(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(QueueRowHeight),
                                    shape = RoundedCornerShape(8.dp),
                                )
                            } else {
                                val isCurrent = index == state.currentIndex
                                QueueRow(
                                    entry = entry,
                                    downloaded = entry.song.id in available,
                                    reorderState = reorder,
                                    preview = preview,
                                    queueSize = entries.itemCount,
                                    highlighted = revealed == index,
                                    isPlayed = index in historyStart until state.currentIndex,
                                    upNextGroup = upNextGroupAt(
                                        index,
                                        state.currentIndex,
                                        state.upNextCount,
                                    ),
                                    targetIndexAtPointer = ::queueIndexAtPointer,
                                    // Reorders draw their own motion; a placement animation would
                                    // replay the move from the old slot when the reloaded rows land.
                                    modifier = Modifier.animateItem(placementSpec = null),
                                    isCurrent = isCurrent,
                                    isPlaying = isCurrent && state.isPlaying,
                                    onPlay = { viewModel.jumpTo(index) },
                                    onLongPress = {
                                        menuEntry = entry
                                        songMenu.open(entry.song.toMenuTarget())
                                    },
                                    onMove = { slots ->
                                        // The playing track cannot move into its own Up Next block.
                                        // No new page will arrive to clear a settled preview here.
                                        if (isCurrent && slots in 1..state.upNextCount) {
                                            reorder.cancel()
                                        } else {
                                            viewModel.moveTo(entry, entry.position + slots)
                                        }
                                    },
                                    removing = entry.entryId in removing,
                                    onRemove = if (isCurrent) null else ({ removeRow(entry) }),
                                )
                            }
                        }
                        fun sectionLabel(section: QueueSection): String = when (section) {
                            QueueSection.NOW_PLAYING -> "Now playing"
                            QueueSection.UP_NEXT -> "Up next"
                            QueueSection.SOURCE -> sourceLabel?.let { "Next from $it" } ?: "Next in queue"
                        }
                        fun sectionDetail(header: QueueHeaderItem): String? = when (header.section) {
                            QueueSection.NOW_PLAYING -> null
                            QueueSection.UP_NEXT -> formatCount(state.upNextCount, "song")
                            QueueSection.SOURCE -> formatCount(entries.itemCount - header.position, "song")
                        }
                        // The section scrolled past the top keeps its header pinned there.
                        // It's drawn over the list, which stops drawing under it, so the
                        // backdrop shows through instead of an opaque band.
                        val pinned by remember {
                            derivedStateOf {
                                val positions = currentLayout
                                val first = listState.firstVisibleItemIndex
                                val offset = listState.firstVisibleItemScrollOffset
                                if (first >= positions.headers.size + positions.entryRows) return@derivedStateOf null
                                positions.headers.lastOrNull { header ->
                                    val index = positions.headerIndexOf(header.position)
                                    index < first || (index == first && offset > 0)
                                }
                            }
                        }
                        var pinnedHeightPx by remember { mutableIntStateOf(0) }
                        // The next header pushes the pinned one up as it arrives (≤ 0).
                        fun pinnedShift(): Float {
                            val current = pinned ?: return 0f
                            val positions = currentLayout
                            val next = positions.headers.firstOrNull { it.position > current.position }
                            val nextIndex = next?.let { positions.headerIndexOf(it.position) }
                                ?: (positions.headers.size + positions.entryRows)
                            val nextItem = listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == nextIndex } ?: return 0f
                            return (nextItem.offset - pinnedHeightPx).coerceAtMost(0).toFloat()
                        }
                        // Clipped, so a pinned header pushed up slides out under the list's top edge.
                        Box(modifier = Modifier.fillMaxSize().clipToBounds()) {
                            LazyColumn(
                                state = listState,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .onGloballyPositioned { coordinates ->
                                        val bounds = coordinates.boundsInRoot()
                                        listTop = bounds.top
                                        listBottom = bounds.bottom
                                    }
                                    .drawWithContent {
                                        if (pinned == null) {
                                            drawContent()
                                        } else {
                                            clipRect(top = pinnedHeightPx + pinnedShift()) { this@drawWithContent.drawContent() }
                                        }
                                    },
                                contentPadding = PaddingValues(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 16.dp),
                                verticalArrangement = Arrangement.spacedBy(QueueRowGap),
                            ) {
                                fun entryRange(from: Int, until: Int) {
                                    if (until <= from) return
                                    items(
                                        count = until - from,
                                        key = { row ->
                                            val position = from + row
                                            entries.peek(position)?.entryId ?: "placeholder-$position"
                                        },
                                        contentType = { QUEUE_ENTRY_TYPE },
                                    ) { row -> entryRow(from + row) }
                                }
                                var segmentStart = layout.firstShown
                                layout.headers.forEach { header ->
                                    entryRange(segmentStart, header.position)
                                    segmentStart = header.position
                                    item(key = "header-${header.section}", contentType = SECTION_HEADER_TYPE) {
                                        QueueSectionHeader(sectionLabel(header.section), sectionDetail(header))
                                    }
                                }
                                entryRange(segmentStart, entries.itemCount)
                                if (player.endlessAutoplay && state.repeatMode == "off") {
                                    item(key = "autoplay", contentType = "autoplay") {
                                        val last = entries[entries.itemCount - 1]
                                        val suggestions = last?.autoplay?.map { song ->
                                            AutoplaySong(song.id, song.title, song.artist, song.coverArtData, song.duration * 1000L)
                                        }
                                        AutoplayPreview(
                                            suggestions, autoplayExpanded, { autoplayExpanded = !autoplayExpanded },
                                            playerViewModel::playAutoplay, last != null && suggestions == null,
                                            entries::refresh,
                                        )
                                    }
                                } else if (layout.entryRows == 0 || layout.firstShown + layout.entryRows <= state.currentIndex + 1) {
                                    item(key = "nothing-next", contentType = "nothing-next") {
                                        Text(
                                            text = "Nothing else in the queue",
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 16.dp),
                                        )
                                    }
                                }
                            }
                            pinned?.let { header ->
                                QueueSectionHeader(
                                    label = sectionLabel(header.section),
                                    detail = sectionDetail(header),
                                    modifier = Modifier
                                        .padding(horizontal = 8.dp)
                                        .onSizeChanged { pinnedHeightPx = it.height }
                                        .graphicsLayer { translationY = pinnedShift() },
                                )
                            }
                            // The held row, floating under the finger above the list.
                            val floating = reorder.held
                            val pointerY = reorder.pointerY
                            if (floating != null && !pointerY.isNaN()) {
                                val floatingCurrent = floating.position.toInt() == state.currentIndex
                                QueueRow(
                                    entry = floating,
                                    isCurrent = floatingCurrent,
                                    isPlaying = floatingCurrent && state.isPlaying,
                                    onPlay = {},
                                    onLongPress = {},
                                    onMove = {},
                                    floating = true,
                                    modifier = Modifier
                                        .padding(horizontal = 8.dp)
                                        .offset { IntOffset(0, (pointerY - reorder.grabOffset - listTop).roundToInt()) },
                                )
                            }
                        }
                    }
                }
            }
        }

        SongMenuSheet(
            state = songMenu,
            onPlay = { menuEntry?.let { viewModel.jumpTo(it.position.toInt()) } },
            extraActions = {
                val entry = menuEntry
                if (entry == null || entry.position.toInt() == state.currentIndex) {
                    emptyList()
                } else {
                    listOf(
                        MediaAction("Move to position", Icons.Filled.SwapVert, separatorBefore = true) {
                            moveEntry = entry
                        },
                        MediaAction("Remove from queue", Icons.Filled.Delete, destructive = true) {
                            removeRow(entry)
                        },
                    )
                }
            },
        )
    }

    moveEntry?.let { entry ->
        MoveToPositionDialog(
            current = entry.position.toInt() + 1,
            max = entries.itemCount,
            onDismiss = { moveEntry = null },
            onMove = { position ->
                viewModel.moveTo(entry, (position - 1).toLong())
                moveEntry = null
            },
        )
    }

    if (shuffleModes) ShuffleModeSheet(onDismiss = { shuffleModes = false })

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            title = { Text("Clear queue") },
            text = { Text("Remove all ${entries.itemCount} tracks from the queue?") },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmClear = false
                        viewModel.clear()
                    },
                ) { Text("Clear") }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("Cancel") } },
        )
    }
}

private const val QUEUE_ENTRY_TYPE = "queue-entry"
private const val SECTION_HEADER_TYPE = "section-header"

@Composable
internal fun QueueHeader(
    dropLabel: String?,
    hasEntries: Boolean,
    tools: @Composable () -> Unit,
    onSave: () -> Unit,
    upNextCount: Int,
    onJumpToCurrent: () -> Unit,
    endlessAutoplay: Boolean,
    onAutoplayChange: (Boolean) -> Unit,
    onClearUpNext: () -> Unit,
    onClearAll: () -> Unit,
    onClose: () -> Unit,
) {
    var menuOpen by remember { mutableStateOf(false) }
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(start = 16.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = dropLabel ?: "Queue",
            color = if (dropLabel == null) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.primary,
            style = if (dropLabel == null) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = if (dropLabel == null && hasEntries) Modifier else Modifier.weight(1f),
        )
        if (dropLabel == null && hasEntries) {
            Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) { tools() }
        }
        IconButton(onClick = { menuOpen = true }) {
            Icon(Icons.Filled.MoreVert, contentDescription = "Queue options")
        }
        MediaActionSheet(
            expanded = menuOpen,
            onDismiss = { menuOpen = false },
            title = "Queue options",
            placeholder = Icons.AutoMirrored.Filled.QueueMusic,
            headerContent = {
                MediaActionRow(
                    icon = Icons.Filled.AllInclusive,
                    label = "Endless autoplay",
                    closesSheet = false,
                    onClick = { onAutoplayChange(!endlessAutoplay) },
                    trailing = { FerrotuneSwitch(checked = endlessAutoplay, onCheckedChange = null) },
                )
            },
            actions = buildList {
                if (hasEntries) {
                    add(MediaAction("Jump to now playing", Icons.Filled.VerticalAlignCenter, onClick = onJumpToCurrent))
                    add(MediaAction("Save queue as playlist", Icons.AutoMirrored.Filled.PlaylistAdd, onClick = onSave))
                    if (upNextCount > 0) {
                        add(MediaAction("Clear up next ($upNextCount)", Icons.Filled.DeleteSweep, separatorBefore = true, onClick = onClearUpNext))
                    }
                    add(MediaAction("Clear all", Icons.Filled.Delete, separatorBefore = upNextCount == 0,
                        destructive = true, onClick = onClearAll))
                }
            },
        )
        IconButton(onClick = onClose) {
            Icon(Icons.Filled.Close, contentDescription = "Close queue")
        }
    }
}

/**
 * The playing track above the list (it isn't repeated below while the songs
 * before it are folded), with the transport and playback order controls.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun QueueNowPlaying(
    track: TrackInfo?,
    isPlaying: Boolean,
    sourceName: String?,
    player: PlayerUiState,
    onToggleShuffle: () -> Unit,
    onShuffleMode: () -> Unit,
    onPrevious: () -> Unit,
    onPlayPause: () -> Unit,
    onNext: () -> Unit,
    onCycleRepeat: () -> Unit,
    onLongPress: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    Column(modifier = Modifier.padding(horizontal = 16.dp)) {
        if (track != null) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .combinedClickable(onClick = {}, onLongClick = onLongPress)
                    .padding(vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                CoverArt(
                    model = inlineCoverModel(track.coverArtData) ?: track.coverArtUrl,
                    contentDescription = null,
                    seed = track.album.ifEmpty { track.title },
                    shape = RoundedCornerShape(6.dp),
                    modifier = Modifier.size(72.dp),
                )
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        NowPlayingBars(isAnimating = isPlaying, modifier = Modifier.size(12.dp))
                        Text(
                            text = sourceName?.let { "Playing from $it" } ?: "Now playing",
                            style = MaterialTheme.typography.labelMedium,
                            color = colors.primary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    Text(
                        text = track.title,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Text(
                        text = listOf(track.artist, track.album).filter { it.isNotBlank() }.joinToString(" · "),
                        style = MaterialTheme.typography.bodyMedium,
                        color = colors.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        TransportControls(
            state = player,
            compact = true,
            onShuffle = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onToggleShuffle()
            },
            onShuffleMode = onShuffleMode,
            onPrevious = onPrevious,
            onPlayPause = onPlayPause,
            onNext = onNext,
            onRepeat = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onCycleRepeat()
            },
        )
    }
}

/** Keep the toggle above the list so it stays in reach while scrolling. */
@Composable
internal fun QueueSectionToggle(label: String, detail: String, expanded: Boolean, onToggle: () -> Unit, icon: ImageVector = Icons.Filled.History) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClickLabel = if (expanded) "Collapse $label" else "Expand $label", onClick = onToggle)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = label,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            Text(
                text = detail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
        }
        Icon(
            if (expanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** Section heading: "Up next  3 songs · 11 min". */
@Composable
private fun QueueSectionHeader(label: String, detail: String?, modifier: Modifier = Modifier) {
    Row(
        modifier = modifier
            .fillMaxWidth()
            .padding(start = 8.dp, end = 8.dp, top = 14.dp, bottom = 6.dp),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
        )
        if (detail != null) {
            Text(
                text = detail,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
        }
    }
}

/** Where an up-next row sits in its block. */
internal enum class UpNextGroup { ONLY, FIRST, MIDDLE, LAST }

internal fun upNextGroupAt(index: Int, currentIndex: Int, upNextCount: Int): UpNextGroup? {
    if (index <= currentIndex || index > currentIndex + upNextCount) return null
    val first = index == currentIndex + 1
    val last = index == currentIndex + upNextCount
    return when {
        first && last -> UpNextGroup.ONLY
        first -> UpNextGroup.FIRST
        last -> UpNextGroup.LAST
        else -> UpNextGroup.MIDDLE
    }
}

private fun UpNextGroup.shape(): Shape = when (this) {
    UpNextGroup.ONLY -> RoundedCornerShape(8.dp)
    UpNextGroup.FIRST -> RoundedCornerShape(topStart = 8.dp, topEnd = 8.dp)
    UpNextGroup.MIDDLE -> RectangleShape
    UpNextGroup.LAST -> RoundedCornerShape(bottomStart = 8.dp, bottomEnd = 8.dp)
}

private fun UpNextGroup.bridgesGapBelow(): Boolean =
    this == UpNextGroup.FIRST || this == UpNextGroup.MIDDLE

/** Web queue row: card tile, now-playing bars, cover, title + "artist · album", duration, drag handle. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun QueueRow(
    entry: QueueEntry,
    isCurrent: Boolean,
    isPlaying: Boolean,
    downloaded: Boolean = false,
    isPlayed: Boolean = false,
    highlighted: Boolean = false,
    upNextGroup: UpNextGroup? = null,
    targetIndexAtPointer: ((Float) -> Int?)? = null,
    onPlay: () -> Unit,
    onLongPress: () -> Unit,
    onMove: (Int) -> Unit,
    /** Swiping the row left removes it; null disables the swipe. */
    onRemove: (() -> Unit)? = null,
    removing: Boolean = false,
    reorderState: ListReorderState<QueueEntry>? = null,
    preview: ReorderPreview? = reorderState?.preview,
    queueSize: Int = Int.MAX_VALUE,
    floating: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val reorder = reorderState ?: remember { ListReorderState<QueueEntry>() }
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(8.dp)
    val density = LocalDensity.current
    val slotPx = with(density) { (QueueRowHeight + QueueRowGap).toPx() }
    val gapPx = with(density) { QueueRowGap.toPx() }
    val dragging = preview?.entryId == entry.entryId
    // Up-next rows share one card: only its outer corners are rounded, and the
    // tint also fills the gap below every row but the last.
    val inUpNext = upNextGroup != null && !isCurrent && !floating
    val rowShape = if (inUpNext) upNextGroup.shape() else shape
    val upNextTint = colors.primary.copy(alpha = 0.07f)
    val held = dragging && !preview.settled
    // While held the row follows the finger; on release it springs into the
    // target slot. When the preview ends (the reloaded rows already sit in
    // their new slots) every row snaps to its layout position.
    val translation by animateFloatAsState(
        targetValue = if (dragging) preview.offsetY
            else (preview?.displacement(entry.position.toInt()) ?: 0) * slotPx,
        animationSpec = if (held || preview == null) snap() else spring(),
        label = "Queue insertion preview",
    )
    val move by rememberUpdatedState(onMove)
    val remove by rememberUpdatedState(onRemove ?: {})
    // Swipe-to-remove offset (px, ≤ 0).
    val swipe = remember(entry.entryId) { mutableFloatStateOf(0f) }
    val swiping by remember(swipe) { derivedStateOf { swipe.floatValue < 0f } }
    LaunchedEffect(removing) {
        if (!removing) swipe.floatValue = 0f
    }
    // Keep the held row composed while edge scrolling carries its slot off screen,
    // or the drag gesture would be cancelled.
    val pinnable = LocalPinnableContainer.current
    DisposableEffect(held, pinnable) {
        val handle = if (held) pinnable?.pin() else null
        onDispose { handle?.release() }
    }
    var handleCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    var rowCoordinates by remember { mutableStateOf<LayoutCoordinates?>(null) }
    val song = entry.song
    AnimatedVisibility(
        visible = !removing,
        enter = fadeIn(tween(110)),
        exit = shrinkVertically(tween(160), shrinkTowards = Alignment.Top) + fadeOut(tween(110)),
        modifier = modifier
            .fillMaxWidth()
            .zIndex(if (dragging) 1f else 0f)
            .graphicsLayer {
                translationY = translation
                alpha = when {
                    held -> 0f
                    isPlayed && !highlighted -> 0.55f
                    else -> 1f
                }
            },
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(QueueRowHeight)
                .onGloballyPositioned { rowCoordinates = it }
                .then(if (onRemove != null && !floating && !removing) Modifier.swipeToRemove(swipe) { remove() } else Modifier),
        ) {
        if (swiping) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .clip(rowShape)
                    .background(colors.errorContainer),
                contentAlignment = Alignment.CenterEnd,
            ) {
                Icon(
                    Icons.Filled.Delete,
                    contentDescription = null,
                    tint = colors.onErrorContainer,
                    modifier = Modifier.padding(end = 20.dp),
                )
            }
        }
        if (held) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .graphicsLayer { translationY = (preview.target - preview.from) * slotPx }
                    .background(colors.primary.copy(alpha = 0.08f), shape)
                    .border(1.dp, colors.primary.copy(alpha = 0.4f), shape),
            )
        }
        Row(
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    translationX = swipe.floatValue
                    shadowElevation = if (floating) 8.dp.toPx() else 0f
                }
                .drawBehind {
                    if (inUpNext && upNextGroup.bridgesGapBelow()) {
                        drawRect(
                            color = upNextTint,
                            topLeft = Offset(0f, size.height),
                            size = Size(size.width, gapPx),
                        )
                    }
                }
                .background(
                    when {
                        floating -> colors.surfaceContainerHigh
                        highlighted -> colors.primary.copy(alpha = 0.22f)
                        isCurrent -> colors.primary.copy(alpha = 0.1f)
                        inUpNext -> upNextTint
                        swiping -> colors.background
                        else -> Color.Transparent
                    },
                    rowShape,
                )
                .then(if (isCurrent) Modifier.border(1.dp, colors.primary.copy(alpha = 0.2f), shape) else Modifier),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            QueueTrackContent(
                title = song.title,
                artist = song.artist,
                album = song.album,
                cover = coverModel(song.coverArtData, song.coverArt, CoverSize.SMALL),
                durationSeconds = song.duration,
                isCurrent = isCurrent,
                isPlaying = isPlaying,
                downloaded = downloaded,
                onPlay = onPlay,
                onLongPress = onLongPress,
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
            Icon(
                imageVector = Icons.Filled.DragHandle,
                contentDescription = "Reorder ${song.title}",
                tint = colors.onSurfaceVariant.copy(alpha = 0.45f),
                modifier = Modifier
                    .size(44.dp)
                    .onGloballyPositioned { handleCoordinates = it }
                    .pointerInput(entry.entryId, entry.position, queueSize, slotPx) {
                        detectDragGesturesAfterLongPress(
                            onDragStart = { offset ->
                                reorder.start(entry.entryId, entry.position.toInt())
                                val handle = handleCoordinates?.takeIf { it.isAttached }
                                val row = rowCoordinates?.takeIf { it.isAttached }
                                if (handle != null && row != null) {
                                    reorder.grab(entry, handle.localToRoot(offset).y, row.positionInRoot().y)
                                }
                            },
                            onDrag = { change, amount ->
                                change.consume()
                                val pointerY = handleCoordinates
                                    ?.takeIf { it.isAttached }
                                    ?.localToRoot(change.position)?.y
                                val target = if (pointerY != null && !pointerY.isNaN()) {
                                    reorder.pointerY = pointerY
                                    targetIndexAtPointer?.invoke(pointerY)
                                } else {
                                    null
                                }
                                reorder.dragBy(amount.y, slotPx, queueSize, target)
                            },
                            onDragEnd = {
                                val slots = reorder.finish(slotPx)
                                if (slots != 0) move(slots)
                            },
                            onDragCancel = {
                                reorder.cancel()
                            },
                        )
                    }
                    .padding(12.dp),
            )
        }
        }
    }
}

/** Web `MoveToPositionDialog`: enter a 1-based queue position. */
@Composable
private fun MoveToPositionDialog(
    current: Int,
    max: Int,
    onDismiss: () -> Unit,
    onMove: (Int) -> Unit,
) {
    var text by remember { mutableStateOf(current.toString()) }
    val position = text.toIntOrNull()?.takeIf { it in 1..max }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Move to position") },
        text = {
            Column {
                Text(
                    text = "Position 1–$max",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(Modifier.height(8.dp))
                OutlinedTextField(
                    value = text,
                    onValueChange = { text = it.filter(Char::isDigit) },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { position?.let(onMove) }, enabled = position != null) { Text("Move") }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } },
    )
}

/**
 * Swipe left to remove: past 40% of the width, or with a fast flick, the row
 * collapses while [onRemove] runs, otherwise it springs back. A rightward drag
 * is left unconsumed so the panel's swipe-to-close still works over rows.
 */
private fun Modifier.swipeToRemove(offset: MutableFloatState, onRemove: () -> Unit): Modifier =
    pointerInput(offset) {
        val flingPx = 1_200.dp.toPx()
        coroutineScope {
            var settle: Job? = null
            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                var claimed = false
                val start = awaitHorizontalTouchSlopOrCancellation(down.id) { change, over ->
                    if (over < 0f || offset.floatValue < 0f) {
                        settle?.cancel()
                        change.consume()
                        claimed = true
                    }
                } ?: return@awaitEachGesture
                if (!claimed) return@awaitEachGesture
                val width = size.width.toFloat()
                val velocity = VelocityTracker()
                velocity.addPosition(start.uptimeMillis, start.position)
                val completed = horizontalDrag(start.id) { change ->
                    velocity.addPosition(change.uptimeMillis, change.position)
                    val next = (offset.floatValue + change.positionChange().x).coerceIn(-width, 0f)
                    offset.floatValue = next
                    change.consume()
                }
                val flung = velocity.calculateVelocity().x < -flingPx
                if (completed && (offset.floatValue < -width * 0.4f || flung)) {
                    onRemove()
                }
                // A collapsing row disposes this gesture and cancels the spring.
                // If removal failed before the next frame, still reset the offset.
                settle = launch {
                    animate(offset.floatValue, 0f, animationSpec = spring()) { value, _ ->
                        offset.floatValue = value.coerceAtMost(0f)
                    }
                }
            }
        }
    }

/** Shared song content. Search rows reveal the entry, regular rows hint at the play target. */
@Composable
internal fun QueueTrackContent(
    title: String,
    artist: String?,
    album: String?,
    cover: Any?,
    durationSeconds: Long?,
    isCurrent: Boolean,
    isPlaying: Boolean,
    onPlay: () -> Unit,
    modifier: Modifier = Modifier,
    downloaded: Boolean = false,
    onLongPress: (() -> Unit)? = null,
    onReveal: (() -> Unit)? = null,
    queueNumber: Int? = null,
) {
    val colors = MaterialTheme.colorScheme
    val hint = rememberPlayHintState()
    val haptics = LocalHapticFeedback.current
    val playNow: () -> Unit = {
        haptics.performHapticFeedback(HapticFeedbackType.Confirm)
        onPlay()
    }
    Row(
        modifier = modifier.combinedClickable(
            onClick = onReveal ?: hint::show,
            onClickLabel = if (onReveal != null) "Show in queue" else null,
            onLongClick = onLongPress,
            onDoubleClick = if (onReveal == null) playNow else null,
        ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxHeight()
                .playZone(hint, onPlay = playNow, onLongClick = onLongPress)
                .semantics { if (onReveal != null) contentDescription = "Play $title" }
                .padding(start = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (isCurrent) {
                NowPlayingBars(isAnimating = isPlaying, modifier = Modifier.width(20.dp))
            }
            Box(modifier = Modifier.size(40.dp)) {
                CoverArt(
                    model = cover,
                    contentDescription = null,
                    seed = album ?: title,
                    shape = RoundedCornerShape(4.dp),
                    modifier = Modifier.size(40.dp),
                )
                PlayHintOverlay(hint, shape = RoundedCornerShape(4.dp))
            }
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = if (isCurrent) colors.primary else colors.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = listOfNotNull(artist, album).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (downloaded) {
            Icon(Icons.Filled.DownloadDone, "Available offline", Modifier.size(16.dp), tint = colors.primary)
        }
        Column(horizontalAlignment = Alignment.End) {
            val label = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum")
            if (queueNumber != null) Text("#$queueNumber", style = label, color = colors.onSurfaceVariant)
            if (durationSeconds != null) {
                Text(formatClockDuration(durationSeconds * 1000), style = label, color = colors.onSurfaceVariant)
            }
        }
    }
}

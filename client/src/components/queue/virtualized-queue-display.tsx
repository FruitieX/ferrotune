import { Link } from "react-router-dom";
import {
  useState,
  useLayoutEffect,
  useRef,
  useEffect,
  forwardRef,
  useImperativeHandle,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  ListMusic,
  Play,
  Pause,
  MoreHorizontal,
  Loader2,
  GripVertical,
  ChevronRight,
  History,
  ListStart,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { queueHistory, queueRow } from "@/lib/queue/queue-history";
import { queueDropLabel } from "@/lib/queue/queue-move";
import { hapticTap } from "@/lib/utils/haptic";
import {
  endlessAutoplayAtom,
  playAutoplayAtom,
  serverQueueStateAtom,
  queueWindowAtom,
  isQueueLoadingAtom,
  isQueueOperationPendingAtom,
  isRestoringQueueAtom,
  fetchQueueRangeAtom,
  playAtIndexAtom,
  removeFromQueueAtom,
  moveInQueueAtom,
} from "@/lib/store/server-queue";
import { playbackStateAtom } from "@/lib/store/player";
import { useAudioEngine } from "@/lib/audio/hooks";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CoverImage } from "@/components/shared/cover-image";
import { NowPlayingBars } from "@/components/shared/now-playing-bars";
import {
  SongContextMenu,
  SongDropdownMenu,
} from "@/components/browse/song-context-menu";
import { MoveToPositionDialog } from "@/components/shared/move-to-position-dialog";
import { formatDuration } from "@/lib/utils/format";
import { useListReorder, type ListReorder } from "@/lib/hooks/use-list-reorder";
import type { QueueSongEntry } from "@/lib/api/types";

// Gated debug logging for queue virtualization diagnostics.
// Set to true to log container geometry, visible ranges, and fetch decisions.
const DEBUG_QUEUE_VIRTUALIZER = false;

function debugLog(message: string, ...args: unknown[]) {
  if (DEBUG_QUEUE_VIRTUALIZER) {
    console.debug(`[QueueVirtualizer] ${message}`, ...args);
  }
}

// Item height for virtualization (px)
const ITEM_HEIGHT = 56;
const HISTORY_HEADER_HEIGHT = 40;
// Section header (label + breathing room) rendered above the first row of a
// section, e.g. "Up next" and "Next from <playlist>".
const SECTION_HEADER_HEIGHT = 34;
// How many items before/after viewport to render
const OVERSCAN = 5;
// Buffer threshold - fetch more when within N items of edge
const FETCH_THRESHOLD = 10;
// Minimum batch size for fetching - always fetch at least this many items
const MIN_FETCH_BATCH_SIZE = 50;
// Debounce delay for fetch requests (ms) - prevents request spam during rapid scrolling
const FETCH_DEBOUNCE_MS = 100;

// Loading placeholder for unfetched items
function QueueItemPlaceholder() {
  return (
    <div
      className="flex items-center gap-3 p-2"
      style={{ height: ITEM_HEIGHT }}
    >
      <Skeleton className="w-10 h-10 rounded shrink-0" />
      <div className="flex-1 min-w-0 space-y-1.5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-3 w-24" />
      </div>
      <Skeleton className="w-10 h-4 shrink-0" />
    </div>
  );
}

/** Only mounted as the end of the virtual list comes into range. */
function AutoplayPreview({
  retry,
  expanded,
  toggle,
}: {
  retry?: () => void;
  expanded: boolean;
  toggle: () => void;
}) {
  const play = useSetAtom(playAutoplayAtom);
  const data = useAtomValue(queueWindowAtom)?.autoplay;
  const state = useAtomValue(serverQueueStateAtom);
  const enabled = useAtomValue(endlessAutoplayAtom);
  if (!enabled || state?.repeatMode !== "off") return null;
  return (
    <section aria-label="Endless autoplay" className="px-2 pb-3">
      <button
        type="button"
        className="flex items-center gap-1 w-full border-t border-border/50 px-3 py-2 text-xs font-semibold text-muted-foreground hover:text-foreground"
        aria-expanded={expanded}
        onClick={toggle}
      >
        <ChevronRight className={cn("size-3", expanded && "rotate-90")} />
        Endless autoplay
      </button>
      {expanded &&
        (!data && retry ? (
          <button type="button" className="px-3 py-2 text-sm" onClick={retry}>
            Suggestions unavailable · Retry
          </button>
        ) : !data?.length ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {!data ? "Finding suggestions…" : "No more suggestions"}
          </p>
        ) : (
          <ol className="space-y-1">
            {data.slice(0, 10).map((song, index) => (
              <li key={song.id}>
                <button
                  type="button"
                  aria-label={`Play ${song.title} by ${song.artist}`}
                  onClick={() =>
                    void play({
                      manual: true,
                      through: data.slice(0, index + 1).map((s) => s.id),
                    })
                  }
                  className="group flex w-full items-center gap-2 rounded-lg bg-card p-2 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <Play className="size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
                  <CoverImage
                    inlineData={song.coverArtData}
                    alt=""
                    colorSeed={song.album ?? undefined}
                    type="song"
                    size="sm"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{song.title}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {song.artist}
                    </p>
                  </div>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {formatDuration(song.duration)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
}

function QueueSectionHeader({ label }: { label: string }) {
  return (
    <div
      className="flex min-w-0 items-end border-t border-border/50 px-3 pb-1 pt-2"
      style={{ height: SECTION_HEADER_HEIGHT }}
    >
      <span className="truncate text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </span>
    </div>
  );
}

// Empty state when queue is empty
function QueueEmptyState() {
  return (
    <div className="flex-1 flex flex-col items-center justify-center p-6 text-center animate-in fade-in-0 zoom-in-95 duration-500">
      <div className="w-16 h-16 rounded-full bg-muted/50 border border-border/50 flex items-center justify-center mb-4 shadow-inner">
        <ListMusic className="w-8 h-8 text-muted-foreground/60" />
      </div>
      <h3 className="font-semibold mb-1 text-foreground/80">
        Your queue is empty
      </h3>
      <p className="text-sm text-muted-foreground">
        Add songs to start listening
      </p>
    </div>
  );
}

/** Where an up-next row sits in its block; the block is drawn as one card. */
type UpNextGroupPosition = "only" | "first" | "middle" | "last";

interface VirtualQueueItemProps {
  entry: QueueSongEntry;
  isCurrent: boolean;
  isPlaying: boolean;
  /** Already played; rendered dimmed above the current track. */
  isPlayed: boolean;
  totalCount: number;
  onPlay: () => void;
  onRemove: () => void;
  onTogglePlayPause: () => void;
  onMoveToPosition: (song: QueueSongEntry["song"], index: number) => void;
  onNavigate?: () => void;
  /** Set for rows in up next. */
  upNextGroup?: UpNextGroupPosition | null;
  /** Drag handle props; omitted for rows that can't be moved. */
  dragHandleProps?: ReturnType<ListReorder["handleProps"]>;
  isDragging?: boolean;
}

/** Floating copy of a queue row that follows the pointer while dragging. */
function QueueGhostRow({ entry }: { entry: QueueSongEntry }) {
  const song = entry.song;
  return (
    <div
      className="flex items-center gap-2 p-2"
      style={{ height: ITEM_HEIGHT }}
    >
      <GripVertical className="w-4 h-4 shrink-0 text-muted-foreground" />
      <CoverImage
        inlineData={song.coverArtData}
        alt={song.title}
        colorSeed={song.album ?? undefined}
        type="song"
        size="sm"
        lazy={false}
      />
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium truncate">{song.title}</p>
        <p className="text-xs text-muted-foreground truncate">{song.artist}</p>
      </div>
    </div>
  );
}

/**
 * Memoized queue item component to prevent unnecessary re-renders.
 * Only re-renders when its specific props change.
 */
function VirtualQueueItem({
  entry,
  isCurrent,
  isPlaying,
  isPlayed,
  totalCount: _totalCount,
  onPlay,
  onRemove,
  onTogglePlayPause,
  onMoveToPosition,
  onNavigate,
  upNextGroup,
  dragHandleProps,
  isDragging = false,
}: VirtualQueueItemProps) {
  const song = entry.song;
  const coverButtonLabel =
    isCurrent && isPlaying ? `Pause ${song.title}` : `Play ${song.title}`;

  return (
    <SongContextMenu
      song={song}
      songIndex={entry.position}
      hideQueueActions={isCurrent}
      showRemoveFromQueue={!isCurrent}
      onRemoveFromQueue={onRemove}
      showMoveToPosition
      onMoveToPosition={onMoveToPosition}
      moveToPositionLabel="Move to Position"
      onNavigate={onNavigate}
    >
      <div
        data-testid="queue-item"
        data-queue-position={entry.position}
        data-origin={upNextGroup ? "upNext" : "source"}
        data-reorder-row
        data-reorder-index={entry.position}
        data-current={isCurrent ? "true" : undefined}
        className={cn(
          "flex items-center gap-2 p-2 group touch-manipulation transition-[background-color,scale] active:scale-[0.995]",
          isCurrent
            ? "rounded-lg bg-primary/10 border border-primary/20 active:bg-primary/15"
            : upNextGroup
              ? "bg-primary/5 hover:bg-primary/10 active:bg-primary/15"
              : "rounded-lg bg-card hover:bg-muted/50 active:bg-muted/70",
          // Up-next rows share one card: only its outer corners are rounded.
          (upNextGroup === "only" || upNextGroup === "first") && "rounded-t-lg",
          (upNextGroup === "only" || upNextGroup === "last") && "rounded-b-lg",
          isPlayed && "opacity-55",
          isDragging && "opacity-40",
        )}
        style={{ height: ITEM_HEIGHT }}
      >
        {/* Drag handle; hidden while a move is in flight but keeps its column */}
        <button
          type="button"
          aria-label={`Reorder ${song.title}`}
          title="Drag to reorder"
          className={cn(
            "shrink-0 -ml-1 flex h-8 w-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60",
            !dragHandleProps && "invisible",
          )}
          {...dragHandleProps}
        >
          <GripVertical className="w-4 h-4" />
        </button>
        {/* Now playing indicator for current track */}
        {isCurrent && (
          <div className="shrink-0 w-5">
            <NowPlayingBars isAnimating={isPlaying} />
          </div>
        )}

        {/* Cover art with play button */}
        <div
          className="group/cover relative shrink-0 cursor-pointer touch-feedback active:brightness-75"
          onClick={() => {
            hapticTap();
            if (isCurrent) {
              onTogglePlayPause();
            } else {
              onPlay();
            }
          }}
        >
          <CoverImage
            inlineData={song.coverArtData}
            alt={song.title}
            colorSeed={song.album ?? undefined}
            type="song"
            size="sm"
            lazy={false}
          />
          <button
            type="button"
            data-media-primary
            aria-label={coverButtonLabel}
            className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 group-hover/cover:opacity-100 focus-visible:opacity-100 active:opacity-100 active:bg-black/60 transition-opacity rounded cursor-pointer"
            onClick={(event) => {
              event.stopPropagation();
              hapticTap();

              if (isCurrent) {
                onTogglePlayPause();
                return;
              }

              onPlay();
            }}
          >
            {isCurrent && isPlaying ? (
              <Pause className="w-4 h-4 text-white" />
            ) : (
              <Play className="w-4 h-4 ml-0.5 text-white" />
            )}
          </button>
        </div>

        {/* Track info */}
        <div className="flex-1 min-w-0">
          <p
            className={cn(
              "text-sm font-medium truncate",
              isCurrent && "text-primary",
            )}
          >
            {song.title}
          </p>
          <p className="text-xs text-muted-foreground truncate">
            <Link
              to={`/library/artists/details?id=${song.artistId}`}
              className="hover:underline hover:text-foreground transition-colors"
              onClick={(e) => {
                e.stopPropagation();
                onNavigate?.();
              }}
            >
              {song.artist}
            </Link>
            {song.album && (
              <>
                {" · "}
                <Link
                  to={`/library/albums/details?id=${song.albumId}&songId=${song.id}`}
                  className="hover:underline hover:text-foreground transition-colors"
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigate?.();
                  }}
                >
                  {song.album}
                </Link>
              </>
            )}
          </p>
        </div>

        {/* Actions */}
        <SongDropdownMenu
          song={song}
          songIndex={entry.position}
          hideQueueActions={isCurrent}
          showRemoveFromQueue={!isCurrent}
          onRemoveFromQueue={onRemove}
          showMoveToPosition
          onMoveToPosition={onMoveToPosition}
          moveToPositionLabel="Move to Position"
          onNavigate={onNavigate}
          trigger={
            <Button
              aria-label="More options"
              variant="ghost"
              size="sm"
              className="h-7 w-7 p-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 text-muted-foreground shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              <MoreHorizontal className="w-4 h-4" />
            </Button>
          }
        />

        {/* Duration */}
        <span className="text-xs text-muted-foreground tabular-nums shrink-0">
          {formatDuration(song.duration)}
        </span>
      </div>
    </SongContextMenu>
  );
}

interface VirtualizedQueueDisplayProps {
  variant?: "mobile" | "desktop";
  suspendWork?: boolean;
  /** Called when user navigates away via a link (for closing fullscreen etc.) */
  onNavigate?: () => void;
}

/** Handle exposed by VirtualizedQueueDisplay for imperative control */
export interface VirtualizedQueueDisplayHandle {
  scrollToNowPlaying: (behavior?: "auto" | "smooth") => void;
  stopScrollInertia: () => void;
}

/**
 * Virtualized queue display using server-side queue state.
 * Fetches song windows on demand as user scrolls.
 *
 * Performance optimizations:
 * - songsByPosition Map is memoized to prevent recreation on every render
 * - VirtualQueueItem stays small and receives only the row-specific props
 * - Server-side range fetching keeps large queues sparse in the client
 */
export const VirtualizedQueueDisplay = forwardRef<
  VirtualizedQueueDisplayHandle,
  VirtualizedQueueDisplayProps
>(function VirtualizedQueueDisplay(
  { variant: _variant = "desktop", suspendWork = false, onNavigate },
  ref,
) {
  const parentRef = useRef<HTMLDivElement>(null);

  const queueState = useAtomValue(serverQueueStateAtom);
  const queueWindow = useAtomValue(queueWindowAtom);
  const isLoading = useAtomValue(isQueueLoadingAtom);
  const isPending = useAtomValue(isQueueOperationPendingAtom);
  const isRestoring = useAtomValue(isRestoringQueueAtom);
  const playbackState = useAtomValue(playbackStateAtom);

  const fetchQueueRange = useSetAtom(fetchQueueRangeAtom);
  const playAtIndex = useSetAtom(playAtIndexAtom);
  const removeFromQueue = useSetAtom(removeFromQueueAtom);
  const moveInQueue = useSetAtom(moveInQueueAtom);

  const { togglePlayPause } = useAudioEngine();

  // Move to position dialog state
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [moveDialogEntry, setMoveDialogEntry] = useState<QueueSongEntry | null>(
    null,
  );

  // Track previous current index to detect track changes
  const prevCurrentIndexRef = useRef<number | null>(null);
  // Track previous queue instanceId to detect new queue instances
  const prevQueueInstanceIdRef = useRef<string | null>(null);
  // AbortController for cancelling pending fetch requests
  const fetchAbortControllerRef = useRef<AbortController | null>(null);

  const totalCount = queueState?.totalCount ?? 0;
  const currentIndex = queueState?.currentIndex ?? 0;
  const nextFromLabel = queueState?.source?.name
    ? `Next from ${queueState.source.name}`
    : "Next from queue";
  const queueInstanceId = queueState?.source?.instanceId ?? null;

  // The display is keyed by queue instance. Keep short histories visible,
  // but open long queues with both controls in reach above the playing track.
  const [folds, setFolds] = useState({
    earlier: currentIndex > OVERSCAN,
    played: currentIndex > OVERSCAN,
  });
  const historyStart = queueState?.historyStart ?? currentIndex;
  const history = queueHistory(
    currentIndex,
    historyStart,
    folds.earlier,
    folds.played,
  );
  const { currentRow, gap, hidden, headerCount } = history;
  const visibleCount = totalCount - hidden + headerCount;
  const openingRow = currentRow - headerCount <= OVERSCAN ? 0 : currentRow;
  const openingOffset = openingRow
    ? (currentRow - headerCount) * ITEM_HEIGHT +
      headerCount * HISTORY_HEADER_HEIGHT
    : 0;
  const [autoplayExpanded, setAutoplayExpanded] = useState(true);
  const reveal = useRef<"earlier" | "played" | null>(null);

  // Reset the initial scroll offset whenever the queue instance changes so
  // an old offset doesn't outlive a new queue.
  const initialScrollOffsetRef = useRef<number | null>(null);
  const lastQueueInstanceIdRef = useRef<string | null>(null);
  if (
    initialScrollOffsetRef.current === null ||
    lastQueueInstanceIdRef.current !== queueInstanceId
  ) {
    lastQueueInstanceIdRef.current = queueInstanceId;
    initialScrollOffsetRef.current = openingOffset;
  }

  // Memoize the songs array reference for stable dependencies
  const songs = queueWindow?.songs;
  const autoplay = useAtomValue(endlessAutoplayAtom);
  // A queue loaded before opt-in may have its final rows but no suggestions.
  const [failedTail, setFailedTail] = useState<string | null>(null);
  const needsTail =
    !failedTail &&
    autoplay &&
    queueState?.repeatMode === "off" &&
    !queueWindow?.autoplay;

  // Create a map of loaded songs by position for O(1) lookup
  // Store in a ref so it can be accessed in effects without being a dependency
  const songsByPositionRef = useRef(new Map<number, QueueSongEntry>());

  // Update the map when songs change
  useEffect(() => {
    const map = new Map<number, QueueSongEntry>();
    if (songs) {
      for (const entry of songs) {
        map.set(entry.position, entry);
      }
    }
    songsByPositionRef.current = map;
  }, [songs]);

  // Also create a render-time map for use in rendering (not effects)
  const songsByPosition = (() => {
    const map = new Map<number, QueueSongEntry>();
    if (songs) {
      for (const entry of songs) {
        map.set(entry.position, entry);
      }
    }
    return map;
  })();

  // Section boundaries in display order. Up next is always the block right
  // after the current track (the server moves an up-next song into the
  // source list once it plays), so sections follow from positions alone.
  // Rows above the current track are history.
  const upNextCount = queueState?.upNextCount ?? 0;
  const upNextStart = upNextCount > 0 ? currentIndex + 1 : null;
  const sourceStart = upNextCount > 0 ? currentIndex + 1 + upNextCount : null;
  const sectionLabelAtPosition = (position: number): string | null => {
    if (upNextStart === position) return "Up next";
    if (sourceStart === position) return nextFromLabel;
    return null;
  };
  const upNextGroupAt = (position: number): UpNextGroupPosition | null => {
    if (position <= currentIndex || position > currentIndex + upNextCount) {
      return null;
    }
    const first = position === currentIndex + 1;
    const last = position === currentIndex + upNextCount;
    if (first && last) return "only";
    if (first) return "first";
    if (last) return "last";
    return "middle";
  };
  // Virtualizer setup
  const virtualizer = useVirtualizer({
    count: visibleCount,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => {
      const row = queueRow(index, history);
      if (typeof row !== "number") return HISTORY_HEADER_HEIGHT;
      return (
        ITEM_HEIGHT + (sectionLabelAtPosition(row) ? SECTION_HEADER_HEIGHT : 0)
      );
    },
    initialOffset: initialScrollOffsetRef.current,
    overscan: OVERSCAN,
  });

  // Section boundaries change the measured heights, so re-measure when they
  // move (e.g. after an add or when the current track changes).
  useLayoutEffect(() => {
    virtualizer.measure();
    const section = reveal.current;
    if (section) {
      reveal.current = null;
      const row = section === "earlier" ? 0 : history.playedHeader;
      if (row >= 0) virtualizer.scrollToIndex(row, { align: "start" });
    }
  }, [
    upNextStart,
    sourceStart,
    virtualizer,
    history.playedHeader,
    currentRow,
    headerCount,
    folds,
  ]);

  // Observe scroll container size changes and force the virtualizer to
  // re-measure. This is critical because the queue is rendered inside
  // motion-animated shells (sidebar width animation, mobile sheet slide-in)
  // whose geometry is transient when the virtualizer first computes ranges.
  useEffect(() => {
    const element = parentRef.current;
    if (!element) return;

    const resizeObserver = new ResizeObserver(() => {
      virtualizer.measure();
    });
    resizeObserver.observe(element);
    return () => resizeObserver.disconnect();
  }, [virtualizer]);

  const virtualItems = virtualizer.getVirtualItems();

  // Track which ranges we've fetched to avoid duplicate requests
  const fetchedRangesRef = useRef<Set<string>>(new Set());
  const isFetchingRef = useRef(false);

  // Track previous suspendWork state so we can trigger a fetch immediately
  // when the sheet/sidebar finishes its open animation.
  const prevSuspendWorkRef = useRef(suspendWork);

  // Memoize the first and last visible indices to stabilize callback dependencies
  const firstVisible = virtualItems[0]?.index ?? 0;
  const lastVisible = virtualItems[virtualItems.length - 1]?.index ?? 0;

  // Expose imperative handle
  useImperativeHandle(
    ref,
    () => ({
      scrollToNowPlaying: (behavior: "auto" | "smooth" = "smooth") => {
        if (totalCount === 0) return;
        virtualizer.scrollToIndex(openingRow, { align: "start", behavior });
      },
      stopScrollInertia: () => {
        const element = virtualizer.scrollElement;
        if (!element) return;
        // Re-applying the current scroll offset forces the browser to stop
        // any inertial scrolling on Android WebView.
        element.scrollTo({ top: element.scrollTop, behavior: "auto" });
      },
    }),
    [totalCount, virtualizer, openingRow],
  );

  // Auto-scroll to now playing when track changes
  // Only scroll if:
  // 1. Now playing is currently visible in the scroll area
  // 2. Now playing is in the bottom 25% of the visible area
  // If scrolling, bring now playing to the middle of the viewport
  useEffect(() => {
    if (suspendWork) return;

    // Skip during queue restoration (page load)
    if (isRestoring) return;

    // Skip on initial mount
    if (prevCurrentIndexRef.current === null) {
      prevCurrentIndexRef.current = currentIndex;
      return;
    }

    // Track changed
    if (prevCurrentIndexRef.current !== currentIndex) {
      prevCurrentIndexRef.current = currentIndex;

      // Use the virtualizer's visible range so section headers (variable
      // heights) do not skew the visibility math.
      const visibleItems = virtualizer.getVirtualItems();
      if (visibleItems.length === 0) return;

      const firstVisibleIndex = visibleItems[0].index;
      const lastVisibleIndex = visibleItems[visibleItems.length - 1].index;
      const visibleItemCount = lastVisibleIndex - firstVisibleIndex + 1;

      // Check if now playing is currently visible
      const isVisible =
        currentRow >= firstVisibleIndex && currentRow <= lastVisibleIndex;

      // Calculate the 75% threshold position (bottom 25% triggers scroll)
      const threshold = 0.75;
      const thresholdIndex =
        firstVisibleIndex + Math.floor(visibleItemCount * threshold);

      // Check if now playing is in the bottom 25% of visible area
      const isInBottomQuarter = currentRow > thresholdIndex;

      // Only scroll if now playing is visible
      if (isVisible && isInBottomQuarter) {
        // Scroll to bring now playing to the middle of the viewport
        virtualizer.scrollToIndex(currentRow, {
          align: "center",
          behavior: "auto",
        });
      }
      // If not visible, don't scroll (user scrolled elsewhere)
    }
  }, [
    currentIndex,
    currentRow,
    isRestoring,
    suspendWork,
    virtualizer,
    upNextCount,
  ]);

  // When a new queue starts (detected by instanceId changing), reset state
  // The instanceId field uniquely identifies each queue instance on the server (UUID)
  useEffect(() => {
    if (suspendWork) return;

    // Skip during queue restoration (page load)
    if (isRestoring) return;

    // Get the queue's instance ID (unique identifier for this queue instance)
    const currentInstanceId = queueState?.source?.instanceId ?? null;

    // Skip on initial mount
    if (prevQueueInstanceIdRef.current === null) {
      prevQueueInstanceIdRef.current = currentInstanceId;
      return;
    }

    // Queue instance changed - a new queue was started
    if (
      prevQueueInstanceIdRef.current !== currentInstanceId &&
      currentInstanceId
    ) {
      prevQueueInstanceIdRef.current = currentInstanceId;

      // Abort any pending fetch requests
      if (fetchAbortControllerRef.current) {
        fetchAbortControllerRef.current.abort();
        fetchAbortControllerRef.current = null;
      }

      // Clear fetched ranges since we have a new queue
      fetchedRangesRef.current.clear();
      isFetchingRef.current = false;
      prevSuspendWorkRef.current = false;

      // Reset initial scroll offset for the new queue
      initialScrollOffsetRef.current = openingOffset;

      // Scroll to the current track position using virtualizer API
      // This ensures the virtualizer properly updates its internal state
      requestAnimationFrame(() => {
        virtualizer.scrollToIndex(openingRow, {
          align: "start",
          behavior: "auto",
        });
      });
    }
  }, [
    queueState?.source?.instanceId,
    isRestoring,
    virtualizer,
    openingRow,
    openingOffset,
    suspendWork,
  ]);

  // Check for more data to fetch when scroll position changes
  // Uses debouncing to prevent request spam during rapid scrolling
  // In-flight requests are allowed to complete - only aborted when queue source changes
  useEffect(() => {
    if (suspendWork) return;
    if (totalCount === 0) return;

    const justResumedFromSuspend = prevSuspendWorkRef.current === true;
    prevSuspendWorkRef.current = suspendWork;

    const containerHeight = parentRef.current?.clientHeight ?? 0;
    debugLog("fetch effect check", {
      firstVisible,
      lastVisible,
      virtualItems: virtualItems.length,
      containerHeight,
      loadedSongs: songsByPositionRef.current.size,
      isFetching: isFetchingRef.current,
      suspendWork,
      justResumedFromSuspend,
    });

    // If the virtualizer hasn't produced any visible items yet, the scroll
    // container's geometry was probably still zero/transient. Re-measure and
    // schedule another check instead of trying to fetch nothing.
    if (virtualItems.length === 0 || containerHeight === 0) {
      const rafId = requestAnimationFrame(() => {
        virtualizer.measure();
        debugLog("remeasure after empty visible range");
      });
      return () => cancelAnimationFrame(rafId);
    }

    // Debounce the fetch to avoid spamming requests during rapid scrolling
    const debounceTimeout = setTimeout(async () => {
      // Don't start a new fetch if one is already in progress
      if (isFetchingRef.current) return;

      // Read from ref to get current loaded songs (not stale closure value)
      const currentSongsByPosition = songsByPositionRef.current;

      // Find gaps in the loaded data within the visible + threshold range.
      // We fetch if *any* visible-or-nearby position is unloaded so that
      // holes in the middle of the viewport are also covered.
      const checkStart = Math.max(0, firstVisible - FETCH_THRESHOLD);
      const checkEnd = Math.min(
        visibleCount - 1,
        lastVisible + FETCH_THRESHOLD,
      );

      let fetchStart = -1;

      for (let i = checkStart; i <= checkEnd; i++) {
        const position = queueRow(i, history);
        if (typeof position !== "number") continue;
        if (
          !currentSongsByPosition.has(position) ||
          (position === totalCount - 1 && needsTail)
        ) {
          fetchStart = position;
          break;
        }
      }

      // If we found a gap, fetch a reasonable batch starting from there
      if (fetchStart !== -1) {
        // Expand the fetch range to be at least MIN_FETCH_BATCH_SIZE items
        // Center the batch around the visible area for smoother scrolling
        const batchSize = Math.max(
          MIN_FETCH_BATCH_SIZE,
          lastVisible - firstVisible + FETCH_THRESHOLD * 2,
        );
        const adjustedStart = Math.max(
          0,
          fetchStart - Math.floor(batchSize / 4),
        );
        const adjustedEnd = Math.min(
          totalCount - 1,
          adjustedStart + batchSize - 1,
        );

        const rangeKey =
          (needsTail ? "autoplay:" : "") + `${adjustedStart}-${adjustedEnd}`;
        if (!fetchedRangesRef.current.has(rangeKey)) {
          debugLog("fetching range", { adjustedStart, adjustedEnd });
          fetchedRangesRef.current.add(rangeKey);
          isFetchingRef.current = true;

          // Create a new AbortController for this fetch
          const abortController = new AbortController();
          fetchAbortControllerRef.current = abortController;

          try {
            const page = await fetchQueueRange({
              offset: adjustedStart,
              limit: adjustedEnd - adjustedStart + 1,
              signal: abortController.signal,
            });
            if (
              needsTail &&
              adjustedEnd === totalCount - 1 &&
              !page?.autoplay &&
              !abortController.signal.aborted
            ) {
              setFailedTail(rangeKey);
            }
          } catch (error) {
            // If aborted, remove from fetched ranges so it can be retried
            if (error instanceof DOMException && error.name === "AbortError") {
              fetchedRangesRef.current.delete(rangeKey);
            }
          } finally {
            // Only clear if this is still the current controller
            if (fetchAbortControllerRef.current === abortController) {
              fetchAbortControllerRef.current = null;
            }
            isFetchingRef.current = false;
          }
        }
      }
    }, FETCH_DEBOUNCE_MS);

    // Cleanup: only clear debounce timeout on scroll change
    // Don't abort in-flight requests - let them complete
    // Requests are only aborted when queue source changes (handled in separate effect)
    return () => {
      clearTimeout(debounceTimeout);
    };
    // Include songs in deps so effect re-evaluates after new data loads,
    // picking up any remaining gaps that weren't covered by the previous fetch
  }, [
    firstVisible,
    lastVisible,
    history,
    totalCount,
    fetchQueueRange,
    songs,
    needsTail,
    suspendWork,
    visibleCount,
    virtualItems.length,
    virtualizer,
  ]);

  // Safety net: if the panel opens and visible rows are still placeholders
  // after a short grace period, force a remeasure and targeted fetch. This
  // catches intermittent race conditions where the virtualizer computed an
  // empty range before the animated shell had nonzero dimensions.
  useEffect(() => {
    if (suspendWork) return;
    if (totalCount === 0) return;

    const timeoutId = setTimeout(() => {
      if (isFetchingRef.current) return;

      const currentSongsByPosition = songsByPositionRef.current;
      let firstMissingInViewport = -1;
      let lastMissingInViewport = -1;

      for (let i = firstVisible; i <= lastVisible; i++) {
        const position = queueRow(i, history);
        if (typeof position !== "number") continue;
        // Never request an entire folded section between two visible rows.
        if (
          firstMissingInViewport !== -1 &&
          position > firstMissingInViewport + MIN_FETCH_BATCH_SIZE
        )
          break;
        if (!currentSongsByPosition.has(position)) {
          if (firstMissingInViewport === -1) firstMissingInViewport = position;
          lastMissingInViewport = position;
        }
      }

      if (firstMissingInViewport !== -1) {
        debugLog("nudge fallback fetching visible range", {
          firstMissingInViewport,
          lastMissingInViewport,
        });
        virtualizer.measure();
        const adjustedStart = Math.max(0, firstMissingInViewport - 5);
        const adjustedEnd = Math.min(totalCount - 1, lastMissingInViewport + 5);
        const rangeKey = `${adjustedStart}-${adjustedEnd}`;
        if (!fetchedRangesRef.current.has(rangeKey)) {
          fetchedRangesRef.current.add(rangeKey);
          isFetchingRef.current = true;
          fetchQueueRange({
            offset: adjustedStart,
            limit: adjustedEnd - adjustedStart + 1,
          })
            .catch(() => {
              fetchedRangesRef.current.delete(rangeKey);
            })
            .finally(() => {
              isFetchingRef.current = false;
            });
        }
      }
    }, 400);

    return () => clearTimeout(timeoutId);
  }, [
    firstVisible,
    lastVisible,
    history,
    totalCount,
    fetchQueueRange,
    suspendWork,
    virtualizer,
  ]);

  // Reset fetched ranges when shuffle state changes
  // Note: queue source changes are handled in the source change effect above
  useEffect(() => {
    fetchedRangesRef.current.clear();
  }, [queueState?.isShuffled]);

  // Handle move to position
  const handleMoveToPosition = (
    _song: QueueSongEntry["song"],
    index: number,
  ) => {
    // Find the entry by position
    const entry = songsByPosition.get(index);
    if (!entry) return;
    setMoveDialogEntry(entry);
    setMoveDialogOpen(true);
  };

  const handleMove = async (newPosition: number) => {
    if (!moveDialogEntry) return;
    await moveInQueue({
      fromPosition: moveDialogEntry.position,
      toPosition: newPosition,
    });
  };

  // Drag to reorder: positions are queue indexes, and moves are applied
  // optimistically by moveInQueueAtom so drops never snap back.
  const reorder = useListReorder({
    count: totalCount,
    getScrollElement: () => parentRef.current,
    isValidTarget: (_, to) => to < gap || to >= gap + hidden,
    dropLabel: (from, to) =>
      queueDropLabel(from, to, currentIndex, upNextCount),
    onReorder: (fromPosition, toPosition) => {
      hapticTap();
      void moveInQueue({ fromPosition, toPosition });
    },
    renderGhost: (index) => {
      const entry = songsByPosition.get(index);
      return entry ? <QueueGhostRow entry={entry} /> : null;
    },
  });

  // Show loading state
  if (isLoading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Show empty state
  if (totalCount === 0) {
    return <QueueEmptyState />;
  }

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Virtualized list - touch-pan-y allows horizontal swipes to close mobile sheet */}
      <div
        data-media-list="rows"
        ref={parentRef}
        className="flex-1 overflow-auto touch-pan-y"
      >
        <div
          className="relative px-2"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualItems.map((virtualItem) => {
            const position = queueRow(virtualItem.index, history);
            const style = {
              height: virtualItem.size,
              transform: `translateY(${virtualItem.start}px)`,
            };
            if (typeof position !== "number") {
              const section = position;
              const expanded = !folds[section];
              const Icon = section === "earlier" ? ListStart : History;
              const label = section === "earlier" ? "Earlier" : "Played";
              return (
                <button
                  key={section}
                  type="button"
                  aria-expanded={expanded}
                  aria-label={`${label} (${history[section]})`}
                  className="absolute inset-x-2 top-0 flex items-center gap-2 rounded-lg px-2 text-sm font-semibold hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  style={style}
                  onClick={() => {
                    reveal.current = section;
                    setFolds((prev) => ({
                      ...prev,
                      [section]: !prev[section],
                    }));
                  }}
                >
                  <Icon className="size-4 text-muted-foreground" />
                  {label}
                  <span className="text-xs font-normal tabular-nums text-muted-foreground">
                    {history[section]}{" "}
                    {history[section] === 1 ? "track" : "tracks"}
                  </span>
                  <ChevronRight
                    className={cn(
                      "ml-auto size-4 text-muted-foreground",
                      expanded && "rotate-90",
                    )}
                  />
                </button>
              );
            }
            const entry = songsByPosition.get(position);
            const isCurrent = position === currentIndex;
            const isPlayed =
              position >= historyStart && position < currentIndex;
            const sectionLabel = sectionLabelAtPosition(position);
            // Use entry_id as key for stable React reconciliation (allows same song multiple times)
            const itemKey = entry ? entry.entryId : `placeholder-${position}`;

            return (
              <div
                key={itemKey}
                className="absolute left-0 right-0 px-2"
                style={style}
              >
                {sectionLabel && <QueueSectionHeader label={sectionLabel} />}
                {entry ? (
                  <VirtualQueueItem
                    entry={entry}
                    isCurrent={isCurrent && playbackState !== "ended"}
                    isPlaying={isCurrent && playbackState === "playing"}
                    isPlayed={isPlayed}
                    totalCount={totalCount}
                    onPlay={() => playAtIndex(position)}
                    onRemove={() => {
                      hapticTap();
                      removeFromQueue(position);
                    }}
                    onTogglePlayPause={togglePlayPause}
                    onMoveToPosition={handleMoveToPosition}
                    onNavigate={onNavigate}
                    upNextGroup={upNextGroupAt(position)}
                    dragHandleProps={
                      isPending ? undefined : reorder.handleProps(position)
                    }
                    isDragging={reorder.draggingIndex === position}
                  />
                ) : (
                  <QueueItemPlaceholder />
                )}
              </div>
            );
          })}
        </div>
        {virtualItems.at(-1)?.index === visibleCount - 1 && (
          <AutoplayPreview
            retry={
              failedTail
                ? () => {
                    fetchedRangesRef.current.delete(failedTail);
                    setFailedTail(null);
                  }
                : undefined
            }
            expanded={autoplayExpanded}
            toggle={() => setAutoplayExpanded((v) => !v)}
          />
        )}
      </div>

      {reorder.overlay}

      {/* Move to position dialog */}
      {moveDialogEntry && (
        <MoveToPositionDialog
          open={moveDialogOpen}
          onOpenChange={setMoveDialogOpen}
          currentPosition={moveDialogEntry.position}
          totalCount={totalCount}
          itemName={moveDialogEntry.song.title}
          onMove={handleMove}
        />
      )}
    </div>
  );
});

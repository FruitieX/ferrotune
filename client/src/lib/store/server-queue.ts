/**
 * Server-Side Queue Store
 *
 * This module manages the playback queue using server-side state.
 * The server is the source of truth for:
 * - Queue contents and order
 * - Current position
 * - Shuffle state and indices
 * - Repeat mode
 *
 * The client fetches windows of songs around the current position
 * for virtualized rendering.
 */

import { atom, type Atom, type Getter, type Setter } from "jotai";
import { atomWithServerStorage } from "./server-storage";
import { toast } from "sonner";
import type {
  Song,
  QueueSourceInfo,
  QueueWindow,
  GetQueueResponse,
  StartQueueResponse,
} from "@/lib/api/types";
import {
  getClient,
  getClientName,
  type FerrotuneClient,
} from "@/lib/api/client";
import { skipNext } from "@/lib/queue/skip-next";
import { queueMoveResult } from "@/lib/queue/queue-move";
import { isOfflineModeAtom } from "@/lib/store/offline";

import {
  effectiveSessionIdAtom,
  isAudioOwnerAtom,
  isRemoteControllingAtom,
  clientIdAtom,
  ownerClientIdAtom,
  ownerClientNameAtom,
  remotePlaybackStateAtom,
  selfTakeoverPending,
  waitForSessionReady,
} from "./session";
import {
  bufferedAtom,
  currentTimeAtom,
  durationAtom,
  playbackStateAtom,
} from "./player";

// Module-level signal: position in milliseconds to seek to when starting
// playback (e.g. after session takeover). Read and consumed by the audio
// engine so playback resumes where the previous owner left off.
let _pendingPlaybackPositionMs = 0;
export const pendingPlaybackPositionMs = {
  get value() {
    return _pendingPlaybackPositionMs;
  },
  set value(v: number) {
    _pendingPlaybackPositionMs = v;
  },
};

// ============================================================================
// Types
// ============================================================================

export type QueueSourceType =
  | "library"
  | "album"
  | "artist"
  | "playlist"
  | "smartPlaylist"
  | "genre"
  | "search"
  | "favorites"
  | "history"
  | "directory"
  | "directoryFlat"
  | "songRadio"
  | "artistRadio"
  | "albumRadio"
  | "dailyRadio"
  | "albumList"
  | "continueListening"
  | "forgottenFavorites"
  | "mostPlayedRecently"
  | "rediscover"
  | "mostLiked"
  | "similarTracks"
  | "other";

export interface QueueSourceReference {
  sourceType: QueueSourceType;
  sourceId?: string;
  /** Filters applied when the server materializes this source. */
  filters?: Record<string, unknown>;
  /** Sort applied when the server materializes this source. */
  sort?: Record<string, unknown>;
}

export type RepeatMode = "off" | "all" | "one";

// Queue state from server
export interface ServerQueueState {
  totalCount: number;
  /** Number of songs in up next: the rows right after the current track. */
  upNextCount: number;
  historyStart: number;
  currentIndex: number;
  positionMs: number;
  isShuffled: boolean;
  repeatMode: RepeatMode;
  source: QueueSourceInfo;
}

function getWindowSongIdAtPosition(
  window: QueueWindow,
  position: number,
): string | null {
  return (
    window.songs.find((entry) => entry.position === position)?.song.id ?? null
  );
}

function restoreQueueTimeline(set: Setter, response: GetQueueResponse): void {
  const positionMs = Number(response.positionMs);
  const currentEntry = response.window.songs.find(
    (entry) => entry.position === response.currentIndex,
  );

  set(currentTimeAtom, Number.isFinite(positionMs) ? positionMs / 1000 : 0);
  set(durationAtom, currentEntry?.song.duration ?? 0);
  set(bufferedAtom, 0);
}

function getRemoteTimelinePositionMs(get: QueueGetter): number | null {
  if (!get(isRemoteControllingAtom)) return null;
  const remote = get(remotePlaybackStateAtom);
  if (!remote) return null;

  const elapsedMs = remote.isPlaying
    ? Math.max(0, Date.now() - remote.positionTimestamp)
    : 0;
  return Math.max(0, remote.positionMs + elapsedMs);
}

function canRefreshQueueWithoutRestart(
  response: GetQueueResponse,
  currentSong: Song | null,
  playbackState: string,
): boolean {
  const targetSongId = getWindowSongIdAtPosition(
    response.window,
    response.currentIndex,
  );
  return (
    targetSongId !== null &&
    targetSongId === currentSong?.id &&
    (playbackState === "playing" ||
      playbackState === "paused" ||
      playbackState === "loading")
  );
}

/**
 * Authoritative queue metadata from a queue-window response. Keeping this in
 * one place matters after optimistic edits: a rejected move must restore
 * `currentIndex`, or the app resolves a different song (and ReplayGain).
 */
function queueStateFromResponse(
  response: GetQueueResponse | StartQueueResponse,
  base: ServerQueueState | null = null,
): ServerQueueState {
  return {
    totalCount: response.totalCount,
    upNextCount: response.upNextCount,
    historyStart:
      "historyStart" in response
        ? response.historyStart
        : response.currentIndex,
    currentIndex: response.currentIndex,
    positionMs:
      base?.positionMs ??
      ("positionMs" in response ? Number(response.positionMs) : 0),
    isShuffled: response.isShuffled,
    repeatMode: response.repeatMode as RepeatMode,
    source: response.source,
  };
}

const currentWindowRequests = new Map<string, Promise<GetQueueResponse>>();

// Passive reads can share an in-flight window. After a mutation always
// request a fresh snapshot, including the tail when it is in range.
function readCurrentWindow(
  get: Getter,
  client: FerrotuneClient,
  sessionId: string | undefined,
  { coalesce = false } = {},
): Promise<GetQueueResponse> {
  const includeAutoplay = get(endlessAutoplayAtom);
  const read = () =>
    client.getQueueCurrentWindow(20, "small", sessionId, includeAutoplay);
  if (!coalesce) return read();
  const key = JSON.stringify([sessionId, includeAutoplay]);
  const existingRequest = currentWindowRequests.get(key);
  if (existingRequest) return existingRequest;

  const request = read().finally(() => {
    if (currentWindowRequests.get(key) === request) {
      currentWindowRequests.delete(key);
    }
  });

  currentWindowRequests.set(key, request);
  return request;
}

type QueueGetter = <Value>(atom: Atom<Value>) => Value;

function isCurrentSession(
  get: QueueGetter,
  sessionId: string | undefined,
): boolean {
  return (get(effectiveSessionIdAtom) ?? undefined) === sessionId;
}

function getRequestClientId(get: QueueGetter): string | undefined {
  return get(clientIdAtom) || undefined;
}

async function ensureLocalPositionOwner(
  get: Getter,
  set: Setter,
  client: FerrotuneClient,
  sessionId: string,
): Promise<string | null> {
  const clientId = getRequestClientId(get);
  if (!clientId) return null;

  if (get(ownerClientIdAtom) === clientId) {
    return clientId;
  }

  const previousOwnerClientId = get(ownerClientIdAtom);
  const previousOwnerClientName = get(ownerClientNameAtom);
  const wasAudioOwner = get(isAudioOwnerAtom);

  selfTakeoverPending.value = true;
  set(isAudioOwnerAtom, true);
  set(ownerClientIdAtom, clientId);
  set(ownerClientNameAtom, getClientName());

  try {
    await client.sendSessionCommand(
      sessionId,
      "takeOver",
      undefined,
      undefined,
      undefined,
      getClientName(),
      clientId,
      false,
    );
    return clientId;
  } catch (error) {
    selfTakeoverPending.value = false;
    set(isAudioOwnerAtom, wasAudioOwner);
    set(ownerClientIdAtom, previousOwnerClientId);
    set(ownerClientNameAtom, previousOwnerClientName);
    console.error("Failed to claim queue position ownership:", error);
    return null;
  }
}

// ============================================================================
// Atoms
// ============================================================================

// Server queue state
export const serverQueueStateAtom = atom<ServerQueueState | null>(null);

// Buffered songs window (songs around the current position)
export const queueWindowAtom = atom<QueueWindow | null>(null);

// Loading states
export const isQueueLoadingAtom = atom<boolean>(false);
export const isQueueOperationPendingAtom = atom<boolean>(false);

// Flag to indicate queue is being restored (don't auto-play during restore)
// Defaults to true to prevent autoplay until user explicitly interacts
export const isRestoringQueueAtom = atom<boolean>(true);

// Counter to signal when the audio engine should load a new track
// Incremented when current track changes (not just position updates)
export const trackChangeSignalAtom = atom<number>(0);

// Clear only client-side queue state. Account switches use this before the
// newly selected account has an effective server session to talk to.
export const resetLocalQueueAtom = atom(null, (_get, set) => {
  set(queueUndoReceiptAtom, null);
  pendingPlaybackPositionMs.value = 0;
  set(isQueueLoadingAtom, false);
  set(isQueueOperationPendingAtom, false);
  set(isRestoringQueueAtom, true);
  set(serverQueueStateAtom, null);
  set(queueWindowAtom, null);
});

// ============================================================================
// Derived Atoms
// ============================================================================

// Get the current song from the window
export const currentSongAtom = atom<Song | null>((get) => {
  const state = get(serverQueueStateAtom);
  const window = get(queueWindowAtom);

  if (!state || !window) return null;

  const entry = window.songs.find((s) => s.position === state.currentIndex);
  return entry?.song ?? null;
});

// Get the current queue entry's source_entry_id (for playlist "now playing" matching)
export const currentSourceEntryIdAtom = atom<string | null>((get) => {
  const state = get(serverQueueStateAtom);
  const window = get(queueWindowAtom);

  if (!state || !window) return null;

  const entry = window.songs.find((s) => s.position === state.currentIndex);
  return entry?.sourceEntryId ?? null;
});

// Get the next song from the window (for gapless pre-buffering)
export const nextSongAtom = atom<Song | null>((get) => {
  const state = get(serverQueueStateAtom);
  const window = get(queueWindowAtom);

  if (!state || !window) return null;

  const advance = skipNext(
    state.currentIndex,
    state.totalCount,
    state.repeatMode,
    state.isShuffled,
  );
  if (!advance) return null;
  const nextIndex = advance.index;

  const entry = window.songs.find((s) => s.position === nextIndex);
  return entry?.song ?? null;
});

// Get total queue length
export const queueLengthAtom = atom<number>((get) => {
  const state = get(serverQueueStateAtom);
  return state?.totalCount ?? 0;
});

// Check if queue is empty
export const isQueueEmptyAtom = atom<boolean>((get) => {
  const length = get(queueLengthAtom);
  return length === 0;
});

// Check if we can go to next track
export const canGoNextAtom = atom<boolean>((get) => {
  const state = get(serverQueueStateAtom);
  if (!state) return false;

  if (
    state.repeatMode === "all" ||
    (state.repeatMode === "off" && get(endlessAutoplayAtom))
  )
    return state.totalCount > 0;
  return state.currentIndex < state.totalCount - 1;
});

// Check if we can go to previous track
export const canGoPreviousAtom = atom<boolean>((get) => {
  const state = get(serverQueueStateAtom);
  if (!state) return false;

  if (state.repeatMode === "all") return state.totalCount > 0;
  return state.currentIndex > 0;
});

// ============================================================================
// Action Atoms
// ============================================================================

// Start a new queue from a source
export const startQueueAtom = atom(
  null,
  async (
    get,
    set,
    params: {
      sourceType: QueueSourceType;
      sourceId?: string;
      sourceName?: string;
      startIndex?: number;
      /** ID of the song to start playing (for verification against index) */
      startSongId?: string;
      shuffle?: boolean;
      /** Filters to apply when materializing the queue (for library/search sources) */
      filters?: Record<string, unknown>;
      /** Sort configuration for the queue */
      sort?: { field: string; direction: string };
      /** Explicit song IDs for history or custom queues */
      songIds?: string[];
      /** Multiple collection sources to concatenate on the server. */
      sources?: QueueSourceReference[];
    },
  ) => {
    // Queues are materialized on the server, which is unreachable offline.
    if (get(isOfflineModeAtom)) {
      toast.error("Playback is unavailable while offline");
      return;
    }

    const client = getClient();
    if (!client) return;

    // On cold start (especially after the app has been idle), the play button
    // becomes interactive before connectSession resolves, leaving
    // effectiveSessionIdAtom null. Wait for the session so the first play
    // isn't sent without a session id (which the backend rejects with 400).
    if (!get(effectiveSessionIdAtom)) {
      await waitForSessionReady();
    }

    const isRemote = get(isRemoteControllingAtom);

    // If there's no current owner (cleared by inactivity), optimistically
    // claim ownership so the track loader doesn't need to wait for the
    // SSE OwnerChanged roundtrip.
    const noOwner = !get(ownerClientIdAtom);
    const shouldPlay = !isRemote || noOwner;

    // Check if this is a "seamless swap" scenario: the new queue's first
    // song is the same as the currently playing song (e.g. starting song
    // radio for the song that's already playing). In that case we swap
    // the queue without interrupting playback.
    const currentSong = get(currentSongAtom);
    const currentQueueState = get(serverQueueStateAtom);
    const isSeamlessSwap =
      currentSong &&
      currentQueueState &&
      params.sourceType === "songRadio" &&
      params.sourceId === currentSong.id &&
      (params.startIndex ?? 0) === 0;

    set(isQueueOperationPendingAtom, true);
    if (!isSeamlessSwap) {
      set(isRestoringQueueAtom, false); // User explicitly starting playback
      if (shouldPlay && noOwner) {
        set(isAudioOwnerAtom, true);
      }
    }

    try {
      // Preserve current shuffle state when not explicitly specified.
      // Play buttons pass shuffle: false, Shuffle buttons pass shuffle: true,
      // and song clicks omit it to preserve the current setting.
      const shuffle =
        params.shuffle ?? get(serverQueueStateAtom)?.isShuffled ?? false;

      const sessionId = get(effectiveSessionIdAtom) ?? undefined;
      if (!sessionId) {
        toast.error("Couldn't start playback — still connecting. Try again.");
        return;
      }
      let clientId = getRequestClientId(get);
      if (shouldPlay && sessionId) {
        clientId =
          (await ensureLocalPositionOwner(get, set, client, sessionId)) ??
          undefined;
        if (!clientId) return;
      }

      const response = await client.startQueue({
        includeAutoplay: get(endlessAutoplayAtom),
        sourceType: params.sourceType,
        sourceId: params.sourceId,
        sourceName: params.sourceName,
        startIndex: params.startIndex ?? 0,
        startSongId: params.startSongId,
        shuffle,
        filters: params.filters,
        sort: params.sort,
        songIds: params.songIds,
        sources: params.sources,
        inlineImages: "small", // Always request small thumbnails for queue
        sessionId,
        clientId,
        clientName: getClientName(),
      });

      if (!isCurrentSession(get, sessionId)) {
        return;
      }

      offerQueueUndo(get, set, sessionId, response.undoToken, "Queue replaced");
      if (isSeamlessSwap) {
        // Seamless swap: update queue state but preserve the current
        // playback position and don't trigger a track reload.
        set(
          serverQueueStateAtom,
          queueStateFromResponse(response, currentQueueState),
        );
        set(queueWindowAtom, response.window);
        // Don't increment trackChangeSignalAtom — keeps audio playing.
      } else {
        set(serverQueueStateAtom, queueStateFromResponse(response));

        set(queueWindowAtom, response.window);

        set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
      }

      // No explicit sendSessionCommand("queueChanged") needed here:
      // the server's start_queue endpoint already broadcasts QueueChanged
      // to all SSE subscribers. Sending it again would cause the owner
      // to receive two QueueChanged events and restart the track.
    } catch (error) {
      console.error("Failed to start queue:", error);
    } finally {
      set(isQueueOperationPendingAtom, false);
    }
  },
);

// Fetch queue state from server (used for initial restoration)
export const fetchQueueAtom = atom(null, async (get, set) => {
  const client = getClient();
  if (!client) return;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;

  if (!sessionId) return; // Session not initialized yet

  set(isQueueLoadingAtom, true);
  // Mark as restoring so audio doesn't auto-play (browser blocks autoplay without interaction)
  set(isRestoringQueueAtom, true);

  // Snapshot state before the async fetch so we can detect if a user-initiated
  // operation (e.g. playAtIndex) changed it while we were waiting.
  const stateBefore = get(serverQueueStateAtom);

  try {
    const response = await readCurrentWindow(get, client, sessionId, {
      coalesce: true,
    });

    if (get(effectiveSessionIdAtom) !== sessionId) {
      console.debug(
        "fetchQueueAtom: discarding stale response (session changed during fetch)",
      );
      return;
    }

    // If a user operation changed the queue state while we were fetching,
    // discard this stale response to avoid overwriting the user's intent.
    const stateAfter = get(serverQueueStateAtom);
    if (stateAfter !== stateBefore) {
      console.debug(
        "fetchQueueAtom: discarding stale response (state changed during fetch)",
      );
      return;
    }

    // Empty queue (totalCount 0) means no queue exists yet
    if (response.totalCount === 0) {
      set(serverQueueStateAtom, null);
      set(queueWindowAtom, null);
    } else {
      const remotePositionMs = getRemoteTimelinePositionMs(get);
      set(serverQueueStateAtom, {
        ...queueStateFromResponse(response),
        positionMs: remotePositionMs ?? Number(response.positionMs),
      });

      set(queueWindowAtom, response.window);
      if (remotePositionMs !== null) {
        set(currentTimeAtom, remotePositionMs / 1000);
        const currentEntry = response.window.songs.find(
          (entry) => entry.position === response.currentIndex,
        );
        set(durationAtom, currentEntry?.song.duration ?? 0);
        set(bufferedAtom, 0);
      } else {
        restoreQueueTimeline(set, response);
      }
    }
  } catch (error) {
    // Network error or other failure
    console.error("Failed to fetch queue:", error);
    set(serverQueueStateAtom, null);
    set(queueWindowAtom, null);
  } finally {
    set(isQueueLoadingAtom, false);
  }
});

/**
 * Fetch queue and force the current track to materialize in a paused state.
 * Used when a follower becomes locally controllable/owner without an explicit
 * resume request, so local play can continue from the authoritative position.
 */
export const fetchQueueAndRestoreAtom = atom(null, async (get, set) => {
  const client = getClient();
  if (!client) return;

  // Bail out if the user is actively starting playback — startQueueAtom
  // will handle the queue update and playback. Running concurrently would
  // overwrite isRestoringQueueAtom to true and suppress auto-play.
  if (selfTakeoverPending.value) return;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  if (!sessionId) return;

  try {
    const response = await readCurrentWindow(get, client, sessionId, {
      coalesce: true,
    });

    if (get(effectiveSessionIdAtom) !== sessionId) {
      return;
    }

    if (response.totalCount === 0) {
      set(serverQueueStateAtom, null);
      set(queueWindowAtom, null);
    } else {
      set(serverQueueStateAtom, queueStateFromResponse(response));
      set(queueWindowAtom, response.window);
      restoreQueueTimeline(set, response);
      pendingPlaybackPositionMs.value = Number(response.positionMs);
      set(isRestoringQueueAtom, true);
      set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
    }
  } catch (error) {
    console.error("Failed to fetch queue for paused restore:", error);
  }
});

/**
 * Silently refresh queue state without affecting playback.
 * Used when the queue metadata changes (shuffle/repeat/add/remove/move)
 * but the currently playing track should continue uninterrupted.
 */
export const fetchQueueSilentAtom = atom(null, async (get, set) => {
  const client = getClient();
  if (!client) return;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  if (!sessionId) return; // Session not initialized yet
  const stateBefore = get(serverQueueStateAtom);

  try {
    const response = await readCurrentWindow(get, client, sessionId, {
      coalesce: true,
    });

    if (get(effectiveSessionIdAtom) !== sessionId) {
      console.debug(
        "fetchQueueSilentAtom: discarding stale response (session changed during fetch)",
      );
      return;
    }

    // Discard stale response if a user operation changed state during fetch
    const stateAfter = get(serverQueueStateAtom);
    if (stateAfter !== stateBefore) {
      console.debug(
        "fetchQueueSilentAtom: discarding stale response (state changed during fetch)",
      );
      return;
    }

    if (response.totalCount === 0) {
      set(serverQueueStateAtom, null);
      set(queueWindowAtom, null);
    } else {
      set(serverQueueStateAtom, queueStateFromResponse(response));
      set(queueWindowAtom, response.window);
    }
  } catch (error) {
    console.error("Failed to silently fetch queue:", error);
  }
});

/**
 * Fetch queue and trigger playback (for external queue changes via SSE).
 * Unlike fetchQueueAtom, this marks the queue as ready to play rather than
 * restoring, so the audio engine will auto-play the current track.
 */
export const fetchQueueAndPlayAtom = atom(
  null,
  async (
    get,
    set,
    options?: { forceReload?: boolean; positionMs?: number },
  ) => {
    const client = getClient();
    if (!client) return;

    const sessionId = get(effectiveSessionIdAtom) ?? undefined;
    if (!sessionId) return; // Session not initialized yet

    try {
      const response = await readCurrentWindow(get, client, sessionId, {
        coalesce: true,
      });

      if (get(effectiveSessionIdAtom) !== sessionId) {
        return;
      }

      if (response.totalCount === 0) {
        set(serverQueueStateAtom, null);
        set(queueWindowAtom, null);
      } else {
        const responsePositionMs =
          options?.positionMs ?? Number(response.positionMs);
        const currentSong = get(currentSongAtom);
        const currentQueueState = get(serverQueueStateAtom);
        const canKeepPlayback =
          options?.forceReload !== true &&
          canRefreshQueueWithoutRestart(
            response,
            currentSong,
            get(playbackStateAtom),
          );

        set(serverQueueStateAtom, {
          ...queueStateFromResponse(response),
          positionMs: canKeepPlayback
            ? (currentQueueState?.positionMs ?? Number(response.positionMs))
            : responsePositionMs,
        });
        set(queueWindowAtom, response.window);
        if (canKeepPlayback) {
          pendingPlaybackPositionMs.value = 0;
        } else {
          // Signal the audio engine to load and play the new track,
          // resuming from the server-reported position (e.g. session takeover)
          pendingPlaybackPositionMs.value = responsePositionMs;
          set(isRestoringQueueAtom, false);
          set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
        }
      }
    } catch (error) {
      console.error("Failed to fetch queue for playback:", error);
    }
  },
);

// Fetch a specific range of the queue
export const fetchQueueRangeAtom = atom(
  null,
  async (
    get,
    set,
    params: { offset: number; limit: number; signal?: AbortSignal },
  ) => {
    const client = getClient();
    if (!client) return null;

    const sessionId = get(effectiveSessionIdAtom) ?? undefined;

    try {
      const state = get(serverQueueStateAtom);
      const response = await client.getServerQueue({
        includeAutoplay: get(endlessAutoplayAtom),
        ...params,
        inlineImages: "small",
        signal: params.signal,
        sessionId,
      });

      if ((get(effectiveSessionIdAtom) ?? undefined) !== sessionId) {
        return null;
      }

      const current = get(serverQueueStateAtom);
      if (
        !current ||
        current.source.instanceId !== response.source.instanceId ||
        current.totalCount !== response.totalCount ||
        current.isShuffled !== response.isShuffled ||
        current.source.instanceId !== state?.source.instanceId
      )
        return null;
      // Merge the new window into existing state
      const currentWindow = get(queueWindowAtom);
      if (currentWindow) {
        // Merge windows, preferring new data for overlapping positions
        const existingSongs = currentWindow.songs.filter(
          (s) =>
            s.position < params.offset ||
            s.position >= params.offset + params.limit,
        );
        const mergedSongs = [...existingSongs, ...response.window.songs].sort(
          (a, b) => a.position - b.position,
        );
        set(queueWindowAtom, {
          ...currentWindow,
          autoplay: response.window.autoplay ?? currentWindow.autoplay,
          songs: mergedSongs,
        });
      } else {
        set(queueWindowAtom, response.window);
      }

      return response.window;
    } catch (error) {
      // Silently ignore abort errors
      if (error instanceof DOMException && error.name === "AbortError") {
        return null;
      }
      console.error("Failed to fetch queue range:", error);
      return null;
    }
  },
);

// Go to next track
export const goToNextAtom = atom(null, async (get, set) => {
  const state = get(serverQueueStateAtom);
  if (!state) return;

  const client = getClient();
  if (!client) return;

  const advance = skipNext(
    state.currentIndex,
    state.totalCount,
    state.repeatMode,
    state.isShuffled,
  );
  if (!advance) {
    if (await set(playAutoplayAtom, { manual: true })) return;
    const { playbackStateAtom, currentTimeAtom } = await import("./player");
    set(currentTimeAtom, 0);
    set(playbackStateAtom, "ended");
    return;
  }
  const nextIndex = advance.index;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  const clientId = sessionId
    ? await ensureLocalPositionOwner(get, set, client, sessionId)
    : null;
  if (!sessionId || !clientId) return;

  set(isQueueOperationPendingAtom, true);

  try {
    // When wrapping around with shuffle + repeat-all, request a reshuffle
    // so the next cycle has a fresh random order
    const shouldReshuffle = advance.reshuffle;
    const response = await client.updateServerQueuePosition(
      nextIndex,
      0,
      shouldReshuffle,
      sessionId,
      clientId,
    );

    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    const newIndex = response.newIndex ?? nextIndex;

    // Update local state immediately for responsive UI
    set(serverQueueStateAtom, {
      ...state,
      historyStart: Math.min(state.historyStart, newIndex),
      currentIndex: newIndex,
      upNextCount: response.upNextCount ?? state.upNextCount,
      positionMs: 0,
    });
    set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);

    // Fetch new window if needed (always fetch after reshuffle since order changed)
    const window = get(queueWindowAtom);
    if (
      shouldReshuffle ||
      !window?.songs.some((s) => s.position === newIndex)
    ) {
      const queueResponse = await readCurrentWindow(get, client, sessionId);
      if (!isCurrentSession(get, sessionId)) {
        return;
      }
      set(queueWindowAtom, queueResponse.window);
    }
  } catch (error) {
    console.error("Failed to go to next track:", error);
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

export const endlessAutoplayAtom = atomWithServerStorage(
  "endless-autoplay",
  false,
);

// A suggestion is only committed when it starts playing. A jump includes
// the displayed prefix so stale previews can never start a different song.
const autoplayPendingAtom = atom(false);
export const playAutoplayAtom = atom(
  null,
  async (
    get,
    set,
    { manual, through }: { manual: boolean; through?: string[] },
  ) => {
    const client = getClient(),
      state = get(serverQueueStateAtom),
      song = get(currentSongAtom);
    const session = get(effectiveSessionIdAtom);
    if (
      !client ||
      !state ||
      !session ||
      !song ||
      !get(endlessAutoplayAtom) ||
      state.repeatMode !== "off" ||
      (!through && state.currentIndex + 1 !== state.totalCount)
    )
      return false;
    if (get(autoplayPendingAtom)) return true;
    const signal = get(trackChangeSignalAtom);
    set(autoplayPendingAtom, true);
    try {
      const owner = manual
        ? await ensureLocalPositionOwner(get, set, client, session)
        : get(clientIdAtom);
      if (!owner || owner !== get(ownerClientIdAtom)) return false;
      const result = await client.autoplay(
        session,
        owner,
        state.source.instanceId,
        state.currentIndex,
        song.id,
        through,
      );
      if (!result.addedCount) {
        if (through) toast.error("Suggestions changed. Choose a track again.");
        return false;
      }
      const response = await readCurrentWindow(get, client, session);
      const current = get(serverQueueStateAtom);
      if (
        !current ||
        !isCurrentSession(get, session) ||
        current.source.instanceId !== state.source.instanceId ||
        response.source.instanceId !== state.source.instanceId ||
        response.currentIndex !== result.newIndex ||
        // The queue event can update the cursor before this read returns.
        // That passive refresh still needs our playback signal.
        (current.currentIndex !== state.currentIndex &&
          current.currentIndex !== result.newIndex) ||
        get(trackChangeSignalAtom) !== signal ||
        !get(endlessAutoplayAtom) ||
        current.repeatMode !== "off" ||
        get(ownerClientIdAtom) !== owner ||
        (!manual && get(playbackStateAtom) !== "ended")
      )
        return true;
      set(isRestoringQueueAtom, false);
      set(serverQueueStateAtom, queueStateFromResponse(response, state));
      set(queueWindowAtom, response.window);
      set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
      return true;
    } catch (error) {
      if (manual) toast.error("Couldn't play autoplay suggestions");
      console.debug("Autoplay unavailable", error);
      return false;
    } finally {
      set(autoplayPendingAtom, false);
    }
  },
);

export const extendEndedQueueAtom = atom(null, async (_get, set) => {
  await set(playAutoplayAtom, { manual: false });
});

// Go to previous track
export const goToPreviousAtom = atom(null, async (get, set) => {
  const state = get(serverQueueStateAtom);
  if (!state) return;

  const client = getClient();
  if (!client) return;

  let prevIndex = state.currentIndex - 1;

  if (prevIndex < 0) {
    if (state.repeatMode === "all") {
      prevIndex = state.totalCount - 1;
    } else {
      return; // Start of queue
    }
  }

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  const clientId = sessionId
    ? await ensureLocalPositionOwner(get, set, client, sessionId)
    : null;
  if (!sessionId || !clientId) return;

  set(isQueueOperationPendingAtom, true);

  try {
    const positionResponse = await client.updateServerQueuePosition(
      prevIndex,
      0,
      false,
      sessionId,
      clientId,
    );

    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    set(serverQueueStateAtom, {
      ...state,
      historyStart: Math.min(state.historyStart, prevIndex),
      currentIndex: prevIndex,
      upNextCount: positionResponse.upNextCount ?? state.upNextCount,
      positionMs: 0,
    });
    set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);

    const window = get(queueWindowAtom);
    if (window) {
      const needsFetch = !window.songs.some((s) => s.position === prevIndex);
      if (needsFetch) {
        const response = await readCurrentWindow(get, client, sessionId);
        if (!isCurrentSession(get, sessionId)) {
          return;
        }
        set(queueWindowAtom, response.window);
      }
    }
  } catch (error) {
    console.error("Failed to go to previous track:", error);
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

// Play at a specific index
export const playAtIndexAtom = atom(null, async (get, set, index: number) => {
  const state = get(serverQueueStateAtom);
  if (!state || index < 0 || index >= state.totalCount) return;

  const client = getClient();
  if (!client) return;

  // Wait for the playback session before reading it: tapping a track right
  // after a cold start can race ahead of connectSession, which would
  // otherwise silently drop the play.
  if (!get(effectiveSessionIdAtom)) {
    await waitForSessionReady();
  }

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  if (!sessionId) {
    toast.error("Couldn't start playback — still connecting. Try again.");
    return;
  }

  if (get(isRemoteControllingAtom) && sessionId) {
    set(isQueueOperationPendingAtom, true);
    try {
      await client.sendSessionCommand(
        sessionId,
        "playAtIndex",
        undefined,
        undefined,
        undefined,
        getClientName(),
        getRequestClientId(get),
        undefined,
        index,
      );
    } catch (error) {
      console.error("Failed to send remote playAtIndex command:", error);
    } finally {
      set(isQueueOperationPendingAtom, false);
    }
    return;
  }

  set(isQueueOperationPendingAtom, true);
  set(isRestoringQueueAtom, false); // User explicitly starting playback

  try {
    const clientId = sessionId
      ? await ensureLocalPositionOwner(get, set, client, sessionId)
      : null;
    if (!sessionId || !clientId) return;

    const positionResponse = await client.updateServerQueuePosition(
      index,
      0,
      false,
      sessionId,
      clientId,
      false,
      { radius: 20, includeAutoplay: get(endlessAutoplayAtom) },
    );

    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    // Jumping over the up-next block reflows the display: the up-next rows
    // move below the new current track. Use the server's returned index and
    // reconcile the whole state from the returned window, never the clicked
    // display index.
    const newIndex = positionResponse.newIndex ?? index;

    try {
      const response =
        positionResponse.queue ??
        (await readCurrentWindow(get, client, sessionId));
      if (!isCurrentSession(get, sessionId)) {
        return;
      }
      set(serverQueueStateAtom, {
        ...queueStateFromResponse(response, state),
        positionMs: 0,
      });
      set(queueWindowAtom, response.window);
    } catch (fetchError) {
      console.error("Failed to refetch queue after playAtIndex:", fetchError);
      set(serverQueueStateAtom, {
        ...state,
        historyStart: Math.min(state.historyStart, newIndex),
        currentIndex: newIndex,
        upNextCount: positionResponse.upNextCount ?? state.upNextCount,
        positionMs: 0,
      });
    }
    set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
  } catch (error) {
    console.error("Failed to play at index:", error);
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

export const toggleShuffleAtom = atom(null, (get, set) =>
  set(setShuffleAtom, !get(serverQueueStateAtom)?.isShuffled),
);

/** Turn shuffle on or off. Turning it on again shuffles anew, with the current mode. */
export const setShuffleAtom = atom(null, async (get, set, enabled: boolean) => {
  const state = get(serverQueueStateAtom);
  if (!state) return;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;

  const client = getClient();
  if (!client) return;

  set(isQueueOperationPendingAtom, true);

  try {
    await client.toggleServerShuffle(enabled, sessionId);
    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    set(queueUndoReceiptAtom, null);
    // Fetch new window since order has changed
    const queueResponse = await readCurrentWindow(get, client, sessionId);
    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    // Update state and window atomically to avoid a transient mismatch
    // where currentIndex points to a different song in the old window
    set(serverQueueStateAtom, queueStateFromResponse(queueResponse, state));
    set(queueWindowAtom, queueResponse.window);
  } catch (error) {
    console.error("Failed to toggle shuffle:", error);
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

// Set repeat mode
export const setRepeatModeAtom = atom(
  null,
  async (get, set, mode: RepeatMode) => {
    const state = get(serverQueueStateAtom);
    if (!state) return;

    const sessionId = get(effectiveSessionIdAtom) ?? undefined;

    const client = getClient();
    if (!client) return;

    try {
      await client.updateServerRepeatMode(mode, sessionId);
      if (!isCurrentSession(get, sessionId)) {
        return;
      }
      set(serverQueueStateAtom, { ...state, repeatMode: mode });
    } catch (error) {
      console.error("Failed to set repeat mode:", error);
    }
  },
);

// Add songs to queue - returns { success, addedCount } for better messaging
// If no queue exists, starts a new queue with the songs
export const addToQueueAtom = atom(
  null,
  async (
    get,
    set,
    params: {
      songIds?: string[];
      position: "next" | "end";
      sourceType?: QueueSourceType;
      sourceId?: string;
      sourceName?: string;
      sources?: QueueSourceReference[];
    },
  ): Promise<{ success: boolean; addedCount: number }> => {
    const client = getClient();
    if (!client) return { success: false, addedCount: 0 };

    // Starting a brand-new queue (no existing queue) right after a cold start
    // can race ahead of connectSession; wait so the request isn't sent without
    // a session id (rejected by the backend).
    if (!get(effectiveSessionIdAtom)) {
      await waitForSessionReady();
    }

    const state = get(serverQueueStateAtom);
    const hasQueue = state !== null && state.totalCount > 0;
    const sessionId = get(effectiveSessionIdAtom) ?? undefined;
    if (!sessionId) {
      toast.error("Couldn't update the queue — still connecting. Try again.");
      return { success: false, addedCount: 0 };
    }

    set(isQueueOperationPendingAtom, true);

    try {
      // If no queue exists, start the requested source directly instead of
      // requiring the browser to materialize it into song IDs first.
      const canStartQueue =
        (params.songIds?.length ?? 0) > 0 ||
        (params.sources?.length ?? 0) > 0 ||
        (params.sourceType !== undefined && params.sourceId !== undefined);
      if (!hasQueue && canStartQueue) {
        set(isRestoringQueueAtom, false); // User action - enable auto-play
        const usesSourceSet = (params.sources?.length ?? 0) > 0;
        const response = await client.startQueue({
          includeAutoplay: get(endlessAutoplayAtom),
          sourceType: usesSourceSet ? "other" : (params.sourceType ?? "other"),
          sourceId: usesSourceSet ? undefined : params.sourceId,
          sourceName: params.sourceName,
          songIds: params.songIds,
          sources: params.sources,
          startIndex: 0,
          inlineImages: "small",
          sessionId,
          clientId: getRequestClientId(get),
          clientName: getClientName(),
        });

        if (!isCurrentSession(get, sessionId)) {
          return { success: false, addedCount: 0 };
        }

        set(queueUndoReceiptAtom, null);
        set(serverQueueStateAtom, queueStateFromResponse(response));
        set(queueWindowAtom, response.window);
        set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
        return { success: true, addedCount: response.totalCount };
      }

      // Queue exists, add to it
      const response = await client.addToServerQueue({
        songIds: params.songIds ?? [],
        position: params.position,
        currentIndex:
          params.position === "next" ? state?.currentIndex : undefined,
        sourceType: params.sourceType,
        sourceId: params.sourceId,
        sources: params.sources,
        sessionId,
      });

      if (!isCurrentSession(get, sessionId)) {
        return { success: false, addedCount: 0 };
      }

      set(queueUndoReceiptAtom, null);
      // Update total count
      if (
        state &&
        response.totalCount !== undefined &&
        response.totalCount !== null
      ) {
        set(serverQueueStateAtom, {
          ...state,
          totalCount: response.totalCount,
          upNextCount: response.upNextCount ?? state.upNextCount,
        });
      }

      // Refresh window
      const queueResponse = await readCurrentWindow(get, client, sessionId);

      if (!isCurrentSession(get, sessionId)) {
        return { success: false, addedCount: 0 };
      }

      // Pull the authoritative queue metadata from the same response so local
      // state stays aligned with the server after queue mutations.
      set(serverQueueStateAtom, queueStateFromResponse(queueResponse));
      set(queueWindowAtom, queueResponse.window);

      return { success: true, addedCount: response.addedCount ?? 0 };
    } catch (error) {
      console.error("Failed to add to queue:", error);
      return { success: false, addedCount: 0 };
    } finally {
      set(isQueueOperationPendingAtom, false);
    }
  },
);

// The toast and the command palette must both refer to the exact edit
// they offered, even if a newer receipt arrives before selection.
interface QueueUndoReceipt {
  sessionId: string;
  client: FerrotuneClient;
  token: string;
}

const queueUndoReceiptAtom = atom<QueueUndoReceipt | null>(null);
export const availableQueueUndoAtom = atom((get) => {
  const receipt = get(queueUndoReceiptAtom);
  return receipt && isCurrentSession(get, receipt.sessionId) ? receipt : null;
});

export const undoQueueEditAtom = atom(
  null,
  async (get, set, receipt: QueueUndoReceipt) => {
    const { client, sessionId, token } = receipt;
    if (receipt !== get(availableQueueUndoAtom) || client !== getClient()) {
      toast.error("Queue or playback session changed");
      return;
    }
    set(queueUndoReceiptAtom, null);
    toast.dismiss("queue-undo");
    try {
      await client.undoQueueEdit(sessionId, token);
      if (client === getClient() && isCurrentSession(get, sessionId))
        await set(fetchQueueAtom);
    } catch {
      toast.error(
        "Couldn’t restore the queue. It may have changed or undo expired.",
      );
    }
  },
);

function offerQueueUndo(
  get: Getter,
  set: Setter,
  sessionId: string | undefined,
  token: string | null | undefined,
  message: string,
) {
  const client = getClient();
  if (!sessionId || !client || !token) {
    set(queueUndoReceiptAtom, null);
    return;
  }
  const receipt = { sessionId, client, token };
  set(queueUndoReceiptAtom, receipt);
  // Matches the server undo lifetime. The server verifies the snapshot too.
  setTimeout(() => {
    if (get(queueUndoReceiptAtom) === receipt) set(queueUndoReceiptAtom, null);
  }, 30_000);
  toast.success(message, {
    id: "queue-undo",
    duration: 8000,
    action: {
      label: "Undo",
      onClick: () => void set(undoQueueEditAtom, receipt),
    },
  });
}

// Remove song at position
export const removeFromQueueAtom = atom(
  null,
  async (get, set, position: number) => {
    const client = getClient();
    if (!client) return;

    const sessionId = get(effectiveSessionIdAtom) ?? undefined;
    const previousState = get(serverQueueStateAtom);
    const previousWindow = get(queueWindowAtom);

    set(isQueueOperationPendingAtom, true);

    try {
      const response = await client.removeFromServerQueue(position, sessionId);

      if (!isCurrentSession(get, sessionId)) {
        return;
      }

      offerQueueUndo(
        get,
        set,
        sessionId,
        response.undoToken,
        "Removed from queue",
      );
      // Optimistically update BOTH window and state synchronously to prevent
      // a transient mismatch where currentSongAtom resolves against a stale
      // window, triggering track-loader to clear/reload audio.
      const currentWindow = get(queueWindowAtom);
      if (currentWindow) {
        const updatedSongs = currentWindow.songs
          .filter((s) => s.position !== position)
          .map((s) => ({
            ...s,
            position: s.position > position ? s.position - 1 : s.position,
          }));
        set(queueWindowAtom, { ...currentWindow, songs: updatedSongs });
      }
      const state = get(serverQueueStateAtom);
      if (state) {
        set(serverQueueStateAtom, {
          ...state,
          currentIndex: response.newIndex ?? state.currentIndex,
          totalCount: response.totalCount ?? state.totalCount,
          upNextCount: response.upNextCount ?? state.upNextCount,
        });
      }

      // Refresh window from server for authoritative data
      const queueResponse = await readCurrentWindow(get, client, sessionId);
      if (!isCurrentSession(get, sessionId)) {
        return;
      }
      set(queueWindowAtom, queueResponse.window);
      set(serverQueueStateAtom, queueStateFromResponse(queueResponse, state));
    } catch (error) {
      console.error("Failed to remove from queue:", error);
      try {
        const queueResponse = await readCurrentWindow(get, client, sessionId);
        if (!isCurrentSession(get, sessionId)) {
          return;
        }
        set(queueWindowAtom, queueResponse.window);
        set(
          serverQueueStateAtom,
          queueStateFromResponse(queueResponse, previousState),
        );
      } catch {
        if (previousState) set(serverQueueStateAtom, previousState);
        if (previousWindow) set(queueWindowAtom, previousWindow);
      }
    } finally {
      set(isQueueOperationPendingAtom, false);
    }
  },
);

// Move song in queue with optimistic update
export const moveInQueueAtom = atom(
  null,
  async (get, set, params: { fromPosition: number; toPosition: number }) => {
    const client = getClient();
    if (!client) return;

    const { fromPosition, toPosition } = params;
    if (fromPosition === toPosition) return;

    const sessionId = get(effectiveSessionIdAtom) ?? undefined;

    // Optimistic update: reorder the local window immediately
    const currentWindow = get(queueWindowAtom);
    const currentState = get(serverQueueStateAtom);

    // Any row can go anywhere; where it lands decides whether it's in up next
    // (`queueMoveResult`). Moving the playing track takes up next along,
    // which a plain row move can't show, so that case waits for the refetch.
    const movesUpNextAlong =
      currentState !== null &&
      fromPosition === currentState.currentIndex &&
      currentState.upNextCount > 0;
    if (currentWindow?.songs && !movesUpNextAlong) {
      const songs = [...currentWindow.songs];
      const movedEntry = songs.find((s) => s.position === fromPosition);

      if (movedEntry) {
        // Update positions locally
        const newSongs = songs.map((entry) => {
          if (entry.position === fromPosition) {
            // This is the moved item
            return { ...entry, position: toPosition };
          } else if (fromPosition < toPosition) {
            // Moving down: shift items in range (from+1, to] up by 1
            if (entry.position > fromPosition && entry.position <= toPosition) {
              return { ...entry, position: entry.position - 1 };
            }
          } else {
            // Moving up: shift items in range [to, from) down by 1
            if (entry.position >= toPosition && entry.position < fromPosition) {
              return { ...entry, position: entry.position + 1 };
            }
          }
          return entry;
        });

        set(queueWindowAtom, { ...currentWindow, songs: newSongs });

        // Where the row lands decides whether it's in up next, which can
        // shift the current track by one.
        if (currentState) {
          const result = queueMoveResult(
            fromPosition,
            toPosition,
            currentState.currentIndex,
            currentState.upNextCount,
          );
          set(serverQueueStateAtom, {
            ...currentState,
            currentIndex: result.currentIndex,
            upNextCount: result.upNextCount,
          });
        }
      }
    }

    set(isQueueOperationPendingAtom, true);

    try {
      await client.moveInServerQueue(fromPosition, toPosition, sessionId);

      if (!isCurrentSession(get, sessionId)) {
        return;
      }

      set(queueUndoReceiptAtom, null);
      // Refresh window and metadata together; the refetch is authoritative.
      const queueResponse = await readCurrentWindow(get, client, sessionId);
      if (!isCurrentSession(get, sessionId)) {
        return;
      }
      set(queueWindowAtom, queueResponse.window);
      set(
        serverQueueStateAtom,
        queueStateFromResponse(queueResponse, currentState),
      );
    } catch (error) {
      console.error("Failed to move in queue:", error);
      // A rejected move must roll the optimistic row/currentIndex back.
      try {
        const queueResponse = await readCurrentWindow(get, client, sessionId);
        if (!isCurrentSession(get, sessionId)) {
          return;
        }
        set(queueWindowAtom, queueResponse.window);
        set(
          serverQueueStateAtom,
          queueStateFromResponse(queueResponse, currentState),
        );
      } catch {
        if (currentState) set(serverQueueStateAtom, currentState);
        if (currentWindow) set(queueWindowAtom, currentWindow);
      }
    } finally {
      set(isQueueOperationPendingAtom, false);
    }
  },
);

// Clear queue
export const clearQueueAtom = atom(null, async (get, set, message?: string) => {
  const client = getClient();
  if (!client) return false;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;

  set(isQueueOperationPendingAtom, true);

  try {
    const response = await client.clearServerQueue(sessionId);
    if (!isCurrentSession(get, sessionId)) {
      return;
    }
    if (message)
      offerQueueUndo(get, set, sessionId, response.undoToken, message);
    set(serverQueueStateAtom, null);
    set(queueWindowAtom, null);
    return true;
  } catch (error) {
    console.error("Failed to clear queue:", error);
    return false;
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

// Clear only the explicitly queued songs, keeping the playlist playing.
export const clearUpNextAtom = atom(null, async (get, set, message: string) => {
  const client = getClient();
  if (!client) return false;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;

  set(isQueueOperationPendingAtom, true);

  let cleared = false;
  try {
    const response = await client.clearServerUpNext(sessionId);
    cleared = true;
    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    offerQueueUndo(get, set, sessionId, response.undoToken, message);
    const state = get(serverQueueStateAtom);
    if (state) {
      set(serverQueueStateAtom, {
        ...state,
        upNextCount: 0,
        totalCount: response.totalCount ?? state.totalCount,
        currentIndex: response.newIndex ?? state.currentIndex,
      });
    }

    const queueResponse = await readCurrentWindow(get, client, sessionId);
    if (!isCurrentSession(get, sessionId)) {
      return;
    }
    set(queueWindowAtom, queueResponse.window);
    return true;
  } catch (error) {
    console.error("Failed to clear up next or refresh its window:", error);
    return cleared;
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

// Stop playback and clear queue
export const stopPlaybackAtom = atom(null, async (get, set) => {
  const client = getClient();
  if (!client) return;

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;

  try {
    await client.clearServerQueue(sessionId);
    if (!isCurrentSession(get, sessionId)) {
      return;
    }
    set(queueUndoReceiptAtom, null);
    set(serverQueueStateAtom, null);
    set(queueWindowAtom, null);
  } catch (error) {
    console.error("Failed to stop playback:", error);
  }
});

// Preview a single song (starts playback at ~30% position)
// This is used for previewing songs in the track matcher dialog
export const previewSongAtom = atom(null, async (get, set, song: Song) => {
  const client = getClient();
  if (!client) return;

  if (!get(effectiveSessionIdAtom)) {
    await waitForSessionReady();
  }

  const sessionId = get(effectiveSessionIdAtom) ?? undefined;
  if (!sessionId) {
    toast.error("Couldn't start preview — still connecting. Try again.");
    return;
  }

  set(isQueueOperationPendingAtom, true);
  set(isRestoringQueueAtom, false);

  try {
    const response = await client.startQueue({
      includeAutoplay: get(endlessAutoplayAtom),
      sourceType: "other",
      sourceName: `Preview: ${song.title}`,
      songIds: [song.id],
      startIndex: 0,
      inlineImages: "small",
      sessionId,
      clientId: getRequestClientId(get),
      clientName: getClientName(),
    });

    if (!isCurrentSession(get, sessionId)) {
      return;
    }

    set(queueUndoReceiptAtom, null);
    set(serverQueueStateAtom, {
      ...queueStateFromResponse(response),
      // Start at 30% of the song duration
      positionMs: Math.floor((song.duration || 0) * 1000 * 0.3),
    });
    set(queueWindowAtom, response.window);
    set(trackChangeSignalAtom, get(trackChangeSignalAtom) + 1);
  } catch (error) {
    console.error("Failed to preview song:", error);
  } finally {
    set(isQueueOperationPendingAtom, false);
  }
});

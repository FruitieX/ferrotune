import { useEffect, useRef } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useQueryClient } from "@tanstack/react-query";
import {
  castStateAtom,
  castDeviceNameAtom,
  castSdkLoadedAtom,
} from "@/lib/store/cast";
import {
  currentSongAtom,
  queueWindowAtom,
  serverQueueStateAtom,
  type RepeatMode,
  type ServerQueueState,
} from "@/lib/store/server-queue";
import {
  playbackStateAtom,
  currentTimeAtom,
  durationAtom,
  bufferedAtom,
  volumeAtom,
  isMutedAtom,
  scrobbleThresholdAtom,
} from "@/lib/store/player";
import {
  clientIdAtom,
  effectiveSessionIdAtom,
  isAudioOwnerAtom,
  ownerClientIdAtom,
  ownerClientNameAtom,
  remotePlaybackStateAtom,
} from "@/lib/store/session";
import { getClient } from "@/lib/api/client";
import type {
  GetQueueResponse,
  QueueSongEntry,
  QueueWindow,
  Song,
} from "@/lib/api/types";
import { getActiveAudio } from "@/lib/audio/web-audio";
import { checkAndScrobble, ListeningTracker } from "@/lib/audio/listening";
import { invalidatePlayCountQueries } from "@/lib/api/cache-invalidation";
import {
  CAST_CLIENT_NAME,
  FERROTUNE_CAST_RECEIVER_APP_ID,
} from "@/lib/cast/constants";
import { accentColorRgbAtom } from "@/lib/store/ui";
import type { SessionEvent } from "@/lib/hooks/use-session-events";

const CAST_HEARTBEAT_INTERVAL_MS = 5_000;

/** The receiver's plays; separate from the tab's own audio (see ListeningTracker). */
const castListening = new ListeningTracker();

function getCastClientId(clientId: string): string | null {
  return clientId ? `${CAST_CLIENT_NAME}:${clientId}` : null;
}

function toRepeatMode(mode: string): RepeatMode {
  if (mode === "all" || mode === "one") return mode;
  return "off";
}

function queueStateFromResponse(response: GetQueueResponse): ServerQueueState {
  return {
    totalCount: response.totalCount,
    historyStart: response.historyStart,
    upNextCount: response.upNextCount,
    currentIndex: response.currentIndex,
    positionMs: Number(response.positionMs),
    isShuffled: response.isShuffled,
    repeatMode: toRepeatMode(response.repeatMode),
    source: response.source,
  };
}

function getCurrentSongFromQueueResponse(
  response: GetQueueResponse,
): Song | null {
  return (
    getQueueEntryAtPosition(response.window, response.currentIndex)?.song ??
    null
  );
}

function getQueueEntryAtPosition(
  window: QueueWindow,
  position: number,
): QueueSongEntry | null {
  return window.songs.find((entry) => entry.position === position) ?? null;
}

function getCurrentCastSession(): cast.framework.CastSession | null {
  return cast.framework.CastContext.getInstance().getCurrentSession();
}

function getCurrentCastMedia(): chrome.cast.media.Media | null {
  return getCurrentCastSession()?.getMediaSession() ?? null;
}

function getWebCastPositionMs(): number {
  const media = getCurrentCastMedia();
  if (!media) return 0;
  return Math.max(0, Math.round(media.getEstimatedTime() * 1000));
}

/** The song the receiver has loaded, from its own status. */
function getActiveCastSongId(): string | null {
  return getCastMediaSongId(getCurrentCastMedia());
}

function getCastMediaSongId(
  media: chrome.cast.media.Media | null,
): string | null {
  const customData: unknown = media?.media?.customData;
  if (!isRecord(customData)) return null;
  return stringField(customData, "songId") ?? null;
}

function isActiveCastMediaPlaying(): boolean {
  return isCastMediaPlaying(getCurrentCastMedia());
}

function isCastMediaPlaying(media: chrome.cast.media.Media | null): boolean {
  return (
    media?.playerState === chrome.cast.media.PlayerState.PLAYING ||
    media?.playerState === chrome.cast.media.PlayerState.BUFFERING
  );
}

function isFinishedCastMedia(media: chrome.cast.media.Media): boolean {
  return (
    media.playerState === chrome.cast.media.PlayerState.IDLE &&
    media.idleReason === chrome.cast.media.IdleReason.FINISHED
  );
}

/** Whether the receiver played its current track to the end. */
function isActiveCastMediaFinished(): boolean {
  const media = getCurrentCastMedia();
  return media !== null && isFinishedCastMedia(media);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringField(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function runCastMediaCommand(
  run: (
    resolve: () => void,
    reject: (error: chrome.cast.Error) => void,
  ) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    run(resolve, reject);
  });
}

/**
 * Build a stream URL with embedded auth for Chromecast to fetch directly.
 */
function buildCastStreamUrl(songId: string): string | null {
  const client = getClient();
  if (!client) return null;
  // Use the existing getStreamUrl which embeds auth in query params
  return client.getStreamUrl(songId);
}

/**
 * Build a cover art URL for Chromecast display.
 */
function buildCastCoverArtUrl(coverArtId: string | undefined): string | null {
  if (!coverArtId) return null;
  const client = getClient();
  if (!client) return null;
  return client.getCoverArtUrl(coverArtId, "large");
}

/**
 * Load a song onto the Chromecast.
 */
async function loadMediaOnCast(
  song: Song,
  startTime = 0,
  accentColor?: string,
): Promise<boolean> {
  const castSession = getCurrentCastSession();
  if (!castSession) return false;

  const streamUrl = buildCastStreamUrl(song.id);
  if (!streamUrl) return false;

  const mediaInfo = new chrome.cast.media.MediaInfo(
    streamUrl,
    song.contentType || "audio/mpeg",
  );
  mediaInfo.streamType = chrome.cast.media.StreamType.BUFFERED;

  const metadata = new chrome.cast.media.MusicTrackMediaMetadata();
  metadata.metadataType = chrome.cast.media.MetadataType.MUSIC_TRACK;
  metadata.title = song.title;
  metadata.songName = song.title;
  metadata.artist = song.artist ?? undefined;
  if (song.album) metadata.albumName = song.album;
  if (song.track) metadata.trackNumber = song.track;
  if (song.discNumber) metadata.discNumber = song.discNumber;

  const coverArtUrl = buildCastCoverArtUrl(
    song.coverArt ?? song.albumId ?? undefined,
  );
  if (coverArtUrl) {
    metadata.images = [new chrome.cast.Image(coverArtUrl)];
  }

  mediaInfo.metadata = metadata;
  // The Ferrotune receiver tints its UI with the sender's accent color.
  mediaInfo.customData = {
    songId: song.id,
    applicationName: "Ferrotune",
    accent: accentColor,
  };

  if (song.duration) {
    mediaInfo.duration = song.duration;
  }

  const request = new chrome.cast.media.LoadRequest(mediaInfo);
  request.currentTime = startTime;
  request.autoplay = true;

  try {
    await castSession.loadMedia(request);
    console.debug("[Cast] Media loaded successfully");
    return true;
  } catch (error) {
    console.error("[Cast] Error loading media:", error);
    return false;
  }
}

async function playCastMedia(): Promise<void> {
  const media = getCurrentCastMedia();
  if (!media) return;
  await runCastMediaCommand((resolve, reject) => {
    media.play(new chrome.cast.media.PlayRequest(), resolve, reject);
  });
}

async function pauseCastMedia(): Promise<void> {
  const media = getCurrentCastMedia();
  if (!media) return;
  await runCastMediaCommand((resolve, reject) => {
    media.pause(new chrome.cast.media.PauseRequest(), resolve, reject);
  });
}

async function stopCastMedia(): Promise<void> {
  const media = getCurrentCastMedia();
  if (!media) return;
  await runCastMediaCommand((resolve, reject) => {
    media.stop(new chrome.cast.media.StopRequest(), resolve, reject);
  });
}

async function seekCastMedia(positionMs: number): Promise<void> {
  const media = getCurrentCastMedia();
  if (!media) return;
  const request = new chrome.cast.media.SeekRequest();
  request.currentTime = Math.max(0, positionMs / 1000);
  request.resumeState = chrome.cast.media.ResumeState.PLAYBACK_START;

  await runCastMediaCommand((resolve, reject) => {
    media.seek(request, resolve, reject);
  });
}

async function setCastMediaVolume(
  volume: number | undefined,
  isMuted: boolean | undefined,
): Promise<void> {
  const castSession = getCurrentCastSession();
  if (!castSession) return;

  const clampedVolume =
    volume === undefined ? undefined : Math.max(0, Math.min(1, volume));

  if (clampedVolume !== undefined) {
    await castSession.setVolume(clampedVolume);
  }

  if (isMuted !== undefined) {
    await castSession.setMute(isMuted);
  }
}

/**
 * Hook that initializes the Chromecast SDK and manages the Cast lifecycle.
 * Should be called once at the app root level.
 */
export function useCastInit() {
  const castState = useAtomValue(castStateAtom);
  const setCastState = useSetAtom(castStateAtom);
  const setCastDeviceName = useSetAtom(castDeviceNameAtom);
  const setCastSdkLoaded = useSetAtom(castSdkLoadedAtom);
  const currentSong = useAtomValue(currentSongAtom);
  const currentTime = useAtomValue(currentTimeAtom);
  const duration = useAtomValue(durationAtom);
  const queueState = useAtomValue(serverQueueStateAtom);
  const queueWindow = useAtomValue(queueWindowAtom);
  const sessionId = useAtomValue(effectiveSessionIdAtom);
  const clientId = useAtomValue(clientIdAtom);
  const castClientId = getCastClientId(clientId);
  const castDeviceName = useAtomValue(castDeviceNameAtom);
  const [isAudioOwner, setIsAudioOwner] = useAtom(isAudioOwnerAtom);
  const setOwnerClientId = useSetAtom(ownerClientIdAtom);
  const setOwnerClientName = useSetAtom(ownerClientNameAtom);
  const setRemotePlaybackState = useSetAtom(remotePlaybackStateAtom);
  const setPlaybackState = useSetAtom(playbackStateAtom);
  const setCurrentTime = useSetAtom(currentTimeAtom);
  const setDuration = useSetAtom(durationAtom);
  const setBuffered = useSetAtom(bufferedAtom);
  const volume = useAtomValue(volumeAtom);
  const isMuted = useAtomValue(isMutedAtom);
  const setServerQueueState = useSetAtom(serverQueueStateAtom);
  const setQueueWindow = useSetAtom(queueWindowAtom);
  const scrobbleThreshold = useAtomValue(scrobbleThresholdAtom);
  const accentColor = useAtomValue(accentColorRgbAtom);
  const queryClient = useQueryClient();

  // Refs to store latest values for event callbacks
  const currentSongRef = useRef(currentSong);
  const currentTimeRef = useRef(currentTime);
  const durationRef = useRef(duration);
  const queueStateRef = useRef(queueState);
  const queueWindowRef = useRef(queueWindow);
  const accentColorRef = useRef(accentColor);
  const sessionIdRef = useRef(sessionId);
  const castClientIdRef = useRef(castClientId);
  const isAudioOwnerRef = useRef(isAudioOwner);
  const eventSourceRef = useRef<EventSource | null>(null);
  const mediaRef = useRef<chrome.cast.media.Media | null>(null);
  const mediaUpdateListenerRef = useRef<((isAlive: boolean) => void) | null>(
    null,
  );
  const loadedSongIdRef = useRef<string | null>(null);
  const lastFinishedMediaSessionIdRef = useRef<number | null>(null);
  const claimedCastClientIdRef = useRef<string | null>(null);
  const ignoreNextSelfTakeOverLoadRef = useRef(false);
  const sendCastHeartbeatRef = useRef<(isPlaying?: boolean) => Promise<void>>(
    async () => {},
  );
  const claimCastOwnershipRef = useRef<
    (
      positionMsOverride?: number,
      currentIndexOverride?: number,
    ) => Promise<void>
  >(async () => {});
  const claimCastAndLoadRef = useRef<() => Promise<void>>(async () => {});
  const loadCurrentCastSongRef = useRef<
    (positionMs?: number) => Promise<boolean>
  >(async () => false);
  const fetchQueueAndLoadCurrentRef = useRef<
    (positionMs?: number) => Promise<void>
  >(async () => {});
  const advanceCastQueueRef = useRef<
    (
      direction: "next" | "previous" | number,
      options?: { skipped?: boolean },
    ) => Promise<void>
  >(async () => {});
  /** Whether the receiver's current play (by song) has been scrobbled. */
  const castScrobbleRef = useRef<{ songId: string | null; scrobbled: boolean }>(
    { songId: null, scrobbled: false },
  );
  const observeCastPlaybackRef = useRef<
    (
      songId: string | null,
      positionMs: number,
      isPlaying: boolean,
      durationSeconds: number,
    ) => void
  >(() => {});
  const finishCastPlayRef = useRef<(skipped: boolean) => void>(() => {});
  /** The Cast session ended: records the receiver's play in progress. */
  const endCastPlayRef = useRef<() => void>(() => {});
  const handleCastSessionEventRef = useRef<
    (event: SessionEvent) => Promise<void>
  >(async () => {});
  const handleCastMediaUpdateRef = useRef<
    (media: chrome.cast.media.Media) => void
  >(() => {});
  const detachCastMediaListenerRef = useRef<() => void>(() => {});
  const attachCastMediaListenerRef = useRef<
    (media: chrome.cast.media.Media | null) => void
  >(() => {});

  useEffect(() => {
    currentSongRef.current = currentSong;
    currentTimeRef.current = currentTime;
    durationRef.current = duration;
    queueStateRef.current = queueState;
    queueWindowRef.current = queueWindow;
    accentColorRef.current = accentColor;
    sessionIdRef.current = sessionId;
    castClientIdRef.current = castClientId;
    isAudioOwnerRef.current = isAudioOwner;
  });

  useEffect(() => {
    detachCastMediaListenerRef.current = () => {
      const media = mediaRef.current;
      const listener = mediaUpdateListenerRef.current;
      if (media && listener) {
        media.removeUpdateListener(listener);
      }
      mediaRef.current = null;
      mediaUpdateListenerRef.current = null;
    };

    attachCastMediaListenerRef.current = (media) => {
      if (!media || mediaRef.current === media) return;
      detachCastMediaListenerRef.current();

      const listener = (isAlive: boolean) => {
        if (!isAlive && !isFinishedCastMedia(media)) return;
        handleCastMediaUpdateRef.current(media);
      };

      media.addUpdateListener(listener);
      mediaRef.current = media;
      mediaUpdateListenerRef.current = listener;
    };
  });

  useEffect(() => {
    // The tab's own audio is paused while casting: the receiver's plays are
    // recorded from its status (listening time and scrobbles).
    observeCastPlaybackRef.current = (
      songId,
      positionMs,
      isPlaying,
      durationSeconds,
    ) => {
      if (castScrobbleRef.current.songId !== songId) {
        castScrobbleRef.current = { songId, scrobbled: false };
      }
      castListening.observe(songId, positionMs / 1000, isPlaying);
      if (!songId) return;
      checkAndScrobble(
        {
          hasScrobbled: castScrobbleRef.current.scrobbled,
          scrobbleThreshold,
          currentSong: { id: songId },
          queueState: queueStateRef.current,
        },
        durationSeconds,
        (scrobbled) => {
          castScrobbleRef.current = { songId, scrobbled };
        },
        () => invalidatePlayCountQueries(queryClient),
        castListening,
      );
    };

    finishCastPlayRef.current = (skipped) => {
      // Count up to now: the last sample may be a few seconds old.
      const receiverSongId = getActiveCastSongId();
      if (receiverSongId) {
        observeCastPlaybackRef.current(
          receiverSongId,
          getWebCastPositionMs(),
          isActiveCastMediaPlaying(),
          durationRef.current,
        );
      }
      castListening.finish(skipped);
      castScrobbleRef.current = { songId: null, scrobbled: false };
    };

    endCastPlayRef.current = () => {
      // Only a play this hook observed; the tab may be playing locally.
      if (castScrobbleRef.current.songId === null) return;
      finishCastPlayRef.current(false);
    };

    sendCastHeartbeatRef.current = async (isPlayingOverride?: boolean) => {
      const sid = sessionIdRef.current;
      const virtualClientId = castClientIdRef.current;
      if (!sid || !virtualClientId) return;

      const client = getClient();
      if (!client) return;

      const song = currentSongRef.current;
      const state = queueStateRef.current;
      const isPlaying = isPlayingOverride ?? isActiveCastMediaPlaying();
      const positionMs = getWebCastPositionMs();
      const receiverSongId = getActiveCastSongId();
      if (receiverSongId) {
        observeCastPlaybackRef.current(
          receiverSongId,
          positionMs,
          isActiveCastMediaPlaying(),
          receiverSongId === song?.id
            ? (song?.duration ?? durationRef.current)
            : durationRef.current,
        );
      }

      setRemotePlaybackState({
        isPlaying,
        currentIndex: state?.currentIndex ?? 0,
        positionMs,
        positionTimestamp: Date.now(),
        currentSongId: song?.id,
        currentSongTitle: song?.title,
        currentSongArtist: song?.artist,
      });
      setPlaybackState(isPlaying ? "playing" : "paused");
      setCurrentTime(positionMs / 1000);

      await client.sessionHeartbeat(sid, {
        clientId: virtualClientId,
        isPlaying,
        currentIndex: state?.currentIndex,
        positionMs,
        currentSongId: song?.id,
        currentSongTitle: song?.title,
        currentSongArtist: song?.artist,
      });
    };

    claimCastOwnershipRef.current = async (
      positionMsOverride?: number,
      currentIndexOverride?: number,
    ) => {
      const sid = sessionIdRef.current;
      const virtualClientId = castClientIdRef.current;
      if (!sid || !virtualClientId) return;

      const client = getClient();
      if (!client) return;

      const positionMs = Math.max(
        0,
        Math.round(positionMsOverride ?? currentTimeRef.current * 1000),
      );

      await client.sendSessionCommand(
        sid,
        "takeOver",
        positionMs,
        undefined,
        undefined,
        CAST_CLIENT_NAME,
        virtualClientId,
        true,
        currentIndexOverride,
      );

      const activeAudio = getActiveAudio();
      if (activeAudio && !activeAudio.paused) {
        activeAudio.pause();
      }

      setOwnerClientId(virtualClientId);
      setOwnerClientName(CAST_CLIENT_NAME);
      setIsAudioOwner(false);
    };

    claimCastAndLoadRef.current = async () => {
      const sid = sessionIdRef.current;
      const virtualClientId = castClientIdRef.current;
      if (!sid || !virtualClientId) return;
      if (claimedCastClientIdRef.current === virtualClientId) return;

      await claimCastOwnershipRef.current();
      claimedCastClientIdRef.current = virtualClientId;
      await loadCurrentCastSongRef.current();
    };

    loadCurrentCastSongRef.current = async (positionMs?: number) => {
      const song = currentSongRef.current;
      if (!song) return false;

      // Another song replaces the receiver's: its play ends here, counted up
      // to now. A queue jump can reach this through the queue state before
      // the command that caused it, and the receiver's next status would
      // otherwise end the play from a sample seconds old. Unless the receiver
      // finished the track, it was skipped.
      if (loadedSongIdRef.current && loadedSongIdRef.current !== song.id) {
        finishCastPlayRef.current(!isActiveCastMediaFinished());
      }

      setPlaybackState("loading");
      setDuration(song.duration ?? durationRef.current);
      setBuffered(0);

      const startPositionMs =
        positionMs ?? Math.round(currentTimeRef.current * 1000);
      const startTime = Math.max(0, startPositionMs / 1000);
      currentTimeRef.current = startTime;
      setCurrentTime(startTime);

      const loaded = await loadMediaOnCast(
        song,
        startTime,
        accentColorRef.current,
      );
      if (!loaded) return false;

      loadedSongIdRef.current = song.id;
      attachCastMediaListenerRef.current(getCurrentCastMedia());
      setPlaybackState("playing");
      await sendCastHeartbeatRef.current(true);
      return true;
    };

    fetchQueueAndLoadCurrentRef.current = async (positionMs?: number) => {
      const sid = sessionIdRef.current;
      if (!sid) return;

      const client = getClient();
      if (!client) return;

      const response = await client.getQueueCurrentWindow(20, "small", sid);
      const nextSong = getCurrentSongFromQueueResponse(response);
      const nextQueueState = queueStateFromResponse(response);

      queueStateRef.current = nextQueueState;
      queueWindowRef.current = response.window;
      setServerQueueState(nextQueueState);
      setQueueWindow(response.window);

      if (nextSong) {
        currentSongRef.current = nextSong;
        currentTimeRef.current = Math.max(0, (positionMs ?? 0) / 1000);
        await loadCurrentCastSongRef.current(positionMs ?? 0);
      }
    };

    advanceCastQueueRef.current = async (direction, options) => {
      const sid = sessionIdRef.current;
      const virtualClientId = castClientIdRef.current;
      const state = queueStateRef.current;
      if (!sid || !virtualClientId || !state) return;

      const client = getClient();
      if (!client) return;

      let nextIndex: number;
      let shouldReshuffle = false;

      if (typeof direction === "number") {
        nextIndex = direction;
      } else if (state.repeatMode === "one" && direction === "next") {
        nextIndex = state.currentIndex;
      } else if (direction === "next") {
        nextIndex = state.currentIndex + 1;
        const isWrapping = nextIndex >= state.totalCount;
        if (isWrapping) {
          if (state.repeatMode !== "all") {
            setRemotePlaybackState((previous) =>
              previous ? { ...previous, isPlaying: false } : previous,
            );
            await sendCastHeartbeatRef.current(false);
            setPlaybackState("ended");
            return;
          }
          nextIndex = 0;
          shouldReshuffle = state.isShuffled;
        }
      } else {
        const positionMs = getWebCastPositionMs();
        if (positionMs > 3_000) {
          await seekCastMedia(0);
          await sendCastHeartbeatRef.current(true);
          return;
        }

        nextIndex = state.currentIndex - 1;
        if (nextIndex < 0) {
          if (state.repeatMode !== "all") {
            await seekCastMedia(0);
            await sendCastHeartbeatRef.current(true);
            return;
          }
          nextIndex = state.totalCount - 1;
        }
      }

      const positionResponse = await client.updateServerQueuePosition(
        nextIndex,
        0,
        shouldReshuffle,
        sid,
        virtualClientId,
        true,
      );
      const resolvedIndex = positionResponse.newIndex ?? nextIndex;
      const response = await client.getQueueCurrentWindow(20, "small", sid);
      const nextSong =
        getQueueEntryAtPosition(response.window, resolvedIndex)?.song ??
        getCurrentSongFromQueueResponse(response);
      const nextQueueState = {
        ...queueStateFromResponse(response),
        currentIndex: resolvedIndex,
        positionMs: 0,
      };

      queueStateRef.current = nextQueueState;
      queueWindowRef.current = response.window;
      setServerQueueState(nextQueueState);
      setQueueWindow(response.window);

      if (nextSong) {
        // The receiver's play ends here, even when the next entry is the same song.
        finishCastPlayRef.current(options?.skipped ?? false);
        currentSongRef.current = nextSong;
        currentTimeRef.current = 0;
        lastFinishedMediaSessionIdRef.current = null;
        await loadCurrentCastSongRef.current(0);
      }
    };

    handleCastSessionEventRef.current = async (event) => {
      if (event.type === "playbackCommand") {
        if (event.action === "takeOver") {
          if (event.clientId === castClientIdRef.current) {
            setOwnerClientId(event.clientId ?? null);
            setOwnerClientName(CAST_CLIENT_NAME);
            setIsAudioOwner(false);
            if (ignoreNextSelfTakeOverLoadRef.current) {
              ignoreNextSelfTakeOverLoadRef.current = false;
              if (event.positionMs !== undefined) {
                setCurrentTime(event.positionMs / 1000);
              }
              await sendCastHeartbeatRef.current();
            } else {
              await fetchQueueAndLoadCurrentRef.current(event.positionMs);
            }
          } else {
            await stopCastMedia().catch(console.error);
            getCurrentCastSession()?.endSession(true);
          }
          return;
        }

        switch (event.action) {
          case "play":
            await playCastMedia();
            await sendCastHeartbeatRef.current(true);
            break;
          case "pause":
          case "stop":
            await pauseCastMedia();
            await sendCastHeartbeatRef.current(false);
            break;
          case "next":
            await advanceCastQueueRef.current("next", { skipped: true });
            break;
          case "previous":
            await advanceCastQueueRef.current("previous", { skipped: true });
            break;
          case "playAtIndex":
            if (event.currentIndex !== undefined) {
              await advanceCastQueueRef.current(event.currentIndex, {
                skipped: true,
              });
            }
            break;
          case "seek":
            if (event.positionMs !== undefined) {
              await seekCastMedia(event.positionMs);
              await sendCastHeartbeatRef.current(true);
            }
            break;
          case "setVolume":
            await setCastMediaVolume(event.volume, event.isMuted);
            break;
        }
        return;
      }

      if (event.type === "queueChanged") {
        await fetchQueueAndLoadCurrentRef.current(0);
        return;
      }

      if (event.type === "queueUpdated") {
        const sid = sessionIdRef.current;
        const client = getClient();
        if (!sid || !client) return;
        const response = await client.getQueueCurrentWindow(20, "small", sid);
        const nextQueueState = queueStateFromResponse(response);
        queueStateRef.current = nextQueueState;
        queueWindowRef.current = response.window;
        setServerQueueState(nextQueueState);
        setQueueWindow(response.window);
      }
    };

    handleCastMediaUpdateRef.current = (media) => {
      const positionMs = Math.max(
        0,
        Math.round(media.getEstimatedTime() * 1000),
      );
      const isPlaying = isCastMediaPlaying(media);
      const state = queueStateRef.current;
      const song = currentSongRef.current;
      const receiverSongId = getCastMediaSongId(media);
      observeCastPlaybackRef.current(
        receiverSongId,
        positionMs,
        isPlaying,
        media.media?.duration ?? song?.duration ?? 0,
      );

      setRemotePlaybackState({
        isPlaying,
        currentIndex: state?.currentIndex ?? 0,
        positionMs,
        positionTimestamp: Date.now(),
        currentSongId: song?.id,
        currentSongTitle: song?.title,
        currentSongArtist: song?.artist,
      });
      setPlaybackState(isPlaying ? "playing" : "paused");
      setCurrentTime(positionMs / 1000);

      const finished = isFinishedCastMedia(media);

      if (
        finished &&
        lastFinishedMediaSessionIdRef.current !== media.mediaSessionId
      ) {
        lastFinishedMediaSessionIdRef.current = media.mediaSessionId;
        advanceCastQueueRef.current("next").catch(console.error);
      }
    };
  });

  useEffect(() => {
    // Set up the callback before the SDK script loads
    let context: cast.framework.CastContext | null = null;
    let handleCastStateChange:
      ((event: cast.framework.CastStateEventData) => void) | null = null;
    let handleSessionStateChange:
      ((event: cast.framework.SessionStateEventData) => void) | null = null;

    window.__onGCastApiAvailable = (isAvailable: boolean) => {
      if (!isAvailable) {
        setCastState("unavailable");
        return;
      }

      setCastSdkLoaded(true);

      // Initialize the Cast context with Ferrotune's receiver
      context = cast.framework.CastContext.getInstance();
      context.setOptions({
        receiverApplicationId:
          import.meta.env.VITE_CHROMECAST_RECEIVER_APP_ID ??
          FERROTUNE_CAST_RECEIVER_APP_ID,
        autoJoinPolicy: chrome.cast.AutoJoinPolicy.ORIGIN_SCOPED,
      });

      // Listen for Cast state changes
      handleCastStateChange = (event) => {
        switch (event.castState) {
          case cast.framework.CastState.NO_DEVICES_AVAILABLE:
            setCastState("unavailable");
            setCastDeviceName(null);
            endCastPlayRef.current();
            detachCastMediaListenerRef.current();
            claimedCastClientIdRef.current = null;
            break;
          case cast.framework.CastState.NOT_CONNECTED:
            setCastState("available");
            setCastDeviceName(null);
            endCastPlayRef.current();
            detachCastMediaListenerRef.current();
            loadedSongIdRef.current = null;
            claimedCastClientIdRef.current = null;
            break;
          case cast.framework.CastState.CONNECTING:
            setCastState("connecting");
            break;
          case cast.framework.CastState.CONNECTED: {
            setCastState("connected");
            const activeContext = context;
            if (!activeContext) return;
            const session = activeContext.getCurrentSession();
            const device = session?.getCastDevice();
            setCastDeviceName(device?.friendlyName ?? null);

            claimCastAndLoadRef.current().catch((error) => {
              console.error("[Cast] Failed to transfer playback:", error);
            });
            break;
          }
        }
      };

      handleSessionStateChange = (event) => {
        if (
          event.sessionState === cast.framework.SessionState.SESSION_ENDED ||
          event.sessionState === cast.framework.SessionState.NO_SESSION
        ) {
          endCastPlayRef.current();
          detachCastMediaListenerRef.current();
          loadedSongIdRef.current = null;
          claimedCastClientIdRef.current = null;
        }
      };

      context.addEventListener(
        cast.framework.CastContextEventType.CAST_STATE_CHANGED,
        handleCastStateChange,
      );

      context.addEventListener(
        cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
        handleSessionStateChange,
      );

      // Set initial state
      const currentState = context.getCastState();
      if (currentState === cast.framework.CastState.NO_DEVICES_AVAILABLE) {
        setCastState("unavailable");
      } else {
        setCastState("available");
      }
    };

    // Load the Cast SDK script
    const script = document.createElement("script");
    script.src =
      "https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1";
    script.async = true;
    document.head.appendChild(script);

    return () => {
      window.__onGCastApiAvailable = () => {};
      if (context && handleCastStateChange) {
        context.removeEventListener(
          cast.framework.CastContextEventType.CAST_STATE_CHANGED,
          handleCastStateChange,
        );
      }
      if (context && handleSessionStateChange) {
        context.removeEventListener(
          cast.framework.CastContextEventType.SESSION_STATE_CHANGED,
          handleSessionStateChange,
        );
      }
      detachCastMediaListenerRef.current();
    };
  }, [setCastState, setCastDeviceName, setCastSdkLoaded]);

  useEffect(() => {
    if (castState !== "connected" || !sessionId || !castClientId) return;

    const prepareCastSession = claimCastAndLoadRef.current();

    prepareCastSession.catch((error) => {
      console.error("[Cast] Failed to prepare cast session:", error);
    });
  }, [castState, sessionId, castClientId]);

  useEffect(() => {
    if (castState !== "connected" || !sessionId || !castClientId) return;

    const client = getClient();
    if (!client) return;

    const url = client.getSessionEventsUrl(
      sessionId,
      castClientId,
      CAST_CLIENT_NAME,
      castDeviceName ?? undefined,
    );
    const eventSource = new EventSource(url);
    eventSourceRef.current = eventSource;

    eventSource.onmessage = (event) => {
      try {
        const data: SessionEvent = JSON.parse(event.data);
        handleCastSessionEventRef.current(data).catch(console.error);
      } catch {
        // Ignore keep-alive and malformed events.
      }
    };

    eventSource.onerror = () => {};

    return () => {
      eventSource.close();
      if (eventSourceRef.current === eventSource) {
        eventSourceRef.current = null;
      }
    };
  }, [castState, sessionId, castClientId, castDeviceName]);

  useEffect(() => {
    if (castState !== "connected" || !sessionId || !castClientId) return;

    sendCastHeartbeatRef.current().catch(() => {});
    const interval = setInterval(() => {
      sendCastHeartbeatRef.current().catch(() => {});
    }, CAST_HEARTBEAT_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [castState, sessionId, castClientId]);

  useEffect(() => {
    const reportOnPageHide = () => castListening.reportOnPageHide();
    window.addEventListener("pagehide", reportOnPageHide);
    return () => window.removeEventListener("pagehide", reportOnPageHide);
  }, []);

  useEffect(() => {
    if (castState !== "connected") return;
    setCastMediaVolume(volume, isMuted).catch((error) => {
      console.error("[Cast] Failed to sync Cast volume:", error);
    });
  }, [castState, volume, isMuted]);

  useEffect(() => {
    if (castState !== "connected" || !currentSong) return;
    if (loadedSongIdRef.current === currentSong.id) return;
    if (isAudioOwnerRef.current) return;

    const startPositionMs = loadedSongIdRef.current ? 0 : undefined;
    loadCurrentCastSongRef.current(startPositionMs).catch(console.error);
  }, [castState, currentSong]);
}

/**
 * Hook for Cast playback controls.
 */
export function useCast() {
  const castState = useAtomValue(castStateAtom);
  const castDeviceName = useAtomValue(castDeviceNameAtom);
  const accentColor = useAtomValue(accentColorRgbAtom);
  const isCasting = castState === "connected";
  const isAvailable =
    castState === "available" ||
    castState === "connecting" ||
    castState === "connected";

  const requestCast = () => {
    try {
      cast.framework.CastContext.getInstance().requestSession();
    } catch (error) {
      console.error("[Cast] Failed to request session:", error);
    }
  };

  const stopCasting = () => {
    try {
      const session =
        cast.framework.CastContext.getInstance().getCurrentSession();
      session?.endSession(true);
    } catch (error) {
      console.error("[Cast] Failed to stop session:", error);
    }
  };

  const castCurrentTrack = (song: Song, startTime = 0) => {
    loadMediaOnCast(song, startTime, accentColor).catch(console.error);
  };

  return {
    castState,
    castDeviceName,
    isCasting,
    isAvailable,
    requestCast,
    stopCasting,
    castCurrentTrack,
  };
}

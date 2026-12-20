/**
 * Track loading hook: wraps loadTrackWeb with React effects, plus ReplayGain
 * live-update.
 *
 * Extracted from useAudioEngineInit — Effects 13, 14, 15.
 */

import { useEffect } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { isClientInitializedAtom } from "@/lib/store/auth";
import {
  playbackStateAtom,
  currentTimeAtom,
  durationAtom,
  bufferedAtom,
  hasScrobbledAtom,
  replayGainModeAtom,
  replayGainOffsetAtom,
  transcodingEnabledAtom,
  transcodingBitrateAtom,
} from "@/lib/store/player";
import {
  serverQueueStateAtom,
  currentSongAtom,
  isRestoringQueueAtom,
  trackChangeSignalAtom,
  queueWindowAtom,
} from "@/lib/store/server-queue";
import {
  effectiveSessionIdAtom,
  isRemoteControllingAtom,
} from "@/lib/store/session";
import { getClient } from "@/lib/api/client";
import { loadTrackWeb } from "@/lib/audio/track-loader";
import { applyTrackGain } from "@/lib/audio/web-audio";
import { currentLoadedTrackId } from "@/lib/audio/engine-state";
import type {
  EngineStateSnapshot,
  EngineSetters,
} from "@/lib/audio/engine-types";

interface UseTrackLoaderDeps {
  stateRef: React.RefObject<EngineStateSnapshot>;
  settersRef: React.RefObject<EngineSetters>;
  lastProcessedSignalRef: React.MutableRefObject<number>;
  lastStreamUrlRef: React.MutableRefObject<string | null>;
}

export function useTrackLoader({
  stateRef,
  settersRef,
  lastProcessedSignalRef,
  lastStreamUrlRef,
}: UseTrackLoaderDeps) {
  const setPlaybackState = useSetAtom(playbackStateAtom);
  const setCurrentTime = useSetAtom(currentTimeAtom);
  const setDuration = useSetAtom(durationAtom);
  const setBuffered = useSetAtom(bufferedAtom);
  const setHasScrobbled = useSetAtom(hasScrobbledAtom);
  const isClientInitialized = useAtomValue(isClientInitializedAtom);

  const currentSong = useAtomValue(currentSongAtom);
  const trackChangeSignal = useAtomValue(trackChangeSignalAtom);
  const isRestoringQueue = useAtomValue(isRestoringQueueAtom);
  const isRemoteControlling = useAtomValue(isRemoteControllingAtom);
  const currentSessionId = useAtomValue(effectiveSessionIdAtom);
  const transcodingEnabled = useAtomValue(transcodingEnabledAtom);
  const transcodingBitrate = useAtomValue(transcodingBitrateAtom);
  const replayGainMode = useAtomValue(replayGainModeAtom);
  const replayGainOffset = useAtomValue(replayGainOffsetAtom);
  const queueState = useAtomValue(serverQueueStateAtom);
  const queueWindow = useAtomValue(queueWindowAtom);

  // Load new track when current song changes (triggered by trackChangeSignal or currentSong)
  // Also reload when transcoding settings change
  useEffect(() => {
    // Don't load audio when remote-controlling another session
    if (isRemoteControlling) return;
    if (!isClientInitialized) return;

    const client = getClient();

    // Web audio path
    if (!client) return;
    loadTrackWeb(
      {
        currentSong,
        trackChangeSignal,
        isRestoringQueue,
        transcodingEnabled,
        transcodingBitrate,
        replayGainMode,
        replayGainOffset,
        queueState,
      },
      { lastProcessedSignalRef, lastStreamUrlRef, stateRef, settersRef },
      {
        setPlaybackState,
        setHasScrobbled,
        setCurrentTime,
        setBuffered,
        setDuration,
      },
      client,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- replayGainMode/replayGainOffset handled by separate effect; isRestoringQueue excluded because play() handles the restore→playing transition directly
  }, [
    currentSong,
    trackChangeSignal,
    isClientInitialized,
    currentSessionId,
    isRestoringQueue,
    isRemoteControlling,
    queueState,
    queueWindow,
    transcodingEnabled,
    transcodingBitrate,
    setPlaybackState,
    setHasScrobbled,
    setCurrentTime,
    setBuffered,
    setDuration,
  ]);

  // The queue may already point at the next song before playback switches.
  // Never apply that song's metadata to the still-playing element.
  useEffect(() => {
    if (
      isRemoteControlling ||
      !currentSong ||
      currentSong.id !== currentLoadedTrackId
    )
      return;
    applyTrackGain(currentSong, replayGainMode, replayGainOffset);
  }, [replayGainMode, replayGainOffset, currentSong, isRemoteControlling]);
}

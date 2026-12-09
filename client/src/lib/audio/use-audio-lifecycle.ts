/**
 * Audio lifecycle effects: initial queue fetch and user account change
 * reset.
 *
 * Extracted from useAudioEngineInit — Effects 3, 4, 5.
 */

import { useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  playbackStateAtom,
  currentTimeAtom,
  durationAtom,
  bufferedAtom,
  hasScrobbledAtom,
} from "@/lib/store/player";
import {
  serverQueueStateAtom,
  fetchQueueAtom,
  isRestoringQueueAtom,
  queueWindowAtom,
} from "@/lib/store/server-queue";
import {
  serverConnectionAtom,
  isHydratedAtom,
  accountKey,
} from "@/lib/store/auth";
import { effectiveSessionIdAtom } from "@/lib/store/session";
import { getClient } from "@/lib/api/client";
import { getActiveAudio } from "@/lib/audio/web-audio";
import {
  setIsIntentionalStop,
  resetPlaybackRuntimeState,
} from "@/lib/audio/engine-state";

interface LifecycleDeps {
  lastProcessedSignalRef: React.MutableRefObject<number>;
}

export function useAudioLifecycle({ lastProcessedSignalRef }: LifecycleDeps) {
  const serverConnection = useAtomValue(serverConnectionAtom);
  const isHydrated = useAtomValue(isHydratedAtom);
  const currentSessionId = useAtomValue(effectiveSessionIdAtom);
  const fetchQueue = useSetAtom(fetchQueueAtom);

  // Direct atom setters for account-change reset
  const setPlaybackState = useSetAtom(playbackStateAtom);
  const setCurrentTime = useSetAtom(currentTimeAtom);
  const setDuration = useSetAtom(durationAtom);
  const setBuffered = useSetAtom(bufferedAtom);
  const setHasScrobbled = useSetAtom(hasScrobbledAtom);
  const setServerQueueState = useSetAtom(serverQueueStateAtom);
  const setQueueWindow = useSetAtom(queueWindowAtom);
  const setIsRestoringQueue = useSetAtom(isRestoringQueueAtom);

  // Track which account/session pair has had its initial queue restored.
  const initialQueueFetchKeyRef = useRef<string | null>(null);

  // Fetch initial queue on mount - wait for hydration and client to be ready
  useEffect(() => {
    if (!isHydrated) return;
    if (!serverConnection) return;
    if (!currentSessionId) return;
    const initialFetchKey = `${accountKey(serverConnection)}:${currentSessionId}`;
    if (initialQueueFetchKeyRef.current === initialFetchKey) return;
    const client = getClient();
    if (!client) return;
    initialQueueFetchKeyRef.current = initialFetchKey;
    fetchQueue();
  }, [isHydrated, serverConnection, currentSessionId, fetchQueue]);

  // Reset playback and queue when user account changes (user switch)
  const previousAccountKeyRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const currentKey = serverConnection ? accountKey(serverConnection) : null;

    // Skip on initial mount
    if (previousAccountKeyRef.current === undefined) {
      previousAccountKeyRef.current = currentKey;
      return;
    }

    // Skip if same account
    if (previousAccountKeyRef.current === currentKey) {
      return;
    }

    previousAccountKeyRef.current = currentKey;
    initialQueueFetchKeyRef.current = null;

    // Reset playback identity immediately.
    resetPlaybackRuntimeState();
    lastProcessedSignalRef.current = -1;

    // Stop playback from the old account.
    const audio = getActiveAudio();
    if (audio) {
      setIsIntentionalStop(true);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    }

    // Reset atoms
    setPlaybackState("idle");
    setCurrentTime(0);
    setDuration(0);
    setBuffered(0);
    setHasScrobbled(false);
    setIsRestoringQueue(true);
    setServerQueueState(null);
    setQueueWindow(null);
  }, [
    serverConnection,
    setPlaybackState,
    setCurrentTime,
    setDuration,
    setBuffered,
    setHasScrobbled,
    setIsRestoringQueue,
    setServerQueueState,
    setQueueWindow,
    lastProcessedSignalRef,
  ]);
}

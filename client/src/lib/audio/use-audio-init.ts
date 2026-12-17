/**
 * One-time audio engine initialization: sets up web audio and attaches
 * all event listeners.
 *
 * Extracted from useAudioEngineInit — Effect 6.
 */

import { useEffect, useRef } from "react";
import { useAtom, useSetAtom, useStore, useAtomValue } from "jotai";
import { sleepAtBoundary, sleepTimerAtom } from "./sleep-timer";
import {
  effectiveSessionIdAtom,
  isRemoteControllingAtom,
} from "@/lib/store/session";
import { audioElementAtom } from "@/lib/store/player";
import {
  reportListeningOnPageHide,
  stopListeningUpdateInterval,
} from "@/lib/audio/listening";
import {
  audioElements,
  initializeWebAudio,
  getGlobalAudio,
  getActiveAudio,
} from "@/lib/audio/web-audio";
import { setIsLoadingNewTrack } from "./engine-state";
import { createWebAudioHandlers } from "./web-audio-handlers";
import type { EngineStateSnapshot, EngineSetters } from "./engine-types";

interface AudioInitDeps {
  stateRef: React.RefObject<EngineStateSnapshot>;
  settersRef: React.RefObject<EngineSetters>;
  lastStreamUrlRef: React.MutableRefObject<string | null>;
}

export function useAudioInit({
  stateRef,
  settersRef,
  lastStreamUrlRef,
}: AudioInitDeps) {
  const setAudioElement = useSetAtom(audioElementAtom);
  const store = useStore();
  const [timer, setTimer] = useAtom(sleepTimerAtom);
  const remote = useAtomValue(isRemoteControllingAtom);
  const sessionId = useAtomValue(effectiveSessionIdAtom);
  useEffect(() => () => setTimer(null), [sessionId, setTimer]);
  useEffect(() => {
    if (!timer) return;
    if (remote) {
      setTimer(null);
      return;
    }
    if (typeof timer !== "object") return;
    const expire = () => {
      if (store.get(sleepTimerAtom) !== timer || Date.now() < timer.deadline)
        return;
      setTimer(null);
      setIsLoadingNewTrack(false);
      getActiveAudio()?.pause();
      settersRef.current.setPlaybackState("paused");
    };
    const id = window.setTimeout(
      expire,
      Math.max(0, timer.deadline - Date.now()),
    );
    // Background tabs can throttle JS timers. Check the same deadline on
    // both audio elements, since a gapless transition swaps the active one.
    const check = () => {
      if (!getActiveAudio()?.ended) expire();
    };
    const elements = [...audioElements];
    for (const element of elements)
      element?.addEventListener("timeupdate", check);
    return () => {
      window.clearTimeout(id);
      for (const element of elements)
        element?.removeEventListener("timeupdate", check);
    };
  }, [timer, remote, setTimer, store, settersRef]);

  const initializedRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (initializedRef.current) return;
    initializedRef.current = true;

    // Web audio initialization
    const audio = getGlobalAudio();
    if (!audio) return;
    setAudioElement(audio);

    const audio1 = audioElements[1];
    if (!audio1) return;

    // Initialize Web Audio API with both elements immediately
    initializeWebAudio(audioElements[0]!, audio1);

    // Create all web audio event handlers
    const { events, clearStallTimer } = createWebAudioHandlers({
      consumeSleepTimer: () => {
        if (!sleepAtBoundary(store.get(sleepTimerAtom), stateRef.current))
          return false;
        store.set(sleepTimerAtom, null);
        return true;
      },
      stateRef,
      settersRef,
      lastStreamUrlRef,
    });

    // Attach event listeners to BOTH elements (handlers check isFromActive)
    for (const element of [audioElements[0]!, audio1]) {
      for (const [event, handler] of events) {
        element.addEventListener(event, handler);
      }
    }

    window.addEventListener("pagehide", reportListeningOnPageHide);

    // Cleanup
    return () => {
      window.removeEventListener("pagehide", reportListeningOnPageHide);
      clearStallTimer();
      for (const element of [audioElements[0], audioElements[1]]) {
        if (!element) continue;
        for (const [event, handler] of events) {
          element.removeEventListener(event, handler);
        }
      }
      stopListeningUpdateInterval();
      initializedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Intentionally run once on mount
  }, []);
}

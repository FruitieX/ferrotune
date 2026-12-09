/**
 * Settings sync effects: volume, clipping detection.
 *
 * Extracted from useAudioEngineInit — Effects 8, 9, 10.
 */

import { useEffect } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import {
  effectiveVolumeAtom,
  playbackStateAtom,
  clippingDetectionEnabledAtom,
  clippingStateAtom,
} from "@/lib/store/player";
import {
  startClippingDetection,
  stopClippingDetection,
} from "@/lib/audio/clipping-detector";
import {
  audioElements,
  activeIndex,
  analyserNode,
} from "@/lib/audio/web-audio";

export function useSettingsSync() {
  const effectiveVolume = useAtomValue(effectiveVolumeAtom);
  const playbackState = useAtomValue(playbackStateAtom);
  const clippingDetectionEnabled = useAtomValue(clippingDetectionEnabledAtom);
  const setClippingState = useSetAtom(clippingStateAtom);

  // Update volume on both elements
  useEffect(() => {
    for (const el of audioElements) {
      if (el) el.volume = effectiveVolume;
    }
  }, [effectiveVolume]);

  // Start/stop clipping detection when the setting changes
  useEffect(() => {
    if (!clippingDetectionEnabled) {
      stopClippingDetection();
      setClippingState(null);
    } else if (
      playbackState === "playing" &&
      analyserNode &&
      audioElements[activeIndex]
    ) {
      const audio = audioElements[activeIndex]!;
      startClippingDetection(
        analyserNode,
        setClippingState,
        () => audio.volume,
      );
    }
  }, [clippingDetectionEnabled, setClippingState, playbackState]);
}

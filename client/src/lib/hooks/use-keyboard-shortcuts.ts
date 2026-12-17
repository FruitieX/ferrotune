import { useNavigate } from "react-router-dom";
import { useEffect } from "react";
import { isConnectedAtom } from "@/lib/store/auth";
import { commandPaletteOpenAtom } from "@/lib/store/ui";
import { useSetAtom, useAtomValue } from "jotai";
import {
  useAudioEngine,
  useVolumeControl,
  useShuffle,
  useRepeatMode,
} from "@/lib/audio/hooks";
import {
  playbackStateAtom,
  audioElementAtom,
  durationAtom,
} from "@/lib/store/player";
import { serverQueueStateAtom } from "@/lib/store/server-queue";
import { moveMediaFocus } from "./media-navigation";
import { resolveShortcut } from "@/lib/hooks/keyboard-shortcut-target";

/**
 * Global keyboard shortcuts hook.
 * Should be called once in a top-level component.
 *
 * Shortcuts (see `resolveShortcut` for when focus keeps the key):
 * - Space: Play/Pause
 * - Arrow Left / Right: Seek 5 seconds (Shift: 30 seconds)
 * - Ctrl/Cmd + Arrow Up / Down: Volume up/down 5% (plain arrows scroll)
 * - M: Mute/Unmute
 * - N / MediaTrackNext: Next track
 * - P / MediaTrackPrevious: Previous track
 * - S: Toggle shuffle
 * - R: Cycle repeat mode
 * - /: Focus search
 * - Ctrl/Cmd+K: Command palette
 */
export function useKeyboardShortcuts() {
  const setPalette = useSetAtom(commandPaletteOpenAtom);
  const connected = useAtomValue(isConnectedAtom);
  const navigate = useNavigate();
  const playbackState = useAtomValue(playbackStateAtom);
  const audioElement = useAtomValue(audioElementAtom);
  const duration = useAtomValue(durationAtom);
  const queueState = useAtomValue(serverQueueStateAtom);

  const { togglePlayPause, next, previous, seek } = useAudioEngine();
  const { changeVolume, volume, toggleMute } = useVolumeControl();
  const { toggleShuffle } = useShuffle();
  const { cycleRepeatMode } = useRepeatMode();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      // event.target is retargeted to the host of a shadow root (e.g. the
      // feedback widget); the first path entry is the element really focused.
      const target = event.composedPath()[0] ?? event.target;
      if (moveMediaFocus(event, target)) return;
      const action = resolveShortcut(
        event,
        target instanceof HTMLElement ? target : null,
      );
      if (!action || (action === "palette" && !connected)) return;
      event.preventDefault();

      const seekAmount = event.shiftKey ? 30 : 5;
      switch (action) {
        case "palette":
          if (!event.repeat) setPalette((open) => !open);
          break;
        case "search": {
          // Focus the page's search input, or open the search page.
          const searchInput = document.querySelector<HTMLInputElement>(
            'input[type="text"][placeholder*="Search"]',
          );
          if (searchInput) {
            searchInput.focus();
          } else {
            navigate("/search");
          }
          break;
        }
        case "togglePlay":
          if (
            (queueState && queueState.totalCount > 0) ||
            playbackState === "playing" ||
            playbackState === "paused"
          ) {
            togglePlayPause();
          }
          break;
        case "seekBack":
          if (audioElement && duration > 0) {
            seek(Math.max(0, audioElement.currentTime - seekAmount));
          }
          break;
        case "seekForward":
          if (audioElement && duration > 0) {
            seek(Math.min(duration, audioElement.currentTime + seekAmount));
          }
          break;
        case "volumeUp":
          changeVolume(Math.min(1, volume + 0.05));
          break;
        case "volumeDown":
          changeVolume(Math.max(0, volume - 0.05));
          break;
        case "mute":
          toggleMute();
          break;
        case "next":
          next();
          break;
        case "previous":
          previous();
          break;
        case "shuffle":
          toggleShuffle();
          break;
        case "repeat":
          cycleRepeatMode();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    connected,
    setPalette,
    audioElement,
    duration,
    queueState,
    playbackState,
    togglePlayPause,
    next,
    previous,
    seek,
    changeVolume,
    volume,
    toggleMute,
    toggleShuffle,
    cycleRepeatMode,
    navigate,
  ]);
}

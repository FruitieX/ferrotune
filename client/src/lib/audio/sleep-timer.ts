import { atom } from "jotai";
import type { EngineStateSnapshot } from "./engine-types";

export type SleepTimer = { deadline: number } | "track" | "album";
export const sleepTimerAtom = atom<SleepTimer | null>(null);

// The next queue entry, including Up Next, determines the album boundary.
// Never wrap or repeat past the stopping point.
export function sleepAtBoundary(
  timer: SleepTimer | null,
  state: Pick<EngineStateSnapshot, "currentSong" | "nextSong" | "queueState">,
) {
  if (!timer) return false;
  if (typeof timer === "object") return Date.now() >= timer.deadline;
  const { currentSong, nextSong, queueState } = state;
  return (
    timer === "track" ||
    !queueState ||
    queueState.repeatMode === "one" ||
    queueState.currentIndex + 1 >= queueState.totalCount ||
    !currentSong?.albumId ||
    currentSong.albumId !== nextSong?.albumId
  );
}

/**
 * How long after the page becomes visible a track change still counts as
 * catching up (the queue, session stream and audio element report what
 * happened while the page was hidden) rather than one the listener watched.
 */
export const FOREGROUND_SETTLE_MS = 3000;

// performance.now() when the page last became visible; null while hidden.
let visibleSince: number | null =
  typeof document === "undefined" || document.hidden ? null : 0;

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    visibleSince = document.hidden ? null : performance.now();
  });
}

/**
 * Whether the page has been on screen long enough that a change happening now
 * was seen live: false while hidden and right after the page comes back.
 */
export function isSettledInForeground(now = performance.now()): boolean {
  return visibleSince !== null && now - visibleSince >= FOREGROUND_SETTLE_MS;
}

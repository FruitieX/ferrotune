/**
 * Repeatable song likes on top of favorites. Each tap adds a like; a tap
 * within this window of the newest like undoes it instead (the server's
 * `LIKE_UNDO_WINDOW`), so tapping repeatedly never piles up likes.
 */
export const LIKE_UNDO_WINDOW_MS = 12 * 60 * 60 * 1000;

/** Whether the next like tap would undo the newest like. */
export function isRecentlyLiked(
  lastLiked: string | null | undefined,
  now = Date.now(),
): boolean {
  if (!lastLiked) return false;
  const likedAt = Date.parse(lastLiked);
  return Number.isFinite(likedAt) && now - likedAt < LIKE_UNDO_WINDOW_MS;
}

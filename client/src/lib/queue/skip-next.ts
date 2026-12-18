/** Explicit Next bypasses repeat-one. Natural repeat-one stays in the player. */
export function skipNext(
  current: number,
  total: number,
  repeat: string,
  shuffle: boolean,
) {
  if (total <= 0) return null;
  if (current + 1 < total) return { index: current + 1, reshuffle: false };
  return repeat === "all" ? { index: 0, reshuffle: shuffle } : null;
}

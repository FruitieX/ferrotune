/** Compact only the visible rows. Server positions never change when folding history. */
export function queueHistory(
  current: number,
  historyStart: number,
  hideEarlier: boolean,
  hidePlayed: boolean,
) {
  const earlier = Math.max(0, Math.min(historyStart, current));
  const played = current - earlier;
  // The two sections are adjacent, so folding either or both leaves one gap.
  const gap = hideEarlier ? 0 : earlier;
  const hidden = (hideEarlier ? earlier : 0) + (hidePlayed ? played : 0);
  return { earlier, played, gap, hidden, currentRow: current - hidden };
}

export function queuePosition(row: number, gap: number, hidden: number) {
  return row < gap ? row : row + hidden;
}

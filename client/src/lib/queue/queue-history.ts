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
  const headerCount = Number(earlier > 0) + Number(played > 0);
  const playedHeader =
    played > 0 ? Number(earlier > 0) + (hideEarlier ? 0 : earlier) : -1;
  return {
    earlier,
    played,
    gap,
    hidden,
    headerCount,
    playedHeader,
    currentRow: current - hidden + headerCount,
  };
}

/** Headers participate in scrolling, never in queue requests or drag positions. */
export function queueRow(row: number, layout: ReturnType<typeof queueHistory>) {
  if (layout.earlier && row === 0) return "earlier";
  if (row === layout.playedHeader) return "played";
  const song =
    row -
    Number(layout.earlier > 0) -
    Number(layout.playedHeader >= 0 && row > layout.playedHeader);
  return song < layout.gap ? song : song + layout.hidden;
}

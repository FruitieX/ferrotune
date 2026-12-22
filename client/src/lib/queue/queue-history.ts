/** The playing card leads the list. Only the history rows can be folded. */
export function queueHistory(
  current: number,
  historyStart: number,
  expanded: boolean,
) {
  const earlier = Math.max(0, Math.min(historyStart, current));
  return {
    current,
    earlier,
    played: current - earlier,
    hidden: expanded ? 0 : current,
    headerCount: Number(current > 0),
  };
}

/** Translate virtual rows to server positions without building a queue-sized array. */
export function queueRow(row: number, layout: ReturnType<typeof queueHistory>) {
  if (row === 0) return layout.current;
  if (!layout.headerCount) return row;
  if (row === 1) return "history";
  const position = row - 2 + layout.hidden;
  return position < layout.current ? position : position + 1;
}

/** Find a visible entry in the virtual list after expanding history if needed. */
export function queueRowIndex(
  position: number,
  layout: ReturnType<typeof queueHistory>,
) {
  if (position === layout.current) return 0;
  if (position < layout.current) return position + 2;
  return position + layout.headerCount - layout.hidden;
}

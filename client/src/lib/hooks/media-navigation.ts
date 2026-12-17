/** Move within the mounted part of a media list. Scrolling the focused item
 * into view lets the virtualizer render the next rows before the next key. */
export function moveMediaFocus(
  event: KeyboardEvent,
  target: EventTarget | null,
) {
  if (
    event.defaultPrevented ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !event.key.startsWith("Arrow") ||
    !(target instanceof HTMLElement) ||
    !target.hasAttribute("data-media-primary")
  )
    return false;
  const list = target.closest<HTMLElement>("[data-media-list]");
  if (!list) return false;
  const horizontal = event.key === "ArrowLeft" || event.key === "ArrowRight";
  if (horizontal && list.dataset.mediaList === "rows") return false;
  if (!horizontal && list.dataset.mediaList === "horizontal") return false;
  const items = Array.from(
    list.querySelectorAll<HTMLElement>("[data-media-primary]"),
  );
  const index = items.indexOf(target);
  const columns =
    list.dataset.mediaList === "grid"
      ? Number(list.dataset.columns) ||
        getComputedStyle(list).gridTemplateColumns.split(" ").length
      : 1;
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  const step = horizontal ? 1 : columns;
  const next = items[index + (forward ? step : -step)];
  event.preventDefault();
  if (next) {
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  return true;
}

/** Lyrics fields must retain line breaks even in the generic tag editors. */
export function isLyricsKey(key: string) {
  return /^(lyrics|unsynced ?lyrics|syncedlyrics|uslt:.*|©lyr|----:com\.apple\.iTunes:unsyncedlyrics)$/i.test(
    key.trim(),
  );
}

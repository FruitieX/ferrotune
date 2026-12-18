/** One play of one song, from its first second until the next track starts. */
export interface TrackedPlay {
  songId: string;
  /** When the play began; the server keeps one session per song and start. */
  startedAt: number;
  listenedSeconds: number;
}

export function listeningReport(play: TrackedPlay, skipped: boolean) {
  if (play.listenedSeconds < 5) return null;
  return {
    songId: play.songId,
    startedAt: play.startedAt,
    durationSeconds: Math.round(play.listenedSeconds),
    skipped,
  };
}

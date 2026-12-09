// Pure helpers for the Ferrotune Cast receiver. Nothing here touches the DOM
// or the Cast SDK, so the e2e test can drive the same functions the page uses.

/** Bar height drawn while a song's waveform loads (matches the web client). */
export const FLAT_BAR_HEIGHT = 0.15;

/** How long playback may sit buffering before the receiver nudges it. */
export const STALL_THRESHOLD_MS = 5000;

/** Seeks tried per stall before leaving recovery to the sender. */
export const MAX_STALL_SEEKS = 2;

/** `m:ss`, or `h:mm:ss` from an hour up, like the web client. */
export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function isRecord(value) {
  return typeof value === "object" && value !== null;
}

function nonEmpty(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function parseUrl(value) {
  try {
    return value ? new URL(value) : null;
  } catch {
    return null;
  }
}

/**
 * The waveform endpoint on the server a stream URL points at, authenticated
 * with the stream's own media URL token.
 */
export function waveformUrlFor(streamUrl, songId) {
  const url = parseUrl(streamUrl);
  if (!url || !songId) return null;
  const token = url.searchParams.get("urlToken");
  const path = url.pathname.replace(/\/api\/stream\/?$/, "");
  const waveform = new URL(
    `${path}/api/songs/${encodeURIComponent(songId)}/waveform`,
    url.origin,
  );
  if (token) waveform.searchParams.set("urlToken", token);
  return waveform.toString();
}

/**
 * `"r, g, b"` for an accent the sender passed as `#rrggbb` (Android) or
 * `rgb(r, g, b)` (web), or null for anything else.
 */
export function accentRgb(value) {
  if (typeof value !== "string") return null;
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})/i.exec(
    value.trim(),
  );
  if (!rgb) return null;
  const channels = rgb.slice(1, 4).map(Number);
  return channels.every((c) => c <= 255) ? channels.join(", ") : null;
}

/** What the screen shows for one Cast `MediaInformation`. */
export function trackFromMedia(media) {
  if (!isRecord(media)) return null;
  const metadata = isRecord(media.metadata) ? media.metadata : {};
  const customData = isRecord(media.customData) ? media.customData : {};
  const streamUrl = nonEmpty(media.contentUrl) ?? nonEmpty(media.contentId);
  const songId = nonEmpty(customData.songId);
  const images = Array.isArray(metadata.images) ? metadata.images : [];
  const coverUrl = images.map((image) => nonEmpty(image?.url)).find(Boolean);
  const duration = Number(media.duration);

  return {
    key: songId ?? streamUrl ?? "",
    songId,
    title: nonEmpty(metadata.title) ?? nonEmpty(metadata.songName) ?? "",
    artist: nonEmpty(metadata.artist) ?? nonEmpty(metadata.albumArtist) ?? "",
    album: nonEmpty(metadata.albumName) ?? "",
    coverUrl: coverUrl ?? null,
    accent: accentRgb(customData.accent),
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : 0,
    waveformUrl: waveformUrlFor(streamUrl, songId),
  };
}

/** The queue item after the playing one, if the receiver has it. */
export function upNextFrom(items, currentIndex) {
  if (!Array.isArray(items) || !Number.isInteger(currentIndex)) return null;
  const next = items[currentIndex + 1];
  return next ? trackFromMedia(next.media) : null;
}

/** Averages (or repeats) source heights into `count` bars. */
export function downsample(source, count) {
  if (count <= 0) return [];
  if (!Array.isArray(source) || source.length === 0) {
    return new Array(count).fill(FLAT_BAR_HEIGHT);
  }
  const result = new Array(count);
  if (count >= source.length) {
    for (let i = 0; i < count; i++) {
      result[i] = source[Math.floor((i * source.length) / count)];
    }
    return result;
  }
  const ratio = source.length / count;
  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.ceil((i + 1) * ratio), source.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += source[j];
    result[i] = sum / (end - start);
  }
  return result;
}

function easeOutCubic(t) {
  return 1 - Math.pow(1 - t, 3);
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

const SWEEP_WIDTH = 0.15;
const SWEEP_GAP = 0.4;

/** Progress (0…1) at which every bar has finished its track-change sweep. */
export const SWEEP_END = 1 + SWEEP_WIDTH + SWEEP_GAP;

/**
 * Height of the bar at `x` (0…1 across the bar) `progress` into a track
 * change, like the web client's sweep: old bars flatten behind a moving
 * front and the new ones rise behind a second front.
 */
export function sweepHeight(from, to, x, progress) {
  const outFront = progress * SWEEP_END;
  const inFront = outFront - SWEEP_GAP;
  const inT = clamp01((inFront - x) / SWEEP_WIDTH);
  if (inT > 0) {
    return FLAT_BAR_HEIGHT + (to - FLAT_BAR_HEIGHT) * easeOutCubic(inT);
  }
  const outT = clamp01((outFront - x) / SWEEP_WIDTH);
  return from + (FLAT_BAR_HEIGHT - from) * easeOutCubic(outT);
}

/**
 * Notices playback stuck buffering and says when to nudge it. The Cast media
 * element never retries a stream the server dropped (a restart, a network
 * blip); seeking to where it stands makes it request the rest again.
 */
export class StallWatchdog {
  constructor({
    thresholdMs = STALL_THRESHOLD_MS,
    maxSeeks = MAX_STALL_SEEKS,
  } = {}) {
    this.thresholdMs = thresholdMs;
    this.maxSeeks = maxSeeks;
    this.reset(null);
  }

  reset(itemKey) {
    this.itemKey = itemKey;
    this.bufferingSince = null;
    this.seeks = 0;
    this.stallPosition = null;
  }

  /**
   * Feed the player's state; returns `{ seekTo }` when playback has been
   * buffering for the threshold, else null.
   */
  observe({ itemKey, state, positionSec, now }) {
    if (itemKey !== this.itemKey) this.reset(itemKey);

    if (state !== "BUFFERING") {
      this.bufferingSince = null;
      // Playing well past the stall means it recovered; a later stall gets
      // its own seeks.
      if (
        state === "PLAYING" &&
        this.stallPosition !== null &&
        positionSec > this.stallPosition + 2
      ) {
        this.seeks = 0;
        this.stallPosition = null;
      }
      return null;
    }

    if (this.bufferingSince === null) {
      this.bufferingSince = now;
      return null;
    }
    if (now - this.bufferingSince < this.thresholdMs) return null;
    if (this.seeks >= this.maxSeeks) return null;

    this.seeks += 1;
    this.bufferingSince = now;
    this.stallPosition = positionSec;
    return { seekTo: Math.max(0, positionSec) };
  }
}

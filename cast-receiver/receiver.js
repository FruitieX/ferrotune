// Ferrotune Cast receiver: a CAF Web Receiver that plays the queue the
// sender loads and draws it like the web client's fullscreen player.
//
// Opened outside a Cast device with `?demo`, it plays a fake track instead,
// for previews (`?demo&state=paused|buffering&cover=<url>&accent=%23rrggbb`).

import {
  FLAT_BAR_HEIGHT,
  StallWatchdog,
  accentRgb,
  downsample,
  formatTime,
  sweepHeight,
  trackFromMedia,
  upNextFrom,
} from "./lib.js";

const DEFAULT_ACCENT = "220, 105, 46";
const SWEEP_MS = 900;
const TICK_MS = 500;
/** IDLE this long with nothing loaded shows the idle screen (not between tracks). */
const IDLE_SCREEN_DELAY_MS = 1500;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const body = document.body;

function log(event, fields = {}) {
  console.debug(`[ferrotune-receiver] ${event}`, fields);
}

// ------------------------------------------------------------------- clock

function tickClock() {
  $("clock").textContent = new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}
tickClock();
setInterval(tickClock, 5000);

// ------------------------------------------------------------------ accent

let accent = DEFAULT_ACCENT;

function applyAccent(rgb) {
  const next = rgb ?? DEFAULT_ACCENT;
  if (next === accent) return;
  accent = next;
  root.style.setProperty("--primary-rgb", accent);
  waveform.redraw();
}

// --------------------------------------------------------- cover + backdrop

const artLayers = [...document.querySelectorAll(".art")];
const backdropLayers = [...document.querySelectorAll(".backdrop-layer")];
let artLayer = 0;
let backdropLayer = 0;
let coverUrl = null;

function paintBackdrop(image) {
  backdropLayer = (backdropLayer + 1) % backdropLayers.length;
  const canvas = backdropLayers[backdropLayer];
  const ctx = canvas.getContext("2d");
  // Drawing the cover at 24 px and letting the GPU scale it up gives the
  // blurred backdrop for almost nothing; a cross-origin cover only taints the
  // canvas, which is never read back.
  ctx.imageSmoothingQuality = "high";
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  backdropLayers.forEach((layer, i) =>
    layer.classList.toggle("is-visible", i === backdropLayer),
  );
  body.classList.add("has-backdrop");
}

function clearCover() {
  artLayers.forEach((layer) => layer.classList.remove("is-visible"));
  backdropLayers.forEach((layer) => layer.classList.remove("is-visible"));
  body.classList.remove("has-backdrop");
}

function showCover(url) {
  if (url === coverUrl) return;
  coverUrl = url;
  if (!url) {
    clearCover();
    return;
  }
  const next = (artLayer + 1) % artLayers.length;
  const img = artLayers[next];
  img.onload = () => {
    if (coverUrl !== url) return;
    artLayer = next;
    artLayers.forEach((layer, i) =>
      layer.classList.toggle("is-visible", i === next),
    );
    paintBackdrop(img);
  };
  img.onerror = () => {
    if (coverUrl !== url) return;
    log("cover_failed", { url });
    clearCover();
  };
  img.src = url;
}

// ---------------------------------------------------------------- waveform

const waveform = (() => {
  const container = $("wave");
  const base = $("wave-base");
  const progress = $("wave-progress");
  const played = $("wave-played");

  let from = [];
  let to = [];
  let shown = [];
  let sweepStart = null;
  let frame = null;
  let fraction = 0;

  function layout() {
    const rect = container.getBoundingClientRect();
    const gap = Math.max(2, Math.round(window.innerHeight * 0.0028));
    const minBar = Math.round(gap * 1.4);
    const count = Math.max(
      1,
      Math.floor((rect.width + gap) / (minBar + gap)),
    );
    const barWidth = (rect.width - (count - 1) * gap) / count;
    return { rect, gap, count, barWidth };
  }

  function drawBars(canvas, heights, color, { rect, gap, count, barWidth }) {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(rect.width * dpr);
    const height = Math.round(rect.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = color;
    const centerY = rect.height / 2;
    const radius = Math.min(barWidth / 2, 3);
    for (let i = 0; i < count; i++) {
      const barHeight = Math.max(barWidth, (heights[i] ?? FLAT_BAR_HEIGHT) * rect.height);
      const x = i * (barWidth + gap);
      const y = centerY - barHeight / 2;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(x, y, barWidth, barHeight, radius);
      } else {
        ctx.rect(x, y, barWidth, barHeight);
      }
      ctx.fill();
    }
  }

  function paint(heights) {
    const geometry = layout();
    if (geometry.rect.width === 0) return;
    const bars = downsample(heights, geometry.count);
    drawBars(base, bars, getComputedStyle(root).getPropertyValue("--unplayed").trim() || "#52525b", geometry);
    drawBars(progress, bars, `rgb(${accent})`, geometry);
  }

  function step(now) {
    frame = null;
    if (sweepStart === null) return;
    const t = Math.min(1, (now - sweepStart) / SWEEP_MS);
    const count = Math.max(from.length, to.length, 1);
    shown = new Array(count);
    for (let i = 0; i < count; i++) {
      const x = i / count;
      shown[i] = sweepHeight(from[i] ?? FLAT_BAR_HEIGHT, to[i] ?? FLAT_BAR_HEIGHT, x, t);
    }
    paint(shown);
    if (t < 1) {
      frame = requestAnimationFrame(step);
    } else {
      sweepStart = null;
      shown = to;
    }
  }

  /** Sweeps from what is shown to `heights` (flat while a waveform loads). */
  function setHeights(heights) {
    const target = heights && heights.length ? heights : [];
    const count = layout().count;
    from = downsample(shown, count);
    to = target.length ? downsample(target, count) : new Array(count).fill(FLAT_BAR_HEIGHT);
    sweepStart = performance.now();
    if (frame === null) frame = requestAnimationFrame(step);
  }

  function setProgress(next, jump) {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(next) ? next : 0));
    const jumped = jump || Math.abs(clamped - fraction) > 0.05;
    fraction = clamped;
    played.classList.toggle("is-jumping", jumped);
    played.style.clipPath = `inset(0 ${((1 - clamped) * 100).toFixed(3)}% 0 0)`;
    if (jumped) {
      // Let the jump land, then go back to gliding between ticks.
      requestAnimationFrame(() => played.classList.remove("is-jumping"));
    }
  }

  window.addEventListener("resize", () => paint(shown));

  return {
    setHeights,
    setProgress,
    redraw: () => paint(shown),
    shownHeights: () => shown,
  };
})();

const waveformCache = new Map();

async function loadWaveform(track) {
  if (!track.waveformUrl || !track.songId) return null;
  if (waveformCache.has(track.songId)) return waveformCache.get(track.songId);
  try {
    const response = await fetch(track.waveformUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { heights } = await response.json();
    const result = Array.isArray(heights) ? heights : null;
    waveformCache.set(track.songId, result);
    if (waveformCache.size > 40) {
      waveformCache.delete(waveformCache.keys().next().value);
    }
    return result;
  } catch (error) {
    log("waveform_failed", { songId: track.songId, error: String(error) });
    return null;
  }
}

// -------------------------------------------------------------- now playing

let track = null;

function retrigger(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
}

function showTrack(next) {
  if (next?.key === track?.key) {
    // Same song, maybe with more detail (a later status brings the accent).
    if (next) applyAccent(next.accent);
    return;
  }
  track = next;
  if (!track) return;

  log("track", { songId: track.songId, title: track.title });
  $("title").textContent = track.title;
  $("artist").textContent = track.artist;
  $("album").textContent = track.album;
  retrigger($("meta"), "is-entering");
  applyAccent(track.accent);
  showCover(track.coverUrl);
  waveform.setProgress(0, true);
  waveform.setHeights(null);

  const key = track.key;
  loadWaveform(track).then((heights) => {
    if (heights && track?.key === key) waveform.setHeights(heights);
  });
}

let upNextKey = null;

function showUpNext(next) {
  const card = $("up-next");
  const key = next?.key ?? null;
  if (key === upNextKey) return;
  upNextKey = key;
  card.classList.toggle("is-hidden", !next);
  if (!next) return;
  $("next-title").textContent = next.title;
  $("next-artist").textContent = next.artist;
  const art = $("next-art");
  if (next.coverUrl) {
    art.onerror = () => art.removeAttribute("src");
    art.src = next.coverUrl;
  } else {
    art.removeAttribute("src");
  }
}

// ------------------------------------------------------------------- player

/**
 * The player the screen follows: CAF's PlayerManager on a Cast device, a
 * scripted one in demo mode. Both expose the same small surface.
 */
function castPlayer() {
  const context = cast.framework.CastReceiverContext.getInstance();
  const player = context.getPlayerManager();
  player.setMediaElement($("media"));

  const listeners = new Set();
  const notify = () => listeners.forEach((listener) => listener());
  const events = cast.framework.events.EventType;
  for (const type of [
    events.MEDIA_STATUS,
    events.PLAYER_LOAD_COMPLETE,
    events.PLAYING,
    events.PAUSE,
    events.BUFFERING,
    events.MEDIA_FINISHED,
    events.ERROR,
  ]) {
    if (type) player.addEventListener(type, notify);
  }

  context.addEventListener(cast.framework.system.EventType.SENDER_CONNECTED, () =>
    log("sender_connected"),
  );

  const options = new cast.framework.CastReceiverOptions();
  // Progressive audio only: skip loading the HLS/DASH players.
  options.skipPlayersLoad = true;
  options.statusText = "Ferrotune";
  context.start(options);

  return {
    onChange: (listener) => listeners.add(listener),
    media: () => player.getMediaInformation() ?? null,
    state: () => player.getPlayerState(),
    position: () => player.getCurrentTimeSec(),
    duration: () => player.getDurationSec(),
    upNext: () => {
      const queue = player.getQueueManager?.();
      return queue ? upNextFrom(queue.getItems(), queue.getCurrentItemIndex()) : null;
    },
    seek: (seconds) => player.seek(seconds),
  };
}

function demoPlayer(params) {
  const cover = params.get("cover");
  const state = (params.get("state") ?? "playing").toUpperCase();
  const media = {
    contentId: "https://music.example.com/api/stream?id=demo",
    duration: 245,
    metadata: {
      title: params.get("title") ?? "Northern Lights Over the Harbour",
      artist: params.get("artist") ?? "The Midnight Orchestra",
      albumName: params.get("album") ?? "Coastal Nights",
      images: cover ? [{ url: cover }] : [],
    },
    customData: { songId: "demo", accent: params.get("accent") },
  };
  const next = {
    media: {
      contentId: "https://music.example.com/api/stream?id=demo-2",
      metadata: { title: "Tidewater", artist: "Robin Vale", images: cover ? [{ url: cover }] : [] },
      customData: { songId: "demo-2" },
    },
  };
  const startedAt = performance.now() - 97_000;
  const heights = Array.from({ length: 160 }, (_, i) =>
    Math.min(1, 0.25 + 0.55 * Math.abs(Math.sin(i / 7) * Math.cos(i / 17)) + 0.2 * Math.random()),
  );
  waveformCache.set("demo", heights);

  return {
    onChange: () => {},
    media: () => media,
    state: () => state,
    position: () =>
      state === "PLAYING" ? ((performance.now() - startedAt) / 1000) % 245 : 97,
    duration: () => 245,
    upNext: () => trackFromMedia(next.media),
    seek: () => {},
  };
}

// --------------------------------------------------------------------- loop

const params = new URLSearchParams(location.search);
const player =
  params.has("demo") || typeof cast === "undefined" ? demoPlayer(params) : castPlayer();
const watchdog = new StallWatchdog();
let idleSince = null;

function render() {
  const now = performance.now();
  const media = player.media();
  const state = player.state();

  // Between queue items the player goes IDLE for a moment; only a lasting
  // IDLE is the end of playback (the last track's media lingers after it).
  if (state !== "IDLE") {
    idleSince = null;
  } else if (idleSince === null) {
    idleSince = now;
  }
  const idle = !media || (idleSince !== null && now - idleSince >= IDLE_SCREEN_DELAY_MS);
  body.classList.toggle("is-idle", idle);
  if (idle) {
    watchdog.reset(null);
    return;
  }

  showTrack(trackFromMedia(media));
  showUpNext(player.upNext());

  body.classList.toggle("is-paused", state === "PAUSED");
  body.classList.toggle("is-buffering", state === "BUFFERING");
  $("status-label").textContent = state === "PAUSED" ? "Paused" : "Now playing";

  const position = player.position() || 0;
  const reported = player.duration();
  const duration =
    Number.isFinite(reported) && reported > 0 ? reported : track?.durationSec || 0;
  $("elapsed").textContent = formatTime(position);
  $("remaining").textContent = `\u2212${formatTime(Math.max(0, duration - position))}`;
  waveform.setProgress(duration > 0 ? position / duration : 0, false);

  const action = watchdog.observe({
    itemKey: track?.key ?? null,
    state,
    positionSec: position,
    now: Date.now(),
  });
  if (action) {
    log("stall_seek", { songId: track?.songId, position: action.seekTo });
    player.seek(action.seekTo);
  }
}

player.onChange(render);
setInterval(render, TICK_MS);
render();

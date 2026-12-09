/**
 * Ferrotune's Cast receiver (`cast-receiver/`), loaded from its GitHub Pages
 * origin with the Cast receiver SDK replaced by a scriptable fake player.
 * Media URLs point at the worker's real server, so waveform fetches go
 * through the media URL token and CORS like on a TV.
 */

import { readFile } from "fs/promises";
import path from "path";
import type { Page } from "@playwright/test";
import { test, expect, loginForSession, type ServerInfo } from "./fixtures";

const RECEIVER_ORIGIN = "https://fruitiex.github.io";
const RECEIVER_URL = `${RECEIVER_ORIGIN}/ferrotune/cast-receiver/`;
const CAF_SDK_URL =
  "https://www.gstatic.com/cast/sdk/libs/caf_receiver/v3/cast_receiver_framework.js";
const RECEIVER_DIR = path.resolve(__dirname, "../../cast-receiver");

interface FakeMedia {
  contentId: string;
  duration: number;
  metadata: {
    title: string;
    artist: string;
    albumName?: string;
    images?: { url: string }[];
  };
  customData: { songId: string; accent?: string };
}

interface FakeReceiverControls {
  load(items: { media: FakeMedia }[], index: number): void;
  setState(state: string, timeSec: number): void;
  seeks(): number[];
}

declare global {
  interface Window {
    __fakeReceiver: FakeReceiverControls;
  }
}

/** The slice of CAF's receiver API the page uses, driven by the test. */
const FAKE_CAF_SDK = `
(() => {
  const listeners = new Map();
  const state = {
    items: [],
    index: 0,
    media: null,
    playerState: "IDLE",
    time: 0,
    duration: 0,
    seeks: [],
  };
  const emit = (type) =>
    (listeners.get(type) ?? []).forEach((listener) => listener({ type }));
  const EventType = {
    MEDIA_STATUS: "MEDIA_STATUS",
    PLAYER_LOAD_COMPLETE: "PLAYER_LOAD_COMPLETE",
    PLAYING: "PLAYING",
    PAUSE: "PAUSE",
    BUFFERING: "BUFFERING",
    MEDIA_FINISHED: "MEDIA_FINISHED",
    ERROR: "ERROR",
  };
  const playerManager = {
    setMediaElement() {},
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    getMediaInformation: () => state.media,
    getPlayerState: () => state.playerState,
    getCurrentTimeSec: () => state.time,
    getDurationSec: () => state.duration,
    getQueueManager: () => ({
      getItems: () => state.items,
      getCurrentItemIndex: () => state.index,
    }),
    seek: (seconds) => state.seeks.push(seconds),
  };
  const context = {
    getPlayerManager: () => playerManager,
    addEventListener() {},
    start() {},
  };
  window.cast = {
    framework: {
      CastReceiverContext: { getInstance: () => context },
      CastReceiverOptions: class {},
      events: { EventType },
      system: { EventType: { SENDER_CONNECTED: "SENDER_CONNECTED" } },
    },
  };
  window.__fakeReceiver = {
    load(items, index) {
      state.items = items;
      state.index = index;
      state.media = items[index].media;
      state.duration = state.media.duration;
      state.playerState = "PLAYING";
      state.time = 0;
      emit("PLAYER_LOAD_COMPLETE");
    },
    setState(playerState, timeSec) {
      state.playerState = playerState;
      state.time = timeSec;
      emit("MEDIA_STATUS");
    },
    seeks: () => state.seeks,
  };
})();
`;

async function openReceiver(page: Page) {
  await page.route(`${RECEIVER_URL}**`, async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop();
    const file = name ? name : "index.html";
    const contentType = file.endsWith(".js")
      ? "text/javascript"
      : file.endsWith(".css")
        ? "text/css"
        : "text/html";
    await route.fulfill({
      contentType,
      body: await readFile(path.join(RECEIVER_DIR, file)),
    });
  });
  await page.route(CAF_SDK_URL, (route) =>
    route.fulfill({ contentType: "text/javascript", body: FAKE_CAF_SDK }),
  );
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) =>
    route.abort(),
  );
  await page.goto(RECEIVER_URL);
}

function basicAuth(server: ServerInfo) {
  return `Basic ${Buffer.from(`${server.username}:${server.password}`).toString(
    "base64",
  )}`;
}

/** Computes the fixture songs' waveforms (the default scan skips them). */
async function analyzeWaveforms(server: ServerInfo, songId: string) {
  await fetch(`${server.url}/api/scan`, {
    method: "POST",
    headers: {
      Authorization: basicAuth(server),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ analyzeWaveform: true }),
  });
  await expect
    .poll(
      async () =>
        (
          await fetch(`${server.url}/api/songs/${songId}/waveform`, {
            headers: { Authorization: basicAuth(server) },
          })
        ).status,
      { timeout: 30_000 },
    )
    .toBe(200);
}

async function firstSongs(server: ServerInfo) {
  const response = await fetch(`${server.url}/api/songs/match-list`, {
    headers: { Authorization: basicAuth(server) },
  });
  const { songs } = (await response.json()) as {
    songs: { id: string; title: string; artist: string; album: string }[];
  };
  return songs;
}

async function queueItems(server: ServerInfo, accent?: string) {
  const { urlToken } = await loginForSession(server.url, server);
  return (await firstSongs(server)).slice(0, 2).map((song) => ({
    media: {
      contentId: `${server.url}/api/stream?id=${song.id}&urlToken=${urlToken}`,
      duration: 180,
      metadata: {
        title: song.title,
        artist: song.artist,
        albumName: song.album,
        images: [
          {
            url: `${server.url}/api/cover-art?id=${song.id}&urlToken=${urlToken}`,
          },
        ],
      },
      customData: { songId: song.id, accent },
    },
  }));
}

// The test server listens on loopback, which Chrome's Local Network Access
// check keeps a public origin like the receiver's from reaching.
test.use({
  launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] },
});

test.describe("Cast receiver", () => {
  test("shows the playing track, its waveform and the next track", async ({
    page,
    server,
  }) => {
    await openReceiver(page);
    await expect(page.locator("#idle")).toBeVisible();

    const items = await queueItems(server, "#d9a520");
    await analyzeWaveforms(server, items[0].media.customData.songId);
    const waveform = page.waitForResponse((response) =>
      response
        .url()
        .includes(`/api/songs/${items[0].media.customData.songId}/waveform`),
    );
    await page.evaluate((queue) => window.__fakeReceiver.load(queue, 0), items);

    await expect(page.locator("#title")).toHaveText(
      items[0].media.metadata.title,
    );
    await expect(page.locator("#artist")).toHaveText(
      items[0].media.metadata.artist,
    );
    await expect(page.locator("#next-title")).toHaveText(
      items[1].media.metadata.title,
    );
    await expect(page.locator("#idle")).toBeHidden();

    // The waveform loads from the casting server with the stream's media
    // token, across origins.
    const response = await waveform;
    expect(response.status()).toBe(200);
    expect((await response.json()).heights.length).toBeGreaterThan(0);

    // The sender's accent tints the screen.
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.documentElement.style.getPropertyValue("--primary-rgb"),
        ),
      )
      .toBe("217, 165, 32");

    await page.evaluate(() => window.__fakeReceiver.setState("PAUSED", 30));
    await expect(page.locator("#status-label")).toHaveText("Paused");
    await expect(page.locator("#elapsed")).toHaveText("0:30");
    await expect(page.locator("#remaining")).toHaveText("−2:30");
  });

  test("nudges playback stuck buffering with a seek to where it stands", async ({
    page,
    server,
  }) => {
    await page.clock.install();
    await openReceiver(page);
    const items = await queueItems(server);
    await page.evaluate((queue) => window.__fakeReceiver.load(queue, 0), items);
    await expect(page.locator("#title")).toHaveText(
      items[0].media.metadata.title,
    );

    await page.evaluate(() => window.__fakeReceiver.setState("BUFFERING", 42));
    await page.clock.fastForward(3000);
    expect(await page.evaluate(() => window.__fakeReceiver.seeks())).toEqual(
      [],
    );

    await page.clock.fastForward(3000);
    await expect
      .poll(() => page.evaluate(() => window.__fakeReceiver.seeks()))
      .toEqual([42]);

    // Two seeks per stall, then recovery is left to the sender.
    await page.clock.fastForward(12_000);
    await expect
      .poll(() => page.evaluate(() => window.__fakeReceiver.seeks()))
      .toEqual([42, 42]);
  });

  test("returns to the idle screen when the queue ends", async ({
    page,
    server,
  }) => {
    await page.clock.install();
    await openReceiver(page);
    const items = await queueItems(server);
    await page.evaluate((queue) => window.__fakeReceiver.load(queue, 0), items);
    await expect(page.locator("#player")).toBeVisible();

    // A moment of IDLE between tracks keeps the player on screen.
    await page.evaluate(() => window.__fakeReceiver.setState("IDLE", 0));
    await page.clock.fastForward(500);
    await expect(page.locator("#player")).toBeVisible();

    await page.clock.fastForward(2000);
    await expect(page.locator("#idle")).toBeVisible();
    await expect(page.locator("#player")).toBeHidden();
  });
});

/**
 * Playback tests - Player controls and queue behavior
 */

import type { Page } from "@playwright/test";
import {
  test,
  expect,
  playFirstSong,
  playTestAlbumSong,
  waitForPlayerReady,
  resetState,
} from "./fixtures";
import { setDocumentVisibility } from "./page-visibility";
import {
  openPlayerMenu,
  pausePlayback,
  setServerPreference,
  waitForAuthenticatedHome,
} from "./app-helpers";

interface AudioPlaybackSnapshot {
  isPlaying: boolean;
  maxCurrentTime: number;
  visibilityState: DocumentVisibilityState;
}

async function getAudioPlaybackSnapshot(
  page: Page,
): Promise<AudioPlaybackSnapshot> {
  return page.evaluate(() => {
    const loadedAudioElements = Array.from(
      document.querySelectorAll("audio"),
    ).filter((audio) => audio.currentSrc !== "" || audio.src !== "");

    return {
      isPlaying: loadedAudioElements.some(
        (audio) => !audio.paused && !audio.ended,
      ),
      maxCurrentTime: loadedAudioElements.reduce(
        (maxTime, audio) => Math.max(maxTime, audio.currentTime),
        0,
      ),
      visibilityState: document.visibilityState,
    };
  });
}

async function getDisplayedCurrentTime(page: Page): Promise<number> {
  const timeText = await page
    .getByTestId("player-bar")
    .getByTestId("progress-current-duration")
    .first()
    .textContent();
  if (!timeText) return 0;

  return parseDurationText(timeText.split("/")[0] ?? "");
}

function parseDurationText(value: string): number {
  const parts = value.trim().split(":").map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return 0;

  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

async function getDisplayedDuration(page: Page): Promise<string> {
  const timeText =
    (await page
      .getByTestId("player-bar")
      .getByTestId("progress-current-duration")
      .first()
      .textContent()) ?? "";
  return (timeText.split("/")[1] ?? "").trim();
}

async function waitForServerPreference(
  page: Page,
  key: string,
  value: unknown,
): Promise<void> {
  await expect
    .poll(async () =>
      page.evaluate(
        ({ preferenceKey, expectedValue }) => {
          type ServerStorageStateForTest = {
            __ferrotuneServerStorageState?: {
              loadedAccounts: Set<string>;
              valueCacheByAccount: Map<string, Map<string, unknown>>;
            };
          };

          const storageState = (window as Window & ServerStorageStateForTest)
            .__ferrotuneServerStorageState;

          if (!storageState) {
            return false;
          }

          for (const [
            account,
            valueCache,
          ] of storageState.valueCacheByAccount) {
            if (
              storageState.loadedAccounts.has(account) &&
              valueCache.get(preferenceKey) === expectedValue
            ) {
              return true;
            }
          }

          return false;
        },
        { preferenceKey: key, expectedValue: value },
      ),
    )
    .toBe(true);
}

async function getProgressTimeOverlayOpacity(page: Page): Promise<number> {
  return page
    .getByTestId("player-bar")
    .getByTestId("progress-time-overlay")
    .first()
    .evaluate((element) =>
      Number.parseFloat(window.getComputedStyle(element).opacity),
    );
}

async function expectProgressTimeOverlayOpacity(
  page: Page,
  expectedOpacity: number,
): Promise<void> {
  await expect
    .poll(() => getProgressTimeOverlayOpacity(page), { timeout: 5000 })
    .toBe(expectedOpacity);
}

async function forceActiveAudioDurationChangeToInfinity(
  page: Page,
): Promise<void> {
  await page.evaluate(() => {
    const audio = Array.from(document.querySelectorAll("audio")).find(
      (element) => element.currentSrc !== "" || element.src !== "",
    );

    if (!audio) {
      throw new Error("No active audio element found");
    }

    Object.defineProperty(audio, "duration", {
      configurable: true,
      get: () => Number.POSITIVE_INFINITY,
    });
    audio.dispatchEvent(new Event("durationchange"));
  });
}

test.describe("Playback", () => {
  // Reset all server state before each test for isolation
  test.beforeEach(async ({ authenticatedPage: page, server }) => {
    await resetState(page, server);
    // Reload to ensure fresh state is loaded
    await page.reload();
  });

  for (const transcode of [false, true]) {
    test(`playback information shows ${transcode ? "transcoded" : "direct"} audio`, async ({
      authenticatedPage: page,
    }) => {
      await setServerPreference(page, "transcodingEnabled", transcode);
      await setServerPreference(page, "transcodingBitrate", 192);
      await page.reload();
      await waitForAuthenticatedHome(page);
      await waitForServerPreference(page, "transcodingEnabled", transcode);
      await waitForServerPreference(page, "transcodingBitrate", 192);
      await page.route("**/api/transcode-cache/status*", (route) =>
        route.fulfill({ json: { complete: true } }),
      );
      await playFirstSong(page);
      await waitForPlayerReady(page);
      await pausePlayback(page);
      const menu = await openPlayerMenu(page);
      await menu
        .getByRole("menuitem", { name: "Playback information" })
        .click();
      const panel = page.getByRole("dialog", { name: "Playback information" });
      await expect(panel).toContainText(
        transcode ? "Opus · transcoded" : "MP3 · direct",
      );
      await expect(panel).toContainText("MP3");
      await expect(panel).toContainText("ReplayGain");
      await expect(panel).toContainText(transcode ? "Complete" : "Not needed");
      if (transcode) await expect(panel).toContainText("192 kbps");
    });
  }

  test("compact player controls the original session", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await page.evaluate(() => {
      Object.defineProperty(window, "documentPictureInPicture", {
        value: undefined,
        configurable: true,
      });
    });
    const bar = page.getByTestId("player-bar");
    const opened = page.waitForEvent("popup");
    await (
      await openPlayerMenu(page)
    )
      .getByRole("menuitem", { name: "Compact player" })
      .click();
    const popup = await opened;
    await expect(
      popup.getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
    await expect(popup.locator("audio")).toHaveCount(0);
    // Native compact mode resizes the main window across the mobile breakpoint.
    await page.setViewportSize({ width: 400, height: 168 });
    await expect(page.getByTestId("mobile-nav")).toBeVisible();
    await popup.getByRole("button", { name: "Next" }).click();
    await expect(bar).toContainText("Second Song");
    await expect(popup.locator("strong")).toHaveText("Second Song");
    const returnButton = popup.getByRole("button", {
      name: "Return to full player",
    });
    await expect(returnButton).toBeVisible();
    const closed = popup.waitForEvent("close");
    try {
      await returnButton.click();
    } catch (error) {
      // The click handler closes its own window before Chromium can reply.
      if (
        !popup.isClosed() ||
        !(error instanceof Error) ||
        !error.message.includes(
          "Target page, context or browser has been closed",
        )
      ) {
        throw error;
      }
    }
    await closed;
    await expect(bar).toContainText("Second Song");
  });

  test("now playing opens lyrics in fullscreen and keeps secondary controls in the song menu", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    const bar = page.getByTestId("player-bar");
    await expect(
      bar.getByRole("button", {
        name: /Playback information|Compact player|Sleep timer|Like/,
      }),
    ).toHaveCount(0);
    await bar
      .getByText("First Song", { exact: true })
      .first()
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Sleep timer" }).click();
    const dialog = page.getByRole("dialog", { name: "Sleep timer" });
    await dialog.getByRole("button", { name: "End of album" }).click();
    const menu = await openPlayerMenu(page);
    await menu.getByRole("menuitem", { name: "Show lyrics" }).click();
    const player = page.locator('[data-fullscreen-player="true"]');
    await expect(player.getByRole("region", { name: "Lyrics" })).toBeVisible();
    const fullMenu = await openPlayerMenu(page, true);
    await expect(
      fullMenu.getByRole("menuitem", { name: "Sleep timer End of album" }),
    ).toBeVisible();
    await fullMenu
      .getByRole("menuitem", { name: "Playback information" })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Playback information" }),
    ).toBeVisible();
  });

  async function openTimer(page: Page) {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();
    const fullscreen = page.locator('[data-fullscreen-player="true"]');
    const timer = async () =>
      (await openPlayerMenu(page, true)).getByRole("menuitem", {
        name: /^Sleep timer/,
      });
    const dialog = page.getByRole("dialog", { name: "Sleep timer" });
    await (await timer()).click();
    return {
      timer,
      dialog,
      play: fullscreen.getByRole("button", { name: "Play", exact: true }),
    };
  }

  test("sleep timer cancels and pauses at the end of the current track", async ({
    authenticatedPage: page,
  }) => {
    const { timer, dialog, play } = await openTimer(page);
    await dialog.getByRole("button", { name: "30 min" }).click();
    const running = await timer();
    await expect(running).toHaveAccessibleName(/Sleep timer (30|29):/);
    await running.click();
    await dialog.getByRole("button", { name: /Cancel timer/ }).click();
    const cancelled = await timer();
    await expect(cancelled).toHaveAccessibleName("Sleep timer");
    await cancelled.click();
    await dialog.getByRole("button", { name: "End of track" }).click();
    await play.click();
    await expect(play).toBeHidden();
    await expect(play).toBeVisible({ timeout: 10000 });
    await expect(await timer()).toHaveAccessibleName("Sleep timer");
    await page.keyboard.press("Escape");
    await expect(play).toBeVisible();
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
    await expect
      .poll(async () => (await getAudioPlaybackSnapshot(page)).isPlaying)
      .toBe(false);
  });

  test("sleep timer follows consecutive album tracks and stops at the last", async ({
    authenticatedPage: page,
  }) => {
    const { timer, dialog, play } = await openTimer(page);
    await dialog.getByRole("button", { name: "End of album" }).click();
    await play.click();
    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("Second Song", { timeout: 10000 });
    await expect(await timer()).toHaveAccessibleName(
      "Sleep timer End of album",
    );
    await page.keyboard.press("Escape");
    await expect(playerBar).toContainText("Third Song", { timeout: 10000 });
    await expect(play).toBeVisible({ timeout: 10000 });
    await expect(await timer()).toHaveAccessibleName("Sleep timer");
    await page.keyboard.press("Escape");
    await expect(play).toBeVisible();
    await expect(playerBar).toContainText("Third Song");
  });

  test("sleep timer deadline pauses audio", async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    const { timer, dialog, play } = await openTimer(page);
    await dialog.getByRole("button", { name: "5 min", exact: true }).click();
    await play.click();
    await expect
      .poll(async () => (await getAudioPlaybackSnapshot(page)).isPlaying)
      .toBe(true);
    await page.clock.fastForward(300_100);
    await expect(await timer()).toHaveAccessibleName("Sleep timer");
    await expect
      .poll(async () => (await getAudioPlaybackSnapshot(page)).isPlaying)
      .toBe(false);
  });

  for (const style of ["simple", "waveform"]) {
    test(`long press uses fine seek on the ${style} bar`, async ({
      authenticatedPage: page,
    }) => {
      await setServerPreference(page, "progress-bar-style", style);
      await page.reload();
      await waitForAuthenticatedHome(page);
      await waitForServerPreference(page, "progress-bar-style", style);
      await page.route("**/api/songs/*/waveform", (route) =>
        route.fulfill({ json: { heights: Array(128).fill(0.5) } }),
      );
      await playFirstSong(page);
      await waitForPlayerReady(page);
      const bar = page.getByTestId("player-bar");
      if (style === "waveform")
        await expect(bar.getByTestId("waveform-progress-layer")).toBeVisible();
      const slider = bar.getByRole("slider", { name: "Playback progress" });
      const box = (await slider.boundingBox())!;
      const y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * 0.4, y);
      await page.mouse.down();
      await expect(bar.getByText(/Fine seek/)).toBeVisible();
      await page.mouse.move(box.x + box.width * 0.9, y);
      await expect(slider).toHaveAttribute("aria-valuenow", "45");
      await page.mouse.up();
      await expect(bar.getByText(/Fine seek/)).toHaveCount(0);
      await expect
        .poll(async () => Number(await slider.getAttribute("aria-valuenow")))
        .toBeGreaterThanOrEqual(44);
      expect(Number(await slider.getAttribute("aria-valuenow"))).toBeLessThan(
        60,
      );
    });
  }

  test("player bar has all controls and can play/pause", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/");

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toBeVisible();

    // Check for core controls
    await expect(
      playerBar.getByRole("button", { name: /play|pause/i }).first(),
    ).toBeVisible();
    await expect(
      playerBar.getByRole("button", { name: /next/i }),
    ).toBeVisible();
    await expect(
      playerBar.getByRole("button", { name: /previous/i }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /queue/i })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /mute|unmute/i }).first(),
    ).toBeVisible();
  });

  test("drives simple progress through a CSS custom property", async ({
    authenticatedPage: page,
  }) => {
    await setServerPreference(page, "progress-bar-style", "simple");
    await page.reload();
    await waitForAuthenticatedHome(page);
    await waitForServerPreference(page, "progress-bar-style", "simple");

    await playTestAlbumSong(page, 2);
    await waitForPlayerReady(page);

    await expect
      .poll(() =>
        page.evaluate(() => {
          const indicator = document.querySelector<HTMLElement>(
            '[data-testid="player-bar"] [style*="--progress-percent"]',
          );
          return indicator?.style.getPropertyValue("--progress-percent") ?? "";
        }),
      )
      .not.toBe("");
  });

  test("reveals waveform progress without scaling its geometry", async ({
    authenticatedPage: page,
  }) => {
    await setServerPreference(page, "progress-bar-style", "waveform");
    await page.reload();
    await waitForAuthenticatedHome(page);
    await waitForServerPreference(page, "progress-bar-style", "waveform");

    await page.route("**/api/songs/*/waveform", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          heights: Array.from({ length: 128 }, (_, index) =>
            index % 2 === 0 ? 0.25 : 0.8,
          ),
        }),
      });
    });

    await playTestAlbumSong(page, 2);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    const progressLayer = playerBar.getByTestId("waveform-progress-layer");
    await expect(progressLayer).toBeAttached();

    await expect
      .poll(() =>
        progressLayer.evaluate((layer) => {
          const canvas = layer.querySelector("canvas");
          const baseCanvas =
            layer.parentElement?.querySelector(":scope > canvas");
          if (!canvas || !baseCanvas) return null;

          const layerStyle = window.getComputedStyle(layer);
          return {
            transform: layerStyle.transform,
            clipPath: layerStyle.clipPath,
            canvasWidth: canvas.getBoundingClientRect().width,
            baseCanvasWidth: baseCanvas.getBoundingClientRect().width,
          };
        }),
      )
      .toEqual(
        expect.objectContaining({
          transform: "none",
          clipPath: expect.stringContaining("inset("),
        }),
      );

    const widths = await progressLayer.evaluate((layer) => {
      const canvas = layer.querySelector("canvas");
      const baseCanvas = layer.parentElement?.querySelector(":scope > canvas");
      return {
        canvas: canvas?.getBoundingClientRect().width ?? 0,
        base: baseCanvas?.getBoundingClientRect().width ?? 0,
      };
    });
    expect(widths.canvas).toBeGreaterThan(0);
    expect(widths.canvas).toBeCloseTo(widths.base, 1);
  });

  test("initializes a client tab without crypto.randomUUID", async ({
    authenticatedPage: page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        configurable: true,
        value: undefined,
      });
    });
    await page.evaluate(() => sessionStorage.clear());
    await page.reload();
    await waitForAuthenticatedHome(page);

    const clientIds = await page.evaluate(() => ({
      clientId: JSON.parse(
        sessionStorage.getItem("ferrotune-client-id") || "null",
      ),
      tabInstanceId: JSON.parse(
        sessionStorage.getItem("ferrotune-client-tab-instance-id") || "null",
      ),
    }));

    expect(clientIds.clientId).toMatch(/^[0-9a-f-]+$/);
    expect(clientIds.tabInstanceId).toMatch(/^[0-9a-f-]+$/);
  });

  test("can play album and skip between tracks", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("First Song");

    // Skip to next
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Second Song");

    // Skip to next again
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Third Song");

    // Skip previous
    await playerBar.getByRole("button", { name: /previous/i }).click();
    await expect(playerBar).toContainText("Second Song");
  });

  test("direct streams keep the stored song duration in the player", async ({
    authenticatedPage: page,
  }) => {
    await setServerPreference(page, "transcodingEnabled", false);
    await page.reload();
    await waitForAuthenticatedHome(page);
    await waitForServerPreference(page, "transcodingEnabled", false);

    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("First Song");
    await expect.poll(async () => getDisplayedDuration(page)).toBe("0:03");
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const audio = Array.from(document.querySelectorAll("audio")).find(
            (element) => element.currentSrc !== "" || element.src !== "",
          );
          return audio?.currentSrc || audio?.src || "";
        }),
      )
      .toContain("/api/stream");

    const streamUrl = await page.evaluate(() => {
      const audio = Array.from(document.querySelectorAll("audio")).find(
        (element) => element.currentSrc !== "" || element.src !== "",
      );
      return audio?.currentSrc || audio?.src || "";
    });
    expect(streamUrl).not.toContain("format=opus");

    await forceActiveAudioDurationChangeToInfinity(page);
    await expect.poll(async () => getDisplayedDuration(page)).toBe("0:03");
  });

  test("uses temporary offset streams until the canonical transcode is cached", async ({
    authenticatedPage: page,
  }) => {
    await setServerPreference(page, "transcodingEnabled", true);
    await setServerPreference(page, "transcodingBitrate", 192);
    await page.reload();
    await waitForAuthenticatedHome(page);
    await waitForServerPreference(page, "transcodingEnabled", true);
    await waitForServerPreference(page, "transcodingBitrate", 192);

    let canonicalCacheComplete = false;
    await page.route("**/api/transcode-cache/status*", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ complete: canonicalCacheComplete }),
      });
    });

    await playFirstSong(page);
    await waitForPlayerReady(page);
    await page.evaluate(() => {
      const audio = Array.from(document.querySelectorAll("audio")).find(
        (element) => element.currentSrc !== "" || element.src !== "",
      );
      if (!audio) throw new Error("No active audio element found");
      Object.defineProperty(audio, "buffered", {
        configurable: true,
        get: () => ({
          length: 0,
          start: () => {
            throw new DOMException("IndexSizeError");
          },
          end: () => {
            throw new DOMException("IndexSizeError");
          },
        }),
      });
    });

    const seekStreamUrls: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (url.includes("/api/stream")) seekStreamUrls.push(url);
    });

    const progressSlider = page
      .getByTestId("player-bar")
      .getByRole("slider", { name: "Playback progress" });

    await progressSlider.click({ position: { x: 200, y: 4 } });
    await expect
      .poll(() => seekStreamUrls.some((url) => url.includes("timeOffset=")))
      .toBe(true);

    seekStreamUrls.length = 0;
    canonicalCacheComplete = true;
    await progressSlider.click({ position: { x: 20, y: 4 } });
    await expect
      .poll(() =>
        seekStreamUrls.some(
          (url) => url.includes("format=opus") && !url.includes("timeOffset="),
        ),
      )
      .toBe(true);
  });

  test("can configure current and total duration label visibility", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    const progressSlider = playerBar.getByRole("slider", {
      name: "Playback progress",
    });

    await expect(
      playerBar.getByTestId("progress-current-duration"),
    ).toHaveCount(1);
    await expectProgressTimeOverlayOpacity(page, 0);

    await progressSlider.hover();
    await expectProgressTimeOverlayOpacity(page, 1);

    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();

    const labelVisibilitySetting = page.getByTestId(
      "progress-time-label-visibility-setting",
    );
    await expect(labelVisibilitySetting).toBeVisible();

    await labelVisibilitySetting
      .getByRole("button", { name: "Always" })
      .click();
    await waitForServerPreference(
      page,
      "progress-time-label-visibility",
      "always",
    );
    await expectProgressTimeOverlayOpacity(page, 1);

    await labelVisibilitySetting.getByRole("button", { name: "Never" }).click();
    await waitForServerPreference(
      page,
      "progress-time-label-visibility",
      "never",
    );
    await expect(
      page.getByTestId("player-bar").getByTestId("progress-current-duration"),
    ).toHaveCount(0);
    await expectProgressTimeOverlayOpacity(page, 0);

    await labelVisibilitySetting
      .getByRole("button", { name: "On hover" })
      .click();
    await waitForServerPreference(
      page,
      "progress-time-label-visibility",
      "hover",
    );
    await expect(
      page.getByTestId("player-bar").getByTestId("progress-current-duration"),
    ).toHaveCount(1);
    await expectProgressTimeOverlayOpacity(page, 0);

    await page
      .getByTestId("player-bar")
      .getByRole("slider", { name: "Playback progress" })
      .hover();
    await expectProgressTimeOverlayOpacity(page, 1);
  });

  test("keeps playing after switching to another browser tab and back", async ({
    authenticatedPage: page,
  }) => {
    await test.step("Start a longer track", async () => {
      await playTestAlbumSong(page, 2);
      await waitForPlayerReady(page);

      const playerBar = page.getByTestId("player-bar");
      await expect(playerBar).toContainText("Third Song");
      await expect(
        playerBar.getByRole("button", { name: "Pause" }).first(),
      ).toBeVisible({ timeout: 10000 });
      await expect
        .poll(async () => (await getAudioPlaybackSnapshot(page)).isPlaying)
        .toBe(true);
    });

    await test.step("Simulate background and restore visibility", async () => {
      await setDocumentVisibility(page, "hidden");
      await expect
        .poll(
          async () => (await getAudioPlaybackSnapshot(page)).visibilityState,
        )
        .toBe("hidden");

      await setDocumentVisibility(page, "visible");
      await expect
        .poll(
          async () => (await getAudioPlaybackSnapshot(page)).visibilityState,
        )
        .toBe("visible");
    });

    await test.step("Verify playback is still advancing", async () => {
      const timeAfterRestore = (await getAudioPlaybackSnapshot(page))
        .maxCurrentTime;

      await expect
        .poll(async () => {
          const snapshot = await getAudioPlaybackSnapshot(page);
          return (
            snapshot.isPlaying &&
            snapshot.maxCurrentTime > timeAfterRestore + 0.25
          );
        })
        .toBe(true);

      await expect(
        page
          .getByTestId("player-bar")
          .getByRole("button", { name: "Pause" })
          .first(),
      ).toBeVisible();
    });
  });

  test("queue end shows 'Not playing' and can restart", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");

    // Skip through all tracks
    await expect(playerBar).toContainText("First Song");
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Second Song");
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Third Song");
    await expect
      .poll(() => getDisplayedCurrentTime(page), { timeout: 10000 })
      .toBeGreaterThan(0);
    await playerBar.getByRole("button", { name: /next/i }).click();

    // Queue ended
    await expect(playerBar).toContainText("Not playing");

    // Click play to restart
    await playerBar.getByRole("button", { name: /^play$/i }).click();
    await expect(playerBar).toContainText("First Song");
  });

  test("repeat mode advances track on next click", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("First Song");

    // Enable repeat one (click twice: off -> all -> one)
    const repeatButton = playerBar.getByRole("button", { name: /repeat/i });
    await repeatButton.click();
    await repeatButton.click();

    // Click next - should still advance (repeat one only loops on natural end)
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Second Song");
  });
});

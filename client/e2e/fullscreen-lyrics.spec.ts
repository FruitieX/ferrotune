import {
  test,
  expect,
  playFirstSong,
  waitForPlayerReady,
  resetState,
} from "./fixtures";
import { openPlayerMenu, pausePlayback } from "./app-helpers";
import type { Page } from "@playwright/test";

async function openPlayer(page: Page) {
  await playFirstSong(page);
  await waitForPlayerReady(page);
  await pausePlayback(page);
  await page
    .getByTestId("player-bar")
    .getByRole("button", { name: "Fullscreen", exact: true })
    .click();
  return page.locator('[data-fullscreen-player="true"]');
}

test("fullscreen lyrics follow the clock, seek, switch sources and reset with the track", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  const lines = Array.from({ length: 28 }, (_, i) => ({
    startMs: i * 100,
    text: "Verse " + i,
  }));
  let first = "";
  let lookups = 0;
  await page.route("**/api/songs/*/lyrics/lookup", (route) => {
    lookups++;
    return route.abort();
  });
  await page.route("**/api/songs/*/lyrics", (route) => {
    const url = route.request().url();
    first ||= url;
    return route.fulfill({
      json: {
        sources:
          url === first
            ? [
                { source: "embedded", text: "A plain version", lines: [] },
                { source: "lrc", text: "Timed", lines },
              ]
            : [{ source: "txt", text: "Next track lyrics", lines: [] }],
        lookup: null,
      },
    });
  });
  const player = await openPlayer(page);
  expect(first).toBe("");
  await (
    await openPlayerMenu(page, true)
  )
    .getByRole("menuitem", { name: "Show lyrics" })
    .click();
  const timeline = player.getByRole("group", { name: "Timed lyrics" });
  const line = timeline.getByRole("button", { name: /Verse 15$/ });
  await line.click();
  await expect(line).toHaveAttribute("aria-current", "true");
  await expect
    .poll(() =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll("audio")).some(
          (a) => Math.abs(a.currentTime - 1.5) < 0.05,
        ),
      ),
    )
    .toBe(true);
  await expect
    .poll(() => timeline.evaluate((e) => e.scrollTop))
    .toBeGreaterThan(200);
  await line.press("ArrowUp");
  const previous = timeline.getByRole("button", { name: /Verse 14$/ });
  await expect(previous).toBeFocused();
  await previous.press("Enter");
  await expect(previous).toHaveAttribute("aria-current", "true");
  await timeline.hover();
  await page.mouse.wheel(0, -400);
  const follow = player.getByRole("button", { name: "Follow" });
  await follow.click();
  await expect(follow).toHaveCount(0);
  await player
    .getByRole("combobox", { name: "Lyrics source" })
    .selectOption("0");
  await expect(player.getByText("A plain version")).toBeVisible();
  await player.getByRole("button", { name: "Next", exact: true }).click();
  await expect(player.getByText("Next track lyrics")).toBeVisible();
  await expect(player.getByText("A plain version")).toHaveCount(0);
  await (
    await openPlayerMenu(page, true)
  )
    .getByRole("menuitem", { name: "Hide lyrics" })
    .click();
  await expect(player.getByRole("region", { name: "Lyrics" })).toHaveCount(0);
  expect(lookups).toBe(0);
});

test("fullscreen lyrics handle errors, empty results and playback updates", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  let tries = 0;
  await page.route("**/api/songs/*/lyrics", (route) => {
    tries++;
    if (tries === 1)
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    return route.fulfill({
      json: {
        sources:
          tries === 2
            ? []
            : [
                {
                  source: "embedded",
                  text: "Timed",
                  lines: [
                    { startMs: 0, text: "Start" },
                    { startMs: 1400, text: "Later" },
                  ],
                },
              ],
        lookup: null,
      },
    });
  });
  const player = await openPlayer(page);
  await (
    await openPlayerMenu(page, true)
  )
    .getByRole("menuitem", { name: "Show lyrics" })
    .click();
  await expect(player.getByText("Couldn’t load lyrics")).toBeVisible();
  await player.getByRole("button", { name: "Retry" }).click();
  await expect(player.getByText("No lyrics for this track")).toBeVisible();
  await player.getByRole("button", { name: "Retry" }).click();
  await expect(player.getByRole("button", { name: /Start$/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await player.getByRole("button", { name: "Play", exact: true }).click();
  await expect(player.getByRole("button", { name: /Later$/ })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

import {
  test,
  expect,
  resetState,
  playFirstSong,
  waitForPlayerReady,
} from "./fixtures";
import { openQueuePanel } from "./queue-helpers";
import { pausePlayback, setServerPreference } from "./app-helpers";

test.beforeEach(async ({ authenticatedPage: page, server }) => {
  await resetState(page, server);
  await setServerPreference(page, "endless-autoplay", false);
});

test("daily mixes respect Home section visibility", async ({
  authenticatedPage: page,
}) => {
  for (const enabled of [false, true]) {
    await setServerPreference(page, "home-sections-v1", [
      { id: "most-played-recently", kind: "mostPlayedRecently", enabled: true },
      { id: "daily-mixes", kind: "dailyMixes", enabled },
    ]);
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Most Played Recently", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Daily mixes" })).toHaveCount(
      enabled ? 1 : 0,
    );
    if (enabled) {
      await expect(
        page
          .getByRole("heading", {
            name: /^(Most Played Recently|Daily mixes)$/,
          })
          .first(),
      ).toHaveText("Most Played Recently");
    }
  }
});

test("daily mixes explain picks and tune the preview before queuing it", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/");
  const mixes = page.getByRole("region", { name: "Daily mixes" });
  await expect(mixes.getByTestId("media-card")).toHaveCount(3);
  await mixes.getByRole("heading", { name: /Fresh finds/ }).click();
  const level = page.getByRole("slider", { name: "Familiarity" });
  await expect(level).toHaveValue("10");
  await expect(page.getByRole("button", { name: /Why this song/ })).toHaveCount(
    0,
  );
  const row = page.getByTestId("song-row").first();
  await row.click({ button: "right" });
  const why = page.getByRole("menuitem", { name: "Why this song?" });
  await why.click();
  await expect(
    page.getByRole("dialog").getByRole("listitem").first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  const refresh = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/radio") &&
      r.request().postDataJSON().filters.familiarity === 100,
  );
  await level.press("End");
  const { matches } = await (await refresh).json();
  await expect(
    page.getByRole("switch", { name: "Endless autoplay" }),
  ).toHaveCount(0);
  const header = page.getByRole("columnheader", { name: "Time" });
  const duration = page
    .getByTestId("song-row")
    .first()
    .getByText(/^\d+:\d{2}$/);
  await expect(duration).toBeVisible();
  await expect
    .poll(async () =>
      Math.abs(
        (await header.evaluate((el) => el.getBoundingClientRect().right)) -
          (await duration.evaluate((el) => el.getBoundingClientRect().right)),
      ),
    )
    .toBeLessThan(2);
  await expect(page.getByTestId("song-row").first()).toContainText(
    matches[0].song.title,
  );
  const started = page.waitForRequest((r) =>
    r.url().endsWith("/api/queue/start"),
  );
  await page
    .getByTestId("song-row")
    .first()
    .locator("[data-media-primary]")
    .click();
  expect((await started).postDataJSON().songIds).toEqual(
    matches.map((m: { song: { id: string } }) => m.song.id),
  );
});

test("song menu opens a tunable station", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/library/songs");
  await page.getByTestId("song-row").first().click({ button: "right" });
  await expect(
    page.getByRole("menuitem", { name: "Why this song?" }),
  ).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Open Song Radio" }).click();
  await expect(page).toHaveURL(/radio\/song/);
  await expect(page.getByRole("slider", { name: "Familiarity" })).toHaveValue(
    "50",
  );
  await expect(page.getByTestId("song-row").first()).toBeVisible();
});

for (const kind of ["artist", "album"]) {
  test(
    kind + " radio opens from the media menu",
    async ({ authenticatedPage: page }) => {
      await page.goto("/library/" + kind + "s");
      await page.getByRole("button", { name: /grid view/i }).click();
      await page.getByTestId("media-card").first().click({ button: "right" });
      await page
        .getByRole("menuitem", { name: new RegExp(kind + " Radio", "i") })
        .click();
      await expect(page).toHaveURL(new RegExp("/radio/" + kind));
      await expect(page.getByTestId("song-row").first()).toBeVisible();
    },
  );
}

test("queue options and playback settings share endless autoplay", async ({
  authenticatedPage: page,
}) => {
  await playFirstSong(page);
  await waitForPlayerReady(page);
  await pausePlayback(page);
  const panel = await openQueuePanel(page);
  const preview = panel.getByRole("region", { name: "Endless autoplay" });
  await expect(preview).toHaveCount(0);
  await panel.getByRole("button", { name: "Queue options" }).click();
  const option = page.getByRole("menuitemcheckbox", {
    name: "Endless autoplay",
  });
  await expect(option).not.toBeChecked();
  const saved = (value: boolean) =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/preferences/endless-autoplay") &&
        r.request().method() === "PUT" &&
        r.request().postDataJSON().value === value &&
        r.ok(),
    );
  await Promise.all([saved(true), option.click()]);

  await expect(preview.getByRole("listitem").first()).toBeVisible();
  await expect(panel.getByTestId("queue-item")).toHaveCount(3);
  await page.goto("/settings");
  const toggle = page.getByRole("switch", { name: "Endless autoplay" });
  await expect(toggle).toBeChecked();
  await Promise.all([saved(false), toggle.click()]);
  await expect(toggle).not.toBeChecked();
});

test("retry uses the regular queue page if suggestions are unavailable", async ({
  authenticatedPage: page,
}) => {
  await playFirstSong(page);
  await waitForPlayerReady(page);
  await pausePlayback(page);
  const panel = await openQueuePanel(page);
  await page.route(
    /\/api\/queue\?.*includeAutoplay=true/,
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      delete json.window.autoplay;
      await route.fulfill({ response, json });
    },
    { times: 1 },
  );
  await panel.getByRole("button", { name: "Queue options" }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "Endless autoplay" })
    .click();
  const preview = panel.getByRole("region", { name: "Endless autoplay" });
  await preview.getByRole("button", { name: /Retry/ }).click();
  await expect(preview.getByRole("listitem").first()).toBeVisible();
});

test("ten autoplay songs collapse independently of the queue", async ({
  authenticatedPage: page,
}) => {
  await setServerPreference(page, "endless-autoplay", true);
  const reads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "GET" &&
      [
        "/api/queue",
        "/api/queue/current-window",
        "/api/queue/autoplay",
      ].includes(path)
    )
      reads.push(path);
  });
  await page.route(
    /\/api\/queue\/(start|current-window)(\?|$)/,
    async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      if (json.window?.autoplay) {
        json.window.autoplay = Array.from({ length: 10 }, (_, i) => ({
          id: "pick-" + i,
          title: "Suggestion " + i,
          artist: "Sam",
          duration: 120,
        }));
      }
      await route.fulfill({ response, json });
    },
  );
  await page.reload();
  await playFirstSong(page);
  await waitForPlayerReady(page);
  await pausePlayback(page);
  const panel = await openQueuePanel(page);
  const preview = panel.getByRole("region", { name: "Endless autoplay" });
  await expect(preview.getByRole("listitem")).toHaveCount(10);
  const before = reads.slice();
  await panel.getByRole("button", { name: "Close queue" }).click();
  await expect(panel).not.toBeVisible();
  await openQueuePanel(page);
  await expect(preview.getByRole("listitem")).toHaveCount(10);
  expect(reads).toEqual(before);
  expect(reads).not.toContain("/api/queue/autoplay");
  const fold = preview.getByRole("button", { name: "Endless autoplay" });
  await fold.click();
  await expect(preview.getByRole("listitem")).toHaveCount(0);
  await fold.click();
  await expect(preview.getByRole("listitem")).toHaveCount(10);
  await panel.getByRole("button", { name: "Queue options" }).click();
  await page
    .getByRole("menuitemcheckbox", { name: "Endless autoplay" })
    .click();
  await expect(preview).toHaveCount(0);
});

test("jumping into autoplay plays the chosen suggestion and keeps the remaining order", async ({
  authenticatedPage: page,
}) => {
  await setServerPreference(page, "endless-autoplay", true);
  await page.reload();
  // Some suggestions last just one second. Slow playback for this order
  // assertion so the next natural transition can't consume another row.
  await page.evaluate(() => {
    document.addEventListener(
      "play",
      (event) => {
        if (event.target instanceof HTMLAudioElement)
          event.target.playbackRate = 0.1;
      },
      true,
    );
  });
  await playFirstSong(page);
  await waitForPlayerReady(page);
  await pausePlayback(page);
  const panel = await openQueuePanel(page);
  const preview = panel.getByRole("region", { name: "Endless autoplay" });
  const rows = preview.getByRole("listitem");
  const title = await rows.nth(1).locator("p").first().innerText();
  const following = await rows.nth(2).locator("p").first().innerText();
  const suggestion = rows.nth(1).getByRole("button");
  const overlay = suggestion.getByTestId("autoplay-play-overlay");
  await suggestion.locator("p").first().hover();
  await expect(overlay).toHaveCSS("opacity", "0");
  await overlay.hover();
  await expect(overlay).toHaveCSS("opacity", "1");
  await overlay.click();
  await expect(page.getByTestId("player-bar")).toContainText(title);
  await expect(panel.getByRole("button", { name: "Played (4)" })).toBeVisible();
  await expect(rows.first()).toContainText(following);
  await expect(panel.locator('[data-origin="upNext"]')).toHaveCount(0);
});

for (const manual of [true, false])
  test(
    (manual ? "Next at queue end" : "natural queue end") +
      " continues with suggested songs when opted in",
    async ({ authenticatedPage: page }) => {
      await setServerPreference(page, "endless-autoplay", true);
      await page.reload();
      await playFirstSong(page);
      await waitForPlayerReady(page);
      const bar = page.getByTestId("player-bar");
      for (const name of ["Second Song", "Third Song"]) {
        await bar.getByRole("button", { name: /next/i }).click();
        await expect(bar).toContainText(name);
        await expect(
          bar.getByRole("button", { name: "Pause", exact: true }),
        ).toBeVisible();
      }
      await expect
        .poll(() =>
          page.evaluate(() =>
            Array.from(document.querySelectorAll("audio")).some(
              (a) => !a.paused && a.currentTime > 0.1,
            ),
          ),
        )
        .toBeTruthy();
      const extended = page.waitForResponse((r) =>
        r.url().endsWith("/api/queue/autoplay"),
      );
      if (manual) await bar.getByRole("button", { name: /next/i }).click();
      // Otherwise let the short fixture finish on its own.
      expect(await (await extended).json()).toMatchObject({
        addedCount: 1,
        upNextCount: 0,
        newIndex: 3,
        totalCount: 4,
      });
      await expect(bar).not.toContainText(/Third Song|Not playing/);
      await expect(
        bar.getByRole("button", { name: "Pause", exact: true }),
      ).toBeVisible();
    },
  );

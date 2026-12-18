import {
  test,
  expect,
  resetState,
  playFirstSong,
  waitForPlayerReady,
} from "./fixtures";
import { setServerPreference } from "./app-helpers";

test.beforeEach(async ({ authenticatedPage: page, server }) => {
  await resetState(page, server);
  await setServerPreference(page, "endless-autoplay", false);
});

test("daily mixes explain picks and tune the preview before queuing it", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/");
  const mixes = page.getByRole("region", { name: "Daily mixes" });
  await expect(mixes.getByRole("link")).toHaveCount(3);
  await mixes.getByRole("link", { name: /Fresh finds/ }).click();
  const level = page.getByRole("slider", { name: "Familiarity" });
  await expect(level).toHaveValue("10");
  const why = page.getByRole("button", { name: /Why this song/ }).first();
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
  const toggle = page.getByRole("switch", { name: "Endless autoplay" });
  await expect(toggle).not.toBeChecked();
  const writing = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/preferences/endless-autoplay") &&
      r.request().method() === "PUT",
  );
  await toggle.click();
  await writing;
  await page.reload();
  await expect(toggle).toBeChecked();
  const reloaded = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/radio") &&
      r.request().postDataJSON().filters.familiarity === 100,
  );
  await level.press("End");
  await reloaded;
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

test("natural queue end continues with suggested songs when opted in", async ({
  authenticatedPage: page,
}) => {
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
  await page.evaluate(() =>
    document.querySelectorAll("audio").forEach((a) => {
      if (!a.paused) a.dispatchEvent(new Event("ended"));
    }),
  );
  expect((await (await extended).json()).addedCount).toBeGreaterThan(0);
  await expect(bar).not.toContainText("Third Song");
  await expect(
    bar.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
});

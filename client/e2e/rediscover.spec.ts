import { test, expect, resetState, loginForSession } from "./fixtures";
import { setServerPreference } from "./app-helpers";

test("a delayed Rediscover carousel reserves its space above Daily mixes", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "home-sections-v1", [
    { id: "never-played", kind: "neverPlayed", enabled: true },
    { id: "daily-mixes", kind: "dailyMixes", enabled: true },
  ]);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/home/rediscover?*", async (route) => {
    await gate;
    await route.continue();
  });
  const pending = page.waitForRequest("**/api/home/rediscover?*");
  await page.goto("/");
  await pending;
  const mixes = page.getByRole("heading", { name: "Daily mixes" });
  const position = () =>
    mixes.evaluate((element) => element.getBoundingClientRect().top);
  await expect(
    page.getByRole("heading", { name: "Never played" }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const top = await position();
  release();
  await expect(
    page.getByRole("link", { name: "Never played", exact: true }),
  ).toBeVisible();
  expect(await position()).toBeCloseTo(top, 0);
});

test("Rediscover opens Never played and queues the displayed order", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "home-sections-v1", [
    { id: "never-played", kind: "neverPlayed", enabled: true },
  ]);
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/home/rediscover?sections=neverPlayed"),
  );
  await page.goto("/");
  const heading = page.getByRole("heading", { name: "Never played" });
  await expect(heading).toBeVisible();
  await heading.getByRole("link").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Never played" }),
  ).toBeVisible();
  const songs = (await (await response).json()).sections[0].songs;
  await expect(
    page.getByText(songs[0].title, { exact: true }).first(),
  ).toBeVisible();
  const queued = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/queue/start") &&
      r.request().postDataJSON().sourceType === "rediscover",
  );
  await page.getByRole("button", { name: "Play", exact: true }).first().click();
  const result = await queued;
  expect(result.request().postDataJSON().sourceId).toBe("neverPlayed");
  const { window } = await result.json();
  expect(window.songs.map((s: { song: { id: string } }) => s.song.id)).toEqual(
    songs.slice(0, window.songs.length).map((s: { id: string }) => s.id),
  );
});

test("Rediscover respects disabled Home sections", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "home-sections-v1", [
    { id: "never-played", kind: "neverPlayed", enabled: false },
    { id: "on-this-day", kind: "onThisDay", enabled: true },
  ]);
  const filtered = page.waitForResponse(
    (r) =>
      r.url().includes("/api/home/rediscover?") &&
      !r.url().includes("neverPlayed"),
  );
  await page.goto("/");
  expect((await filtered).ok()).toBeTruthy();
  await expect(page.getByRole("heading", { name: "Never played" })).toHaveCount(
    0,
  );
});

test("an earlier anniversary surfaces the track and its forgotten album", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "home-sections-v1", [
    { id: "on-this-day", kind: "onThisDay", enabled: true },
    { id: "forgotten-albums", kind: "forgottenAlbums", enabled: true },
  ]);
  const { sessionToken } = await loginForSession(server.url, server);
  const headers = { Authorization: "Bearer " + sessionToken };
  const search = await page.request.get(
    server.url + "/api/search?query=First%20Song&songCount=1",
    { headers },
  );
  const song = (await search.json()).searchResult.song[0];
  const anniversary = new Date();
  // A leap year keeps February 29 valid.
  anniversary.setUTCFullYear(2020);
  const play = await page.request.post(server.url + "/api/scrobbles", {
    headers,
    data: { id: song.id, time: anniversary.getTime(), submission: true },
  });
  expect(play.ok()).toBeTruthy();
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "On this day" }),
  ).toBeVisible();
  await page
    .getByRole("heading", { name: "Forgotten albums" })
    .getByRole("link")
    .click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Forgotten albums" }),
  ).toBeVisible();
  await expect(
    page.getByText(song.album, { exact: true }).first(),
  ).toBeVisible();
  const queued = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/queue/start") &&
      r.request().postDataJSON().sourceId === "forgottenAlbums",
  );
  await page.getByRole("button", { name: "Play", exact: true }).first().click();
  const { window } = await (await queued).json();
  expect(window.songs[0].song.id).toBe(song.id);
  expect(window.songs).toHaveLength(3);
});

import { test, expect, resetState, loginForSession } from "./fixtures";
import { setServerPreference } from "./app-helpers";

test("Home shows six sections by default and restores removed sections through the picker", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await page.goto("/settings");
  const picker = page.getByRole("combobox", { name: "Section to add" });
  await expect(picker).toHaveCount(0);
  const remove = page.getByRole("button", { name: "Remove Daily mixes" });
  await expect(remove).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Remove Most Liked" }),
  ).toHaveCount(0);
  await remove.click();
  await expect(remove).toHaveCount(0);
  const add = page.getByRole("button", { name: "Add Section" });
  await add.click();
  const dialog = page.getByRole("dialog");
  await picker.click();
  await page.getByRole("option", { name: "Playlist songs" }).click();
  await expect(
    dialog.getByRole("button", { name: "Add Section" }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await add.click();
  await picker.click();
  await page.getByRole("option", { name: "Most Liked", exact: true }).click();
  const saved = page.waitForRequest(
    (r) =>
      r.method() === "PUT" &&
      r.url().endsWith("/api/preferences/home-sections-v1") &&
      r
        .postDataJSON()
        .value.some(
          (s: { kind: string; enabled: boolean }) =>
            s.kind === "mostLiked" && s.enabled,
        ),
  );
  await dialog.getByRole("button", { name: "Add Section" }).click();
  const sections = (await saved)
    .postDataJSON()
    .value.filter((s: { enabled: boolean }) => s.enabled);
  expect(sections).toHaveLength(6);
  expect(sections.at(-1).kind).toBe("mostLiked");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Remove Most Liked" }),
  ).toBeVisible();
  await expect(remove).toHaveCount(0);
});

test("Home actions start queues with the selected mix, saved filter and playback order", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "home-tiles-v1", [
    { id: "album", kind: "randomAlbum" },
    { id: "mix", kind: "dailyMix", mixId: "familiar" },
    {
      id: "filter",
      kind: "savedSearch",
      savedView: {
        name: "My filter",
        query: "",
        scope: "songs",
        filters: { minYear: 1900 },
      },
      action: "shuffle",
    },
    { id: "never", kind: "neverPlayed" },
    { id: "local", kind: "downloads" },
    { id: "genre", kind: "randomGenre" },
  ]);
  await page.goto("/");
  for (const [name, expected] of [
    ["Random album", { sourceType: "album", shuffle: false }],
    [
      "My filter",
      {
        sourceType: "search",
        shuffle: true,
        filters: { minYear: 1900, query: "*" },
      },
    ],
    [
      "Never played",
      { sourceType: "library", shuffle: true, filters: { maxPlayCount: 0 } },
    ],
    ["Random genre", { sourceType: "genre", shuffle: true }],
    [
      "In rotation",
      { sourceType: "dailyRadio", sourceId: "familiar", shuffle: false },
    ],
  ] as const) {
    const response = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/start"),
    );
    await page
      .getByRole("button", { name: new RegExp("^" + name) })
      .first()
      .click();
    const result = await response;
    expect(result.request().postDataJSON()).toMatchObject(expected);
    expect(result.ok(), await result.text()).toBeTruthy();
  }
  await expect(
    page.getByRole("button", { name: /^Downloaded music/ }),
  ).toHaveCount(0);
});

test("Surprise me uses a favorite and Rediscover excludes recent and unplayed songs", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  const { sessionToken } = await loginForSession(server.url, server);
  const headers = { Authorization: "Bearer " + sessionToken };
  const tracks = await page.request.get(server.url + "/api/songs/match-list", {
    headers,
  });
  const [older, recent] = (await tracks.json()).songs;
  expect(
    (
      await page.request.post(server.url + "/api/star", {
        headers,
        data: { id: [older.id] },
      })
    ).ok(),
  ).toBeTruthy();
  for (const [id, days] of [
    [older.id, 400],
    [recent.id, 2],
  ]) {
    expect(
      (
        await page.request.post(server.url + "/api/scrobbles", {
          headers,
          data: { id, time: Date.now() - days * 86400000, submission: true },
        })
      ).ok(),
    ).toBeTruthy();
  }
  await setServerPreference(page, "home-tiles-v1", [
    { id: "fav", kind: "surpriseMe" },
    { id: "old", kind: "rediscover" },
  ]);
  await page.goto("/");
  const radio = page.waitForResponse((r) =>
    r.url().endsWith("/api/queue/start"),
  );
  await page.getByRole("button", { name: /^Surprise me/ }).click();
  const station = await radio;
  expect(station.request().postDataJSON()).toMatchObject({
    sourceType: "songRadio",
    sourceId: older.id,
  });
  expect(station.ok()).toBeTruthy();
  const rediscover = page.waitForResponse((r) =>
    r.url().endsWith("/api/queue/start"),
  );
  await page.getByRole("button", { name: /^Rediscover/ }).click();
  const result = await (await rediscover).json();
  expect(result.totalCount).toBe(1);
  expect(result.window.songs[0].song.id).toBe(older.id);
});

test("Add Tile lets you choose a daily mix and a saved song filter", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  const view = {
    scope: "songs",
    name: "Jazz",
    query: "",
    filters: { genre: "Jazz" },
  };
  await setServerPreference(page, "saved-library-views-v1", [view]);
  await page.goto("/settings");
  for (const [option, picker, selection] of [
    ["Daily mix", "Daily mix", "Fresh finds"],
    ["Saved search", "Saved song search", "Jazz (songs)"],
  ]) {
    await page.getByRole("button", { name: "Add Tile" }).click();
    await page.getByRole("combobox", { name: "Tile to add" }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
    await page.getByRole("combobox", { name: picker, exact: true }).click();
    const saved = page.waitForRequest(
      (r) =>
        r.method() === "PUT" &&
        r.url().endsWith("/api/preferences/home-tiles-v1") &&
        (option === "Daily mix"
          ? r.postDataJSON().value.at(-1)?.mixId === "discover"
          : r.postDataJSON().value.at(-1)?.savedView?.name === "Jazz"),
    );
    await page.getByRole("option", { name: selection, exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Add Tile" })
      .click();
    await saved;
  }
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: /^Fresh finds Play a personalized mix/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /^Jazz Play/ })).toBeVisible();
});

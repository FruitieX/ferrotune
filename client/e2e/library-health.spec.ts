import { test, isolatedTest, expect, loginForSession } from "./fixtures";
isolatedTest(
  "review findings, filter tracks and check files on demand",
  async ({ authenticatedPage: page, server }) => {
    isolatedTest.skip(!server.tempDir, "Requires an isolated library");
    // A rescan can finish waveform and gain analysis before we get here.
    // Create a persistent numbering gap in the disposable test album instead.
    const session = await loginForSession(server.url, server);
    const headers = { Authorization: `Bearer ${session.sessionToken}` };
    const search = await page.request.get(server.url + "/api/search", {
      headers,
      params: { query: "Second Song", songCount: 1 },
    });
    expect(search.ok()).toBe(true);
    const song = (await search.json()).searchResult.song[0];
    expect(song.title).toBe("Second Song");
    const mark = await page.request.post(server.url + "/api/recycle-bin/mark", {
      headers,
      data: { songIds: [song.id] },
    });
    expect(mark.ok()).toBe(true);
    await page.goto("/admin");
    await page.getByRole("link", { name: /Library Health/ }).click();
    await page.getByRole("link", { name: /Incomplete albums/ }).click();
    await page.getByLabel("Filter findings").fill("not-a-real-track");
    await expect(page.getByText("No matching findings.")).toBeVisible();
    await page.getByLabel("Filter findings").fill("Test Album");
    await expect(
      page.getByText("Test Album · Disc 1 is missing track 2", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /^Scan / }).first(),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /^Scan / })
      .first()
      .click();
    await expect(page.getByRole("dialog", { name: /^Scan / })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: /Decode errors/ }).click();
    await expect(
      page.getByText("Choose Check files to run this check."),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Check files", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Check files again" }),
    ).toBeVisible();
    await expect(page.getByLabel("Filter findings")).toHaveValue("");
  },
);

test("repair links filter a playlist to the unavailable entry", async ({
  authenticatedPage: page,
  server,
}) => {
  const response = await page.request.post(server.url + "/api/playlists", {
    headers: {
      Authorization: `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`,
    },
    data: {
      name: "Repair set",
      entries: ["Lost track", "Other track"].map((title) => ({
        missing: { title, artist: "Sam", raw: "Sam - " + title },
      })),
    },
  });
  expect(response.ok()).toBeTruthy();
  await page.goto("/admin/health?issue=playlists&q=Lost");
  await page.getByRole("link", { name: "Repair playlist" }).click();
  await expect(
    page.getByText("Lost track", { exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText("Other track", { exact: true })).toHaveCount(0);
});

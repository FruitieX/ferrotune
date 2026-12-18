import { test, expect } from "./fixtures";

test("compare custom dates, inspect leap day and save the month's songs", async ({
  authenticatedPage: page,
  server,
}) => {
  const headers = {
    Authorization: `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`,
  };
  const songs = await page.request.get(
    server.url + "/api/search?query=Third%20Song&songCount=1",
    { headers },
  );
  const songId = (await songs.json()).searchResult.song[0].id;
  const logged = await page.request.post(server.url + "/api/listening", {
    headers,
    data: { songId, durationSeconds: 5, startedAt: Date.UTC(2024, 1, 29, 12) },
  });
  expect(logged.ok()).toBeTruthy();
  await page.goto("/review");
  await page
    .getByRole("button", { name: /Year in Review/ })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "2024", exact: true }).click();
  await page
    .getByRole("button", { name: "Review this month’s top songs" })
    .click();
  await expect(page.getByLabel("From", { exact: true })).toHaveValue(
    "2024-02-01",
  );
  await page.getByRole("button", { name: "2024-02-29" }).click();
  await expect(page.getByText(/2024-02-29 · 1 session · 0:05/)).toBeVisible();
  await expect(page.getByText("100%", { exact: true })).toHaveCount(2);
  await page.getByLabel("Compare from", { exact: true }).fill("2024-02-29");
  await expect(page.getByText(/End dates must/)).toBeVisible();
  await page.getByLabel("Compare through", { exact: true }).fill("2024-03-10");
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page.getByText("vs 100%", { exact: true })).toHaveCount(2);
  const created = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && r.url().endsWith("/api/playlists"),
  );
  await page.getByRole("button", { name: "Create Playlist" }).click();
  const response = await created;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON()).toMatchObject({
    name: "Top Tracks - February 2024",
    entries: [{ songId }],
  });
});

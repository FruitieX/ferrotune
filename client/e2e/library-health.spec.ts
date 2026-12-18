import { test, expect } from "./fixtures";
test("review findings, filter tracks and check files on demand", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/admin");
  await page.getByRole("link", { name: /Library Health/ }).click();
  await page.getByRole("link", { name: /Missing analysis/ }).click();
  await page.getByLabel("Filter findings").fill("not-a-real-track");
  await expect(page.getByText("No matching findings.")).toBeVisible();
  await page.getByLabel("Filter findings").fill("Third Song");
  await expect(
    page.getByRole("heading", { name: /Third Song/ }).first(),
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
  await page.getByRole("button", { name: "Check files", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Check files again" }),
  ).toBeVisible();
  await expect(page.getByLabel("Filter findings")).toHaveValue("");
});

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

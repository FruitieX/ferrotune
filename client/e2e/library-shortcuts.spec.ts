import { test, expect, resetState } from "./fixtures";
import { setServerPreference } from "./app-helpers";
import type { Page } from "@playwright/test";

const viewsKey = "saved-library-views-v1";
const pinsKey = "library-pins-v1";

function saved(page: Page, key: string) {
  return page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/preferences/" + key) &&
      response.request().method() === "PUT" &&
      response.ok(),
  );
}

test.beforeEach(async ({ authenticatedPage: page, server }) => {
  await resetState(page, server);
  await setServerPreference(page, viewsKey, []);
  await setServerPreference(page, pinsKey, []);
});

test("saved searches survive reload and can be recalled and removed", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/search?q=First%20Song");
  const button = page.getByRole("button", { name: "Saved searches" });
  await expect(page.getByTestId("song-row").first()).toContainText(
    "First Song",
  );
  await button.click();
  const dialog = page.getByRole("dialog", { name: "Saved searches" });
  await dialog.getByLabel("Saved name").fill("My pick");
  const writing = saved(page, viewsKey);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await writing;
  await page.goto("/search");
  await button.click();
  await dialog.getByRole("button", { name: /My pick First Song/i }).click();
  await expect(page.getByPlaceholder(/Search for artists/)).toHaveValue(
    "First Song",
  );
  await expect(page.getByTestId("song-row").first()).toContainText(
    "First Song",
  );
  await button.click();
  const removing = saved(page, viewsKey);
  await dialog.getByRole("button", { name: "Delete My pick" }).click();
  await removing;
  await expect(dialog.getByText("My pick")).toHaveCount(0);
});

test("reusing filters alone keeps the current text and clearing recovers from no matches", async ({
  authenticatedPage: page,
}) => {
  await setServerPreference(page, viewsKey, [
    {
      scope: "songs",
      name: "Future",
      query: "old term",
      filters: { minYear: 2099 },
    },
  ]);
  await page.goto("/library/songs");
  const field = page.getByLabel("Filter library items");
  await field.fill("First Song");
  await expect(page.getByTestId("song-row").first()).toContainText(
    "First Song",
  );
  await page.getByRole("button", { name: "Saved filters" }).click();
  await page.getByRole("button", { name: "Filters only" }).click();
  await expect(field).toHaveValue("First Song");
  await expect(page.getByText("No songs match your filters")).toBeVisible();
  await page
    .getByRole("button", { name: "Clear filters", exact: true })
    .last()
    .click();
  await expect(field).toHaveValue("");
  await expect(page.getByTestId("song-row").first()).toBeVisible();
});

for (const kind of ["album", "artist"]) {
  test(`pin an ${kind} from the media menu and unpin it on Home`, async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/" + kind + "s");
    await page.getByRole("button", { name: /grid view/i }).click();
    const card = page.getByTestId("media-card").first();
    const href = await card
      .locator("[data-media-primary]")
      .getAttribute("href");
    await card.click({ button: "right" });
    const writing = saved(page, pinsKey);
    await page.getByRole("menuitem", { name: "Pin to Home" }).click();
    await writing;
    await page.goto("/");
    const pinned = page.getByRole("region", { name: "Pinned" });
    await expect(pinned.getByRole("link")).toHaveAttribute("href", href!);
    const removing = saved(page, pinsKey);
    await pinned.getByRole("button", { name: /Unpin/ }).click();
    await removing;
    await expect(pinned).toBeHidden();
  });
}

test("a failed first page can be retried without reloading", async ({
  authenticatedPage: page,
}) => {
  let fail = true;
  await page.route("**/api/search?**", (route) =>
    fail
      ? route.fulfill({ status: 500, json: { message: "Temporary error" } })
      : route.continue(),
  );
  await page.goto("/library/songs");
  const filter = page.getByLabel("Filter library items");
  await filter.fill("Second Song");
  await expect(page.getByText("Couldn’t load songs")).toBeVisible({
    timeout: 18000,
  });
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("song-row").first()).toContainText(
    "Second Song",
  );
});

test("clear an unsuccessful search", async ({ authenticatedPage: page }) => {
  await page.goto("/search?q=notamatch123");
  await page.getByRole("button", { name: "Clear search and filters" }).click();
  await expect(page.getByPlaceholder(/Search for artists/)).toHaveValue("");
  await expect(page).toHaveURL(/\/search$/);
});

test("playlists can be pinned from their menu", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/playlists");
  await page.getByRole("button", { name: /new/i }).click();
  await page.getByRole("menuitem", { name: /^playlist$/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox").fill("Road songs");
  await dialog.getByRole("button", { name: /create|save/i }).click();
  await expect(page.getByRole("heading", { name: "Road songs" })).toBeVisible();
  const details = page.url();
  let fail = true;
  await page.route("**/api/playlists/*/songs?**", (route) =>
    fail
      ? route.fulfill({ status: 500, json: { message: "Temporary error" } })
      : route.continue(),
  );
  await page.goto(details);
  await expect(page.getByText("Couldn’t load playlist")).toBeVisible();
  fail = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("This playlist is empty")).toBeVisible();
  await page.goto("/playlists");
  await page
    .locator("[data-media-primary]")
    .filter({ hasText: "Road songs" })
    .first()
    .click({ button: "right" });
  const writing = saved(page, pinsKey);
  await page.getByRole("menuitem", { name: "Pin to Home" }).click();
  await writing;
  await page.goto("/");
  await expect(
    page
      .getByRole("region", { name: "Pinned" })
      .getByRole("link", { name: "Road songs" }),
  ).toHaveAttribute("href", /playlists\/details/);
  await page
    .getByRole("region", { name: "Pinned" })
    .getByRole("link", { name: "Road songs" })
    .click();
  await page
    .getByRole("main")
    .getByRole("button", { name: "More options", exact: true })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "Unpin from Home" }),
  ).toBeVisible();
});

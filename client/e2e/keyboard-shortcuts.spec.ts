/**
 * Keyboard shortcut tests - player shortcuts stay out of the browser's and
 * focused widgets' way.
 */

import { pausePlayback } from "./app-helpers";
import { openQueuePanel } from "./queue-helpers";
import type { Page } from "@playwright/test";
import {
  test,
  expect,
  playFirstSong,
  waitForPlayerReady,
  resetState,
  waitForLibraryContent,
} from "./fixtures";

function volumeThumb(page: Page) {
  return page
    .getByTestId("player-bar")
    .locator('[aria-label="Volume"] [role="slider"]');
}

async function volume(page: Page): Promise<number> {
  return Math.round(
    Number(await volumeThumb(page).getAttribute("aria-valuenow")),
  );
}

test.describe("Keyboard shortcuts", () => {
  test.beforeEach(async ({ authenticatedPage: page, server }) => {
    await resetState(page, server);
    await page.reload();
  });

  test("Ctrl+arrows change the volume, plain arrows do not", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/songs");
    await waitForLibraryContent(page);
    await expect(volumeThumb(page)).toBeVisible();
    // Start below the maximum so both directions are observable.
    await page.keyboard.press("Control+ArrowDown");
    await page.keyboard.press("Control+ArrowDown");
    const start = await volume(page);
    expect(start).toBeLessThan(100);

    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowUp");
    expect(await volume(page)).toBe(start);

    await page.keyboard.press("Control+ArrowUp");
    await expect.poll(() => volume(page)).toBe(start + 5);
  });

  test("arrow keys inside a context menu move through the menu", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/songs");
    const row = page.getByTestId("song-row").first();
    await expect(row).toBeVisible();
    await expect(volumeThumb(page)).toBeVisible();
    const start = await volume(page);

    await row.click({ button: "right" });
    const menu = page.locator(
      '[data-slot="context-menu-content"][data-state="open"]',
    );
    await expect(menu).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(menu.getByRole("menuitem").nth(1)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    expect(await volume(page)).toBe(start);
  });

  test("Space presses the focused button instead of toggling playback", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/albums");
    await waitForLibraryContent(page);
    await page.getByRole("button", { name: /grid view/i }).click();
    const listView = page.getByRole("button", { name: /list view/i });
    await listView.focus();
    await page.keyboard.press("Space");
    // The button switched the view, so Space reached it.
    await expect(listView).toHaveAttribute("aria-pressed", "true");
  });

  test("letters and Space type into text fields inside a shadow root", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/songs");
    await waitForLibraryContent(page);
    // Embedded widgets such as the feedback form live in a shadow root, so
    // the keydown's target is their host element, not the textarea.
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.attachShadow({ mode: "open" }).innerHTML = "<textarea></textarea>";
      document.body.append(host);
    });
    const textarea = page.locator("div textarea").last();
    await textarea.click();
    await page.keyboard.type("next song, mrps");
    await expect(textarea).toHaveValue("next song, mrps");
  });
});

test.describe("Command palette and media focus", () => {
  test.beforeEach(async ({ authenticatedPage: page, server }) => {
    await resetState(page, server);
    await page.goto("/library/songs");
    await expect(page.getByTestId("song-row").first()).toBeVisible();
  });

  test("opens with Ctrl or Command, restores focus, and runs navigation and actions", async ({
    authenticatedPage: page,
  }) => {
    const trigger = page.getByRole("button", { name: "Command palette" });
    await trigger.focus();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const input = palette.getByRole("combobox");
    await expect(input).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.keyboard.press("Meta+k");
    await input.fill("mute");
    await input.press("Enter");
    await expect(
      page.getByTestId("player-bar").getByRole("button", { name: "Unmute" }),
    ).toBeVisible();
    await expect(palette).toBeHidden();
    await trigger.click();
    await expect(input).toHaveValue("");
    await input.fill("artists");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/library\/artists/);
  });

  test("searches live music, clears stale hits and plays a result by keyboard", async ({
    authenticatedPage: page,
  }) => {
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const input = palette.getByRole("combobox");
    await input.fill("Test");
    await expect(
      palette.getByRole("option", { name: "Test Artist", exact: true }),
    ).toBeVisible();
    await expect(
      palette.getByRole("option", { name: /Test Album · Test Artist/ }).first(),
    ).toBeVisible();
    await input.fill("First Song");
    await expect(
      palette.getByRole("option", { name: "Test Artist", exact: true }),
    ).toHaveCount(0);
    const result = palette.getByRole("option", { name: /Play First Song/ });
    await expect(result).toBeVisible();
    await expect(result.locator("img")).toHaveAttribute(
      "src",
      /^data:image\/jpeg;base64,/,
    );
    await expect(result.locator("img")).toHaveCSS("width", "24px");
    await input.press("ArrowDown");
    await expect(result).toHaveAttribute("aria-selected", "true");
    await input.press("Enter");
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
    await expect(palette).toBeHidden();
  });

  test("filters current song commands without a music search", async ({
    authenticatedPage: page,
  }) => {
    const first = page
      .getByTestId("song-row")
      .first()
      .locator("[data-media-primary]");
    const title = await first.getAttribute("aria-description");
    await first.press("Enter");
    await expect(page.getByTestId("player-bar")).toContainText(title!);
    const searches: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      // "*" is the song list behind the palette loading its next page.
      if (
        url.pathname === "/api/search" &&
        url.searchParams.get("query") !== "*"
      )
        searches.push(request.url());
    });
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const input = palette.getByRole("combobox");
    await input.fill("> current");
    for (const name of [
      "Current album",
      "Current artist",
      "Radio from current song",
      /like.*current song/i,
    ]) {
      await expect(palette.getByRole("option", { name })).toBeVisible();
    }
    await expect(palette.getByText(/Search all music/)).toHaveCount(0);
    await input.fill("> album current");
    await input.press("Enter");
    await expect(page).toHaveURL(/\/library\/albums\/details\?id=/);
    expect(searches).toEqual([]);
  });

  async function pausedQueue(page: Page) {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
  }

  async function command(page: Page, name: string) {
    await page.keyboard.press("Control+k");
    const input = page
      .getByRole("dialog", { name: "Command palette" })
      .getByRole("combobox");
    await input.fill("> " + name);
    await input.press("Enter");
  }

  test("palette queues the highlighted song next or last without replacing playback", async ({
    authenticatedPage: page,
  }) => {
    await pausedQueue(page);
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const input = palette.getByRole("combobox");
    for (const [title, shortcut, position] of [
      ["FLAC Track One", "Shift+Enter", "next"],
      ["FLAC Track Two", "Control+Enter", "end"],
    ]) {
      await input.fill(title);
      const option = palette.getByRole("option", { name: "Play " + title });
      await expect(option).toBeVisible();
      await palette.getByRole("option", { name: /Search all music/ }).hover();
      await input.press("ArrowDown");
      await expect(option).toHaveAttribute("aria-selected", "true");
      await expect(palette.getByText(/Shift\+Enter Play next/)).toBeVisible();
      const added = page.waitForResponse((r) =>
        r.url().endsWith("/api/queue/add"),
      );
      await input.press(shortcut);
      const response = await added;
      expect(response.ok()).toBe(true);
      expect(response.request().postDataJSON()).toMatchObject({
        position,
        songIds: [(await option.getAttribute("data-value"))!.slice(5)],
      });
      await expect(input).toBeFocused();
    }
    await input.press("Escape");
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
    await expect(
      page
        .getByTestId("player-bar")
        .getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
    const rows = (await openQueuePanel(page)).getByTestId("queue-item");
    await expect(rows.nth(1)).toContainText("FLAC Track One");
    await expect(rows.nth(2)).toContainText("FLAC Track Two");
  });

  test("palette distinguishes Favorites navigation from Shuffle favorites", async ({
    authenticatedPage: page,
  }) => {
    await command(page, "Favorites");
    await expect(page).toHaveURL(/\/favorites/);
    await pausedQueue(page);
    const liked = page.waitForResponse((r) => r.url().endsWith("/like"));
    await command(page, "Like current song");
    expect((await liked).ok()).toBe(true);
    const started = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/start"),
    );
    await command(page, "Shuffle favorites");
    const response = await started;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      sourceType: "favorites",
      shuffle: true,
    });
  });

  test("palette shuffles the library and can undo the replacement", async ({
    authenticatedPage: page,
  }) => {
    await pausedQueue(page);
    const started = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/start"),
    );
    await command(page, "Shuffle library");
    const response = await started;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      sourceType: "library",
      shuffle: true,
    });
    await expect(
      page.getByRole("button", { name: "Undo", exact: true }),
    ).toBeVisible();
    const restored = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/undo"),
    );
    await command(page, "Undo last queue edit");
    expect((await restored).ok()).toBe(true);
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
  });

  test("palette opens playback information, timer and fullscreen lyrics", async ({
    authenticatedPage: page,
  }) => {
    await pausedQueue(page);
    for (const name of ["Playback information", "Sleep timer"]) {
      await command(page, name);
      const dialog = page.getByRole("dialog", { name, exact: true });
      await expect(dialog).toBeVisible();
      // The outgoing palette handles Escape until its exit animation finishes.
      await expect(
        page.locator('[data-slot="dialog-content"][data-state="closed"]'),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
    }
    await command(page, "Sleep timer");
    const timer = page.getByRole("dialog", { name: "Sleep timer" });
    await timer.getByRole("button", { name: "30 min" }).click();
    await expect(timer).toBeHidden();
    await command(page, "Sleep timer");
    await timer
      .getByRole("button", { name: /Cancel timer · (30|29):/ })
      .click();
    await expect(timer).toBeHidden();
    await command(page, "Show lyrics");
    await expect(
      page.getByRole("region", { name: "Lyrics", exact: true }),
    ).toBeVisible();
  });

  test("slash keeps search focus and the palette can replace an existing search", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/search?q=album");
    const search = page.getByPlaceholder(/Search for artists/);
    await expect(search).toHaveValue("album");
    await search.blur();
    await page.keyboard.press("/");
    await expect(search).toBeFocused();
    await page.keyboard.press("Control+k");
    const input = page.getByRole("dialog").getByRole("combobox");
    await input.fill("Second Song");
    await input.press("Enter");
    await expect(search).toHaveValue("Second Song");
    await expect(page.getByTestId("song-row").first()).toContainText(
      "Second Song",
    );
  });

  test("keyboard reveals row controls, moves focus and activates the chosen song", async ({
    authenticatedPage: page,
  }) => {
    const rows = page.getByTestId("song-row");
    const first = rows.first().locator("[data-media-primary]");
    const second = rows.nth(1).locator("[data-media-primary]");
    await page.keyboard.press("Tab");
    await first.focus();
    await expect(first).toHaveCSS("opacity", "1");
    await page.keyboard.press("ArrowDown");
    await expect(second).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(first).toBeFocused();
    const title = await first.getAttribute("aria-description");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("player-bar")).toContainText(title!);
    // The title updates before the audio element starts playing.
    await expect(
      page
        .getByTestId("player-bar")
        .getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await expect(first).toBeFocused();
    await page.keyboard.press("Space");
    await expect(
      page
        .getByTestId("player-bar")
        .getByRole("button", { name: "Play", exact: true }),
    ).toBeVisible();
  });

  test("card links are separate from play buttons and horizontal arrows navigate the grid", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/albums");
    await waitForLibraryContent(page);
    await page.getByRole("button", { name: /grid view/i }).click();
    const cards = page.getByTestId("media-card");
    await expect(cards.first()).toBeVisible();
    await expect(cards.locator("a button")).toHaveCount(0);
    await cards.first().locator("[data-media-primary]").focus();
    await page.keyboard.press("ArrowRight");
    const link = cards.nth(1).locator("[data-media-primary]");
    await expect(link).toBeFocused();
    const href = await link.getAttribute("href");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(href!);
  });

  test("file browser exposes selection and folder links as separate controls", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/files?libraryId=1");
    const list = page.locator('[data-media-list="rows"]').first();
    const folder = list.locator("a[data-media-primary]").first();
    await expect(folder).toBeVisible();
    await expect(list.locator("a button")).toHaveCount(0);
    const checkbox = list.getByRole("checkbox").first();
    await page.keyboard.press("Tab");
    await checkbox.focus();
    await expect(checkbox).toHaveCSS("opacity", "1");
    await page.keyboard.press("Space");
    await expect(checkbox).toBeChecked();
    await page.keyboard.press("Space");
    await expect(checkbox).not.toBeChecked();
    await folder.focus();
    const href = await folder.getAttribute("href");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(href!);
  });

  test("Shift+F10 opens the focused song's actions and Escape returns to the row", async ({
    authenticatedPage: page,
  }) => {
    const play = page
      .getByTestId("song-row")
      .first()
      .locator("[data-media-primary]");
    await play.focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(play).toBeFocused();
  });

  test("palette editing and dismissal leave the library selection alone", async ({
    authenticatedPage: page,
  }) => {
    const rows = page.getByTestId("song-row");
    const selection = rows.first().getByRole("checkbox");
    await selection.focus();
    await page.keyboard.press("Space");
    await expect(selection).toBeChecked();
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const input = palette.getByRole("combobox");
    await input.fill("search this");
    await input.press("Control+a");
    await page.keyboard.type("replacement");
    await expect(input).toHaveValue("replacement");
    await input.press("Escape");
    await expect(selection).toBeFocused();
    await expect(selection).toBeChecked();
    await expect(rows.nth(1).getByRole("checkbox")).not.toBeChecked();
    await page.keyboard.press("Escape");
    await expect(selection).not.toBeChecked();
  });

  test("queue keyboard movement stays in the queue", async ({
    authenticatedPage: page,
  }) => {
    const rows = page.getByTestId("song-row");
    await rows.first().locator("[data-media-primary]").press("Enter");
    const bar = page.getByTestId("player-bar");
    await bar.getByRole("button", { name: "Pause", exact: true }).click();
    const panel = await openQueuePanel(page);
    const controls = panel
      .getByTestId("queue-item")
      .locator("[data-media-primary]");
    await controls.first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(controls.nth(1)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(controls.first()).toBeFocused();
  });
});

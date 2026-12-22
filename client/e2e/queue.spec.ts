/**
 * Queue management tests - Queue panel and interactions
 */

import {
  test,
  expect,
  playFirstSong,
  playTestAlbumSong,
  waitForPlayerReady,
  resetState,
} from "./fixtures";
import {
  pausePlayback,
  setServerPreference,
  waitForServerPreference,
} from "./app-helpers";
import { openQueuePanel } from "./queue-helpers";
import type { Locator, Page } from "@playwright/test";
import cases from "../../tests/fixtures/queue/layout.json";
import { formatQueueDuration } from "../src/lib/utils/format";
import {
  queueHistory,
  queueRow,
  queueRowIndex,
} from "../src/lib/queue/queue-history";
import { queueDropLabel, queueMoveResult } from "../src/lib/queue/queue-move";

test("whole-library duration uses days and drops seconds", () => {
  expect(formatQueueDuration(86399)).toBe("23:59:59");
  expect(formatQueueDuration(86400)).toBe("1d");
  expect(formatQueueDuration(93780)).toBe("1d 2h 3m");
  expect(formatQueueDuration(4321074)).toBe("50d 17m");
});

test("shared queue history and drop positions", () => {
  for (const { current, played, start } of cases.history) {
    for (const expanded of [false, true]) {
      const layout = queueHistory(current, start, expanded);
      expect(layout.played).toBe(Math.min(current, played));
      expect(layout.earlier).toBe(start);
      const positions = Array.from({ length: current }, (_, i) => i);
      const rows = Array.from(
        { length: current + 3 - layout.hidden + layout.headerCount },
        (_, i) => queueRow(i, layout),
      );
      rows.forEach((position, index) => {
        if (typeof position === "number")
          expect(queueRowIndex(position, layout)).toBe(index);
      });
      expect(rows).toEqual([
        current,
        ...(current ? ["history"] : []),
        ...(expanded ? positions : []),
        current + 1,
        current + 2,
      ]);
    }
  }
  for (const { from, to, current, upNext, slot } of cases.moves) {
    const result = queueMoveResult(from, to, current, upNext);
    expect(result.landsInUpNext ? to - result.currentIndex : 0).toBe(slot);
    if (slot)
      expect(queueDropLabel(from, to, current, upNext)).toBe(
        `Up Next · #${slot}`,
      );
  }
});

async function playFilteredFlacTrack(page: Page, trackName = "FLAC Track One") {
  await page.goto("/library/songs");

  const filterInput = page.getByLabel("Filter library items");
  await expect(filterInput).toBeVisible({ timeout: 10000 });

  const filteredSearchResponse = page.waitForResponse((response) => {
    if (response.status() !== 200 || response.request().method() !== "GET") {
      return false;
    }

    const url = new URL(response.url());
    return (
      url.pathname === "/api/search" &&
      url.searchParams.get("query") === "FLAC" &&
      url.searchParams.get("songOffset") === "0"
    );
  });
  await filterInput.fill("FLAC");
  await filteredSearchResponse;
  await expect(page.locator('[data-testid="song-row"]').first()).toContainText(
    "FLAC Track One",
    { timeout: 10000 },
  );
  await expect(
    page.locator('[data-testid="song-row"]').filter({ hasText: "First Song" }),
  ).toHaveCount(0, { timeout: 10000 });

  const flacRow = page
    .locator('[data-testid="song-row"]')
    .filter({ hasText: trackName })
    .first();
  await expect(flacRow).toBeVisible({ timeout: 10000 });
  const startQueueResponse = page.waitForResponse(
    (response) =>
      response.url().includes("/api/queue/start") &&
      response.request().method() === "POST" &&
      response.status() === 200,
    { timeout: 10000 },
  );
  await flacRow.hover();
  await flacRow.getByRole("button", { name: /^play$/i }).click({ force: true });
  await startQueueResponse;
  await waitForPlayerReady(page);
  await expect(page.getByTestId("player-bar")).toContainText(trackName, {
    timeout: 10000,
  });
}

async function queueFromContextMenu(page: Page, title: string, action: RegExp) {
  const row = page
    .locator('[data-testid="song-row"]')
    .filter({ hasText: title })
    .first();
  await expect(row).toBeVisible({ timeout: 10000 });
  await row.click({ button: "right" });
  const menu = page.locator(
    '[data-slot="context-menu-content"][data-state="open"]',
  );
  await expect(menu).toBeVisible({ timeout: 5000 });
  const response = page.waitForResponse(
    (candidate) =>
      candidate.url().includes("/api/queue/add") &&
      candidate.request().method() === "POST" &&
      candidate.status() === 200,
  );
  await menu.getByRole("menuitem", { name: action }).click();
  return response;
}

test("library playback bar and entire library tiles queue the right scope", async ({
  authenticatedPage: page,
  server,
}) => {
  await resetState(page, server);
  await setServerPreference(page, "apply-search-terms-to-queue", true);
  await setServerPreference(page, "home-tiles-v1", [
    { id: "all", kind: "library", action: "play" },
    { id: "mix", kind: "library", action: "shuffle" },
  ]);
  async function start(button: Locator, shuffle: boolean) {
    const started = page.waitForResponse((response) =>
      response.url().endsWith("/api/queue/start"),
    );
    await button.click();
    const response = await started;
    expect(response.ok()).toBeTruthy();
    const queue = await response.json();
    expect(queue.isShuffled).toBe(shuffle);
    return queue;
  }
  await page.goto("/library/songs");
  const bar = page.getByRole("group", { name: "Library playback" });
  const all = await start(bar.getByRole("button", { name: "Play" }), false);
  expect(all.source.type).toBe("library");
  expect(all.source.sort.field).toBe("recommended");
  expect(all.totalCount).toBeGreaterThan(2);
  await page.getByLabel("Filter library items").fill("FLAC");
  await expect(page.getByTestId("song-row")).toHaveCount(2);
  const filtered = await start(
    bar.getByRole("button", { name: "Shuffle" }),
    true,
  );
  expect(filtered.totalCount).toBe(2);
  await page.goto("/");
  for (const shuffle of [true, false]) {
    const queue = await start(
      page.getByRole("button", {
        name: `Entire Library ${shuffle ? "Shuffle" : "Play"} all songs`,
      }),
      shuffle,
    );
    expect(queue.source.type).toBe("library");
    expect(queue.totalCount).toBe(all.totalCount);
  }
});

test.describe.serial("Queue Management", () => {
  // Reset all server state before each test for isolation
  test.beforeEach(async ({ authenticatedPage: page, server }) => {
    await resetState(page, server);
    await page.reload();
  });

  test("starting at album track two keeps track one available via Previous", async ({
    authenticatedPage: page,
  }) => {
    // Already playing the same recording from another source must still
    // replace that queue with the complete album.
    await page.goto("/library/songs");
    await page
      .getByTestId("song-row")
      .filter({ hasText: "Second Song" })
      .first()
      .dblclick();
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await playTestAlbumSong(page, 1);
    await pausePlayback(page);
    const panel = await openQueuePanel(page);
    await panel.getByRole("button", { name: "Played (1)" }).click();
    const previous = panel.locator('[data-queue-position="0"]');
    await expect(previous).toBeVisible();
    await page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Previous", exact: true })
      .click();
    await expect(panel.getByRole("button", { name: "Played (1)" })).toHaveCount(
      0,
    );
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
  });

  test("a mid-list start leaves earlier tracks undimmed and failed clears preserve the queue", async ({
    authenticatedPage: page,
  }) => {
    await playFilteredFlacTrack(page, "FLAC Track Two");
    await pausePlayback(page);
    const panel = await openQueuePanel(page);
    const earlier = panel
      .getByTestId("queue-item")
      .filter({ hasText: "FLAC Track One" });
    const toggle = panel.getByRole("button", { name: "Played (1)" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(earlier).toHaveCount(0);
    await expect(panel.getByTestId("queue-item")).toHaveAttribute(
      "data-queue-position",
      "1",
    );
    await toggle.click();
    await expect(earlier).toBeVisible();
    await expect(earlier).not.toHaveClass(/opacity-55/);
    const more = earlier.getByRole("button", { name: "More options" });
    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await more.focus();
    await expect(more).toHaveCSS("opacity", "1");
    await page.route(/\/api\/queue(\?|$)/, (route) =>
      route.request().method() === "DELETE"
        ? route.fulfill({ status: 500, json: { error: "offline" } })
        : route.continue(),
    );
    await panel.getByRole("button", { name: "Queue options" }).click();
    await page.getByRole("menuitem", { name: /clear all/i }).click();
    await expect(
      page.getByText("Failed to clear queue", { exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Cleared .* from queue/)).toHaveCount(0);
    await expect(earlier).toBeVisible();
  });

  test("folding long history keeps the playing row visible and preserves playback positions", async ({
    authenticatedPage: page,
  }) => {
    await page.route("**/api/queue/start", async (route) => {
      const body = route.request().postDataJSON();
      await route.continue({
        postData: JSON.stringify({
          ...body,
          songIds: Array(120).fill(body.startSongId),
          startIndex: 40,
        }),
      });
    });
    await playFilteredFlacTrack(page);
    await pausePlayback(page);
    const panel = await openQueuePanel(page);
    const row = (index: number) =>
      panel.locator(`[data-queue-position="${index}"]`);
    const play = async (index: number) => {
      await row(index).hover();
      await row(index)
        .getByRole("button", { name: "Play FLAC Track One" })
        .click();
      await expect(row(index)).toHaveAttribute("data-current", "true");
    };
    await play(42);
    // Keep the short fixture on this row while the history sections change.
    await expect(
      page
        .getByTestId("player-bar")
        .getByRole("button", { name: "Pause", exact: true }),
    ).toBeVisible();
    await pausePlayback(page);
    const list = panel.locator('[data-media-list="rows"]');
    const played = list.getByRole("button", {
      name: "Played (42)",
    });
    await expect(played).toHaveAttribute("aria-expanded", "false");
    await expect(row(42)).toBeInViewport();
    await expect(row(43)).toBeInViewport();
    await played.press("Enter");
    await expect(row(0)).toBeInViewport();
    await expect(list.getByText("Before start", { exact: true })).toHaveCount(
      0,
    );
    await expect(row(0)).not.toHaveClass(/opacity-55/);
    await list.evaluate((element) => {
      element.scrollTop = 40 * 56;
    });
    await expect(row(40)).toBeInViewport();
    await expect(row(41)).toHaveClass(/opacity-55/);
    await list.evaluate((element) => {
      element.scrollTop = 0;
    });
    await played.click();
    await expect(row(41)).toHaveCount(0);
    await expect(row(42)).toBeInViewport();
    await play(43);
    await expect(row(42)).toHaveCount(0);
  });

  test("search reveals the exact occurrence in Played and later pages without starting playback", async ({
    authenticatedPage: page,
  }) => {
    await page.route("**/api/queue/start", async (route) => {
      const body = route.request().postDataJSON();
      await route.continue({
        postData: JSON.stringify({
          ...body,
          songIds: Array(120).fill(body.startSongId),
          startIndex: 40,
        }),
      });
    });
    await playFilteredFlacTrack(page);
    await pausePlayback(page);
    const panel = await openQueuePanel(page);
    const dialog = page.getByRole("dialog", { name: "Search queue" });
    for (const position of [2, 77]) {
      await panel.getByRole("button", { name: "Search queue" }).click();
      await dialog.getByRole("textbox").fill("flac");
      for (let next = 25; next <= position; next += 25) {
        await dialog.getByRole("button", { name: "Next", exact: true }).click();
      }
      const show = dialog.getByRole("button", {
        name: `Show FLAC Track One at position ${position + 1} in queue`,
      });
      await show.click();
      await expect(dialog).toBeHidden();
      await expect(
        panel.locator(`[data-queue-position="${position}"]`),
      ).toBeInViewport();

      await expect(
        page
          .getByTestId("player-bar")
          .getByRole("button", { name: "Play", exact: true }),
      ).toBeVisible();
      await panel.locator('[data-media-list="rows"]').evaluate((list) => {
        list.scrollTop = 0;
      });
      await expect(panel.locator('[data-queue-position="40"]')).toHaveAttribute(
        "data-current",
        "true",
      );
      await expect(
        panel.getByRole("button", { name: "Played (40)" }),
      ).toHaveAttribute("aria-expanded", "true");
    }
  });

  test("queue tools search the whole list and save from the current track", async ({
    authenticatedPage: page,
  }) => {
    await playFilteredFlacTrack(page);
    const panel = await openQueuePanel(page);
    await expect(panel.getByText(/left.*Ends/)).toBeVisible();
    await pausePlayback(page);
    await expect(panel.getByText(/left.*Ends/)).toHaveCount(0);
    await panel.getByRole("button", { name: "Search queue" }).click();
    const dialog = page.getByRole("dialog", { name: "Search queue" });
    await dialog.getByRole("textbox").fill("no such result");
    await expect(dialog.getByText("No matching tracks")).toBeVisible();
    await dialog.getByRole("textbox").fill("track two");
    await dialog
      .getByRole("button", { name: /^Play FLAC Track Two at position/ })
      .click();
    await expect(page.getByTestId("player-bar")).toContainText(
      "FLAC Track Two",
    );
    await panel.getByRole("button", { name: "Queue options" }).click();
    await page
      .getByRole("menuitem", { name: "Save queue as playlist" })
      .click();
    const save = page.getByRole("dialog", { name: "Save queue as playlist" });
    await expect(
      save.getByRole("radio", { name: /Up next only/ }),
    ).toBeDisabled();
    await save.getByRole("radio", { name: /Current track to end/ }).check();
    await save.getByRole("textbox").fill("From here");
    const result = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/playlist"),
    );
    await save.getByRole("button", { name: "Save playlist" }).click();
    const response = await result;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      scope: "remaining",
      name: "From here",
    });
    await expect(save).toHaveCount(0);
    await expect(page.getByTestId("player-bar")).toContainText(
      "FLAC Track Two",
    );
  });

  test("Undo returns to the previous source after replacing the queue", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await playFilteredFlacTrack(page);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
    const panel = await openQueuePanel(page);
    await expect(panel.getByTestId("queue-item").nth(1)).toContainText(
      "Second Song",
    );
  });

  test("Undo restores a cleared queue from the server", async ({
    authenticatedPage: page,
  }) => {
    await playFilteredFlacTrack(page, "FLAC Track Two");
    await pausePlayback(page);
    const panel = await openQueuePanel(page);
    await panel.getByRole("button", { name: "Queue options" }).click();
    await page.getByRole("menuitem", { name: /clear all/i }).click();
    await expect(panel.getByText("Your queue is empty")).toBeVisible();
    const restored = page.waitForResponse((r) =>
      r.url().endsWith("/api/queue/undo"),
    );
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    expect((await restored).status()).toBe(204);
    await expect(
      panel.getByTestId("queue-item").filter({ hasText: "FLAC Track Two" }),
    ).toHaveAttribute("data-current", "true");
    await panel.getByRole("button", { name: "Played (1)" }).click();
    await expect(
      panel.getByTestId("queue-item").filter({ hasText: "FLAC Track One" }),
    ).toBeVisible();
  });

  test("can open queue panel and see empty state", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/");

    const queuePanel = await openQueuePanel(page);

    await queuePanel.getByRole("button", { name: "Queue options" }).click();
    await expect(
      page.getByRole("menuitemcheckbox", { name: "Endless autoplay" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: /clear all/i }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(
      queuePanel.getByRole("heading", { name: "Your queue is empty" }),
    ).toBeVisible({ timeout: 15000 });
  });

  test("playing a song populates queue with album tracks", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const queuePanel = await openQueuePanel(page);

    await expect(
      queuePanel.getByText("Now playing", { exact: true }),
    ).toBeVisible();
    await expect(
      queuePanel.getByRole("link", { name: "Next from Test Album" }),
    ).toBeVisible();
    await expect(
      queuePanel.getByText("2 songs", { exact: true }),
    ).toBeVisible();
    await expect(
      queuePanel.getByRole("button", { name: "Shuffle", exact: true }),
    ).toHaveCount(0);
    // Queue should show all Test Album tracks
    await expect(queuePanel.getByText("First Song")).toBeVisible();
    await expect(queuePanel.getByText("Second Song")).toBeVisible();
    await expect(queuePanel.getByText("Third Song")).toBeVisible();
  });

  test("play next prepends and clear up next keeps the album playing", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await expect(page.locator("footer")).toContainText("First Song");

    await page.goto("/library/songs");
    await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });

    await queueFromContextMenu(page, "FLAC Track One", /play next/i);
    await queueFromContextMenu(page, "FLAC Track Two", /add to queue/i);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    await expect(rows.first()).toContainText("First Song");
    await expect(rows.nth(1)).toContainText("FLAC Track One");
    await expect(rows.nth(1)).toHaveAttribute("data-origin", "upNext");
    await expect(
      queuePanel.getByText("Up next", { exact: true }),
    ).toBeVisible();
    await expect(rows.nth(2)).toContainText("FLAC Track Two");
    await expect(rows.nth(2)).toHaveAttribute("data-origin", "upNext");
    await expect(rows.nth(3)).toContainText("Second Song");
    await expect(rows.nth(3)).toHaveAttribute("data-origin", "source");
    await expect(queuePanel.getByText("2 up next")).toHaveCount(0);

    await queuePanel.getByRole("button", { name: "Queue options" }).click();
    const clearUpNextResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/queue/up-next" &&
        response.request().method() === "DELETE",
    );
    await page
      .getByRole("menuitem", { name: /clear up next/i })
      .click({ force: true });
    expect((await clearUpNextResponse).ok()).toBe(true);

    await expect(rows.first()).toContainText("First Song");
    await expect(rows.nth(1)).toContainText("Second Song");
    await expect(queuePanel.getByText("FLAC Track One")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(rows.nth(1)).toContainText("FLAC Track One");
    await expect(rows.nth(2)).toContainText("FLAC Track Two");
    await expect(page.locator("footer")).toContainText("First Song");
  });

  test("moving a playlist row above the current keeps the same song playing", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await expect(page.locator("footer")).toContainText("First Song");

    await page.goto("/library/songs");
    await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });
    await queueFromContextMenu(page, "FLAC Track One", /play next/i);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    await expect(rows.first()).toContainText("First Song");
    await expect(rows.nth(1)).toContainText("FLAC Track One");

    const third = rows.filter({ hasText: "Third Song" }).first();
    const first = rows.filter({ hasText: "First Song" }).first();
    await third.hover();
    const handle = third.getByRole("button", { name: /reorder Third Song/i });
    const handleBox = await handle.boundingBox();
    const firstBox = await first.boundingBox();
    if (!handleBox || !firstBox) throw new Error("queue rows not laid out");

    const moveResponse = page.waitForResponse(
      (response) =>
        response.url().includes("/api/queue/move") &&
        response.request().method() === "POST" &&
        response.status() === 200,
    );
    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      handleBox.y + handleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      handleBox.x + handleBox.width / 2,
      firstBox.y + firstBox.height / 2,
      { steps: 12 },
    );
    await expect(page.getByTestId("reorder-drop-line")).toBeVisible();
    await page.mouse.up();
    await moveResponse;

    const currentRow = rows.filter({ hasText: "First Song" }).first();
    await expect(currentRow).toHaveAttribute("data-queue-position", "1");
    await expect(currentRow).toHaveAttribute("data-current", "true");
    await queuePanel.getByRole("button", { name: /Played/ }).click();
    await expect(
      rows.filter({ hasText: "Third Song" }).first(),
    ).toHaveAttribute("data-queue-position", "0");
    await expect(page.locator("footer")).toContainText("First Song");
  });

  test("drag moves songs between the playlist and up next", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await expect(page.locator("footer")).toContainText("First Song");

    await page.goto("/library/songs");
    await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });
    await queueFromContextMenu(page, "FLAC Track One", /play next/i);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    await expect(rows.first()).toContainText("First Song");
    await expect(rows.nth(1)).toContainText("FLAC Track One");

    async function dragRowOnto(
      sourceTitle: string,
      targetTitle: string,
      label: string,
    ) {
      const source = rows.filter({ hasText: sourceTitle }).first();
      const target = rows.filter({ hasText: targetTitle }).first();
      await source.hover();
      const handle = source.getByRole("button", {
        name: new RegExp(`Reorder ${sourceTitle}`, "i"),
      });
      const handleBox = await handle.boundingBox();
      const targetBox = await target.boundingBox();
      if (!handleBox || !targetBox) throw new Error("queue rows not laid out");

      const moveResponse = page.waitForResponse(
        (response) =>
          response.url().includes("/api/queue/move") &&
          response.request().method() === "POST" &&
          response.status() === 200,
      );
      await page.mouse.move(
        handleBox.x + handleBox.width / 2,
        handleBox.y + handleBox.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        handleBox.x + handleBox.width / 2,
        targetBox.y + targetBox.height / 2,
        { steps: 12 },
      );
      await expect(page.getByTestId("reorder-drop-line")).toBeVisible();
      await expect(page.getByTestId("reorder-drop-label")).toHaveText(label);
      await page.mouse.up();
      await expect(page.getByTestId("reorder-drop-label")).toHaveCount(0);
      await moveResponse;
    }

    // Playlist -> up next: Third Song moves before FLAC Track One.
    await dragRowOnto("Third Song", "FLAC Track One", "Up Next · #1");
    await expect(
      rows.filter({ hasText: "Third Song" }).first(),
    ).toHaveAttribute("data-origin", "upNext");
    await expect(
      rows.filter({ hasText: "Third Song" }).first(),
    ).toHaveAttribute("data-queue-position", "1");
    await expect(
      rows.filter({ hasText: "FLAC Track One" }).first(),
    ).toHaveAttribute("data-queue-position", "2");

    // Up next -> playlist: FLAC Track One moves before Second Song.
    await dragRowOnto("FLAC Track One", "Second Song", "Out of Up Next");
    await expect(
      rows.filter({ hasText: "FLAC Track One" }).first(),
    ).toHaveAttribute("data-origin", "source");
    await expect(
      rows.filter({ hasText: "FLAC Track One" }).first(),
    ).toHaveAttribute("data-queue-position", "3");
    await expect(
      rows.filter({ hasText: "Second Song" }).first(),
    ).toHaveAttribute("data-queue-position", "2");
    await expect(
      rows.filter({ hasText: "Third Song" }).first(),
    ).toHaveAttribute("data-origin", "upNext");
    await expect(page.locator("footer")).toContainText("First Song");
  });

  test("playing a playlist row past up next highlights the right song", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await expect(page.locator("footer")).toContainText("First Song");

    await page.goto("/library/songs");
    await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });
    await queueFromContextMenu(page, "FLAC Track One", /play next/i);
    await queueFromContextMenu(page, "FLAC Track Two", /add to queue/i);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    const second = rows.filter({ hasText: "Second Song" }).first();
    await expect(second).toHaveAttribute("data-queue-position", "3");

    const positionResponse = page.waitForResponse(
      (response) =>
        response.url().includes("/api/queue/position") &&
        response.request().method() === "POST" &&
        response.status() === 200,
    );
    await second.hover();
    await second.getByRole("button", { name: "Play Second Song" }).click();
    const jump = await (await positionResponse).json();
    expect(jump.queue.currentIndex).toBe(jump.newIndex);
    expect(
      jump.queue.window.songs[jump.newIndex - jump.queue.window.offset].song
        .title,
    ).toBe("Second Song");

    // Jumping past the up-next block reflows it below the new current track.
    const currentRow = rows.filter({ hasText: "Second Song" }).first();
    await expect(currentRow).toHaveAttribute("data-queue-position", "1");
    await expect(currentRow).toHaveAttribute("data-current", "true");
    await expect(
      rows.filter({ hasText: "FLAC Track One" }).first(),
    ).toHaveAttribute("data-queue-position", "2");
    await expect(page.locator("footer")).toContainText("Second Song");
  });

  test("ReplayGain follows the loaded audio source during a queue jump", async ({
    authenticatedPage: page,
  }) => {
    await page.addInitScript(() => {
      // Observe Web Audio writes directly, including transient writes that
      // disappear by the time the player footer updates.
      const writes: { id: string | null; playing: boolean }[] = [];
      Object.assign(window, { gainWrites: writes });
      const sources = new WeakMap<AudioParam, HTMLMediaElement>();
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (
        this: AudioNode,
        ...args: unknown[]
      ) {
        if (
          this instanceof MediaElementAudioSourceNode &&
          args[0] instanceof GainNode
        )
          sources.set(args[0].gain, this.mediaElement);
        return Reflect.apply(connect, this, args);
      } as typeof connect;
      const value = Object.getOwnPropertyDescriptor(
        AudioParam.prototype,
        "value",
      )!;
      Object.defineProperty(AudioParam.prototype, "value", {
        ...value,
        set(this: AudioParam, gain: number) {
          const audio = sources.get(this);
          if (audio && Math.abs(gain - Math.pow(10, -12 / 20)) < 0.00001) {
            writes.push({
              id: audio.src ? new URL(audio.src).searchParams.get("id") : null,
              playing: !audio.paused,
            });
          }
          value.set!.call(this, gain);
        },
      });
    });
    let target = "";
    await page.route(/\/api\/queue\/position\?/, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const queue = json.queue;
      if (queue) {
        const song =
          queue.window.songs[queue.currentIndex - queue.window.offset].song;
        song.computedReplayGainTrackGain = -12;
        target = song.id;
      }
      await route.fulfill({ response, json });
    });
    await page.reload();
    await playFirstSong(page);
    await waitForPlayerReady(page);
    const panel = await openQueuePanel(page);
    const third = panel
      .getByTestId("queue-item")
      .filter({ hasText: "Third Song" })
      .first();
    await third.hover();
    await third.getByRole("button", { name: "Play Third Song" }).click();
    await expect(page.locator("footer")).toContainText("Third Song");
    expect(target).not.toBe("");
    const writes = await page.evaluate(
      () =>
        (window as Window & typeof globalThis & { gainWrites: unknown[] })
          .gainWrites,
    );
    expect(writes).toEqual([{ id: target, playing: false }]);
  });

  test("queue item play button changes current track", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await expect(page.locator("footer")).toContainText("First Song");

    const queuePanel = await openQueuePanel(page);
    const thirdQueueItem = queuePanel
      .locator('[data-testid="queue-item"]')
      .filter({ hasText: "Third Song" })
      .first();

    await expect(thirdQueueItem).toBeVisible({ timeout: 5000 });
    await thirdQueueItem.hover();
    await thirdQueueItem
      .getByRole("button", { name: "Play Third Song" })
      .click();

    await expect(page.locator("footer")).toContainText("Third Song");
    const played = queuePanel.getByRole("button", { name: "Played (2)" });
    await expect(queuePanel.getByTestId("queue-item")).toHaveCount(1);
    await expect(thirdQueueItem).toHaveAttribute("data-current", "true");
    await played.click();
    await expect(queuePanel.getByTestId("queue-item")).toHaveCount(3);
  });

  test("library songs marks the played row as current", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/library/songs");
    await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });

    const flacRow = page
      .locator('[data-testid="song-row"]')
      .filter({ hasText: "FLAC Track One" })
      .first();

    await expect(flacRow).toBeVisible({ timeout: 10000 });
    await flacRow.dblclick();
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("FLAC Track One", {
      timeout: 10000,
    });

    // Playback may not have auto-started after /api/queue/start (e.g. under
    // heavy CPU load or browser autoplay throttling, the audio element can
    // settle in a paused state). Click Play first if needed so that the
    // Pause control becomes available; the spec only checks that the row
    // and card are tagged as the current track after pausing.
    const pauseButton = playerBar
      .getByRole("button", { name: /^Pause$/ })
      .first();
    const playButton = playerBar
      .getByRole("button", { name: /^Play$/ })
      .first();
    // Wait for the bar's control to render before probing its state: the bar
    // can appear before the button does, and a premature probe sends the spec
    // down the "click Play" path while playback is already starting.
    await expect(
      playerBar.getByRole("button", { name: /^(Play|Pause)$/ }).first(),
    ).toBeVisible({ timeout: 10000 });
    if (!(await pauseButton.isVisible().catch(() => false))) {
      // Playback can also start late: the queue/start response may land after
      // the probe above, the control then flips to Pause, and this click can
      // never be satisfied. Tolerate that — the assertion below still requires
      // playback to be running.
      await playButton.click({ timeout: 10000 }).catch(() => undefined);
    }
    await expect(pauseButton).toBeVisible({ timeout: 10000 });
    await pauseButton.click();
    await expect(flacRow).toHaveAttribute("data-current-track", "true", {
      timeout: 10000,
    });
    await expect(
      page.locator('[data-testid="song-row"][data-current-track="true"]'),
    ).toHaveCount(1);
  });

  test("search terms can be excluded from queue materialization", async ({
    authenticatedPage: page,
  }) => {
    await setServerPreference(page, "apply-search-terms-to-queue", true);
    await page.reload();
    await waitForServerPreference(page, "apply-search-terms-to-queue", true);

    await playFilteredFlacTrack(page);

    let queuePanel = await openQueuePanel(page);
    await expect(queuePanel.getByText("FLAC Track One")).toBeVisible({
      timeout: 10000,
    });
    await expect(
      queuePanel
        .locator('[data-testid="queue-item"]')
        .filter({ hasText: "First Song" }),
    ).toHaveCount(0);

    await setServerPreference(page, "apply-search-terms-to-queue", false);
    await page.reload();
    await waitForServerPreference(page, "apply-search-terms-to-queue", false);

    await playFilteredFlacTrack(page, "FLAC Track Two");

    queuePanel = await openQueuePanel(page);
    await queuePanel.getByRole("button", { name: /Played/ }).click();
    await expect(
      queuePanel
        .locator('[data-testid="queue-item"]')
        .filter({ hasText: "First Song" }),
    ).toBeVisible({ timeout: 10000 });
  });

  test("removing an earlier queue item keeps the same current track", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const playerBar = page.getByTestId("player-bar");
    await expect(playerBar).toContainText("First Song");
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Second Song");

    const queuePanel = await openQueuePanel(page);
    await queuePanel.getByRole("button", { name: "Played (1)" }).click();
    const firstQueueItem = queuePanel
      .locator('[data-testid="queue-item"]')
      .filter({ hasText: "First Song" })
      .first();

    await expect(firstQueueItem).toBeVisible({ timeout: 5000 });
    await firstQueueItem.click({ button: "right" });

    const contextMenu = page.locator('[data-slot="context-menu-content"]');
    const removeItem = contextMenu.getByRole("menuitem", {
      name: /remove from queue/i,
    });
    await expect(removeItem).toBeVisible({ timeout: 5000 });
    await removeItem.click();

    await expect(playerBar).toContainText("Second Song");
    await expect(
      queuePanel
        .locator('[data-testid="queue-item"]')
        .filter({ hasText: "First Song" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(firstQueueItem).toBeVisible();
    await expect(playerBar).toContainText("Second Song");
  });

  test("queue panel renders visible rows without requiring a scroll nudge", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);

    const queuePanel = await openQueuePanel(page);

    // Assert that real queue items are rendered (not just placeholders).
    // This regression test guards against the virtualization race where the
    // visible range is computed while the animated sidebar still has zero/too
    // small dimensions, leaving only skeleton rows until the user scrolls.
    await expect(
      queuePanel.locator('[data-testid="queue-item"]').first(),
    ).toBeVisible({ timeout: 10000 });
    await expect(queuePanel.getByText("First Song")).toBeVisible();
    await expect(queuePanel.getByText("Second Song")).toBeVisible();
    await expect(queuePanel.getByText("Third Song")).toBeVisible();
  });

  test.describe("touch queue sheet", () => {
    test.use({ hasTouch: true, isMobile: true });
    test("queue sheet on mobile viewport renders visible rows without scrolling", async ({
      authenticatedPage: page,
    }) => {
      // Use a mobile viewport so the queue renders as a sheet inside the
      // fullscreen player instead of the desktop sidebar.
      await page.setViewportSize({ width: 375, height: 667 });
      await page.goto("/");

      await playFirstSong(page);
      await waitForPlayerReady(page);

      // Open the fullscreen player, then the queue sheet
      await page.getByTestId("player-bar").click();
      const fullscreenQueueButton = page
        .locator('[data-fullscreen-player="true"]')
        .getByRole("button", { name: "Queue" })
        .first();
      await expect(fullscreenQueueButton).toBeVisible({ timeout: 10000 });
      await fullscreenQueueButton.click();

      const queuePanel = page.locator('[role="dialog"]').filter({
        has: page.getByRole("heading", { name: "Queue" }),
      });
      await expect(
        queuePanel.locator('[data-testid="queue-item"]').first(),
      ).toBeVisible({ timeout: 10000 });
      await expect(queuePanel.getByText("First Song")).toBeVisible();
      await expect(queuePanel.getByText("Second Song")).toBeVisible();
      await expect(queuePanel.getByText("Third Song")).toBeVisible();
      await queuePanel.getByRole("button", { name: "Queue options" }).click();
      const options = page.getByRole("dialog", { name: "Queue options" });
      await options.getByText("Save queue as playlist").click();
      const save = page.getByRole("dialog", { name: "Save queue as playlist" });
      await expect(save).toBeVisible();
      await save.getByRole("button", { name: "Close" }).click();
      await queuePanel.getByRole("button", { name: "Search queue" }).click();
      const search = page.getByRole("dialog", { name: "Search queue" });
      await search.getByRole("textbox").fill("third");
      await expect(
        search.getByRole("button", { name: /^Show Third Song/ }),
      ).toBeInViewport();
    });
  });

  async function dragQueueRow(page: Page, from: Locator, to: Locator) {
    await from.hover();
    const handle = from.getByRole("button", { name: /^Reorder / });
    const handleBox = await handle.boundingBox();
    const targetBox = await to.boundingBox();
    if (!handleBox || !targetBox) throw new Error("queue rows not laid out");

    const startY = handleBox.y + handleBox.height / 2;
    await page.mouse.move(handleBox.x + handleBox.width / 2, startY);
    await page.mouse.down();
    // Move in steps so pointermove fires like a real drag.
    const targetY = targetBox.y + targetBox.height / 2;
    await page.mouse.move(handleBox.x + handleBox.width / 2, targetY, {
      steps: 8,
    });
    await expect(page.getByTestId("reorder-drop-line")).toBeVisible();
    const moved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/queue/move" && response.ok(),
    );
    await page.mouse.up();
    await moved;
  }

  for (const moveCurrent of [false, true]) {
    test(
      moveCurrent
        ? "drag the first playing song forward without history"
        : "drag a song before the first playing song without history",
      async ({ authenticatedPage: page }) => {
        await playFirstSong(page);
        await waitForPlayerReady(page);
        await pausePlayback(page);
        const panel = await openQueuePanel(page);
        const current = panel.locator(
          '[data-current="true"][data-queue-position]',
        );
        const second = panel.locator('[data-queue-position="1"]');
        const played = panel.getByRole("button", { name: /^Played \(/ });
        await expect(played).toHaveCount(0);
        await expect(current).toHaveAttribute("data-queue-position", "0");
        await dragQueueRow(
          page,
          moveCurrent ? current : second,
          moveCurrent ? second : current,
        );
        await expect(current).toHaveAttribute("data-queue-position", "1");
        await expect(current).toContainText("First Song");
        await played.click();
        await expect(panel.locator('[data-queue-position="0"]')).toContainText(
          "Second Song",
        );
      },
    );
  }

  test("dragging a queue row by its handle reorders the queue", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    await expect(rows).toHaveCount(3);
    const third = rows.filter({ hasText: "Third Song" });
    const second = rows.filter({ hasText: "Second Song" });
    await dragQueueRow(page, third, second);

    await expect(queuePanel.locator('[data-queue-position="1"]')).toContainText(
      "Third Song",
    );
    await expect(queuePanel.locator('[data-queue-position="2"]')).toContainText(
      "Second Song",
    );
    // Dropped right below the playing track, so it's queued in up next.
    await expect(
      queuePanel.locator('[data-queue-position="1"]'),
    ).toHaveAttribute("data-origin", "upNext");
    await expect(
      queuePanel.getByText("Up next", { exact: true }),
    ).toBeVisible();

    // The player follows the new order; once played, the song is ordinary
    // history and up next is empty again.
    const playerBar = page.getByTestId("player-bar");
    await playerBar.getByRole("button", { name: /next/i }).click();
    await expect(playerBar).toContainText("Third Song");
    await expect(queuePanel.locator('[data-current="true"]')).toHaveAttribute(
      "data-origin",
      "source",
    );
    await expect(queuePanel.getByText("Up next", { exact: true })).toHaveCount(
      0,
    );
  });

  test("queue handles reorder with the keyboard", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    const queuePanel = await openQueuePanel(page);
    const handle = queuePanel.getByRole("button", {
      name: "Reorder Second Song",
    });
    await handle.focus();
    await page.keyboard.press("ArrowDown");
    await expect(queuePanel.locator('[data-queue-position="2"]')).toContainText(
      "Second Song",
    );
  });

  test("genre card adds the whole genre through a server source", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    await page.goto("/library/genres");
    const card = page.getByText("Electronic", { exact: true }).first();
    await expect(card).toBeVisible();
    const added = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/queue/add" &&
        request.method() === "POST",
    );
    await card.click({ button: "right" });
    await page.getByRole("menuitem", { name: /add to queue/i }).click();
    const body = (await added).postDataJSON();
    expect(body.sources).toEqual([
      { sourceType: "genre", sourceId: "Electronic" },
    ]);

    // The two Electronic tracks follow the three album tracks.
    const queuePanel = await openQueuePanel(page);
    await expect(queuePanel.locator('[data-testid="queue-item"]')).toHaveCount(
      5,
    );
  });

  test("Files Add All to Queue adds the folder through a server source", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    await page.goto("/library/files?libraryId=1");
    await expect(page.getByRole("button", { name: "Play All" })).toBeVisible();
    const added = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/queue/add" &&
        request.method() === "POST",
    );
    await page.getByRole("button", { name: "Folder options" }).click();
    await page.getByRole("menuitem", { name: /add all to queue/i }).click();
    const body = (await added).postDataJSON();
    expect(body.sources).toEqual([{ sourceType: "directory", sourceId: "1:" }]);
  });

  test("the playing row can be dragged and stays current", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    const queuePanel = await openQueuePanel(page);
    const rows = queuePanel.locator('[data-testid="queue-item"]');
    await expect(rows).toHaveCount(3);
    const first = rows.filter({ hasText: "First Song" });
    await first.hover();
    const handle = first.getByRole("button", { name: "Reorder First Song" });
    const handleBox = await handle.boundingBox();
    const lastBox = await rows.filter({ hasText: "Third Song" }).boundingBox();
    if (!handleBox || !lastBox) throw new Error("queue rows not laid out");

    const x = handleBox.x + handleBox.width / 2;
    await page.mouse.move(x, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, lastBox.y + lastBox.height / 2, { steps: 10 });
    const moved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/queue/move" && response.ok(),
    );
    await page.mouse.up();
    await moved;

    const current = queuePanel.locator('[data-current="true"]');
    await expect(current).toHaveAttribute("data-queue-position", "2");
    await expect(current).toContainText("First Song");
    await expect(page.getByTestId("player-bar")).toContainText("First Song");
  });

  test("the playing row offers Move to Position", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    const queuePanel = await openQueuePanel(page);
    await queuePanel
      .locator('[data-current="true"]')
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: /move to position/i }).click();
    const dialog = page.getByRole("dialog").filter({ hasText: /position/i });
    await dialog.getByRole("spinbutton").fill("2");
    await dialog.getByRole("button", { name: /^move$/i }).click();

    const current = queuePanel.locator('[data-current="true"]');
    await expect(current).toHaveAttribute("data-queue-position", "1");
    await expect(current).toContainText("First Song");
  });

  test("Files Add All to Queue honors the active filter", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);

    await page.goto("/library/files?libraryId=1");
    await expect(page.getByRole("button", { name: "Play All" })).toBeVisible();
    const filtered = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/directory" &&
        new URL(response.url()).searchParams.get("filter") === "Test",
    );
    await page.getByLabel("Filter library items").fill("Test");
    await filtered;

    const added = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === "/api/queue/add" &&
        request.method() === "POST",
    );
    await page.getByRole("button", { name: "Folder options" }).click();
    await page.getByRole("menuitem", { name: /add all to queue/i }).click();
    expect((await added).postDataJSON().sources).toEqual([
      { sourceType: "directory", sourceId: "1:", filters: { filter: "Test" } },
    ]);
  });

  test("desktop fullscreen player shows the queue beside it", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();

    const panel = page.getByTestId("fullscreen-queue-panel");
    await expect(panel).toBeVisible();
    await expect(panel.locator('[data-testid="queue-item"]')).toHaveCount(3);

    // The Queue button toggles the panel, and the choice is remembered.
    const queueButton = page
      .locator('[data-fullscreen-player="true"]')
      .getByRole("button", { name: "Queue", exact: true });
    await queueButton.click();
    await expect(panel).toBeHidden();
    await queueButton.click();
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Close queue" }).click();
    await expect(panel).toBeHidden();
    await expect(queueButton).toHaveAttribute("aria-pressed", "false");
  });

  test("narrow fullscreen player keeps the queue drawer", async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    await page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Fullscreen", exact: true })
      .click();

    await expect(page.getByTestId("fullscreen-queue-panel")).toHaveCount(0);
    await page
      .locator('[data-fullscreen-player="true"]')
      .getByRole("button", { name: "Queue", exact: true })
      .click();
    await expect(
      page.getByRole("dialog").locator('[data-testid="queue-item"]'),
    ).toHaveCount(3);
  });
});

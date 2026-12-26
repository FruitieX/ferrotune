import type { Page } from "@playwright/test";
import {
  test,
  expect,
  playFirstSong,
  resetState,
  waitForPlayerReady,
} from "./fixtures";
import { pausePlayback, setServerPreference } from "./app-helpers";

const DEFAULTS = {
  mode: "random",
  rediscoverStrength: 60,
  driftLooseness: 5,
  driftDetours: 10,
};

function preferenceSaved(page: Page) {
  return page.waitForRequest(
    (request) =>
      request.url().endsWith("/api/preferences/shuffle") &&
      request.method() === "PUT",
  );
}

function queueShuffled(page: Page) {
  return page.waitForResponse(
    (response) =>
      response.url().includes("/api/queue/shuffle") && response.ok(),
  );
}

test.describe("Shuffle modes", () => {
  test.beforeEach(async ({ authenticatedPage: page, server }) => {
    await resetState(page, server);
    await setServerPreference(page, "shuffle", DEFAULTS);
    await page.reload();
  });

  test("right-clicking shuffle picks a mode and shuffles with it", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    const shuffle = page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Shuffle", exact: true });
    await expect(shuffle).toHaveAttribute("aria-pressed", "false");

    await shuffle.click({ button: "right" });
    const picker = page.getByRole("radiogroup", { name: "Shuffle mode" });
    await expect(picker.getByRole("radio", { name: "Random" })).toBeChecked();
    await expect(shuffle).toHaveAttribute("aria-pressed", "false");

    const saved = preferenceSaved(page);
    const shuffled = queueShuffled(page);
    await picker.getByText("Drift", { exact: true }).click();
    expect((await saved).postDataJSON().value).toEqual({
      ...DEFAULTS,
      mode: "drift",
    });
    await shuffled;
    await expect(picker.getByRole("radio", { name: "Drift" })).toBeChecked();
    await expect(shuffle).toHaveAttribute("aria-pressed", "true");

    // A changed setting shuffles the already shuffled queue again.
    const resaved = preferenceSaved(page);
    const reshuffled = queueShuffled(page);
    await picker.getByRole("slider", { name: "Detours" }).press("ArrowRight");
    expect((await resaved).postDataJSON().value.driftDetours).toBe(15);
    await reshuffled;
    await expect(picker.getByText("15% of songs")).toBeVisible();
    await expect(shuffle).toHaveAttribute("aria-pressed", "true");

    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
    await shuffle.click();
    await expect(shuffle).toHaveAttribute("aria-pressed", "false");
    await expect(picker).toBeHidden();
  });

  test("holding shuffle opens the modes without toggling it", async ({
    authenticatedPage: page,
  }) => {
    await playFirstSong(page);
    await waitForPlayerReady(page);
    await pausePlayback(page);
    const shuffle = page
      .getByTestId("player-bar")
      .getByRole("button", { name: "Shuffle", exact: true });

    await shuffle.hover();
    await page.mouse.down();
    const picker = page.getByRole("radiogroup", { name: "Shuffle mode" });
    await expect(picker).toBeVisible();
    await page.mouse.up();
    await expect(picker).toBeVisible();
    await expect(shuffle).toHaveAttribute("aria-pressed", "false");
  });

  test("settings keep the mode and its strength", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/settings");
    const picker = page.getByRole("radiogroup", { name: "Shuffle mode" });
    await expect(
      picker.getByText("Brings back songs you haven't heard in a while."),
    ).toBeVisible();
    await picker.getByText("Rediscover", { exact: true }).click();
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/preferences/shuffle") &&
        response.request().postDataJSON()?.value.rediscoverStrength === 70 &&
        response.ok(),
    );
    await picker.getByRole("slider", { name: "Strength" }).press("ArrowRight");
    await saved;

    await page.reload();
    await expect(
      picker.getByRole("radio", { name: "Rediscover" }),
    ).toBeChecked();
    await expect(picker.getByText("70%")).toBeVisible();
  });

  test("hovering a slider keeps the picker's height", async ({
    authenticatedPage: page,
  }) => {
    await page.goto("/settings");
    const picker = page.getByRole("radiogroup", { name: "Shuffle mode" });
    await picker.getByText("Rediscover", { exact: true }).click();
    const track = picker.locator('[data-slot="slider-track"]');
    await expect(track).toHaveCSS("height", "6px");
    const before = (await picker.boundingBox())?.height;

    await track.hover();
    await expect(track).toHaveCSS("height", "8px");
    expect((await picker.boundingBox())?.height).toBe(before);
  });
});

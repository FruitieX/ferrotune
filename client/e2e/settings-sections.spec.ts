import { test, expect } from "./fixtures";

test("settings navigation and playback preferences survive section changes", async ({
  authenticatedPage: page,
}) => {
  await page.goto("/settings");
  const navigation = page.getByRole("navigation").filter({
    has: page.getByRole("button", { name: "Connection", exact: true }),
  });
  for (const name of [
    "About",
    "Appearance",
    "Home",
    "Library",
    "Connection",
    "Playback",
  ]) {
    await navigation.getByRole("button", { name, exact: true }).click();
    await expect(
      page.locator("#settings-" + name.toLowerCase()),
    ).toBeInViewport();
  }
  const toggle = page.getByRole("switch", {
    name: "Apply search terms to queues",
  });
  const before = await toggle.isChecked();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/preferences/apply-search-terms-to-queue") &&
      response.request().method() === "PUT" &&
      response.ok(),
  );
  await toggle.click();
  await saved;
  await page.reload();
  await expect(toggle).toBeChecked({ checked: !before });
});

import fs from "node:fs";
import path from "node:path";
import { isolatedTest as test, expect, loginForSession } from "./fixtures";

test("admin clears only the selected derived files", async ({
  authenticatedPage: page,
  server,
}) => {
  test.skip(!server.tempDir, "Requires an isolated server");
  const key = "a".repeat(64);
  const base = path.join(server.tempDir, "transcodes", key);
  fs.writeFileSync(base + ".ogg", "data");
  fs.writeFileSync(
    base + ".json",
    JSON.stringify({
      key,
      complete: true,
      size: 4,
      last_access_unix_seconds: 1,
    }),
  );
  const covers = path.join(server.tempDir, "cache", "cover-display");
  fs.mkdirSync(covers, { recursive: true });
  const cover = path.join(covers, key + ".jpg");
  const other = path.join(covers, "original.jpg");
  fs.writeFileSync(cover, "art");
  fs.writeFileSync(other, "keep");
  await page.goto("/admin");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Show usage").click();
  await button("Clear transcodes").click();
  await button("Cancel").click();
  expect(fs.existsSync(base + ".ogg")).toBe(true);
  await button("Clear transcodes").click();
  await button("Clear files").click();
  await expect(button("Clear transcodes")).toBeDisabled();
  await expect.poll(() => fs.existsSync(base + ".json")).toBe(false);
  expect(fs.existsSync(base + ".ogg")).toBe(false);
  expect(fs.existsSync(cover)).toBe(true);
  await button("Clear display artwork").click();
  await button("Clear files").click();
  await expect.poll(() => fs.existsSync(cover)).toBe(false);
  await button("Refresh usage").click();
  await expect(button("Refresh usage")).toBeEnabled();
  expect(fs.readFileSync(other, "utf8")).toBe("keep");
});

test("regular users cannot inspect or clear server caches", async ({
  server,
}) => {
  test.skip(!server.tempDir, "Requires an isolated server");
  const admin = await loginForSession(server.url, server);
  const credentials = { username: "sam", password: crypto.randomUUID() };
  const response = await fetch(`${server.url}/api/users`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${admin.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...credentials, isAdmin: false }),
  });
  expect(response.status).toBe(201);
  const user = await loginForSession(server.url, credentials);
  for (const suffix of ["", "/transcodes", "/artwork"]) {
    const denied = await fetch(`${server.url}/api/admin/cache${suffix}`, {
      method: suffix ? "DELETE" : "GET",
      headers: { Authorization: `Bearer ${user.sessionToken}` },
    });
    expect(denied.status).toBe(401);
  }
});

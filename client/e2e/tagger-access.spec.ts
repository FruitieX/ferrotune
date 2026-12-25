import { test, expect, loginForSession } from "./fixtures";
import {
  gotoAppPath,
  setStoredConnection,
  waitForAuthenticatedHome,
} from "./app-helpers";

test("the tagger is only offered to admins", async ({
  authenticatedPage: page,
  server,
}) => {
  const tagEditor = page.getByRole("link", { name: /Tag Editor/ });
  await gotoAppPath(page, "/import");
  await expect(tagEditor).toBeVisible();

  const listener = { username: `listener-${Date.now()}`, password: "listener" };
  const created = await fetch(`${server.url}/api/users`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...listener, isAdmin: false }),
  });
  expect(created.status).toBe(201);
  const login = await loginForSession(server.url, listener);
  await setStoredConnection(page, {
    serverUrl: server.url,
    username: login.user.username,
    userId: login.user.id,
    email: login.user.email ?? null,
    isAdmin: login.user.isAdmin,
    sessionToken: login.sessionToken,
    sessionExpiresAt: login.sessionExpiresAt,
    urlToken: login.urlToken,
    urlTokenExpiresAt: login.urlTokenExpiresAt,
  });
  await gotoAppPath(page, "/");
  await waitForAuthenticatedHome(page);

  await gotoAppPath(page, "/import");
  await expect(
    page.getByRole("heading", { name: "Import & Manage", exact: true }),
  ).toBeVisible();
  await expect(tagEditor).toHaveCount(0);

  await gotoAppPath(page, "/tagger");
  await expect(page).toHaveURL(/\/settings$/);
});

/**
 * Authentication tests - Core login/logout functionality
 */

import type { Page } from "@playwright/test";
import { test, expect, login, loginForSession } from "./fixtures";
import { setStoredConnection, waitForAuthenticatedHome } from "./app-helpers";

async function persistedQueryBlobIncludes(
  page: Page,
  expectedText: string,
): Promise<boolean> {
  return page.evaluate(async (text) => {
    return await new Promise<boolean>((resolve) => {
      const openRequest = indexedDB.open("ferrotune-cache");

      openRequest.onerror = () => resolve(false);
      openRequest.onsuccess = () => {
        const db = openRequest.result;
        const transaction = db.transaction("cache-store", "readonly");
        const store = transaction.objectStore("cache-store");
        const getRequest = store.getAll();

        getRequest.onerror = () => {
          db.close();
          resolve(false);
        };
        getRequest.onsuccess = () => {
          db.close();
          resolve(
            getRequest.result.some(
              (value) => typeof value === "string" && value.includes(text),
            ),
          );
        };
      };
    });
  }, expectedText);
}

async function rewritePlaylistFoldersCacheAsPreviousContract(
  page: Page,
): Promise<number> {
  return page.evaluate(async () => {
    const isRecord = (value: unknown): value is Record<string, unknown> =>
      typeof value === "object" && value !== null;

    return await new Promise<number>((resolve, reject) => {
      const openRequest = indexedDB.open("ferrotune-cache");

      openRequest.onerror = () => reject(openRequest.error);
      openRequest.onsuccess = () => {
        const db = openRequest.result;
        const transaction = db.transaction("cache-store", "readwrite");
        const store = transaction.objectStore("cache-store");
        const cursorRequest = store.openCursor();
        let rewrittenPlaylists = 0;

        cursorRequest.onerror = () => reject(cursorRequest.error);
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;

          let parsed: unknown;
          try {
            parsed =
              typeof cursor.value === "string"
                ? JSON.parse(cursor.value)
                : undefined;
          } catch {
            cursor.continue();
            return;
          }

          let rewrittenInBlob = 0;
          if (isRecord(parsed)) {
            const clientState = parsed.clientState;
            if (isRecord(clientState) && Array.isArray(clientState.queries)) {
              for (const query of clientState.queries) {
                if (
                  !isRecord(query) ||
                  !Array.isArray(query.queryKey) ||
                  query.queryKey[0] !== "playlistFolders" ||
                  !isRecord(query.state) ||
                  !isRecord(query.state.data) ||
                  !Array.isArray(query.state.data.playlists)
                ) {
                  continue;
                }

                for (const playlist of query.state.data.playlists) {
                  if (!isRecord(playlist)) continue;
                  const changed = playlist.changed;
                  delete playlist.changed;
                  if (typeof changed === "string") {
                    playlist.updatedAt = changed;
                  }
                  rewrittenInBlob += 1;
                }
              }
            }
          }

          if (rewrittenInBlob === 0 || !isRecord(parsed)) {
            cursor.continue();
            return;
          }

          parsed.buster = "";
          rewrittenPlaylists += rewrittenInBlob;
          const updateRequest = cursor.update(JSON.stringify(parsed));
          updateRequest.onerror = () => reject(updateRequest.error);
          updateRequest.onsuccess = () => cursor.continue();
        };

        transaction.oncomplete = () => {
          db.close();
          resolve(rewrittenPlaylists);
        };
        transaction.onerror = () => {
          db.close();
          reject(transaction.error);
        };
      };
    });
  });
}

async function storedConnectionSessionExpiresAt(
  page: Page,
): Promise<string | null> {
  return page.evaluate(() => {
    const value = localStorage.getItem("ferrotune-connection");
    if (!value) {
      return null;
    }

    const connection = JSON.parse(value);
    return typeof connection.sessionExpiresAt === "string"
      ? connection.sessionExpiresAt
      : null;
  });
}

async function savedAccountSessionExpiresAt(
  page: Page,
  serverUrl: string,
  userId: number,
): Promise<string | null> {
  return page.evaluate(
    ({ accountServerUrl, accountUserId }) => {
      const value = localStorage.getItem("ferrotune-saved-accounts");
      if (!value) {
        return null;
      }

      const accounts = JSON.parse(value);
      if (!Array.isArray(accounts)) {
        return null;
      }

      const account = accounts.find(
        (candidate) =>
          candidate &&
          typeof candidate === "object" &&
          candidate.serverUrl === accountServerUrl &&
          candidate.userId === accountUserId,
      );

      return typeof account?.sessionExpiresAt === "string"
        ? account.sessionExpiresAt
        : null;
    },
    { accountServerUrl: serverUrl, accountUserId: userId },
  );
}

test.describe("Authentication", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
    await page.evaluate(async () => {
      localStorage.clear();
      sessionStorage.clear();

      if (!indexedDB.databases) {
        return;
      }

      const databases = await indexedDB.databases();
      await Promise.all(
        databases.map(
          ({ name }) =>
            new Promise<void>((resolve) => {
              if (!name) {
                resolve();
                return;
              }

              const deleteRequest = indexedDB.deleteDatabase(name);
              deleteRequest.onerror = () => resolve();
              deleteRequest.onsuccess = () => resolve();
              deleteRequest.onblocked = () => resolve();
            }),
        ),
      );
    });
    await page.reload();
  });

  test("can login with valid credentials", async ({ page, server }) => {
    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    await expect(page).toHaveURL("/");
    await expect(
      page.getByText(/recently added|random|welcome/i),
    ).toBeVisible();
  });

  test("shows error with invalid credentials", async ({ page, server }) => {
    await page.goto("/login");
    await page.waitForSelector("#username", {
      state: "visible",
      timeout: 15000,
    });

    await page.locator("#username").fill("wronguser");
    await page.locator("#password").fill("wrongpass");

    await page.getByRole("button", { name: /advanced settings/i }).click();
    await page.locator("#server-url").fill(server.url);

    await page.getByRole("button", { name: /connect/i }).click();

    await expect(
      page
        .getByText(
          /authentication failed|unable to connect|error|invalid|unauthorized/i,
        )
        .first(),
    ).toBeVisible({ timeout: 10000 });
    await expect(page).toHaveURL(/\/login/);
  });

  test("session persists after page reload", async ({ page, server }) => {
    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    await page.reload();

    await expect(page).toHaveURL("/");
    await expect(
      page.getByText(/recently added|random|welcome/i),
    ).toBeVisible();
  });

  test("discards persisted queries from an incompatible API contract", async ({
    page,
    server,
  }) => {
    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    const playlistNames = [
      `Previous Contract A ${Date.now()}`,
      `Previous Contract B ${Date.now()}`,
    ];
    for (const name of playlistNames) {
      const response = await page.request.post(
        `${server.url}/api/playlists/import`,
        {
          headers: {
            Authorization: `Basic ${Buffer.from(
              `${server.username}:${server.password}`,
            ).toString("base64")}`,
          },
          data: {
            name,
            comment: null,
            entries: [],
            sources: [],
            folderId: null,
          },
        },
      );
      expect(response.ok()).toBe(true);
    }

    await page.goto("/playlists");
    await expect(page.getByText(playlistNames[0]).first()).toBeVisible();
    await expect
      .poll(() => persistedQueryBlobIncludes(page, playlistNames[1]))
      .toBe(true);

    expect(
      await rewritePlaylistFoldersCacheAsPreviousContract(page),
    ).toBeGreaterThanOrEqual(2);

    await page.goto("/library/songs");

    await expect(page.getByText("First Song").first()).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Something went wrong" }),
    ).toHaveCount(0);
  });

  test("refreshes stale local session expiry before redirecting", async ({
    page,
    server,
  }) => {
    const loginResponse = await loginForSession(server.url, {
      username: server.username,
      password: server.password,
    });
    const staleLocalExpiry = new Date(Date.now() - 60_000).toISOString();
    const storedConnection = {
      serverUrl: server.url,
      username: loginResponse.user.username,
      userId: loginResponse.user.id,
      email: loginResponse.user.email ?? null,
      isAdmin: loginResponse.user.isAdmin,
      sessionToken: loginResponse.sessionToken,
      sessionExpiresAt: staleLocalExpiry,
      urlToken: loginResponse.urlToken,
      urlTokenExpiresAt: loginResponse.urlTokenExpiresAt,
    };

    await setStoredConnection(page, storedConnection);
    await page.evaluate((account) => {
      localStorage.setItem(
        "ferrotune-saved-accounts",
        JSON.stringify([{ ...account, label: "Saved account" }]),
      );
    }, storedConnection);

    await page.goto("/");

    await waitForAuthenticatedHome(page);
    await expect(page).not.toHaveURL(/\/login/);
    await expect
      .poll(() => storedConnectionSessionExpiresAt(page))
      .toBe(loginResponse.sessionExpiresAt);
    await expect
      .poll(() =>
        savedAccountSessionExpiresAt(page, server.url, loginResponse.user.id),
      )
      .toBe(loginResponse.sessionExpiresAt);
  });

  test("login page drops saved accounts whose session was revoked", async ({
    page,
    server,
  }) => {
    const credentials = {
      username: server.username,
      password: server.password,
    };
    const valid = await loginForSession(server.url, credentials);
    const revoked = await loginForSession(server.url, credentials);
    await fetch(`${server.url}/api/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${revoked.sessionToken}` },
    });

    const savedAccount = (
      response: typeof valid,
      serverUrl: string,
      label: string,
    ) => ({
      serverUrl,
      username: response.user.username,
      userId: response.user.id,
      sessionToken: response.sessionToken,
      sessionExpiresAt: response.sessionExpiresAt,
      label,
    });

    await page.evaluate(
      (accounts) =>
        localStorage.setItem(
          "ferrotune-saved-accounts",
          JSON.stringify(accounts),
        ),
      [
        savedAccount(valid, server.url, "Valid account"),
        savedAccount(revoked, `${server.url}/`, "Revoked account"),
      ],
    );
    await page.reload();

    await expect(
      page.getByRole("button", { name: "Valid account" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Revoked account" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.parse(
            localStorage.getItem("ferrotune-saved-accounts") || "[]",
          ).map((account: { label: string }) => account.label),
        ),
      )
      .toEqual(["Valid account"]);
  });

  test("a rejected active session is removed from saved accounts", async ({
    page,
    server,
  }) => {
    const loginResponse = await loginForSession(server.url, {
      username: server.username,
      password: server.password,
    });
    await fetch(`${server.url}/api/auth/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${loginResponse.sessionToken}` },
    });
    const storedConnection = {
      serverUrl: server.url,
      username: loginResponse.user.username,
      userId: loginResponse.user.id,
      email: loginResponse.user.email ?? null,
      isAdmin: loginResponse.user.isAdmin,
      sessionToken: loginResponse.sessionToken,
      sessionExpiresAt: loginResponse.sessionExpiresAt,
      urlToken: loginResponse.urlToken,
      urlTokenExpiresAt: loginResponse.urlTokenExpiresAt,
    };

    await setStoredConnection(page, storedConnection);
    await page.evaluate((account) => {
      localStorage.setItem(
        "ferrotune-saved-accounts",
        JSON.stringify([{ ...account, label: "Saved account" }]),
      );
    }, storedConnection);

    await page.goto("/");

    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator("#username")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Saved account" }),
    ).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem("ferrotune-saved-accounts")),
      )
      .toBe("[]");
  });

  test("discover keeps the cached cards visible during background refresh", async ({
    page,
    server,
  }) => {
    const cachedDiscoverTitle = `Discover Cached ${Date.now()}`;
    const freshDiscoverTitle = `Discover Fresh ${Date.now()}`;
    let homeVariant: "cached" | "fresh" = "cached";

    // /api/home/rediscover can finish before the Discover cards arrive.
    const isHome = (url: URL) => url.pathname === "/api/home";
    await page.route(isHome, async (route) => {
      const response = await route.fetch();
      const homeResponse: {
        discover: { album: Array<{ name: string }> };
      } = await response.json();

      if (homeResponse.discover.album[0]) {
        homeResponse.discover.album[0].name =
          homeVariant === "cached" ? cachedDiscoverTitle : freshDiscoverTitle;
      }

      await route.fulfill({ response, json: homeResponse });
    });

    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    await expect(page.getByText(cachedDiscoverTitle).first()).toBeVisible({
      timeout: 15000,
    });

    await expect
      .poll(async () => persistedQueryBlobIncludes(page, cachedDiscoverTitle), {
        timeout: 30000,
      })
      .toBe(true);

    homeVariant = "fresh";
    const refreshedHomeResponse = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.status() === 200 &&
        isHome(new URL(response.url())),
    );

    await page.reload();
    await refreshedHomeResponse;
    await expect
      .poll(() => persistedQueryBlobIncludes(page, freshDiscoverTitle), {
        timeout: 30000,
      })
      .toBe(true);

    await expect(page.getByText(cachedDiscoverTitle).first()).toBeVisible({
      timeout: 15000,
    });
    await expect
      .poll(async () => page.getByText(freshDiscoverTitle).count())
      .toBe(0);

    await page.getByRole("link", { name: /^library$/i }).click();
    // /library lazily loads a redirect to /library/albums; clicking Home
    // before it lands lets the redirect win and the test never gets home.
    await expect(page).toHaveURL(/\/library\/albums/);

    await page.getByRole("link", { name: /^home$/i }).click();
    await expect(page).toHaveURL("/");

    await expect(page.getByText(freshDiscoverTitle).first()).toBeVisible({
      timeout: 15000,
    });
  });

  test("switching accounts refetches sidebar data", async ({
    page,
    server,
  }) => {
    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    await page.evaluate(() => {
      const connection = JSON.parse(
        localStorage.getItem("ferrotune-connection") || "null",
      );
      if (!connection) {
        throw new Error("Missing active connection in localStorage");
      }

      localStorage.setItem(
        "ferrotune-saved-accounts",
        JSON.stringify([
          connection,
          {
            ...connection,
            serverUrl: `${connection.serverUrl}/`,
            label: "Secondary account",
          },
        ]),
      );
    });

    await page.reload();

    await page.getByRole("button", { name: /testadmin@/i }).click();

    const sidebarRefetch = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.status() === 200 &&
        response.url().includes("/api/playlist-folders"),
    );

    await page.getByRole("menuitem", { name: /secondary account/i }).click();

    await sidebarRefetch;

    await expect
      .poll(() =>
        page.evaluate(() => {
          const connection = JSON.parse(
            localStorage.getItem("ferrotune-connection") || "null",
          );
          return connection?.serverUrl || "";
        }),
      )
      .toMatch(/\/$/);
  });

  test("switching accounts shows only current user's playlists in sidebar", async ({
    page,
    server,
  }) => {
    // Create primary playlist
    const primaryLogin = await loginForSession(server.url, {
      username: server.username,
      password: server.password,
    });
    const primaryPlaylistName = `Primary Playlist ${Date.now()}`;
    const primaryPlaylistResponse = await page.request.post(
      `${server.url}/api/playlists`,
      {
        headers: { Authorization: `Bearer ${primaryLogin.sessionToken}` },
        data: { name: primaryPlaylistName, entries: [] },
      },
    );
    expect(primaryPlaylistResponse.ok()).toBe(true);

    // Create secondary user
    const secondaryUsername = `secondary${Date.now()}`;
    const secondaryPassword = "secondarypass";
    const createUserResponse = await page.request.post(
      `${server.url}/api/users`,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${server.username}:${server.password}`).toString("base64")}`,
        },
        data: {
          username: secondaryUsername,
          password: secondaryPassword,
          email: null,
          isAdmin: false,
          libraryAccess: [],
        },
      },
    );
    expect(createUserResponse.ok()).toBe(true);

    // Create secondary playlist
    const secondaryLogin = await loginForSession(server.url, {
      username: secondaryUsername,
      password: secondaryPassword,
    });
    const secondaryPlaylistName = `Secondary Playlist ${Date.now()}`;
    const secondaryPlaylistResponse = await page.request.post(
      `${server.url}/api/playlists`,
      {
        headers: { Authorization: `Bearer ${secondaryLogin.sessionToken}` },
        data: { name: secondaryPlaylistName, entries: [] },
      },
    );
    expect(secondaryPlaylistResponse.ok()).toBe(true);

    // Log in through the UI so the session is fully initialized
    await login(page, {
      serverUrl: server.url,
      username: server.username,
      password: server.password,
    });

    // Add secondary account to saved accounts (primary is already active)
    await page.evaluate(
      ({ secondary }) => {
        const connection = JSON.parse(
          localStorage.getItem("ferrotune-connection") || "null",
        );
        localStorage.setItem(
          "ferrotune-saved-accounts",
          JSON.stringify([
            { ...connection, label: "Primary account" },
            { ...secondary, label: "Secondary account" },
          ]),
        );
      },
      {
        secondary: {
          serverUrl: server.url,
          username: secondaryLogin.user.username,
          userId: secondaryLogin.user.id,
          email: secondaryLogin.user.email ?? null,
          isAdmin: secondaryLogin.user.isAdmin,
          sessionToken: secondaryLogin.sessionToken,
          sessionExpiresAt: secondaryLogin.sessionExpiresAt,
          urlToken: secondaryLogin.urlToken,
          urlTokenExpiresAt: secondaryLogin.urlTokenExpiresAt,
        },
      },
    );

    await page.reload();
    await waitForAuthenticatedHome(page);

    // Switch to secondary account
    await page.getByTestId("user-switcher-trigger").click();

    const secondarySidebarRefetch = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.status() === 200 &&
        response.url().includes("/api/playlist-folders"),
    );

    await page.getByText("Secondary account").click();
    await secondarySidebarRefetch;

    // Secondary playlist should be visible; primary playlist should not
    await expect(
      page.getByRole("link", { name: secondaryPlaylistName }),
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole("link", { name: primaryPlaylistName }),
    ).not.toBeVisible();

    // Switch back to primary account
    await page.getByTestId("user-switcher-trigger").click();

    const primarySidebarRefetch = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        response.status() === 200 &&
        response.url().includes("/api/playlist-folders"),
    );

    await page.getByText("Primary account").click();
    await primarySidebarRefetch;

    // Primary playlist should be visible; secondary playlist should not
    await expect(
      page.getByRole("link", { name: primaryPlaylistName }),
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole("link", { name: secondaryPlaylistName }),
    ).not.toBeVisible();
  });
});

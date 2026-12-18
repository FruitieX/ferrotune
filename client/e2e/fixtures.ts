import { test as base, expect, Page } from "@playwright/test";
import { spawn, ChildProcess } from "child_process";
import { once } from "events";
import * as fs from "fs";
import * as net from "net";
import * as path from "path";
import * as os from "os";
import {
  gotoAppPath,
  setStoredConnection,
  waitForAuthenticatedHome,
} from "./app-helpers";

/**
 * Server info for a dedicated Ferrotune test instance.
 */
export interface ServerInfo {
  url: string;
  username: string;
  password: string;
  tempDir: string;
  process: ChildProcess;
}

export interface UnseededServerInfo extends ServerInfo {
  musicDir: string;
}

/**
 * Known test data from the fixtures.
 * These are the exact values from generate-test-fixtures.sh
 */
export const testData = {
  artists: [
    { name: "Test Artist", albums: 1, tracks: 3 },
    { name: "Another Artist", albums: 1, tracks: 2 },
    { name: "Various Artists", albums: 1, tracks: 2 },
  ],
  albums: [
    {
      name: "Test Album",
      artist: "Test Artist",
      year: 2024,
      genre: "Rock",
      tracks: 3,
    },
    {
      name: "Another Album",
      artist: "Another Artist",
      year: 2023,
      genre: "Electronic",
      tracks: 2,
    },
    {
      name: "Compilation Album",
      artist: "Various Artists",
      year: 2022,
      genre: "Pop",
      tracks: 2,
    },
  ],
  tracks: [
    { title: "First Song", artist: "Test Artist", album: "Test Album" },
    { title: "Second Song", artist: "Test Artist", album: "Test Album" },
    { title: "Third Song", artist: "Test Artist", album: "Test Album" },
    {
      title: "FLAC Track One",
      artist: "Another Artist",
      album: "Another Album",
    },
    {
      title: "FLAC Track Two",
      artist: "Another Artist",
      album: "Another Album",
    },
    {
      title: "Compilation Track",
      artist: "Guest Artist",
      album: "Compilation Album",
    },
    {
      title: "Another Compilation",
      artist: "Different Artist",
      album: "Compilation Album",
    },
  ],
  genres: ["Rock", "Electronic", "Pop"],
};

/** Find the ferrotune binary */
function findBinary(): string {
  const projectRoot = path.resolve(__dirname, "../..");

  const candidates = [
    path.join(projectRoot, "target/release/ferrotune"),
    path.join(projectRoot, "target/debug/ferrotune"),
  ].filter((candidate) => fs.existsSync(candidate));

  if (candidates.length === 0) {
    throw new Error(
      "Ferrotune binary not found. Run 'cargo build' in the project root first.",
    );
  }

  // Prefer the most recently built binary. The e2e suite runs the release
  // profile in CI: the debug server is an order of magnitude slower, and on a
  // loaded CI runner that latency is what made the timing-sensitive specs
  // flake (screenshots show the app playing while the spec's probe had
  // already timed out). Picking the newest build keeps local `cargo build`
  // (debug) iteration working and avoids testing a stale binary when both
  // profiles are present.
  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0];
}

/** Copy directory recursively */
function copyDirSync(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  const entries = fs.readdirSync(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function sanitizeInstanceName(instanceName: string): string {
  return instanceName.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
}

async function getAvailablePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();

    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();

      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to allocate an available port for E2E"));
        return;
      }

      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }

        resolve(address.port);
      });
    });
  });
}

function getExternalServerInfo(): ServerInfo {
  return {
    url: process.env.FERROTUNE_TEST_URL || "http://localhost:4040",
    username: process.env.FERROTUNE_TEST_USER || "admin",
    password: process.env.FERROTUNE_TEST_PASS || "admin",
    tempDir: "",
    process: null as unknown as ChildProcess,
  };
}

export async function cleanupServer(serverInfo: ServerInfo): Promise<void> {
  if (!serverInfo.tempDir) {
    return;
  }

  if (serverInfo.process.exitCode === null) {
    const exited = once(serverInfo.process, "exit");
    serverInfo.process.kill("SIGTERM");
    // Graceful shutdown waits for open connections to finish, and an SSE stream
    // (a still-open page) never finishes on its own: don't let teardown hang.
    const forceKill = setTimeout(() => {
      serverInfo.process.kill("SIGKILL");
    }, 5000);
    await exited;
    clearTimeout(forceKill);
  }

  fs.rmSync(serverInfo.tempDir, { recursive: true, force: true });
}

export async function spawnUnseededServer(
  instanceName: string,
): Promise<UnseededServerInfo> {
  const started = await startServerWithRetry(instanceName, (musicDir) => {
    fs.mkdirSync(musicDir, { recursive: true });
  });

  return {
    url: `http://127.0.0.1:${started.port}`,
    username: "admin",
    password: "admin",
    tempDir: started.tempDir,
    process: started.serverProcess,
    musicDir: started.musicDir,
  };
}

let isolatedServerCounter = 0;

function nextIsolatedServerName(): string {
  isolatedServerCounter += 1;
  return `test-${process.pid}-${isolatedServerCounter}`;
}

/** Short pause used to give a freshly spawned process time to fail its bind. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Wait until the server answers, but stop as soon as the child exits.
 *
 * getAvailablePort() closes its probe socket before the child binds the port,
 * so two workers starting at the same time can be handed the same port. The
 * loser's process exits immediately ("address in use") while the winner still
 * answers the readiness probe, so polling without watching the child hands the
 * test a server this worker does not own — one that dies with the *other*
 * worker's teardown, mid-test, as ERR_CONNECTION_REFUSED.
 */
async function waitForServerOrExit(
  url: string,
  child: ChildProcess,
  timeout: number = 30000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (hasExited(child)) {
      throw new Error(
        `server process exited before becoming ready (code=${child.exitCode} signal=${child.signalCode})`,
      );
    }
    try {
      if ((await fetch(url)).ok) {
        return;
      }
    } catch {
      /* not listening yet */
    }
    if (Date.now() > deadline) {
      throw new Error(`server should become ready at ${url}`);
    }
    await sleep(100);
  }
}

/**
 * Start a Ferrotune test server, retrying on a lost port race.
 *
 * Returns only once the child is confirmed alive and answering, so the caller
 * owns the server it is about to use.
 */
async function startServerWithRetry(
  instanceName: string,
  prepareMusicDir: (musicDir: string) => void,
  extraEnv: (port: number) => Record<string, string> = () => ({}),
): Promise<{
  port: number;
  tempDir: string;
  serverProcess: ChildProcess;
  serverError: string;
  musicDir: string;
}> {
  const binary = findBinary();
  const sanitizedInstanceName = sanitizeInstanceName(instanceName);
  const attempts = 5;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const port = await getAvailablePort();
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), `ferrotune-e2e-${sanitizedInstanceName}-`),
    );
    const dbPath = path.join(tempDir, "ferrotune.db");
    const cacheDir = path.join(tempDir, "cache");
    const transcodeCacheDir = path.join(tempDir, "transcodes");
    const musicDir = path.join(tempDir, "music");

    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(transcodeCacheDir, { recursive: true });
    prepareMusicDir(musicDir);

    // Start the server with FERROTUNE_TESTING enabled for test isolation
    const serverProcess = spawn(
      binary,
      ["serve", "--host", "127.0.0.1", "--port", port.toString()],
      {
        stdio: "pipe",
        detached: false,
        env: {
          ...process.env,
          FERROTUNE_DATABASE_URL: `sqlite://${dbPath}`,
          FERROTUNE_DATA_DIR: tempDir,
          FERROTUNE_TRANSCODE_CACHE_PATH: transcodeCacheDir,
          FERROTUNE_TESTING: "true",
          ...extraEnv(port),
        },
      },
    );

    let serverError = "";
    let started = false;

    serverProcess.stderr?.on("data", (data) => {
      serverError += data.toString();
      if (process.env.DEBUG) {
        console.error(`[ferrotune-${instanceName}] ${data}`);
      }
    });

    serverProcess.stdout?.on("data", (data) => {
      if (process.env.DEBUG) {
        console.log(`[ferrotune-${instanceName}] ${data}`);
      }
    });

    serverProcess.on("error", (err) => {
      console.error(`Instance ${instanceName} failed to start server:`, err);
    });

    // Surface a server that dies *after* startup: without this the only trace
    // of a crash is ERR_CONNECTION_REFUSED inside the browser.
    serverProcess.once("exit", (code, signal) => {
      if (!started) {
        return;
      }
      console.error(
        `[ferrotune-${instanceName}] server exited after startup (code=${code} signal=${signal})` +
          (serverError ? `\n--- server stderr ---\n${serverError}` : ""),
      );
    });

    const url = `http://127.0.0.1:${port}/api/setup/status`;
    try {
      await waitForServerOrExit(url, serverProcess);
      // A lost bind race exits the child within milliseconds, possibly after
      // the winner already satisfied the probe; re-check before trusting it.
      await sleep(250);
      if (hasExited(serverProcess)) {
        throw new Error(
          `server exited right after readiness (code=${serverProcess.exitCode} signal=${serverProcess.signalCode})`,
        );
      }
      started = true;
      return { port, tempDir, serverProcess, serverError, musicDir };
    } catch (error) {
      lastError = error;
      console.error(
        `Instance ${instanceName} attempt ${attempt}/${attempts} on port ${port} failed: ${
          error instanceof Error ? error.message : String(error)
        }` + (serverError ? `\n--- server stderr ---\n${serverError}` : ""),
      );
      if (!hasExited(serverProcess)) {
        serverProcess.kill("SIGTERM");
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
      await sleep(100);
    }
  }

  throw new Error(
    `Instance ${instanceName} failed to start after ${attempts} attempts: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
}

type ScanStatus = {
  scanning: boolean;
  error?: unknown;
};

type Credentials = {
  username: string;
  password: string;
};

type AuthLoginResponse = {
  user: {
    id: number;
    username: string;
    email?: string | null;
    isAdmin: boolean;
  };
  sessionToken: string;
  sessionExpiresAt: string;
  urlToken: string;
  urlTokenExpiresAt: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isScanStatus(value: unknown): value is ScanStatus {
  return isRecord(value) && typeof value.scanning === "boolean";
}

function basicAuthHeader({ username, password }: Credentials): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

async function fetchOrThrow(
  url: string,
  init: RequestInit,
  description: string,
): Promise<Response> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `${description} failed with ${response.status} ${response.statusText}: ${body}`,
    );
  }

  return response;
}

export async function loginForSession(
  baseUrl: string,
  credentials: Credentials,
  clientName = "playwright-e2e",
): Promise<AuthLoginResponse> {
  const response = await fetchOrThrow(
    `${baseUrl}/api/auth/login`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: credentials.username,
        password: credentials.password,
        clientName,
      }),
    },
    "Create auth session",
  );

  return (await response.json()) as AuthLoginResponse;
}

async function waitForScanComplete(
  baseUrl: string,
  credentials: Credentials,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const response = await fetchOrThrow(
          `${baseUrl}/api/scan/full`,
          {
            method: "GET",
            headers: { Authorization: basicAuthHeader(credentials) },
          },
          "Scan status request",
        );
        const status: unknown = await response.json();
        if (!isScanStatus(status)) {
          throw new Error(
            `Unexpected scan status response: ${JSON.stringify(status)}`,
          );
        }
        if (typeof status.error === "string" && status.error.length > 0) {
          throw new Error(`Library scan failed: ${status.error}`);
        }
        return status.scanning;
      },
      { timeout: 60000, message: "library scan should finish" },
    )
    .toBe(false);
}

async function seedServer(
  baseUrl: string,
  bootstrap: Credentials,
  primary: Credentials,
  instanceName: string,
  musicDir: string,
): Promise<void> {
  await fetchOrThrow(
    `${baseUrl}/api/music-folders`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(bootstrap),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Test Music",
        path: musicDir,
        watchEnabled: false,
      }),
    },
    "Create music folder",
  );

  await fetchOrThrow(
    `${baseUrl}/api/users`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(bootstrap),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: primary.username,
        password: primary.password,
        email: null,
        isAdmin: true,
        libraryAccess: [],
      }),
    },
    "Create primary test user",
  );

  await fetchOrThrow(
    `${baseUrl}/api/config`,
    {
      method: "PUT",
      headers: {
        Authorization: basicAuthHeader(primary),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        serverName: `Ferrotune E2E ${instanceName}`,
        maxCoverSize: 512,
        readonlyTags: false,
      }),
    },
    "Update server config",
  );

  await fetchOrThrow(
    `${baseUrl}/api/scan`,
    {
      method: "POST",
      headers: {
        Authorization: basicAuthHeader(primary),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    },
    "Start library scan",
  );
  await waitForScanComplete(baseUrl, primary);

  await fetchOrThrow(
    `${baseUrl}/api/setup/complete`,
    {
      method: "POST",
      headers: { Authorization: basicAuthHeader(primary) },
    },
    "Complete setup",
  );
}

/**
 * Spawn a dedicated Ferrotune server for a test worker or isolated test.
 */
async function spawnServer(
  instanceName: string,
  extraEnv?: (port: number) => Record<string, string>,
): Promise<ServerInfo> {
  const projectRoot = path.resolve(__dirname, "../..");
  const fixturesMusic = path.join(projectRoot, "tests/fixtures/music");

  const started = await startServerWithRetry(
    instanceName,
    (musicDir) => {
      copyDirSync(fixturesMusic, musicDir);
    },
    extraEnv,
  );

  const bootstrap = { username: "admin", password: "admin" };
  const primary = { username: "testadmin", password: "testpass" };

  const baseUrl = `http://127.0.0.1:${started.port}`;
  await seedServer(baseUrl, bootstrap, primary, instanceName, started.musicDir);

  return {
    url: baseUrl,
    username: primary.username,
    password: primary.password,
    tempDir: started.tempDir,
    process: started.serverProcess,
  };
}

/**
 * Spawn a seeded server with extra environment variables; `env` gets the
 * server's port (e.g. to build its public URL).
 */
export async function spawnServerWithEnv(
  instanceName: string,
  env: (port: number) => Record<string, string>,
): Promise<ServerInfo> {
  return spawnServer(instanceName, env);
}

async function setupAuthenticatedPage(page: Page, server: ServerInfo) {
  // Navigate to the app first so localStorage is available on the correct origin.
  await page.goto("/");

  await resetState(page, server);

  const login = await loginForSession(server.url, {
    username: server.username,
    password: server.password,
  });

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

  // Navigate back into the app explicitly so we don't get stuck reloading /login.
  await gotoAppPath(page, "/");
  await waitForAuthenticatedHome(page);
}

/**
 * Extended test fixture with per-worker server and authentication.
 */
export const test = base.extend<
  {
    authenticatedPage: Page;
  },
  {
    server: ServerInfo;
  }
>({
  /**
   * Worker-scoped fixture: spawns a dedicated Ferrotune server for this worker.
   * This ensures complete isolation between parallel test workers.
   */
  server: [
    async ({ browserName: _browserName }, use, workerInfo) => {
      // Skip spawning if using external server
      if (process.env.FERROTUNE_EXTERNAL_SERVER === "true") {
        const serverInfo = getExternalServerInfo();
        await use(serverInfo);
        return;
      }

      const serverInfo = await spawnServer(`worker-${workerInfo.workerIndex}`);

      await use(serverInfo);
      await cleanupServer(serverInfo);
    },
    { scope: "worker" },
  ],

  /**
   * Page that is already authenticated to the Ferrotune server.
   * Authentication is done programmatically by setting localStorage.
   */
  authenticatedPage: async ({ page, server }, use) => {
    await setupAuthenticatedPage(page, server);

    // eslint-disable-next-line react-hooks/rules-of-hooks -- This is Playwright's fixture `use`, not React's hook
    await use(page);
  },
});

export const isolatedTest = base.extend<{
  authenticatedPage: Page;
  server: ServerInfo;
}>({
  server: async ({ browserName: _browserName }, runFixture) => {
    if (process.env.FERROTUNE_EXTERNAL_SERVER === "true") {
      const serverInfo = getExternalServerInfo();
      await runFixture(serverInfo);
      return;
    }

    const serverInfo = await spawnServer(nextIsolatedServerName());

    await runFixture(serverInfo);
    await cleanupServer(serverInfo);
  },

  authenticatedPage: async ({ page, server }, use) => {
    await setupAuthenticatedPage(page, server);

    // eslint-disable-next-line react-hooks/rules-of-hooks -- This is Playwright's fixture `use`, not React's hook
    await use(page);
  },
});

export { expect };

/**
 * Helper to wait for page to be ready after navigation.
 */
export async function waitForPageReady(page: Page, timeout = 5000) {
  await page.waitForLoadState("domcontentloaded", { timeout });
  await page.waitForLoadState("load", { timeout });
}

/**
 * Helper to wait for a toast notification.
 */
export async function waitForToast(page: Page, text: string | RegExp) {
  const toast = page.locator("[data-sonner-toast]").filter({ hasText: text });
  await expect(toast).toBeVisible({ timeout: 5000 });
  return toast;
}

/**
 * Helper to click a play button and verify playback started.
 */
export async function clickPlayAndVerify(
  page: Page,
  playButton: ReturnType<Page["locator"]>,
) {
  await playButton.click();
  const playerBar = page.locator("[class*='player']").first();
  await expect(playerBar).toBeVisible({ timeout: 5000 });
}

/**
 * Helper to get the current track info from player bar.
 */
export async function getCurrentTrack(page: Page) {
  const playerBar = page
    .locator("div")
    .filter({ hasText: /now playing/i })
    .first();
  const title = await playerBar.locator("a").first().textContent();
  const artist = await playerBar.locator("a").nth(1).textContent();
  return { title, artist };
}

/**
 * Helper to search for content.
 */
export async function searchFor(page: Page, query: string) {
  await page.goto("/search");
  await page.getByPlaceholder(/search/i).fill(query);
  await page.waitForResponse(
    (response) =>
      response.url().includes("search") && response.status() === 200,
    { timeout: 10000 },
  );
}

/**
 * Helper to navigate to library section.
 */
export async function goToLibrary(
  page: Page,
  section?: "albums" | "artists" | "songs" | "genres",
) {
  const path = section ? `/library/${section}` : "/library/albums";
  await gotoAppPath(page, path);
  await waitForPageReady(page);
}

/**
 * Helper to wait for library content to load (handles virtualization).
 */
export async function waitForLibraryContent(page: Page, timeout = 15000) {
  const content = page
    .locator(
      '[data-testid="media-card"], [data-testid="media-row"], [data-testid="song-row"], [data-testid="artist-row"]',
    )
    .first();
  await expect(content).toBeVisible({ timeout });
}

/**
 * Helper to wait for the player to be ready for playback.
 */
export async function waitForPlayerReady(page: Page, timeout = 15000) {
  const playerBar = page.locator(
    '[data-testid="player-bar"], footer, .player-bar',
  );
  await expect(playerBar).toBeVisible({ timeout });
  const playPauseButton = playerBar
    .getByRole("button", { name: /^(play|pause)$/i })
    .first();
  await expect(playPauseButton).toBeEnabled({ timeout });
}

/**
 * Helper to play a song from the Test Album by zero-based track index.
 */
export async function playTestAlbumSong(page: Page, trackIndex: number) {
  await gotoAppPath(page, "/library");
  await page.waitForLoadState("domcontentloaded");

  const gridCard = page.locator('[data-testid="media-card"]').first();
  const listAlbumLink = page
    .locator("a")
    .filter({ hasText: /^Test Album/ })
    .first();

  const hasGrid = await gridCard
    .isVisible({ timeout: 10000 })
    .catch(() => false);
  if (!hasGrid) {
    await expect(listAlbumLink).toBeVisible({ timeout: 10000 });
  }

  const testAlbum = page
    .locator("a")
    .filter({ hasText: /^Test Album/ })
    .first();
  await testAlbum.click();

  await page.waitForURL(/\/library\/albums\//, { timeout: 10000 });
  await page.waitForSelector('[data-testid="song-row"]', { timeout: 10000 });

  const track = page.locator('[data-testid="song-row"]').nth(trackIndex);
  await track.dblclick();
}

/**
 * Helper to play the first song from the Test Album.
 */
export async function playFirstSong(page: Page) {
  await playTestAlbumSong(page, 0);
}

/**
 * Helper to get queue items count.
 */
export async function getQueueItemsCount(page: Page): Promise<number> {
  const queueButton = page.getByRole("button", { name: /queue/i }).first();
  if (await queueButton.isVisible()) {
    await queueButton.click();
  }
  const queueItems = page.locator('[data-testid="queue-item"]');
  return await queueItems.count();
}

/**
 * Helper function to log in with username/password (for auth.spec.ts tests).
 */
export async function login(
  page: Page,
  options: {
    serverUrl: string;
    username: string;
    password: string;
  },
) {
  const { serverUrl, username, password } = options;

  // Clear any existing auth state
  await page.goto("/login");
  await page.evaluate(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  await page.goto("/login");

  // Wait for login form
  await page.waitForSelector("#username", { state: "visible", timeout: 10000 });

  // Fill credentials
  const usernameInput = page.locator("#username");
  await usernameInput.click();
  await usernameInput.fill(username);

  const passwordInput = page.locator("#password");
  await passwordInput.click();
  await passwordInput.fill(password);

  // Open advanced settings and set server URL
  const advancedButton = page.getByRole("button", {
    name: /advanced settings/i,
  });
  await advancedButton.click();

  await page.waitForSelector("#server-url", {
    state: "visible",
    timeout: 5000,
  });
  const serverUrlInput = page.locator("#server-url");
  await serverUrlInput.click();
  await serverUrlInput.fill(serverUrl);

  // Click login
  const connectButton = page.getByRole("button", { name: /connect/i });
  await expect(connectButton).toBeEnabled({ timeout: 5000 });
  await connectButton.click();

  // Wait for redirect to home
  await page.waitForURL("/", { timeout: 20000 });
  await page.waitForSelector("h1:has-text('Home')", { timeout: 10000 });
}

/**
 * Helper to reset all server state for test isolation.
 *
 * This calls the /api/testing/reset endpoint which clears:
 * - Play queues and preferences
 * - Starred items and ratings
 * - Playlists and smart playlists
 * - Scrobbles and listening history
 * - Tagger sessions
 *
 * Requires the server to be started with FERROTUNE_TESTING=true.
 */
export async function resetServerState(
  page: Page,
  server: ServerInfo,
): Promise<void> {
  const response = await page.request.post(`${server.url}/api/testing/reset`, {
    headers: {
      Authorization: basicAuthHeader(server),
    },
  });

  if (!response.ok()) {
    const body = await response.text();
    console.warn(`Failed to reset server state: ${response.status()} ${body}`);
  }
}

/**
 * Helper to clear browser state (localStorage, sessionStorage).
 */
export async function clearBrowserState(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await new Promise<void>((resolve) => {
      const request = indexedDB.open("ferrotune-cache");
      request.onerror = () => resolve();
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("cache-store")) {
          db.close();
          resolve();
          return;
        }

        const tx = db.transaction("cache-store", "readwrite");
        tx.objectStore("cache-store").clear();
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          resolve();
        };
      };
    });

    // Clear storage but keep auth state and the client identity. The app keeps
    // its client id in memory, so wiping the stored copy makes it generate a
    // new one: the tab then looks like a follower of its own stale
    // registration (two client ids in the same session) and never plays.
    const connection = localStorage.getItem("ferrotune-connection");
    const clientIdentityKeys = [
      "ferrotune-client-id",
      "ferrotune-mobile-client-id",
      "ferrotune-client-tab-instance-id",
    ];
    const clientIdentity: Array<[string, string]> = [];
    for (const key of clientIdentityKeys) {
      const value =
        sessionStorage.getItem(key) ?? localStorage.getItem(key) ?? null;
      if (value !== null) clientIdentity.push([key, value]);
    }
    localStorage.clear();
    sessionStorage.clear();
    for (const [key, value] of clientIdentity) {
      sessionStorage.setItem(key, value);
      localStorage.setItem(key, value);
    }
    delete (
      globalThis as typeof globalThis & {
        __ferrotuneServerStorageState?: unknown;
      }
    ).__ferrotuneServerStorageState;

    // Restore connection so page stays authenticated
    if (connection) {
      localStorage.setItem("ferrotune-connection", connection);
    }
  });
}

/**
 * Helper to reset all state for test isolation.
 */
export async function resetState(
  page: Page,
  server: ServerInfo,
): Promise<void> {
  await clearBrowserState(page);
  await resetServerState(page, server);
}

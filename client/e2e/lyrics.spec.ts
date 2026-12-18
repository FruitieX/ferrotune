import {
  isolatedTest as test,
  expect,
  spawnServerWithEnv,
  loginForSession,
  cleanupServer,
} from "./fixtures";
import type { Page } from "@playwright/test";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";

async function openLyrics(page: Page) {
  await page.goto("/tagger");
  await page.getByRole("button", { name: /add from library/i }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder(/search/i).fill("First Song");
  await dialog.getByText("First Song").first().click();
  await dialog.getByRole("button", { name: /add.*track/i }).click();
  await page.locator("[data-row-id]").first().click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await page.getByRole("button", { name: "Edit lyrics" }).click();
  return page.getByRole("dialog", { name: "Lyrics" });
}

test("preview local timed lyrics, edit and save the embedded tag", async ({
  authenticatedPage: page,
  server,
}) => {
  test.skip(
    process.env.FERROTUNE_EXTERNAL_SERVER === "true",
    "Requires a disposable library",
  );
  const file = join(
    server.tempDir,
    "music",
    "Test Artist",
    "Test Album",
    "01 - First Song.lrc",
  );
  const original = "[00:01.00]First line\n[00:02.03]Second line";
  await writeFile(file, original);
  const editor = await openLyrics(page);
  await editor.getByRole("button", { name: "LRC · Timed" }).click();
  await expect(editor.getByText(/Look up lyrics/)).toHaveCount(0);
  const field = editor.getByLabel("Embedded lyrics");
  await expect(field).toHaveValue("");
  await editor.getByRole("button", { name: "Use in editor" }).click();
  await expect(field).toHaveValue(original);
  const edited = original + "\n[00:05]Last line";
  await field.fill(edited);
  await editor.getByRole("button", { name: "Apply lyrics" }).click();
  await page.getByRole("button", { name: /save changes/i }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /save changes/i })
    .click();
  await expect(page.getByText(/changes saved/i)).toBeVisible({
    timeout: 15000,
  });
  expect(await readFile(file, "utf8")).toBe(original);
  await page.locator("[data-row-id]").first().click();
  const read = page.waitForResponse((r) => r.url().endsWith("/lyrics"));
  await page.getByRole("button", { name: "Edit lyrics" }).click();
  const { sources } = await (await read).json();
  expect(sources[0]).toMatchObject({ source: "embedded", text: edited });
  expect(sources[0].lines[2].startMs).toBe(5000);
});

test("external lyrics need fresh consent and preview never changes a draft", async ({
  authenticatedPage: page,
}) => {
  const metadata = {
    title: "First Song",
    artist: "Test Artist",
    album: "Test Album",
    duration: 20,
  };
  let requests = 0;
  await page.route("**/api/songs/*/lyrics", (route) =>
    route.fulfill({ json: { sources: [], lookup: metadata } }),
  );
  await page.route("**/api/songs/*/lyrics/lookup", (route) => {
    requests++;
    expect(route.request().postDataJSON()).toEqual({ metadata, consent: true });
    return route.fulfill({
      json: {
        sources: [{ source: "lrclib", text: "Sample", lines: [] }],
        lookup: null,
      },
    });
  });
  const editor = await openLyrics(page);
  await editor.getByLabel("Embedded lyrics").fill("My draft");
  await editor.getByText("Look up lyrics on LRCLIB").click();
  const lookup = editor.getByRole("button", { name: "Search LRCLIB" });
  await expect(lookup).toBeDisabled();
  expect(requests).toBe(0);
  await editor.getByLabel("Share these details once").check();
  await lookup.click();
  await editor.getByRole("button", { name: "LRCLIB · Plain" }).click();
  await expect(editor.getByLabel("Embedded lyrics")).toHaveValue("My draft");
  await expect(lookup).toBeDisabled();
  expect(requests).toBe(1);
  await editor.getByRole("button", { name: "Cancel" }).click();
  await expect(
    page.getByRole("button", { name: /save changes/i }),
  ).toBeDisabled();
});

test("opted-in servers reject missing consent and changed metadata before lookup", async ({
  request,
}) => {
  const server = await spawnServerWithEnv("lyrics-consent", () => ({
    FERROTUNE_LRCLIB: "true",
  }));
  try {
    const { sessionToken } = await loginForSession(server.url, server);
    const headers = { Authorization: "Bearer " + sessionToken };
    const search = await request.get(
      server.url + "/api/search?query=First%20Song&songCount=1",
      { headers },
    );
    const song = (await search.json()).searchResult.song[0];
    const url = server.url + "/api/songs/" + song.id + "/lyrics";
    const { lookup } = await (await request.get(url, { headers })).json();
    expect(lookup.title).toBe("First Song");
    expect(
      (
        await request.post(url + "/lookup", {
          headers,
          data: { consent: false, metadata: lookup },
        })
      ).status(),
    ).toBe(403);
    expect(
      (
        await request.post(url + "/lookup", {
          headers,
          data: { consent: true, metadata: { ...lookup, title: "Changed" } },
        })
      ).status(),
    ).toBe(400);
  } finally {
    await cleanupServer(server);
  }
});

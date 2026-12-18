import { isolatedTest as test, expect } from "./fixtures";
import { listeningReport } from "../src/lib/audio/listening-report";

test("lost acknowledgement and delayed checkpoints count one completed listening report", async ({
  authenticatedPage: page,
  server,
}) => {
  const token: string = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("ferrotune-connection")!).sessionToken,
  );
  const headers = { Authorization: "Bearer " + token };
  const songs = await page.request.get(server.url + "/api/songs/match-list", {
    headers,
  });
  const songId: string = (await songs.json()).songs[0].id;
  const stats = async () => {
    const result = await page.request.get(server.url + "/api/listening/stats", {
      headers,
    });
    return (await result.json()).allTime;
  };
  const initial = await stats();
  const play = { songId, startedAt: Date.now() - 62000, listenedSeconds: 61 };
  const finalReport = listeningReport(play, true);
  const url = server.url + "/api/listening";
  let committedId: number | undefined;
  await page.route(
    url,
    async (route) => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      committedId = (await response.json()).sessionId;
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
  const lost = await page.evaluate(
    async ({ url, headers, finalReport }) => {
      return fetch(url, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify(finalReport),
      }).then(
        () => false,
        () => true,
      );
    },
    { url, headers, finalReport },
  );
  expect(lost).toBe(true);
  expect(committedId).toBeDefined();
  const reports = [
    finalReport,
    ...[5, 30, 8, 60, 15].map((listenedSeconds) =>
      listeningReport({ ...play, listenedSeconds }, false),
    ),
  ];
  for (const data of reports) {
    const retry = await page.request.post(url, { headers, data });
    expect(retry.ok()).toBe(true);
    expect((await retry.json()).sessionId).toBe(committedId);
  }
  expect(await stats()).toMatchObject({
    sessionCount: initial.sessionCount + 1,
    totalSeconds: initial.totalSeconds + 61,
    skipCount: initial.skipCount + 1,
  });
});

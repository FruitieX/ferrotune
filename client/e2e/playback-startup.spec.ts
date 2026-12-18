import { isolatedTest as test, expect, playTestAlbumSong } from "./fixtures";

test("measure album double-click to first playing event", async ({
  authenticatedPage: page,
}) => {
  await page.addInitScript(() => {
    let start: number | undefined;
    window.addEventListener(
      "dblclick",
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-testid="song-row"]')
        )
          start = performance.now();
      },
      true,
    );
    // The player can own detached audio elements.
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      this.addEventListener(
        "playing",
        () => {
          if (start !== undefined && !this.paused) {
            performance.measure("playback-startup", {
              start,
              end: performance.now(),
            });
            start = undefined;
          }
        },
        { once: true },
      );
      return play.call(this);
    };
  });
  await page.reload();
  await playTestAlbumSong(page, 0);
  const read = () =>
    page.evaluate(
      () => performance.getEntriesByName("playback-startup")[0]?.duration,
    );
  await expect.poll(read, { timeout: 20000 }).toBeGreaterThan(0);
  const result = JSON.stringify({ doubleClickToPlayingMs: await read() });
  await test
    .info()
    .attach("playback-startup.json", {
      body: result,
      contentType: "application/json",
    });
  console.log(result);
});

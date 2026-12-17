import { test, expect } from "@playwright/test";
import { LogicalSize, PhysicalSize } from "@tauri-apps/api/dpi";
import { compactWindow } from "../src/lib/tauri/compact-window";
import { streamDetails } from "../src/lib/audio/playback-info";

test("stream details reject stale audio and identify temporary seek streams", () => {
  const src = "https://example.com/api/stream?id=a&timeOffset=15";
  expect(streamDetails(src, "b", "flac", null)).toBeNull();
  expect(streamDetails(src, "a", "flac", null)).toEqual({
    transcoded: true,
    format: "Opus",
    rate: 128,
    offset: true,
  });
});

for (const fail of [false, true]) {
  test(`desktop compact window restores size, pin and fullscreen ${fail ? "after failure" : "on close"}`, async () => {
    const original = new PhysicalSize(1800, 1200);
    const small = new LogicalSize(400, 168);
    const changes: unknown[] = [];
    const entering = compactWindow(
      {
        isAlwaysOnTop: async () => false,
        isFullscreen: async () => true,
        isMaximized: async () => true,
        innerSize: async () => original,
        setSize: async (size) => {
          changes.push(size);
        },
        setAlwaysOnTop: async (pinned) => {
          if (pinned && fail) throw new Error("Cannot pin");
          changes.push(pinned ? "pin" : "unpin");
        },
        setFullscreen: async (full) => {
          changes.push(full ? "fullscreen" : "windowed");
        },
        maximize: async () => {
          changes.push("maximize");
        },
        unmaximize: async () => {
          changes.push("unmaximize");
        },
      },
      small,
    );
    if (fail) await expect(entering).rejects.toThrow("Cannot pin");
    else {
      const restore = await entering;
      await restore();
    }
    expect(changes).toEqual([
      "windowed",
      "unmaximize",
      small,
      ...(fail ? [] : ["pin"]),
      original,
      "maximize",
      "fullscreen",
      "unpin",
    ]);
  });
}

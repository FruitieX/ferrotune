import type { LogicalSize, Window } from "@tauri-apps/api/window";

type CompactWindow = Pick<
  Window,
  | "isFullscreen"
  | "isMaximized"
  | "isAlwaysOnTop"
  | "innerSize"
  | "setFullscreen"
  | "maximize"
  | "unmaximize"
  | "setSize"
  | "setAlwaysOnTop"
>;

/** Keep the existing webview so playback and session ownership survive resizing. */
export async function compactWindow(win: CompactWindow, size: LogicalSize) {
  const pinned = await win.isAlwaysOnTop();
  const fullscreen = await win.isFullscreen();
  let maximized = false;
  let previous: Awaited<ReturnType<Window["innerSize"]>> | undefined;
  const restore = async () => {
    try {
      if (previous) await win.setSize(previous);
      if (maximized) await win.maximize();
    } finally {
      if (fullscreen) await win.setFullscreen(true);
      await win.setAlwaysOnTop(pinned);
    }
  };
  try {
    if (fullscreen) await win.setFullscreen(false);
    maximized = await win.isMaximized();
    if (maximized) await win.unmaximize();
    previous = await win.innerSize();
    await win.setSize(size);
    await win.setAlwaysOnTop(true);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}

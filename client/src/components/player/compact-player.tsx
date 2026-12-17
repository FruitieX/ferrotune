import {
  createContext,
  useContext,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useAtomValue } from "jotai";
import {
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAudioEngine } from "@/lib/audio/hooks";
import { currentSongAtom } from "@/lib/store/server-queue";
import {
  currentTimeAtom,
  durationAtom,
  effectivePlaybackStateAtom,
} from "@/lib/store/player";
import { getClient } from "@/lib/api/client";
import { formatDuration } from "@/lib/utils/format";
import { compactWindow } from "@/lib/tauri/compact-window";
import { isTauriDesktop } from "@/lib/tauri";

interface CompactHost {
  target: HTMLElement;
  close: () => Promise<void>;
}

const size = { width: 400, height: 168 };

// Keep the original webview and its audio engine. A second app launch would
// register another client and could take over the playback session.
async function openNative(): Promise<CompactHost> {
  const { getCurrentWindow, LogicalSize } =
    await import("@tauri-apps/api/window");
  const restore = await compactWindow(
    getCurrentWindow(),
    new LogicalSize(size.width, size.height),
  );
  const root = document.getElementById("root");
  if (root) root.inert = true;
  return {
    target: document.body,
    close: async () => {
      if (root) root.inert = false;
      await restore();
    },
  };
}

async function openBrowser(): Promise<CompactHost> {
  const pip = (
    window as Window & {
      documentPictureInPicture?: {
        requestWindow: (options: typeof size) => Promise<Window>;
      };
    }
  ).documentPictureInPicture;
  const popup =
    (await pip?.requestWindow(size).catch(() => null)) ??
    window.open(
      "",
      "_blank",
      `popup,width=${size.width},height=${size.height}`,
    );
  if (!popup) throw new Error("Popup blocked");
  popup.document.title = "Ferrotune · Compact player";
  return { target: popup.document.body, close: async () => popup.close() };
}

// The popup deliberately has no app stylesheet, scripts or independent state.
function CompactControls({ close }: { close: () => void }) {
  const song = useAtomValue(currentSongAtom);
  const state = useAtomValue(effectivePlaybackStateAtom);
  const playing = state === "playing";
  const elapsed = useAtomValue(currentTimeAtom);
  const duration = useAtomValue(durationAtom);
  const { togglePlayPause, previousForce, next, seek } = useAudioEngine();
  const cover = song?.coverArtData
    ? song.coverArtData.startsWith("data:")
      ? song.coverArtData
      : "data:image/jpeg;base64," + song.coverArtData
    : song?.coverArt
      ? getClient()?.getCoverArtUrl(song.coverArt, 160)
      : null;
  const [preview, setPreview] = useState<number | null>(null);
  return (
    <section aria-label="Compact player" className="ft-compact">
      <style>{`
      .ft-compact{position:fixed;inset:0;z-index:9999;box-sizing:border-box;display:flex;flex-direction:column;justify-content:center;gap:12px;background:#141519;color:#fafafa;font:14px system-ui;padding:16px;overflow:auto;color-scheme:dark}
      .ft-compact .ft-row{display:flex;align-items:center;gap:12px}
      .ft-compact img{height:80px;width:80px;border-radius:10px;object-fit:cover}
      .ft-compact strong,.ft-compact small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .ft-compact small{color:#babcc6;margin:3px 0}
      .ft-compact button{display:grid;place-items:center;cursor:pointer;border:none;background:transparent;color:inherit;width:34px;height:34px;border-radius:50%;padding:0}
      .ft-compact button:hover{background:#393b42}
      .ft-compact button:disabled{opacity:.5}
      .ft-compact button.ft-play{background:#fafafa;color:#141519}
      .ft-compact input{min-width:0;flex:1;accent-color:#e4dcff}
    `}</style>
      <div className="ft-row">
        {cover && <img src={cover} alt="" />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <strong>{song?.title ?? "Nothing playing"}</strong>
          <small>{song?.artist ?? "Ferrotune"}</small>
          <div className="ft-row">
            <button
              aria-label="Previous"
              disabled={!song}
              onClick={previousForce}
            >
              <SkipBack size={18} />
            </button>
            <button
              className="ft-play"
              aria-label={playing ? "Pause" : "Play"}
              disabled={!song || state === "loading"}
              onClick={togglePlayPause}
            >
              {playing ? <Pause size={18} /> : <Play size={18} />}
            </button>
            <button aria-label="Next" disabled={!song} onClick={next}>
              <SkipForward size={18} />
            </button>
          </div>
        </div>
        <button
          style={{ alignSelf: "flex-start" }}
          aria-label="Return to full player"
          title="Return to full player"
          onClick={close}
        >
          <Minimize2 size={17} />
        </button>
      </div>
      <div
        className="ft-row"
        style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}
      >
        {formatDuration(preview ?? elapsed)}
        <input
          type="range"
          aria-label="Playback position"
          min={0}
          max={duration}
          step={0.1}
          disabled={!song || duration <= 0}
          value={preview ?? elapsed}
          onChange={(event) => setPreview(event.target.valueAsNumber)}
          onPointerUp={(event) => {
            seek(event.currentTarget.valueAsNumber);
            setPreview(null);
          }}
          onPointerCancel={() => setPreview(null)}
          onKeyUp={(event) => {
            if (preview !== null) {
              seek(event.currentTarget.valueAsNumber);
              setPreview(null);
            }
          }}
        />
        {formatDuration(duration)}
      </div>
    </section>
  );
}

const CompactContext = createContext<{
  open: () => void;
  opening: boolean;
} | null>(null);

// The swipeable footer remounts on mobile breakpoints. Keep the host above it
// so resizing the desktop window doesn't immediately close the compact player.
export function CompactPlayerProvider({ children }: { children: ReactNode }) {
  const [host, setHost] = useState<CompactHost | null>(null);
  const [opening, setOpening] = useState(false);
  const mounted = useRef(false);
  const song = useAtomValue(currentSongAtom);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!host) return;
    const doc = host.target.ownerDocument;
    const dismiss = () => setHost(null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        dismiss();
      }
    };
    doc.addEventListener("keydown", escape, true);
    doc.defaultView?.addEventListener("pagehide", dismiss);
    window.addEventListener("pagehide", dismiss);
    return () => {
      doc.removeEventListener("keydown", escape, true);
      doc.defaultView?.removeEventListener("pagehide", dismiss);
      window.removeEventListener("pagehide", dismiss);
      void host
        .close()
        .catch(() => toast.error("Could not restore the player window"));
    };
  }, [host]);
  const open = async () => {
    if (host) {
      host.target.ownerDocument.defaultView?.focus();
      return;
    }
    setOpening(true);
    try {
      const result = await (isTauriDesktop() ? openNative() : openBrowser());
      if (mounted.current) setHost(result);
      else await result.close();
    } catch {
      toast.error("Could not open compact player. Check window permissions.");
    } finally {
      setOpening(false);
    }
  };
  return (
    <CompactContext.Provider value={{ open, opening }}>
      {children}
      {host &&
        createPortal(
          <CompactControls key={song?.id} close={() => setHost(null)} />,
          host.target,
        )}
    </CompactContext.Provider>
  );
}

export function CompactPlayerButton() {
  const context = useContext(CompactContext);
  const song = useAtomValue(currentSongAtom);
  if (!context) return null;
  const { open, opening } = context;
  return (
    <Button
      size="icon"
      variant="ghost"
      className="hidden md:flex size-8"
      title="Compact player"
      aria-label="Compact player"
      disabled={!song || opening}
      onClick={open}
    >
      <PictureInPicture2 className="size-4" />
    </Button>
  );
}

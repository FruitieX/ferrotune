import { useLayoutEffect, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { LocateFixed } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getClient } from "@/lib/api/client";
import type { LyricLine, LyricsSource } from "@/lib/api/generated";
import { useAudioEngine } from "@/lib/audio/hooks";
import { accountKey, serverConnectionAtom } from "@/lib/store/auth";
import { currentTimeAtom } from "@/lib/store/player";
import { isOfflineModeAtom } from "@/lib/store/offline";
import { formatDuration } from "@/lib/utils/format";
import { cn } from "@/lib/utils";

function activeLine(lines: LyricLine[], timeMs: number) {
  let low = 0,
    high = lines.length;
  while (low < high) {
    const mid = Math.floor((high + low) / 2);
    if (lines[mid].startMs <= timeMs) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}

function sourceLabel(source: LyricsSource, index: number) {
  const name =
    source.source === "embedded" ? "Embedded" : source.source.toUpperCase();
  return `${index + 1}. ${name} · ${source.lines.length ? "Timed" : "Plain"}`;
}

export function FullscreenLyrics({ songId }: { songId: string }) {
  const connection = useAtomValue(serverConnectionAtom);
  const offline = useAtomValue(isOfflineModeAtom);
  const account = connection ? accountKey(connection) : null;
  const query = useQuery({
    queryKey: ["fullscreen-lyrics", account, songId],
    queryFn: async () => (await getClient()!.getLyrics(songId)).sources,
    enabled: !!account && !offline,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  return (
    <section
      aria-label="Lyrics"
      onPointerDown={(e) => e.stopPropagation()}
      className="min-h-0 flex-1 my-3 flex flex-col items-center justify-center gap-2"
    >
      {offline ? (
        <p>Lyrics are unavailable offline.</p>
      ) : query.isPending ? (
        <p role="status">Loading lyrics…</p>
      ) : query.isError || !query.data.length ? (
        <>
          <p role="status">
            {query.isError
              ? "Couldn’t load lyrics"
              : "No lyrics for this track"}
          </p>
          <Button variant="outline" size="sm" onClick={() => query.refetch()}>
            Retry
          </Button>
        </>
      ) : (
        <LyricsView key={account} sources={query.data} />
      )}
    </section>
  );
}

function LyricsView({ sources }: { sources: LyricsSource[] }) {
  const [selected, setSelected] = useState(() =>
    Math.max(
      0,
      sources.findIndex((s) => s.lines.length > 0),
    ),
  );
  const source = sources[selected] ?? sources[0];
  const [follow, setFollow] = useState(true);
  return (
    <>
      <div className="flex items-center justify-between gap-2 w-full max-w-2xl min-h-9">
        {sources.length > 1 ? (
          <select
            aria-label="Lyrics source"
            className="rounded-md bg-background/70 text-sm px-2 py-1.5 min-w-0"
            value={selected}
            onChange={(e) => {
              setSelected(Number(e.target.value));
              setFollow(true);
            }}
          >
            {sources.map((item, index) => (
              <option key={index} value={index}>
                {sourceLabel(item, index)}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm text-muted-foreground">
            {sourceLabel(source, 0)}
          </span>
        )}
        {!follow && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-full"
            onClick={() => setFollow(true)}
          >
            <LocateFixed />
            Follow
          </Button>
        )}
      </div>
      {source.lines.length ? (
        <Synced
          key={selected}
          lines={source.lines}
          follow={follow}
          setFollow={setFollow}
        />
      ) : (
        <div
          key={selected}
          tabIndex={0}
          aria-label="Plain lyrics"
          className="w-full max-w-2xl flex-1 overflow-y-auto overscroll-contain touch-pan-y whitespace-pre-wrap wrap-anywhere text-xl md:text-2xl leading-relaxed py-3"
        >
          {source.text}
        </div>
      )}
    </>
  );
}

type TimelineProps = {
  lines: LyricLine[];
  follow: boolean;
  setFollow: (value: boolean) => void;
};
function Synced(props: TimelineProps) {
  const seconds = useAtomValue(currentTimeAtom);
  return (
    <Timeline
      {...props}
      current={activeLine(props.lines, Math.round(seconds * 1000))}
    />
  );
}

// Only render the list when playback crosses a timestamp.
function Timeline({
  lines,
  current,
  follow,
  setFollow,
}: TimelineProps & { current: number }) {
  const { seek } = useAudioEngine();
  const viewport = useRef<HTMLDivElement>(null);
  const target = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const list = viewport.current;
    if (!list || !follow) return;
    const center = () => {
      const line = target.current;
      const top = line
        ? line.offsetTop + (line.offsetHeight - list.clientHeight) / 2
        : 0;
      list.scrollTo({
        top,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
      });
    };
    center();
    const observer = new ResizeObserver(center);
    observer.observe(list);
    return () => observer.disconnect();
  }, [current, follow]);
  const pause = () => setFollow(false);
  return (
    <div
      ref={viewport}
      role="group"
      aria-label="Timed lyrics"
      data-media-list="rows"
      className="relative w-full max-w-2xl flex-1 overflow-y-auto overscroll-contain touch-pan-y"
      onWheel={pause}
      onTouchMove={pause}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) pause();
      }}
      onKeyDown={(event) => {
        if (
          [
            "ArrowUp",
            "ArrowDown",
            "PageDown",
            "PageUp",
            "Home",
            "End",
          ].includes(event.key)
        )
          pause();
      }}
    >
      <div className="h-[42%]" />
      {lines.map((line, i) => {
        const active = lines[current]?.startMs === line.startMs;
        return (
          <button
            type="button"
            ref={i === current ? target : undefined}
            key={i}
            data-media-primary
            tabIndex={i === Math.max(0, current) ? 0 : -1}
            aria-current={active ? "true" : undefined}
            className={cn(
              "block w-full text-left text-xl md:text-2xl font-semibold leading-snug py-2.5 px-2 rounded-lg wrap-anywhere hover:bg-foreground/10 focus-visible:outline-2 focus-visible:-outline-offset-2 transition-colors",
              active
                ? "text-foreground"
                : "text-foreground/60 hover:text-foreground",
            )}
            onClick={() => {
              seek(line.startMs / 1000);
              setFollow(true);
            }}
          >
            <span className="sr-only">
              Seek to {formatDuration(Math.floor(line.startMs / 1000))}{" "}
            </span>
            {line.text || "♪"}
          </button>
        );
      })}
      <div className="h-[42%]" />
    </div>
  );
}

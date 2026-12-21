import { playerDialogAtom } from "@/lib/store/ui";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { AudioLines } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { getClient } from "@/lib/api/client";
import { currentSongAtom } from "@/lib/store/server-queue";
import { isCastingAtom } from "@/lib/store/cast";
import { isRemoteControllingAtom } from "@/lib/store/session";
import { replayGainModeAtom } from "@/lib/store/player";
import {
  activeIndex,
  getActiveAudio,
  getGainNode,
} from "@/lib/audio/web-audio";
import { streamDetails } from "@/lib/audio/playback-info";
import { formatDuration } from "@/lib/utils/format";
import type { Song } from "@/lib/api/types";

function snapshot(song: Song) {
  const audio = getActiveAudio();
  const stream = streamDetails(
    audio?.currentSrc ?? "",
    song.id,
    song.suffix,
    song.bitRate,
  );
  if (!audio || !stream) return null;
  const linear = getGainNode(activeIndex)?.gain.value;
  let buffered = 0;
  const ranges = audio.buffered;
  for (let i = 0; i < ranges.length; i++) {
    if (
      ranges.start(i) <= audio.currentTime &&
      audio.currentTime <= ranges.end(i)
    )
      buffered = ranges.end(i) - audio.currentTime;
  }
  return {
    ...stream,
    buffered,
    db: linear && linear > 0 ? 20 * Math.log10(linear) : null,
  };
}

function Details({ song }: { song: Song }) {
  const casting = useAtomValue(isCastingAtom);
  const remote = useAtomValue(isRemoteControllingAtom) || casting;
  const mode = useAtomValue(replayGainModeAtom);
  const { data: active } = useQuery({
    queryKey: ["playback-info", song.id],
    queryFn: () => snapshot(song),
    enabled: !remote,
    refetchInterval: 1000,
    gcTime: 0,
  });
  const { data: cache, isError } = useQuery({
    queryKey: ["playback-info", "cache", song.id, active?.rate],
    queryFn: () =>
      getClient()!.getTranscodeCacheStatus(song.id, {
        format: "opus",
        maxBitRate: active?.rate ?? undefined,
      }),
    enabled: !remote && !!active?.transcoded,
    retry: false,
    gcTime: 0,
    refetchInterval: 5000,
  });
  const rows = [
    ["Source", song.suffix.toUpperCase()],
    ["Source bitrate", song.bitRate ? song.bitRate + " kbps" : "Unknown"],
  ];
  if (remote)
    rows.push([
      "Stream",
      "Playing on another device. Check that device for stream details.",
    ]);
  else if (!active) rows.push(["Stream", "Waiting for local audio…"]);
  else {
    rows.push(
      [
        "Stream",
        active.format + (active.transcoded ? " · transcoded" : " · direct"),
      ],
      [
        active.transcoded ? "Target bitrate" : "Stream bitrate",
        active.rate ? active.rate + " kbps" : "Unknown",
      ],
      [
        "ReplayGain",
        mode === "disabled"
          ? "Off"
          : active.db === null
            ? "Unavailable"
            : mode + " · " + active.db.toFixed(2) + " dB",
      ],
      ["Buffered ahead", formatDuration(Math.floor(active.buffered))],
      [
        "Server transcode cache",
        !active.transcoded
          ? "Not needed"
          : isError
            ? "Unknown"
            : !cache
              ? "Checking…"
              : cache.complete
                ? "Complete"
                : "Not complete",
      ],
    );
    if (active.offset)
      rows.push(["Seek stream", "Temporary · bypasses the full-track cache"]);
  }
  return (
    <dl className="divide-y">
      {rows.map(([label, value]) => (
        <div
          key={label}
          className="flex items-start justify-between gap-5 py-2 text-sm"
        >
          <dt className="shrink-0 text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PlaybackInfoButton({ className }: { className?: string }) {
  const setDialog = useSetAtom(playerDialogAtom);
  const song = useAtomValue(currentSongAtom);
  return (
    <Button
      size="icon"
      variant="ghost"
      className={className}
      title="Playback information"
      aria-label="Playback information"
      disabled={!song}
      onClick={() => setDialog("info")}
    >
      <AudioLines className="size-4" />
    </Button>
  );
}

export function PlaybackInfoDialog() {
  const [dialog, setDialog] = useAtom(playerDialogAtom);
  const open = dialog === "info";
  const song = useAtomValue(currentSongAtom);
  return (
    <Dialog open={open && !!song} onOpenChange={() => setDialog(null)}>
      <DialogContent
        overlayClassName="z-[80]"
        className="z-[81] max-h-[90dvh] overflow-y-auto sm:max-w-sm"
        onClick={(e) => e.stopPropagation()}
      >
        <DialogTitle>Playback information</DialogTitle>
        <DialogDescription className="truncate">
          {song?.title} · {song?.artist}
        </DialogDescription>
        {open && song && <Details song={song} />}
      </DialogContent>
    </Dialog>
  );
}

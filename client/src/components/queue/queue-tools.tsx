import { CoverImage } from "@/components/shared/cover-image";
import { QueueOptionsMenu } from "./queue-options-menu";
import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { getClient } from "@/lib/api/client";
import { invalidatePlaylistQueries } from "@/lib/api/cache-invalidation";
import { useDebounce } from "@/lib/hooks/use-debounce";
import {
  currentTimeAtom,
  effectivePlaybackStateAtom,
} from "@/lib/store/player";
import { effectiveSessionIdAtom } from "@/lib/store/session";
import {
  endlessAutoplayAtom,
  playAtIndexAtom,
  serverQueueStateAtom,
  type ServerQueueState,
} from "@/lib/store/server-queue";
import { formatDuration, formatQueueDuration } from "@/lib/utils/format";

type Props = { session: string; queue: ServerQueueState };

function useQueueTools(
  { session, queue }: Props,
  query = "",
  offset = 0,
  enabled = true,
) {
  return useQuery({
    queryKey: [
      "queue-tools",
      session,
      queue.source.instanceId,
      queue.currentIndex,
      queue.totalCount,
      queue.upNextCount,
      queue.isShuffled,
      query,
      offset,
    ],
    queryFn: () => getClient()!.queueTools(session, query, offset),
    enabled,
    retry: false,
    gcTime: 0,
  });
}

function QueueTime(props: Props) {
  const { data } = useQueueTools(props);
  const autoplay = useAtomValue(endlessAutoplayAtom);
  const elapsed = useAtomValue(currentTimeAtom);
  const playing = useAtomValue(effectivePlaybackStateAtom) === "playing";
  if (!data) return <span className="flex-1" />;
  const remaining = Math.max(0, data.remainingSeconds - Math.floor(elapsed));
  const now = new Date();
  const finish = new Date(now.getTime() + remaining * 1000);
  const ends = finish.toLocaleString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(finish.toDateString() === now.toDateString()
      ? {}
      : { month: "short", day: "numeric" }),
  });
  return (
    <div className="min-w-0 flex-1 text-xs tabular-nums text-muted-foreground [&>div]:truncate">
      <div>
        {formatQueueDuration(remaining)} left
        {playing && !autoplay && props.queue.repeatMode === "off" && (
          <> · Ends {ends}</>
        )}
      </div>
      {props.queue.upNextCount > 0 && (
        <div>Up next · {formatQueueDuration(data.upNextSeconds)}</div>
      )}
    </div>
  );
}

type QueueNavigation = {
  onJump: () => void;
  onReveal: (position: number) => void;
};

function QueueSearch(props: Props & QueueNavigation & { close: () => void }) {
  const [input, setInput] = useState("");
  const [offset, setOffset] = useState(0);
  const query = useDebounce(input.trim(), 250);
  const { data, isError, refetch } = useQueueTools(
    props,
    query,
    offset,
    !!query,
  );
  const play = useSetAtom(playAtIndexAtom);
  return (
    <>
      <DialogTitle>Search queue</DialogTitle>
      <DialogDescription>
        Search all {props.queue.totalCount} tracks by title, artist or album.
        Select a row to show it in the queue, or its cover to play.
      </DialogDescription>
      <Input
        aria-label="Search queue"
        placeholder="Title, artist or album"
        value={input}
        onChange={(event) => {
          setInput(event.target.value);
          setOffset(0);
        }}
      />
      {input.trim() &&
        (query !== input.trim() ? null : isError ? (
          <Button variant="outline" onClick={() => refetch()}>
            Search failed. Retry
          </Button>
        ) : !data ? (
          <p>Searching…</p>
        ) : data.matchCount === 0 ? (
          <p>No matching tracks</p>
        ) : (
          <>
            <div key={offset} className="max-h-[42dvh] overflow-y-auto">
              {data.matches.map((match) => (
                <div
                  key={match.position}
                  className="flex items-center gap-2 rounded-lg px-2 hover:bg-muted/50 focus-within:bg-muted/50"
                >
                  <button
                    type="button"
                    className="group/cover relative shrink-0 rounded focus-visible:ring-2 focus-visible:ring-primary"
                    aria-label={`Play ${match.title} at position ${match.position + 1}`}
                    onClick={() => {
                      props.close();
                      void play(match.position);
                    }}
                  >
                    <CoverImage
                      src={
                        match.coverArt
                          ? getClient()?.getCoverArtUrl(match.coverArt, "small")
                          : undefined
                      }
                      colorSeed={match.album ?? match.title}
                      alt=""
                      type="song"
                      size="sm"
                    />
                    <span className="absolute inset-0 flex items-center justify-center rounded bg-black/40 opacity-0 transition-opacity group-hover/cover:opacity-100 group-focus-visible/cover:opacity-100 group-active/cover:opacity-100">
                      <Play className="size-4 text-white" />
                    </span>
                  </button>
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left rounded focus-visible:ring-2 focus-visible:ring-primary"
                    aria-label={`Show ${match.title} at position ${match.position + 1} in queue`}
                    onClick={() => {
                      props.close();
                      props.onReveal(match.position);
                    }}
                  >
                    <span className="min-w-0 flex-1">
                      <span
                        className={
                          match.position === props.queue.currentIndex
                            ? "block truncate text-sm font-medium text-primary"
                            : "block truncate text-sm font-medium"
                        }
                      >
                        {match.title}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {[match.artist, match.album]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className="text-right text-xs tabular-nums text-muted-foreground">
                      #{match.position + 1}
                      {match.duration != null && (
                        <span className="block">
                          {formatDuration(match.duration)}
                        </span>
                      )}
                    </span>
                  </button>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between text-xs">
              <Button
                size="sm"
                variant="outline"
                disabled={!offset}
                onClick={() => setOffset(offset - 25)}
              >
                Previous
              </Button>
              {offset + 1}–{offset + data.matches.length} of {data.matchCount}
              <Button
                size="sm"
                variant="outline"
                disabled={offset + data.matches.length >= data.matchCount}
                onClick={() => setOffset(offset + data.matches.length)}
              >
                Next
              </Button>
            </div>
          </>
        ))}
    </>
  );
}

function SaveQueue({ queue, session, close }: Props & { close: () => void }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"entire" | "remaining" | "upNext">(
    "entire",
  );
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      getClient()!.saveQueuePlaylist(session, name.trim(), scope),
    onSuccess: (result) => {
      invalidatePlaylistQueries(cache);
      close();
      toast.success(
        `Saved ${result.matchedCount} ${result.matchedCount === 1 ? "track" : "tracks"} to “${name.trim()}”`,
      );
    },
  });
  const options = [
    ["entire", "Entire queue", queue.totalCount],
    [
      "remaining",
      "Current track to end",
      queue.totalCount - queue.currentIndex,
    ],
    ["upNext", "Up next only", queue.upNextCount],
  ] as const;
  return (
    <>
      <DialogTitle>Save queue as playlist</DialogTitle>
      <DialogDescription>
        Keep the current playback order, including repeated tracks.
      </DialogDescription>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!save.isPending && name.trim()) save.mutate();
        }}
      >
        <Input
          aria-label="Playlist name"
          disabled={save.isPending}
          placeholder="Playlist name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <fieldset className="grid gap-2">
          {options.map(([value, label, count]) => (
            <label
              key={value}
              className="flex items-center gap-3 text-sm has-disabled:opacity-50"
            >
              <input
                type="radio"
                name="scope"
                checked={scope === value}
                disabled={!count || save.isPending}
                onChange={() => setScope(value)}
              />
              {label}
              <span className="ml-auto tabular-nums">{count}</span>
            </label>
          ))}
        </fieldset>
        {save.isError && (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t save this selection. Check the queue and try again.
          </p>
        )}
        <Button
          disabled={
            !name.trim() ||
            save.isPending ||
            (scope === "upNext" && !queue.upNextCount)
          }
        >
          {save.isPending ? "Saving…" : "Save playlist"}
        </Button>
      </form>
    </>
  );
}

export function QueueTools({ onJump, onReveal }: QueueNavigation) {
  const session = useAtomValue(effectiveSessionIdAtom);
  const queue = useAtomValue(serverQueueStateAtom);
  if (!session || !queue?.totalCount) return <QueueOptionsMenu />;
  return (
    <Tools
      onJump={onJump}
      onReveal={onReveal}
      key={session + queue.source.instanceId}
      session={session}
      queue={queue}
    />
  );
}

function Tools(props: Props & QueueNavigation) {
  const [mode, setMode] = useState<"search" | "save" | null>(null);
  const close = () => setMode(null);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1 pl-3">
      <QueueTime {...props} />
      <Button
        size="icon"
        variant="ghost"
        className="size-8"
        aria-label="Search queue"
        title="Search queue"
        onClick={() => setMode("search")}
      >
        <Search />
      </Button>
      <QueueOptionsMenu onJump={props.onJump} onSave={() => setMode("save")} />
      <Dialog
        open={mode !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          overlayClassName="z-[80]"
          className="z-[81] sm:max-w-md"
          onClick={(e) => e.stopPropagation()}
        >
          {mode === "search" ? (
            <QueueSearch {...props} close={close} />
          ) : (
            <SaveQueue {...props} close={close} />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

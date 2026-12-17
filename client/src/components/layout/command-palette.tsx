import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Disc, Mic, Play, Search, Zap } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Command,
  CommandInput,
  CommandGroup,
  CommandList,
  CommandItem,
} from "@/components/ui/command";
import { getClient } from "@/lib/api/client";
import {
  useAudioEngine,
  useRepeatMode,
  useShuffle,
  useVolumeControl,
} from "@/lib/audio/hooks";
import { useDebounce } from "@/lib/hooks/use-debounce";
import { isOfflineModeAtom } from "@/lib/store/offline";
import { effectivePlaybackStateAtom } from "@/lib/store/player";
import { currentSongAtom, startQueueAtom } from "@/lib/store/server-queue";
import {
  commandPaletteOpenAtom,
  queuePanelOpenAtom,
  fullscreenPlayerOpenAtom,
} from "@/lib/store/ui";

const destinations: [string, string][] = [
  ["Home", "/"],
  ["Search", "/search"],
  ["Albums", "/library/albums"],
  ["Artists", "/library/artists"],
  ["Songs", "/library/songs"],
  ["Genres", "/library/genres"],
  ["Files", "/library/files"],
  ["Playlists", "/playlists"],
  ["Favorites", "/favorites"],
  ["History", "/history"],
  ["Settings", "/settings"],
];

export function CommandPalette() {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useAtom(commandPaletteOpenAtom);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        onOpenAutoFocus={() => {
          returnFocus.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (returnFocus.current?.isConnected)
            returnFocus.current.focus({ preventScroll: true });
        }}
        overlayClassName="z-[90]"
        className="z-[91] gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <DialogDescription className="sr-only">
          Search music, navigate, or control playback.
        </DialogDescription>
        <PaletteContents close={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function PaletteContents({ close }: { close: () => void }) {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const query = input.trim();
  const debounced = useDebounce(query, 200);
  const offline = useAtomValue(isOfflineModeAtom);
  const song = useAtomValue(currentSongAtom);
  const playing = useAtomValue(effectivePlaybackStateAtom) === "playing";
  const { togglePlayPause, previous, next } = useAudioEngine();
  const { toggleMute, isMuted } = useVolumeControl();
  const { toggleShuffle, isShuffled } = useShuffle();
  const { cycleRepeatMode } = useRepeatMode();
  const startQueue = useSetAtom(startQueueAtom);
  const [queueOpen, setQueueOpen] = useAtom(queuePanelOpenAtom);
  const setFullscreen = useSetAtom(fullscreenPlayerOpenAtom);
  const search = query.length >= 2 && !offline;
  const ready = search && query === debounced;
  const results = useQuery({
    queryKey: ["palette", debounced],
    queryFn: async () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      return (
        await client.search3({
          query: debounced,
          artistCount: 3,
          albumCount: 3,
          songCount: 5,
        })
      ).searchResult3;
    },
    enabled: ready,
    retry: false,
    gcTime: 30000,
  });
  const music = ready ? results.data : undefined;
  const actions: [string, () => void][] = [
    [queueOpen ? "Close queue" : "Open queue", () => setQueueOpen(!queueOpen)],
    [isMuted ? "Unmute" : "Mute", toggleMute],
  ];
  if (song)
    actions.push(
      [playing ? "Pause" : "Play", togglePlayPause],
      ["Next track", next],
      ["Previous track", previous],
      [isShuffled ? "Disable shuffle" : "Enable shuffle", toggleShuffle],
      ["Cycle repeat mode", cycleRepeatMode],
      ["Open fullscreen player", () => setFullscreen(true)],
    );
  const matches = ([name]: [string, unknown]) =>
    name.toLowerCase().includes(query.toLowerCase());
  const run = (action: () => void) => {
    close();
    action();
  };
  const go = (path: string) =>
    run(() => {
      setFullscreen(false);
      navigate(path);
    });
  const links = destinations.filter(matches);
  const commands = actions.filter(matches);
  let status = "";
  if (search) {
    if (!ready || results.isPending) status = "Searching…";
    else if (results.isError) status = "Music search unavailable";
    else if (
      !music?.song?.length &&
      !music?.album?.length &&
      !music?.artist?.length
    )
      status = "No music found";
  } else if (!commands.length && !links.length) {
    status = offline
      ? "Music search is offline"
      : "Type at least two characters to search music";
  }
  return (
    <Command
      label="Command palette"
      loop
      shouldFilter={false}
      vimBindings={false}
    >
      <CommandInput
        className="h-12 pr-8"
        placeholder="Search music, pages and actions…"
        value={input}
        onValueChange={setInput}
      />
      <CommandList className="max-h-[min(55dvh,28rem)] p-1">
        {commands.length > 0 && (
          <CommandGroup heading="Actions">
            {commands.map(([name, action]) => (
              <CommandItem key={name} value={name} onSelect={() => run(action)}>
                <Zap />
                {name}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {links.length > 0 && (
          <CommandGroup heading="Go to">
            {links.map(([name, path]) => (
              <CommandItem key={path} value={path} onSelect={() => go(path)}>
                <ArrowRight />
                {name}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {search && (
          <CommandGroup heading="Music">
            <CommandItem
              value="full-search"
              onSelect={() => go("/search?q=" + encodeURIComponent(query))}
            >
              <Search />
              <span className="truncate">Search all music for “{query}”</span>
            </CommandItem>
            {music?.song?.map((track, index) => (
              <CommandItem
                key={track.id}
                value={"song-" + track.id}
                onSelect={() =>
                  run(
                    () =>
                      void startQueue({
                        sourceType: "search",
                        sourceName: "Search: " + query,
                        filters: { query },
                        startSongId: track.id,
                        startIndex: index,
                      }),
                  )
                }
              >
                <Play />
                <span className="truncate">
                  Play {track.title} · {track.artist}
                </span>
              </CommandItem>
            ))}
            {music?.album?.map((album) => (
              <CommandItem
                key={album.id}
                value={"album-" + album.id}
                onSelect={() =>
                  go(
                    "/library/albums/details?id=" +
                      encodeURIComponent(album.id),
                  )
                }
              >
                <Disc />
                <span className="truncate">
                  {album.name} · {album.artist}
                </span>
              </CommandItem>
            ))}
            {music?.artist?.map((artist) => (
              <CommandItem
                key={artist.id}
                value={"artist-" + artist.id}
                onSelect={() =>
                  go(
                    "/library/artists/details?id=" +
                      encodeURIComponent(artist.id),
                  )
                }
              >
                <Mic />
                <span className="truncate">{artist.name}</span>
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        <div
          role="status"
          className="text-sm text-muted-foreground text-center empty:hidden py-2"
        >
          {status}
        </div>
      </CommandList>
      <div className="border-t px-3 py-2 text-xs text-muted-foreground">
        ↑ ↓ Move · Enter Select · Esc Close
      </div>
    </Command>
  );
}

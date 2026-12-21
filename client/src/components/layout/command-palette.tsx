import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ListMusic,
  Maximize,
  Pause,
  Play,
  Repeat,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  ThumbsUp,
  Undo2,
  Volume2,
  VolumeX,
  type LucideIcon,
} from "lucide-react";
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
import { CoverImage } from "@/components/shared/cover-image";
import { useSongLike } from "@/lib/store/likes";
import { getQueueSourceHref, getSongRadioHref } from "@/lib/utils/source-links";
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

function ResultArt({
  type,
  name,
  data,
}: {
  type: "artist" | "album" | "song";
  name: string;
  data: string | null;
}) {
  return (
    <span aria-hidden="true" className="shrink-0">
      <CoverImage
        type={type}
        alt=""
        colorSeed={name}
        inlineData={data}
        size="sm"
        className={
          type === "artist" ? "h-6 w-6 rounded-full" : "h-6 w-6 rounded-sm"
        }
      />
    </span>
  );
}

function PaletteContents({ close }: { close: () => void }) {
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const commandsOnly = input.trimStart().startsWith(">");
  const query = commandsOnly ? input.trim().slice(1).trim() : input.trim();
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
  const search = !commandsOnly && query.length >= 2 && !offline;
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
          inlineImages: "small",
        })
      ).searchResult3;
    },
    enabled: ready,
    retry: false,
    gcTime: 30000,
  });
  const music = ready ? results.data : undefined;
  const { recentlyLiked, toggleLike } = useSongLike(song);
  const actions: [string, LucideIcon, () => void][] = [
    [
      queueOpen ? "Close queue" : "Open queue",
      ListMusic,
      () => setQueueOpen(!queueOpen),
    ],
    [isMuted ? "Unmute" : "Mute", isMuted ? Volume2 : VolumeX, toggleMute],
  ];
  const pages = [...destinations];
  if (song) {
    actions.push(
      [playing ? "Pause" : "Play", playing ? Pause : Play, togglePlayPause],
      ["Next track", SkipForward, next],
      ["Previous track", SkipBack, previous],
      [
        isShuffled ? "Disable shuffle" : "Enable shuffle",
        Shuffle,
        toggleShuffle,
      ],
      ["Cycle repeat mode", Repeat, cycleRepeatMode],
      ["Open fullscreen player", Maximize, () => setFullscreen(true)],
    );
    if (!offline) {
      actions.push([
        recentlyLiked ? "Undo like on current song" : "Like current song",
        recentlyLiked ? Undo2 : ThumbsUp,
        toggleLike,
      ]);
      const album = getQueueSourceHref({ type: "album", id: song.albumId });
      const artist = getQueueSourceHref({ type: "artist", id: song.artistId });
      if (album) pages.push(["Current album", album]);
      if (artist) pages.push(["Current artist", artist]);
      pages.push(["Radio from current song", getSongRadioHref(song.id)]);
    }
  }
  const terms = query.toLowerCase().split(/\s+/);
  const matches = ([name]: [string, ...unknown[]]) =>
    terms.every((term) => name.toLowerCase().includes(term));
  const run = (action: () => void) => {
    close();
    action();
  };
  const go = (path: string) =>
    run(() => {
      setFullscreen(false);
      navigate(path);
    });
  const links = pages.filter(matches);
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
    status = commandsOnly
      ? "No matching commands"
      : offline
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
            {commands.map(([name, Icon, action]) => (
              <CommandItem key={name} value={name} onSelect={() => run(action)}>
                <Icon />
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
                <ResultArt
                  type="song"
                  name={track.title}
                  data={track.coverArtData}
                />
                <span className="truncate">
                  Play {track.title} · {track.artist}
                </span>
                <span
                  aria-hidden="true"
                  className="ml-auto shrink-0 text-xs text-muted-foreground"
                >
                  Song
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
                <ResultArt
                  type="album"
                  name={album.name}
                  data={album.coverArtData}
                />
                <span className="truncate">
                  {album.name} · {album.artist}
                </span>
                <span
                  aria-hidden="true"
                  className="ml-auto shrink-0 text-xs text-muted-foreground"
                >
                  Album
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
                <ResultArt
                  type="artist"
                  name={artist.name}
                  data={artist.coverArtData}
                />
                <span className="truncate">{artist.name}</span>
                <span
                  aria-hidden="true"
                  className="ml-auto shrink-0 text-xs text-muted-foreground"
                >
                  Artist
                </span>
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
        ↑ ↓ Move · Enter Select · Esc Close · &gt; Commands only
      </div>
    </Command>
  );
}

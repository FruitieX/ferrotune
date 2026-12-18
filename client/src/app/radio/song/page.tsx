import { useParams, useSearchParams } from "react-router-dom";
import { Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSetAtom, useAtom } from "jotai";
import { Radio, CircleHelp } from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { getClient } from "@/lib/api/client";
import { startQueueAtom, endlessAutoplayAtom } from "@/lib/store/server-queue";
import { DetailHeader } from "@/components/shared/detail-header";
import { ActionBar } from "@/components/shared/action-bar";
import { EmptyState } from "@/components/shared/empty-state";
import { SongListHeader } from "@/components/shared/song-list-header";
import { VirtualizedList } from "@/components/shared/virtualized-grid";
import { SongRow, SongRowSkeleton } from "@/components/browse/song-row";
import { formatTotalDuration } from "@/lib/utils/format";
import type { Song } from "@/lib/api/types";
import type { ColumnVisibility } from "@/lib/store/ui";

import { mixes } from "@/components/shared/daily-mixes";
import { useDebounce } from "@/lib/hooks/use-debounce";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
const RADIO_COLUMN_VISIBILITY: ColumnVisibility = {
  trackNumber: true,
  artist: true,
  album: true,
  duration: true,
  playCount: false,
  playStarts: false,
  listeningTime: false,
  likes: false,
  year: false,
  dateAdded: false,
  lastPlayed: false,
  starred: false,
  genre: false,
  bitRate: false,
  format: false,
  rating: false,
};

function SongRadioPageContent() {
  const [searchParams] = useSearchParams();
  const seedSongId = searchParams.get("id");
  const startQueue = useSetAtom(startQueueAtom);
  const { isReady, isLoading: authLoading } = useAuth({
    redirectToLogin: true,
  });

  const { kind } = useParams();
  const sourceType =
    kind === "artist"
      ? "artistRadio"
      : kind === "album"
        ? "albumRadio"
        : kind === "daily"
          ? "dailyRadio"
          : "songRadio";
  const mix =
    kind === "daily" ? mixes.find((m) => m.id === seedSongId) : undefined;
  const [auto, setAuto] = useAtom(endlessAutoplayAtom);
  const [level, setLevel] = useState(mix?.familiarity ?? 50);
  const familiarity = useDebounce(level, 250);
  const preview = useQuery({
    queryKey: ["radio", sourceType, seedSongId, familiarity],
    queryFn: () => getClient()!.radio(sourceType, seedSongId!, familiarity),
    enabled: isReady && !!seedSongId,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const matches = level === familiarity ? (preview.data?.matches ?? []) : [];
  const radioSongs = matches.map((m) => m.song as Song);
  const seedSong = radioSongs[0];
  const radioName =
    mix?.title ??
    searchParams.get("name") ??
    (sourceType === "songRadio" && seedSong
      ? seedSong.title + " Radio"
      : sourceType === "albumRadio"
        ? (seedSong?.album ?? "Album") + " Radio"
        : sourceType === "artistRadio"
          ? (seedSong?.artist ?? "Artist") + " Radio"
          : "Song Radio");
  const totalDuration = radioSongs.reduce(
    (sum, song) => sum + song.duration,
    0,
  );
  const isLoading = authLoading || preview.isLoading || level !== familiarity;
  const coverUrl = seedSong?.coverArt
    ? getClient()?.getCoverArtUrl(seedSong.coverArt, "medium")
    : null;

  const playRadio = (startIndex = 0, shuffle = false, startSongId?: string) => {
    if (!seedSongId || !seedSong || isLoading) {
      return;
    }

    startQueue({
      sourceType,
      sourceId: seedSongId,
      filters: { familiarity },
      sourceName: radioName,
      songIds: radioSongs.map((song) => song.id),
      startIndex,
      startSongId,
      shuffle,
    });
  };

  if (!isLoading && !seedSongId) {
    return (
      <div className="px-4 lg:px-6 py-8">
        <EmptyState
          icon={Radio}
          title="Missing radio seed"
          description="Open Song Radio from a song or Continue Listening to load a radio session."
        />
      </div>
    );
  }

  return (
    <>
      <DetailHeader
        showBackButton
        icon={Radio}
        coverUrl={coverUrl}
        fullSizeCoverUrl={coverUrl}
        coverType="song"
        colorSeed={radioName}
        label="Radio"
        title={radioName}
        subtitle={
          !isLoading &&
          radioSongs.length > 0 &&
          `${radioSongs.length} songs • ${formatTotalDuration(totalDuration)}`
        }
        metadata={
          !isLoading && seedSong && kind === "song" ? (
            <span className="text-sm text-muted-foreground">
              Based on {seedSong.title} by {seedSong.artist}
            </span>
          ) : undefined
        }
        isLoading={isLoading}
      />

      <div className="flex flex-wrap items-center justify-between gap-4 px-4 lg:px-6 pt-3">
        <label className="grid gap-1 w-72 max-w-full text-sm">
          Familiarity · {level}%
          <input
            type="range"
            min="0"
            max="100"
            aria-label="Familiarity"
            value={level}
            className="accent-primary"
            onChange={(event) => setLevel(Number(event.target.value))}
          />
          <span className="flex justify-between text-xs text-muted-foreground">
            <span>Discover</span>
            <span>Familiar</span>
          </span>
        </label>
        <label className="flex items-center gap-3 text-sm">
          <Switch
            checked={auto}
            onCheckedChange={setAuto}
            aria-label="Endless autoplay"
          />
          <span>
            Endless autoplay
            <span className="block text-xs text-muted-foreground">
              Keep playing after any queue ends
            </span>
          </span>
        </label>
      </div>
      <ActionBar
        onPlayAll={() => playRadio(0, false, seedSong?.id)}
        onShuffle={() => playRadio(0, true, seedSong?.id)}
        disablePlay={isLoading || radioSongs.length === 0}
      />

      <div className="px-4 lg:px-6 py-4">
        {radioSongs.length > 0 ? (
          <>
            <SongListHeader
              columnVisibility={RADIO_COLUMN_VISIBILITY}
              showIndex
              showCover
            />
            <VirtualizedList
              items={radioSongs}
              renderItem={(song, index) => (
                <div className="flex items-center">
                  <div className="min-w-0 flex-1">
                    <SongRow
                      song={song}
                      index={index}
                      showCover
                      showArtist
                      showAlbum
                      showDuration
                      queueSongs={radioSongs}
                      queueSource={{
                        type: sourceType,
                        id: seedSongId ?? undefined,
                        filters: { familiarity },
                        name: radioName,
                      }}
                    />
                  </div>
                  <Dialog>
                    <DialogTrigger asChild>
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Why this song?"
                        aria-label={"Why this song? " + song.title}
                      >
                        <CircleHelp className="size-4" />
                      </Button>
                    </DialogTrigger>
                    <DialogContent>
                      <DialogTitle>Why this song?</DialogTitle>
                      <DialogDescription>
                        {song.title} · {song.artist}
                      </DialogDescription>
                      <ul className="list-disc pl-5">
                        {matches[index].reasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </DialogContent>
                  </Dialog>
                </div>
              )}
              renderSkeleton={() => <SongRowSkeleton showCover showIndex />}
              getItemKey={(song) => song.id}
              estimateItemHeight={56}
            />
          </>
        ) : !isLoading ? (
          <EmptyState
            icon={Radio}
            title={
              preview.isError ? "Couldn’t load radio" : "No eligible songs"
            }
            description="Check your library and exclusions or try another mix."
            action={
              <Button onClick={() => void preview.refetch()}>Try again</Button>
            }
          />
        ) : null}
      </div>

      <div className="h-24" />
    </>
  );
}

export default function SongRadioPage() {
  const [params] = useSearchParams();
  const { kind } = useParams();
  return (
    <Suspense>
      <SongRadioPageContent key={kind + ":" + params.get("id")} />
    </Suspense>
  );
}

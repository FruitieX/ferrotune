import { useParams, useSearchParams } from "react-router-dom";
import { Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSetAtom } from "jotai";
import { Radio } from "lucide-react";
import { useAuth } from "@/lib/hooks/use-auth";
import { getClient } from "@/lib/api/client";
import { startQueueAtom } from "@/lib/store/server-queue";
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
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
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
  const [explanation, setExplanation] = useState<
    (typeof matches)[number] | null
  >(null);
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
      </div>
      <Dialog
        open={!!explanation}
        onOpenChange={(open) => {
          if (!open) setExplanation(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Why this song?</DialogTitle>
          <DialogDescription>
            {explanation?.song.title} · {explanation?.song.artist}
          </DialogDescription>
          <ul className="list-disc pl-5">
            {explanation?.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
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
                <SongRow
                  song={song}
                  onExplain={
                    matches[index].reasons.length
                      ? () => setExplanation(matches[index])
                      : undefined
                  }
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

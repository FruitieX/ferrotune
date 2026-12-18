import { Navigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue, useSetAtom } from "jotai";
import { useAuth } from "@/lib/hooks/use-auth";
import { accountKey, serverConnectionAtom } from "@/lib/store/auth";
import { startQueueAtom } from "@/lib/store/server-queue";
import { getClient } from "@/lib/api/client";
import { REDISCOVER_SECTIONS } from "@/lib/utils/home-sections";
import { DetailHeader } from "@/components/shared/detail-header";
import { ActionBar } from "@/components/shared/action-bar";
import { EmptyState } from "@/components/shared/empty-state";
import { SongRow } from "@/components/browse/song-row";
import { AlbumCardCompact } from "@/components/browse/album-card";
import { Button } from "@/components/ui/button";

export default function RediscoverPage() {
  const { kind = "" } = useParams();
  const section = REDISCOVER_SECTIONS.find((s) => s.kind === kind);
  const { isReady } = useAuth({ redirectToLogin: true });
  const connection = useAtomValue(serverConnectionAtom);
  const startQueue = useSetAtom(startQueueAtom);
  const query = useQuery({
    queryKey: [
      "home-rediscover",
      connection ? accountKey(connection) : null,
      [kind],
    ],
    queryFn: () => getClient()!.rediscover([kind]),
    enabled: isReady && !!section,
  });
  if (!section) return <Navigate to="/" replace />;
  const data = query.data?.sections[0];
  const hasItems = !!(data?.songs.length || data?.albums.length);
  const play = (shuffle: boolean) =>
    startQueue({
      sourceType: "rediscover",
      sourceId: kind,
      sourceName: section.label,
      startIndex: 0,
      shuffle,
    });
  return (
    <div className="min-h-dvh">
      <DetailHeader
        icon={section.icon}
        label="Rediscover"
        title={section.label}
        subtitle={section.description}
      />
      <ActionBar
        onPlayAll={() => play(false)}
        onShuffle={() => play(true)}
        disablePlay={!hasItems}
      />
      <div className="px-4 lg:px-6 py-4">
        {query.isPending ? (
          <p role="status">Loading…</p>
        ) : query.isError ? (
          <EmptyState
            title="Couldn’t load this section"
            action={<Button onClick={() => query.refetch()}>Retry</Button>}
          />
        ) : !hasItems ? (
          <EmptyState
            icon={section.icon}
            title="No matches yet"
            description={section.description}
          />
        ) : null}
        {data?.albums.map((album, index) => (
          <AlbumCardCompact
            key={album.id}
            album={album}
            index={index}
            onPlay={(id) =>
              startQueue({
                sourceType: "album",
                sourceId: id,
                sourceName: album.name,
                startIndex: 0,
                shuffle: false,
              })
            }
          />
        ))}
        {data?.songs.map((song, index) => (
          <SongRow
            key={song.id}
            song={song}
            index={index}
            songIndex={index}
            showCover
            showArtist
            showAlbum
            showDuration
            queueSource={{ type: "rediscover", id: kind, name: section.label }}
          />
        ))}
      </div>
    </div>
  );
}

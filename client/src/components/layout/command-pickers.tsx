import { useSetAtom } from "jotai";
import { useQuery } from "@tanstack/react-query";
import { Monitor, Shuffle } from "lucide-react";
import {
  CommandEmpty,
  CommandGroup,
  CommandItem,
} from "@/components/ui/command";
import { getClient } from "@/lib/api/client";
import { startQueueAtom } from "@/lib/store/server-queue";
import { usePlaybackTransfer } from "./account-menu-items";

type CloseProps = { close: () => void };

export function PlaylistChoices({ close }: CloseProps) {
  const startQueue = useSetAtom(startQueueAtom);
  const playlists = useQuery({
    queryKey: ["playlistBrowse", "palette"],
    queryFn: () => {
      const client = getClient();
      if (!client) throw new Error("Not connected");
      return client.browsePlaylists({
        recursive: true,
        sort: "name",
        sortDir: "asc",
      });
    },
    retry: false,
    gcTime: 0,
  });
  if (playlists.isPending || playlists.isError)
    return (
      <p role="status" className="p-3 text-sm">
        {playlists.isPending ? "Loading playlists…" : "Couldn’t load playlists"}
      </p>
    );
  return (
    <>
      <CommandEmpty>No matching playlists</CommandEmpty>
      <CommandGroup heading="Shuffle playlist">
        {playlists.data.items.map(({ playlist, smartPlaylist }) => {
          const item = playlist ?? smartPlaylist;
          if (!item) return null;
          const sourceType = playlist ? "playlist" : "smartPlaylist";
          const key = sourceType + "-" + item.id;
          return (
            <CommandItem
              key={key}
              value={key}
              keywords={[item.name]}
              disabled={playlist?.songCount === 0}
              onSelect={() => {
                close();
                void startQueue({
                  sourceType,
                  sourceId: item.id,
                  sourceName: item.name,
                  shuffle: true,
                });
              }}
            >
              <Shuffle />
              <span className="truncate">{item.name}</span>
              {smartPlaylist && <span className="ml-auto text-xs">Smart</span>}
            </CommandItem>
          );
        })}
      </CommandGroup>
    </>
  );
}

export function DeviceChoices({ close }: CloseProps) {
  const { connectedClients, ownerClientId, myClientId, transferToClient } =
    usePlaybackTransfer();
  return (
    <>
      <p className="p-3 text-xs text-muted-foreground">
        Playback moves to the selected device at the current position. This
        cancels the sleep timer.
      </p>
      <CommandEmpty>No other matching devices</CommandEmpty>
      <CommandGroup heading="Transfer playback">
        {connectedClients
          .filter((client) => client.clientId !== ownerClientId)
          .map((client) => {
            const label = client.deviceLabel ?? client.networkLabel;
            const name = [
              client.displayName,
              client.clientId === myClientId && "(this tab)",
              label,
              client.isIdle && "Idle",
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <CommandItem
                key={client.clientId}
                value={client.clientId}
                keywords={[name]}
                onSelect={() => {
                  close();
                  void transferToClient(client.clientId, client.clientName);
                }}
              >
                <Monitor />
                {name}
              </CommandItem>
            );
          })}
      </CommandGroup>
    </>
  );
}

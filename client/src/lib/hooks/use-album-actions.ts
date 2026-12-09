import { useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { toast } from "sonner";
import { startQueueAtom, addToQueueAtom } from "@/lib/store/server-queue";
import { disabledSongsAtom } from "@/lib/store/disabled-songs";
import { getClient } from "@/lib/api/client";
import { useStar } from "./use-star";
import {
  hapticConfirm,
  hapticDouble,
  hapticSelection,
} from "@/lib/utils/haptic";
import type { Album } from "@/lib/api/types";

type AlbumLike = Omit<Album, "played"> & { played?: string | null };

interface UseAlbumActionsReturn {
  // Star state
  isStarred: boolean;
  toggleStar: () => Promise<void>;

  // Playback actions
  handlePlay: () => void;
  handleShuffle: () => void;
  handlePlayNext: () => Promise<void>;
  handleAddToQueue: () => Promise<void>;

  // Playlist actions
  handleAddToPlaylist: () => Promise<void>;
  addToPlaylistOpen: boolean;
  setAddToPlaylistOpen: (open: boolean) => void;
  albumSongIds: string[] | null;

  // Details dialog
  detailsOpen: boolean;
  setDetailsOpen: (open: boolean) => void;
}

/**
 * Hook encapsulating all album context menu actions.
 * Eliminates duplication between AlbumContextMenu and AlbumDropdownMenu.
 */
export function useAlbumActions(album: AlbumLike): UseAlbumActionsReturn {
  const startQueue = useSetAtom(startQueueAtom);
  const addToQueue = useSetAtom(addToQueueAtom);
  const disabledSongs = useAtomValue(disabledSongsAtom);

  const [addToPlaylistOpen, setAddToPlaylistOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [albumSongIds, setAlbumSongIds] = useState<string[] | null>(null);

  const { isStarred, toggleStar } = useStar({
    itemType: "album",
    itemId: album.id,
    itemName: album.name,
    initialStarred: !!album.starred,
  });

  const fetchSongIds = async (): Promise<string[] | null> => {
    const client = getClient();
    if (!client) return null;
    try {
      const response = await client.getSourceSongIds([
        { sourceType: "album", sourceId: album.id },
      ]);
      return response.ids;
    } catch (error) {
      console.error("Failed to fetch album song IDs:", error);
      return null;
    }
  };

  const handlePlay = () => {
    hapticConfirm();
    startQueue({
      sourceType: "album",
      sourceId: album.id,
      sourceName: album.name,
      startIndex: 0,
      shuffle: false,
    });
    toast.success(`Playing "${album.name}"`);
  };

  const handleShuffle = () => {
    hapticDouble();
    startQueue({
      sourceType: "album",
      sourceId: album.id,
      sourceName: album.name,
      startIndex: 0,
      shuffle: true,
    });
    toast.success(`Shuffling "${album.name}"`);
  };

  const handlePlayNext = async () => {
    const result = await addToQueue({
      sourceType: "album",
      sourceId: album.id,
      sourceName: album.name,
      position: "next",
    });
    if (result.success && result.addedCount > 0) {
      hapticSelection();
      toast.success(`Added "${album.name}" to play next`);
    } else {
      toast.error("No songs in this album");
    }
  };

  const handleAddToQueue = async () => {
    const result = await addToQueue({
      sourceType: "album",
      sourceId: album.id,
      sourceName: album.name,
      position: "end",
    });
    if (result.success && result.addedCount > 0) {
      hapticSelection();
      toast.success(`Added "${album.name}" to queue`);
    } else {
      toast.error("No songs in this album");
    }
  };

  const handleAddToPlaylist = async () => {
    const songIds = await fetchSongIds();
    if (songIds && songIds.length > 0) {
      // Filter out disabled songs when adding album to playlist
      const enabledSongIds = songIds.filter((id) => !disabledSongs.has(id));
      if (enabledSongIds.length > 0) {
        setAlbumSongIds(enabledSongIds);
        setAddToPlaylistOpen(true);
      } else {
        toast.error("All songs in this album are disabled");
      }
    } else {
      toast.error("No songs in this album");
    }
  };

  return {
    isStarred,
    toggleStar,
    handlePlay,
    handleShuffle,
    handlePlayNext,
    handleAddToQueue,
    handleAddToPlaylist,
    addToPlaylistOpen,
    setAddToPlaylistOpen,
    albumSongIds,
    detailsOpen,
    setDetailsOpen,
  };
}

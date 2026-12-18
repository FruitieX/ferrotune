import type { PlaylistFoldersResponse } from "../generated/PlaylistFoldersResponse";
import type { PlaylistBrowseResponse } from "../generated/PlaylistBrowseResponse";
import type { PlaylistFolderResponse } from "../generated/PlaylistFolderResponse";
import type { ImportPlaylistRequest } from "../generated/ImportPlaylistRequest";
import type { ImportPlaylistResponse } from "../generated/ImportPlaylistResponse";
import type { PlaylistSongsResponse } from "../generated/PlaylistSongsResponse";
import type { PlaylistMembershipRequest } from "../generated/PlaylistMembershipRequest";
import type { PlaylistMembershipResponse } from "../generated/PlaylistMembershipResponse";
import type { SmartPlaylistsResponse } from "../generated/SmartPlaylistsResponse";
import type { SmartPlaylistInfo } from "../generated/SmartPlaylistInfo";
import type { RecentPlaylistsResponse } from "../generated/RecentPlaylistsResponse";
import type { SmartPlaylistSongsResponse } from "../generated/SmartPlaylistSongsResponse";
import type { CreateSmartPlaylistRequest } from "../generated/CreateSmartPlaylistRequest";
import type { CreateSmartPlaylistResponse } from "../generated/CreateSmartPlaylistResponse";
import type { UpdateSmartPlaylistRequest } from "../generated/UpdateSmartPlaylistRequest";
import type { MaterializeSmartPlaylistResponse } from "../generated/MaterializeSmartPlaylistResponse";
import type { SongPlaylistsResponse } from "../generated/SongPlaylistsResponse";
import type { ShareableUsersResponse } from "../generated/ShareableUsersResponse";
import type { PlaylistSharesResponse } from "../generated/PlaylistSharesResponse";
import type { ShareEntry } from "../generated/ShareEntry";
import {
  defineDomain,
  buildEndpoint,
  type QueueSourceInput,
} from "../transport";

export const playlists = defineDomain({
  // Playlist endpoints
  /**
   * Get playlist folders with their full structure for tree display.
   * Returns both folder entities and playlists with their folder references.
   */
  async getPlaylistFoldersWithStructure(): Promise<PlaylistFoldersResponse> {
    return this.request<PlaylistFoldersResponse>("/api/playlist-folders");
  },

  /**
   * One folder level of the playlist browser (or every playlist with
   * `recursive`), filtered and sorted by the server.
   */
  async browsePlaylists(params: {
    folderId?: string | null;
    recursive?: boolean;
    filter?: string;
    sort?: string;
    sortDir?: "asc" | "desc";
  }): Promise<PlaylistBrowseResponse> {
    return this.request<PlaylistBrowseResponse>(
      buildEndpoint("/api/playlists/browse", {
        folderId: params.folderId || undefined,
        recursive: params.recursive || undefined,
        filter: params.filter || undefined,
        sort: params.sort,
        sortDir: params.sortDir,
      }),
    );
  },

  async createPlaylist(params: {
    name: string;
    songId?: string[];
    folderId?: string | null;
    sources?: QueueSourceInput[];
  }): Promise<ImportPlaylistResponse> {
    // Map songId[] to entries
    const entries = params.songId?.map((id) => ({ songId: id })) || [];

    // Use Ferrotune API to create playlist
    const res = await this.request<ImportPlaylistResponse>("/api/playlists", {
      method: "POST",
      body: JSON.stringify({
        name: params.name,
        entries,
        sources: params.sources ?? [],
        folderId: params.folderId ?? undefined,
      }),
    });

    return res;
  },

  async updatePlaylist(params: {
    playlistId: string;
    name?: string;
    comment?: string;
    public?: boolean;
    songIdToAdd?: string[];
    songIndexToRemove?: number[];
  }): Promise<void> {
    // 1. Metadata update
    if (
      params.name !== undefined ||
      params.comment !== undefined ||
      params.public !== undefined
    ) {
      await this.request(
        `/api/playlists/${encodeURIComponent(params.playlistId)}`,
        {
          method: "PUT",
          body: JSON.stringify({
            name: params.name,
            comment: params.comment,
            public: params.public,
          }),
        },
      );
    }

    // 2. Add songs
    if (params.songIdToAdd && params.songIdToAdd.length > 0) {
      await this.request(
        `/api/playlists/${encodeURIComponent(params.playlistId)}/songs`,
        {
          method: "POST",
          body: JSON.stringify({ songIds: params.songIdToAdd }),
        },
      );
    }

    // 3. Remove songs
    if (params.songIndexToRemove && params.songIndexToRemove.length > 0) {
      await this.request(
        `/api/playlists/${encodeURIComponent(params.playlistId)}/songs`,
        {
          method: "DELETE",
          body: JSON.stringify({ indexes: params.songIndexToRemove }),
        },
      );
    }
  },

  async deletePlaylist(id: string): Promise<void> {
    await this.request(`/api/playlists/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async getShareableUsers(): Promise<ShareableUsersResponse> {
    return this.request("/api/users/shareable");
  },

  async getPlaylistShares(playlistId: string): Promise<PlaylistSharesResponse> {
    return this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/shares`,
    );
  },

  async setPlaylistShares(
    playlistId: string,
    shares: ShareEntry[],
  ): Promise<PlaylistSharesResponse> {
    return this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/shares`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shares }),
      },
    );
  },

  async transferPlaylistOwnership(
    playlistId: string,
    newOwnerId: number,
  ): Promise<void> {
    await this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/transfer-ownership`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newOwnerId }),
      },
    );
  },

  /**
   * Get playlists that contain the specified songs.
   * Returns a map of songId -> list of playlists containing that song.
   */
  async getPlaylistsContainingSongs(
    songIds: string[],
  ): Promise<SongPlaylistsResponse> {
    if (songIds.length === 0) {
      return { playlistsBySong: {} };
    }
    const params = new URLSearchParams();
    for (const id of songIds) {
      params.append("songId", id);
    }
    return this.request<SongPlaylistsResponse>(
      `/api/playlists/containing-songs?${params.toString()}`,
    );
  },
  async importPlaylist(
    request: ImportPlaylistRequest,
  ): Promise<ImportPlaylistResponse> {
    return this.request("/api/playlists/import", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  async matchMissingEntry(
    playlistId: string,
    entryId: string,
    songId: string,
  ): Promise<void> {
    await this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/match-missing`,
      {
        method: "POST",
        body: JSON.stringify({ entryId, songId }),
      },
    );
  },

  /**
   * Unmatch a playlist entry - sets it back to missing state.
   * Only works for entries that have missing_entry_data (imported entries).
   */
  async unmatchEntry(playlistId: string, entryId: string): Promise<void> {
    await this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/unmatch`,
      {
        method: "POST",
        body: JSON.stringify({ entryId }),
      },
    );
  },

  /**
   * Batch match multiple missing playlist entries to songs in a single request.
   * Uses entry_id for stable identification of entries.
   */
  async batchMatchEntries(
    playlistId: string,
    entries: Array<{ entryId: string; songId: string }>,
  ): Promise<{ matchedCount: number; failedCount: number }> {
    return this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/batch-match`,
      {
        method: "POST",
        body: JSON.stringify({ entries }),
      },
    );
  },

  /**
   * Move a playlist entry to a new position.
   * Works for both songs and missing entries.
   */
  async movePlaylistEntry(
    playlistId: string,
    entryId: string,
    toPosition: number,
  ): Promise<void> {
    await this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/move-entry`,
      {
        method: "POST",
        body: JSON.stringify({ entryId, toPosition }),
      },
    );
  },

  /**
   * Get paginated playlist songs with interleaved missing entries.
   * This endpoint returns both matched songs and missing entries in their original
   * playlist positions, supporting filtering and sorting.
   */
  async getPlaylistSongs(
    playlistId: string,
    options?: {
      offset?: number;
      count?: number;
      sort?: string;
      sortDir?: string;
      filter?: string;
      entryType?: "song" | "missing";
      inlineImages?: "small" | "medium";
    },
  ): Promise<PlaylistSongsResponse> {
    const endpoint = buildEndpoint(
      `/api/playlists/${encodeURIComponent(playlistId)}/songs`,
      options ?? {},
    );
    return this.request(endpoint);
  },

  async syncPlaylistMembership(
    songIds: string[],
  ): Promise<PlaylistMembershipResponse> {
    const body: PlaylistMembershipRequest = { songIds };
    return this.request("/api/playlists/membership", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  // ==========================================
  // Smart Playlists (Admin API)
  // ==========================================

  /**
   * Get all smart playlists for the current user
   */
  async getSmartPlaylists(): Promise<SmartPlaylistsResponse> {
    return this.request("/api/smart-playlists");
  },

  async getRecentlyPlayedPlaylists(): Promise<RecentPlaylistsResponse> {
    return this.request("/api/playlists/recently-played");
  },

  /**
   * Get a single smart playlist by ID
   */
  async getSmartPlaylist(id: string): Promise<SmartPlaylistInfo> {
    return this.request(`/api/smart-playlists/${encodeURIComponent(id)}`);
  },

  /**
   * Create a new smart playlist
   */
  async createSmartPlaylist(
    request: CreateSmartPlaylistRequest,
  ): Promise<CreateSmartPlaylistResponse> {
    return this.request("/api/smart-playlists", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Update a smart playlist
   */
  async updateSmartPlaylist(
    id: string,
    request: UpdateSmartPlaylistRequest,
  ): Promise<void> {
    await this.request(`/api/smart-playlists/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(request),
    });
  },

  /**
   * Delete a smart playlist
   */
  async deleteSmartPlaylist(id: string): Promise<void> {
    await this.request(`/api/smart-playlists/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  /**
   * Get materialized songs from a smart playlist
   */
  async getSmartPlaylistSongs(
    id: string,
    options?: {
      offset?: number;
      count?: number;
      inlineImages?: "small" | "medium";
      filter?: string;
      sortField?: string;
      sortDirection?: "asc" | "desc";
      /** Seed from an earlier page, so random order continues across pages */
      seed?: number | null;
    },
  ): Promise<SmartPlaylistSongsResponse> {
    const params = new URLSearchParams();
    if (options?.offset !== undefined)
      params.set("offset", String(options.offset));
    if (options?.count !== undefined)
      params.set("count", String(options.count));
    if (options?.inlineImages) params.set("inlineImages", options.inlineImages);
    if (options?.filter) params.set("filter", options.filter);
    if (options?.sortField) params.set("sortField", options.sortField);
    if (options?.sortDirection)
      params.set("sortDirection", options.sortDirection);
    if (options?.seed != null) params.set("seed", String(options.seed));
    const queryStr = params.toString();
    return this.request(
      `/api/smart-playlists/${encodeURIComponent(id)}/songs${queryStr ? `?${queryStr}` : ""}`,
    );
  },

  /**
   * Materialize a smart playlist into a regular (static) playlist.
   * Creates a new playlist containing a snapshot of the songs currently matching
   * the smart playlist's rules.
   */
  async materializeSmartPlaylist(
    id: string,
    options?: {
      name?: string;
      comment?: string;
    },
  ): Promise<MaterializeSmartPlaylistResponse> {
    return this.request(
      `/api/smart-playlists/${encodeURIComponent(id)}/materialize`,
      {
        method: "POST",
        body: JSON.stringify({
          name: options?.name ?? null,
          comment: options?.comment ?? null,
        }),
      },
    );
  },

  // === Playlist Folder Management ===

  /**
   * Create a new playlist folder
   * @param name - Name for the new folder
   * @param parentId - Optional parent folder ID (null/undefined = root level)
   */
  async createPlaylistFolder(
    name: string,
    parentId?: string | null,
  ): Promise<PlaylistFolderResponse> {
    return this.request<PlaylistFolderResponse>("/api/playlist-folders", {
      method: "POST",
      body: JSON.stringify({
        name,
        parentId: parentId ?? null,
      }),
    });
  },

  /**
   * Move a playlist to a folder
   * @param playlistId - The playlist ID to move
   * @param folderId - Target folder ID (null to move to root)
   */
  async movePlaylistToFolder(
    playlistId: string,
    folderId: string | null,
  ): Promise<void> {
    await this.request(
      `/api/playlists/${encodeURIComponent(playlistId)}/move`,
      {
        method: "PATCH",
        body: JSON.stringify({ folderId }),
      },
    );
  },

  /**
   * Delete a playlist folder
   * @param folderId - The folder ID to delete
   */
  async deletePlaylistFolder(folderId: string): Promise<void> {
    await this.request(
      `/api/playlist-folders/${encodeURIComponent(folderId)}`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Update a playlist folder (rename or move to different parent)
   * @param folderId - The folder ID to update
   * @param options.name - New name for the folder
   * @param options.parentId - New parent folder ID (null to move to root, undefined to not change)
   */
  async updatePlaylistFolder(
    folderId: string,
    options: {
      name?: string;
      parentId?: string | null; // null = move to root, undefined = don't change
    },
  ): Promise<PlaylistFolderResponse> {
    // Build the request body - only include fields that are being changed
    const body: { name?: string; parentId?: string | null } = {};
    if (options.name !== undefined) {
      body.name = options.name;
    }
    if (options.parentId !== undefined) {
      // Wrap in double-option for the Rust API convention
      body.parentId = options.parentId;
    }

    return this.request<PlaylistFolderResponse>(
      `/api/playlist-folders/${encodeURIComponent(folderId)}`,
      {
        method: "PATCH",
        body: JSON.stringify(body),
      },
    );
  },

  /**
   * Move a playlist folder to a different parent folder
   */
  async movePlaylistFolder(
    folderId: string,
    targetParentId: string | null,
  ): Promise<PlaylistFolderResponse> {
    return this.updatePlaylistFolder(folderId, {
      parentId: targetParentId,
    });
  },

  // === Playlist Folder Cover Art ===

  /**
   * Upload cover art for a playlist folder (binary image data)
   */
  async uploadPlaylistFolderCover(
    folderId: string,
    file: File | Blob,
  ): Promise<void> {
    const url = this.buildAdminUrl(
      `/api/playlist-folders/${encodeURIComponent(folderId)}/cover`,
    );

    const headers = this.getAuthHeaders();

    // Send raw binary data (not FormData)
    const response = await fetch(url, {
      method: "PUT",
      headers: {
        ...headers,
        "Content-Type": file.type || "application/octet-stream",
      },
      body: file,
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(
        data.error || `Failed to upload cover art: ${response.statusText}`,
      );
    }
  },

  /**
   * Delete cover art for a playlist folder
   */
  async deletePlaylistFolderCover(folderId: string): Promise<void> {
    await this.request(
      `/api/playlist-folders/${encodeURIComponent(folderId)}/cover`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Get the URL for playlist folder cover art
   * @param folderId - The folder ID (without pf- prefix - we add it)
   * @param size - Optional size tier
   * @param cacheBuster - Optional cache buster to force browser refresh
   */
  getPlaylistFolderCoverUrl(
    folderId: string,
    size?: "small" | "medium" | "large",
    cacheBuster?: string,
  ): string {
    // Use pf- prefix for playlist folder cover art
    return this.getCoverArtUrl(`pf-${folderId}`, size, cacheBuster);
  },
});

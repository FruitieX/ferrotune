import type { LyricsMetadata, LyricsResponse } from "../generated";
import type { GenreSortField } from "../generated/GenreSortField";
import type {
  ArtistsResponse,
  ArtistDetailResponse,
  AlbumDetailResponse,
  SongDetailResponse,
  GenresResponse,
  AlbumListResponse,
  RandomSongsResponse,
  SearchResponse,
  StarredResponse,
  AlbumListParams,
  SearchParams,
  RandomSongsParams,
  GetTagsResponse,
  UpdateTagsRequest,
  UpdateTagsResponse,
  LibrariesResponse,
  QueueSuccessResponse,
  IndexesResponse,
  SongIdsResponse,
  ForgottenFavoritesResponse,
  MostPlayedRecentlyResponse,
  RediscoverResponse,
  MostLikedResponse,
  SongLikeResponse,
} from "../types";
import type { DirectoryPagedResponse } from "../generated/DirectoryPagedResponse";
import type { GetDirectoryPagedParams } from "../generated/GetDirectoryPagedParams";
import type { WaveformResponse } from "../generated/WaveformResponse";
import type { SourceSongIdsResponse } from "../generated/SourceSongIdsResponse";
import type { CollectionSongsParams } from "../generated/CollectionSongsParams";
import type { CollectionSongsResponse } from "../generated/CollectionSongsResponse";
import type { ArtistAlbumsParams } from "../generated/ArtistAlbumsParams";
import type { ArtistAlbumsResponse } from "../generated/ArtistAlbumsResponse";
import type { FerrotuneAlbumListResponse } from "../generated/FerrotuneAlbumListResponse";
import type { FerrotuneSearchResponse } from "../generated/FerrotuneSearchResponse";
import type { HomePageResponse } from "../generated/HomePageResponse";
import type { DiscoveryResponse } from "../generated/DiscoveryResponse";
import type { HomeContinueListeningSection } from "../generated/HomeContinueListeningSection";
import type { FerrotuneSimilarSongsResponse } from "../generated/FerrotuneSimilarSongsResponse";
import { defineDomain, buildEndpoint, FerrotuneApiError } from "../transport";

export const library = defineDomain({
  // Browse endpoints
  async getArtists(musicFolderId?: number): Promise<ArtistsResponse> {
    const endpoint = buildEndpoint("/api/artists", { musicFolderId });
    return this.request<ArtistsResponse>(endpoint);
  },

  async getArtist(id: string): Promise<ArtistDetailResponse> {
    return this.request<ArtistDetailResponse>(
      `/api/artists/${encodeURIComponent(id)}`,
    );
  },

  async getArtistSongs(
    id: string,
    params: CollectionSongsParams,
  ): Promise<CollectionSongsResponse> {
    const endpoint = buildEndpoint(
      `/api/artists/${encodeURIComponent(id)}/songs`,
      params,
    );
    return this.request<CollectionSongsResponse>(endpoint);
  },

  async getArtistAlbums(
    id: string,
    params: ArtistAlbumsParams,
  ): Promise<ArtistAlbumsResponse> {
    const endpoint = buildEndpoint(
      `/api/artists/${encodeURIComponent(id)}/albums`,
      params,
    );
    return this.request<ArtistAlbumsResponse>(endpoint);
  },

  async getAlbum(id: string): Promise<AlbumDetailResponse> {
    return this.request<AlbumDetailResponse>(
      `/api/albums/${encodeURIComponent(id)}`,
    );
  },

  async getAlbumSongs(
    id: string,
    params: CollectionSongsParams,
  ): Promise<CollectionSongsResponse> {
    const endpoint = buildEndpoint(
      `/api/albums/${encodeURIComponent(id)}/songs`,
      params,
    );
    return this.request<CollectionSongsResponse>(endpoint);
  },

  async getSong(id: string): Promise<SongDetailResponse> {
    // Note: getSong is handled by get_song in browse.rs, mapped to /api/songs/:id
    return this.request<SongDetailResponse>(
      `/api/songs/${encodeURIComponent(id)}`,
    );
  },

  async radio(sourceType: string, sourceId: string, familiarity: number) {
    return this.request<import("../generated/RadioResponse").RadioResponse>(
      "/api/radio",
      {
        method: "POST",
        body: JSON.stringify({
          sourceType,
          sourceId,
          filters: { familiarity },
        }),
      },
    );
  },

  async autoplay(
    sessionId: string,
    clientId: string,
    instanceId: string,
    currentIndex: number,
    songId: string,
    through?: string[],
  ) {
    return this.request<QueueSuccessResponse>("/api/queue/autoplay", {
      method: "POST",
      body: JSON.stringify({
        sessionId,
        clientId,
        instanceId,
        currentIndex,
        songId,
        through,
      }),
    });
  },

  async getSimilarSongs(
    id: string,
    params: { count?: number } = {},
  ): Promise<FerrotuneSimilarSongsResponse> {
    const endpoint = buildEndpoint(
      `/api/songs/${encodeURIComponent(id)}/similar`,
      params,
    );
    return this.request<FerrotuneSimilarSongsResponse>(endpoint);
  },

  /** Genres, optionally filtered by name and sorted on the server. */
  async getGenres(params?: {
    filter?: string;
    sort?: GenreSortField;
    sortDir?: "asc" | "desc";
  }): Promise<GenresResponse> {
    return this.request<GenresResponse>(
      buildEndpoint("/api/genres", {
        filter: params?.filter || undefined,
        sort: params?.sort,
        sortDir: params?.sortDir,
      }),
    );
  },

  // Directory browsing endpoints
  async getIndexes(musicFolderId?: number): Promise<IndexesResponse> {
    const endpoint = buildEndpoint("/api/indexes", { musicFolderId });
    return this.request<IndexesResponse>(endpoint);
  },

  // Get accessible libraries (music folders)
  async getLibraries(): Promise<LibrariesResponse> {
    return this.request<LibrariesResponse>("/api/libraries");
  },

  // Paginated directory browsing (Ferrotune extension)
  async getDirectoryPaged(
    params: Partial<GetDirectoryPagedParams> & {
      inlineImages?: "small" | "medium";
    } = {},
  ): Promise<DirectoryPagedResponse> {
    const endpoint = buildEndpoint("/api/directory", params);
    return this.request<DirectoryPagedResponse>(endpoint);
  },

  // List endpoints
  // AlbumListParams requires 'type', other fields are optional
  async getAlbumList2(
    params: Pick<AlbumListParams, "type"> &
      Partial<Omit<AlbumListParams, "type">> & {
        inlineImages?: "small" | "medium";
        since?: string;
        seed?: number;
        filter?: string;
        sort?: string;
        sortDir?: string;
      },
  ): Promise<AlbumListResponse> {
    const endpoint = buildEndpoint("/api/albums", params);

    const res = await this.request<FerrotuneAlbumListResponse>(endpoint);

    return {
      albumList2: {
        album: res.album,
        total: res.total ?? undefined,
        seed: res.seed ?? undefined,
      },
    };
  },

  async getRandomSongs(
    params: Partial<RandomSongsParams> = {},
  ): Promise<RandomSongsResponse> {
    const endpoint = buildEndpoint("/api/songs/random", params);
    return this.request<RandomSongsResponse>(endpoint);
  },

  async getForgottenFavorites(
    params: {
      size?: number;
      offset?: number;
      seed?: number;
      inlineImages?: "small" | "medium";
      filter?: string;
      sort?: string;
      sortDir?: string;
    } = {},
  ): Promise<ForgottenFavoritesResponse> {
    const endpoint = buildEndpoint("/api/songs/forgotten-favorites", params);
    return this.request<ForgottenFavoritesResponse>(endpoint);
  },

  async getMostPlayedRecently(
    params: {
      size?: number;
      offset?: number;
      since?: string;
      inlineImages?: "small" | "medium";
      filter?: string;
      sort?: string;
      sortDir?: string;
    } = {},
  ): Promise<MostPlayedRecentlyResponse> {
    const endpoint = buildEndpoint("/api/songs/most-played-recently", params);
    return this.request<MostPlayedRecentlyResponse>(endpoint);
  },

  async rediscover(sections: string[]) {
    return this.request<RediscoverResponse>(
      buildEndpoint("/api/home/rediscover", { sections: sections.join(",") }),
    );
  },

  /** The user's liked songs, most likes first. */
  async getMostLiked(
    params: {
      size?: number;
      offset?: number;
      inlineImages?: "small" | "medium";
      filter?: string;
      sort?: string;
      sortDir?: string;
    } = {},
  ): Promise<MostLikedResponse> {
    const endpoint = buildEndpoint("/api/songs/most-liked", params);
    return this.request<MostLikedResponse>(endpoint);
  },

  /**
   * Like a song again, or undo its newest like when that is less than 12
   * hours old. Liking also favorites the song.
   */
  async toggleSongLike(songId: string): Promise<SongLikeResponse> {
    return this.request<SongLikeResponse>(
      `/api/songs/${encodeURIComponent(songId)}/like`,
      { method: "POST" },
    );
  },

  async getHomePage(
    params: {
      size?: number;
      inlineImages?: "small" | "medium";
      discoverSeed?: number;
      forgottenFavSeed?: number;
      includeContinueListening?: boolean;
      includeMostPlayedRecently?: boolean;
      includeRecentlyAdded?: boolean;
      includeForgottenFavorites?: boolean;
      includeDiscover?: boolean;
      includeSimilarTracks?: boolean;
    } = {},
  ): Promise<HomePageResponse> {
    const endpoint = buildEndpoint("/api/home", params);
    return this.request<HomePageResponse>(endpoint);
  },

  async getContinueListening(
    params: {
      size?: number;
      offset?: number;
      inlineImages?: "small" | "medium";
      filter?: string;
      sort?: string;
      sortDir?: string;
    } = {},
  ): Promise<HomeContinueListeningSection> {
    const endpoint = buildEndpoint("/api/continue-listening", params);
    return this.request<HomeContinueListeningSection>(endpoint);
  },

  // Discovery endpoint
  async getDiscoverySimilarSongs(
    params: {
      size?: number;
      offset?: number;
      inlineImages?: "small" | "medium";
      count?: number;
      excludeRecentDays?: number;
      seed?: number;
      seedSongId?: string;
      /** If true, don't show an error toast when the request fails. */
      silent?: boolean;
    } = {},
  ): Promise<DiscoveryResponse> {
    const { silent = false, ...query } = params;
    const endpoint = buildEndpoint("/api/discovery/similar-songs", query);
    return this.request<DiscoveryResponse>(endpoint, {}, silent);
  },

  // Search endpoint
  // SearchParams requires 'query', other fields are optional
  async search3(
    params: Pick<SearchParams, "query"> & Partial<Omit<SearchParams, "query">>,
  ): Promise<SearchResponse> {
    const endpoint = buildEndpoint("/api/search", params);

    const res = await this.request<FerrotuneSearchResponse>(endpoint);

    return {
      searchResult3: {
        artist: res.searchResult.artist,
        album: res.searchResult.album,
        song: res.searchResult.song,
        artistTotal: res.searchResult.artistTotal ?? undefined,
        albumTotal: res.searchResult.albumTotal ?? undefined,
        songTotal: res.searchResult.songTotal ?? undefined,
      },
    };
  },

  // Starring endpoints
  async star(params: {
    id?: string | string[];
    albumId?: string | string[];
    artistId?: string | string[];
  }): Promise<void> {
    const body: Record<string, string[]> = {};
    if (params.id) {
      body.id = Array.isArray(params.id) ? params.id : [params.id];
    }
    if (params.albumId) {
      body.albumId = Array.isArray(params.albumId)
        ? params.albumId
        : [params.albumId];
    }
    if (params.artistId) {
      body.artistId = Array.isArray(params.artistId)
        ? params.artistId
        : [params.artistId];
    }

    await this.request("/api/star", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async unstar(params: {
    id?: string | string[];
    albumId?: string | string[];
    artistId?: string | string[];
  }): Promise<void> {
    const body: Record<string, string[]> = {};
    if (params.id) {
      body.id = Array.isArray(params.id) ? params.id : [params.id];
    }
    if (params.albumId) {
      body.albumId = Array.isArray(params.albumId)
        ? params.albumId
        : [params.albumId];
    }
    if (params.artistId) {
      body.artistId = Array.isArray(params.artistId)
        ? params.artistId
        : [params.artistId];
    }

    await this.request("/api/unstar", {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async setRating(id: string, rating: number): Promise<void> {
    await this.request("/api/rating", {
      method: "POST",
      body: JSON.stringify({ id, rating }),
    });
  },

  async getStarred2(): Promise<StarredResponse> {
    return this.request<StarredResponse>("/api/starred");
  },

  /**
   * Get all song IDs matching the given search/filter criteria.
   * Useful for bulk operations like "select all matching songs".
   */
  async getSongIds(
    params: Partial<SearchParams> = {},
  ): Promise<SongIdsResponse> {
    const endpoint = buildEndpoint("/api/songs/ids", params);
    return this.request<SongIdsResponse>(endpoint);
  },

  async getSourceSongIds(
    sources: Array<{ sourceType: string; sourceId?: string }>,
  ): Promise<SourceSongIdsResponse> {
    return this.request("/api/sources/song-ids", {
      method: "POST",
      body: JSON.stringify({ sources }),
    });
  },

  async getLyrics(id: string): Promise<LyricsResponse> {
    return this.request(`/api/songs/${encodeURIComponent(id)}/lyrics`);
  },

  async lookupLyrics(
    id: string,
    metadata: LyricsMetadata,
  ): Promise<LyricsResponse> {
    return this.request(`/api/songs/${encodeURIComponent(id)}/lyrics/lookup`, {
      method: "POST",
      body: JSON.stringify({ metadata, consent: true }),
    });
  },

  // Tag management endpoints (Admin API)
  async getSongTags(id: string): Promise<GetTagsResponse> {
    return this.request(`/api/songs/${encodeURIComponent(id)}/tags`);
  },

  async updateSongTags(
    id: string,
    request: UpdateTagsRequest,
  ): Promise<UpdateTagsResponse> {
    return this.request(`/api/songs/${encodeURIComponent(id)}/tags`, {
      method: "PATCH",
      body: JSON.stringify(request),
    });
  },

  // Get pre-computed waveform data for a song.
  // Returns normalized heights array, or null if no waveform data is available.
  async getWaveform(songId: string): Promise<WaveformResponse | null> {
    try {
      return await this.request<WaveformResponse>(
        `/api/songs/${encodeURIComponent(songId)}/waveform`,
        {},
        true,
      );
    } catch (error) {
      if (error instanceof FerrotuneApiError && error.status === 404) {
        return null;
      }

      throw error;
    }
  },

  // Shuffle exclude endpoints (Admin API)
  async getShuffleExcludeStatus(
    songId: string,
  ): Promise<{ songId: string; excluded: boolean }> {
    return this.request(
      `/api/songs/${encodeURIComponent(songId)}/shuffle-exclude`,
    );
  },

  async setShuffleExclude(
    songId: string,
    excluded: boolean,
  ): Promise<{ songId: string; excluded: boolean }> {
    return this.request(
      `/api/songs/${encodeURIComponent(songId)}/shuffle-exclude`,
      {
        method: "PUT",
        body: JSON.stringify({ excluded }),
      },
    );
  },

  async getAllShuffleExcludes(): Promise<{ songIds: string[] }> {
    return this.request("/api/shuffle-excludes");
  },

  async bulkSetShuffleExcludes(
    songIds: string[],
    excluded: boolean,
  ): Promise<{ count: number; excluded: boolean }> {
    return this.request("/api/shuffle-excludes/bulk", {
      method: "POST",
      body: JSON.stringify({ songIds, excluded }),
    });
  },

  // ============================================================================
  // Disabled Songs API
  // ============================================================================

  async getDisabledStatus(
    songId: string,
  ): Promise<{ songId: string; disabled: boolean }> {
    return this.request(`/api/songs/${encodeURIComponent(songId)}/disabled`);
  },

  async setDisabled(
    songId: string,
    disabled: boolean,
  ): Promise<{ songId: string; disabled: boolean }> {
    return this.request(`/api/songs/${encodeURIComponent(songId)}/disabled`, {
      method: "PUT",
      body: JSON.stringify({ disabled }),
    });
  },

  async getAllDisabledSongs(): Promise<{ songIds: string[] }> {
    return this.request("/api/disabled-songs");
  },

  async bulkSetDisabled(
    songIds: string[],
    disabled: boolean,
  ): Promise<{ count: number; disabled: boolean }> {
    return this.request("/api/disabled-songs/bulk", {
      method: "POST",
      body: JSON.stringify({ songIds, disabled }),
    });
  },
});

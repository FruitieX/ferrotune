import type {
  ScanRequest,
  ScanResponse,
  ScanStatusResponse,
  ScanLogsResponse,
  FullScanStatusResponse,
  MusicFoldersAdminResponse,
  MusicFolderInfo,
  CreateMusicFolderResponse,
} from "../types";
import type { BrowseFilesystemResponse } from "../generated/BrowseFilesystemResponse";
import type { ValidatePathResponse } from "../generated/ValidatePathResponse";
import type { ScanDetails } from "../generated/ScanDetails";
import type { SongMatchListResponse } from "../generated/SongMatchListResponse";
import type { MatchTracksRequest } from "../generated/MatchTracksRequest";
import type { MatchTracksResponse } from "../generated/MatchTracksResponse";
import type { MatchAlbumsRequest } from "../generated/MatchAlbumsRequest";
import type { MatchAlbumsResponse } from "../generated/MatchAlbumsResponse";
import type { MatchArtistsRequest } from "../generated/MatchArtistsRequest";
import type { MatchArtistsResponse } from "../generated/MatchArtistsResponse";
import type { SaveMatchDictionaryRequest } from "../generated/SaveMatchDictionaryRequest";
import type { SaveMatchDictionaryResponse } from "../generated/SaveMatchDictionaryResponse";
import { defineDomain, API_VERSION, CLIENT_NAME } from "../transport";

export const scanner = defineDomain({
  // ============================================================================
  // Library Scanning API (Admin API)
  // ============================================================================

  /**
   * Start a library scan
   *
   * @param request Scan options (full, folderId, dryRun)
   * @returns Immediate response indicating scan has started
   */
  async startScan(request: ScanRequest = {}): Promise<ScanResponse> {
    return this.request("/api/scan", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Cancel an in-progress scan
   */
  async cancelScan(): Promise<{ status: string; message: string }> {
    return this.request("/api/scan/cancel", {
      method: "POST",
    });
  },

  /**
   * Get scan details (lists of affected files)
   */
  async getScanDetails(): Promise<ScanDetails> {
    return this.request("/api/scan/details");
  },

  /**
   * Get all songs in a minimal format for client-side matching.
   * This returns id, title, artist, album, and duration for each song.
   * @deprecated Use matchTracks() for server-side matching instead
   */
  async getSongMatchList(libraryId?: number): Promise<SongMatchListResponse> {
    const params = new URLSearchParams();
    if (libraryId !== undefined) params.set("libraryId", libraryId.toString());
    const query = params.toString();
    return this.request(`/api/songs/match-list${query ? `?${query}` : ""}`);
  },

  /**
   * Match tracks against the library using server-side fuzzy matching.
   * This is more accurate and performant than client-side matching with fuse.js.
   *
   * @param request The tracks to match and search options
   * @param libraryId Optional library ID to filter by
   * @returns Match results for each track
   */
  async matchTracks(
    request: MatchTracksRequest,
    libraryId?: number,
  ): Promise<MatchTracksResponse> {
    const params = new URLSearchParams();
    if (libraryId !== undefined) params.set("libraryId", libraryId.toString());
    const query = params.toString();
    return this.request(`/api/songs/match${query ? `?${query}` : ""}`, {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Match albums against the library using server-side fuzzy matching.
   * Used for bulk album favorites import from CSV.
   *
   * @param request The albums to match and search options
   * @param libraryId Optional library ID to filter by
   * @returns Match results for each album
   */
  async matchAlbums(
    request: MatchAlbumsRequest,
    libraryId?: number,
  ): Promise<MatchAlbumsResponse> {
    const params = new URLSearchParams();
    if (libraryId !== undefined) params.set("libraryId", libraryId.toString());
    const query = params.toString();
    return this.request(`/api/albums/match${query ? `?${query}` : ""}`, {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Match artists against the library using server-side fuzzy matching.
   * Used for bulk artist favorites import from CSV.
   *
   * @param request The artists to match
   * @param libraryId Optional library ID to filter by
   * @returns Match results for each artist
   */
  async matchArtists(
    request: MatchArtistsRequest,
    libraryId?: number,
  ): Promise<MatchArtistsResponse> {
    const params = new URLSearchParams();
    if (libraryId !== undefined) params.set("libraryId", libraryId.toString());
    const query = params.toString();
    return this.request(`/api/artists/match${query ? `?${query}` : ""}`, {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Save matches to the user's match dictionary for reuse in future imports.
   * This stores the mapping between original track info and matched song IDs
   * so they can be reused across all import types (playlists, favorites, play counts).
   *
   * @param request The entries to save
   * @returns Number of entries saved
   */
  async saveMatchDictionary(
    request: SaveMatchDictionaryRequest,
  ): Promise<SaveMatchDictionaryResponse> {
    return this.request("/api/match-dictionary", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  // ==========================================
  // Music Folder Management (Admin API)
  // ==========================================

  /**
   * List all music folders with their stats (Admin API)
   */
  async getAdminMusicFolders(): Promise<MusicFoldersAdminResponse> {
    return this.request("/api/music-folders");
  },

  /**
   * Get a single music folder with stats
   */
  async getAdminMusicFolder(id: number): Promise<MusicFolderInfo> {
    return this.request(`/api/music-folders/${id}`);
  },

  /**
   * Create a new music folder
   */
  async createMusicFolder(
    name: string,
    path: string,
    watchEnabled: boolean = false,
  ): Promise<CreateMusicFolderResponse> {
    return this.request("/api/music-folders", {
      method: "POST",
      body: JSON.stringify({ name, path, watchEnabled }),
    });
  },

  /**
   * Update a music folder (name, enabled status, or watch enabled)
   */
  async updateMusicFolder(
    id: number,
    updates: { name?: string; enabled?: boolean; watchEnabled?: boolean },
  ): Promise<void> {
    await this.request(`/api/music-folders/${id}`, {
      method: "PATCH",
      body: JSON.stringify(updates),
    });
  },

  /**
   * Delete a music folder and all its songs
   */
  async deleteMusicFolder(id: number): Promise<void> {
    await this.request(`/api/music-folders/${id}`, {
      method: "DELETE",
    });
  },

  // ==========================================
  // Filesystem Browsing (Admin API)
  // ==========================================

  /**
   * Browse the server's filesystem for selecting music folder paths.
   * If no path is provided, returns common root directories.
   */
  async browseFilesystem(path?: string): Promise<BrowseFilesystemResponse> {
    const params = path ? `?path=${encodeURIComponent(path)}` : "";
    return this.request(`/api/filesystem${params}`);
  },

  /**
   * Validate a filesystem path exists and is a readable directory.
   */
  async validatePath(path: string): Promise<ValidatePathResponse> {
    return this.request(
      `/api/filesystem/validate?path=${encodeURIComponent(path)}`,
    );
  },

  // ==========================================
  // Scanning (Admin API)
  // ==========================================

  /**
   * Get current scan status
   */
  async getScanStatus(): Promise<ScanStatusResponse> {
    return this.request("/api/scan/status");
  },

  /**
   * Get recent scan logs
   */
  async getScanLogs(): Promise<ScanLogsResponse> {
    return this.request("/api/scan/logs");
  },

  /**
   * Get full scan status including progress and logs
   */
  async getFullScanStatus(): Promise<FullScanStatusResponse> {
    return this.request("/api/scan/full");
  },

  /**
   * Get the SSE stream URL for scan progress updates
   */
  getScanProgressStreamUrl(): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    return this.buildAdminUrl(`/api/scan/progress?${params.toString()}`);
  },
});

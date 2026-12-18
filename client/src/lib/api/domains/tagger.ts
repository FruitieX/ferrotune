import type { UploadResponse } from "../generated/UploadResponse";
import type { StagedFilesResponse } from "../generated/StagedFilesResponse";
import type { StageLibraryTracksResponse } from "../generated/StageLibraryTracksResponse";
import type { BatchGetTagsResponse } from "../generated/BatchGetTagsResponse";
import type { BatchUpdateTagsResponse } from "../generated/BatchUpdateTagsResponse";
import type { SaveStagedFilesResponse } from "../generated/SaveStagedFilesResponse";
import type { RescanFilesResponse } from "../generated/RescanFilesResponse";
import type { RenameFilesResponse } from "../generated/RenameFilesResponse";
import type { CheckPathConflictsResponse } from "../generated/CheckPathConflictsResponse";
import type { SongPathsResponse } from "../generated/SongPathsResponse";
import {
  defineDomain,
  API_VERSION,
  CLIENT_NAME,
  FerrotuneApiError,
} from "../transport";

export const tagger = defineDomain({
  // ==========================================
  // Tagger API (Admin API)
  // ==========================================

  /**
   * Upload audio files to staging area
   */
  async uploadTaggerFiles(files: File[]): Promise<UploadResponse> {
    const formData = new FormData();
    for (const file of files) {
      formData.append("files", file);
    }

    const url = this.buildAdminUrl("/api/tagger/upload");
    const headers = this.getAuthHeaders();

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: formData,
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new FerrotuneApiError(
        response.status,
        data.error || `Upload failed: ${response.status}`,
      );
    }

    return response.json();
  },

  /**
   * Upload a single audio file to staging area
   * Useful for sequential uploads with progress tracking
   */
  async uploadTaggerFile(file: File): Promise<UploadResponse> {
    return this.uploadTaggerFiles([file]);
  },

  /**
   * List staged files for the current user
   */
  async getStagedFiles(): Promise<StagedFilesResponse> {
    return this.request("/api/tagger/staged");
  },

  /**
   * Discover orphaned files in staging directory that are not in session
   */
  async getOrphanedFiles(): Promise<{
    count: number;
    fileIds: string[];
  }> {
    return this.request("/api/tagger/orphaned");
  },

  /**
   * Delete a staged file
   */
  async deleteStagedFile(id: string): Promise<void> {
    await this.request(`/api/tagger/staged/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  /**
   * Get stream URL for a staged file (for preview playback).
   * Includes auth params since Audio elements can't use HTTP headers.
   */
  getStagedFileStreamUrl(id: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);

    return this.buildAdminUrl(
      `/api/tagger/staged/${encodeURIComponent(id)}/stream?${params.toString()}`,
    );
  },

  /**
   * Get the URL for fetching cover art from a staged audio file.
   * Includes auth params since img elements can't use HTTP headers.
   */
  getStagedFileCoverUrl(id: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);

    return this.buildAdminUrl(
      `/api/tagger/staged/${encodeURIComponent(id)}/cover?${params.toString()}`,
    );
  },

  /**
   * Stage library tracks for editing in the tagger
   */
  async stageLibraryTracks(
    songIds: string[],
  ): Promise<StageLibraryTracksResponse> {
    return this.request("/api/tagger/stage-library", {
      method: "POST",
      body: JSON.stringify({ songIds }),
    });
  },

  /**
   * Get tags for multiple songs
   */
  async batchGetTags(songIds: string[]): Promise<BatchGetTagsResponse> {
    const params = songIds
      .map((id) => `songIds=${encodeURIComponent(id)}`)
      .join("&");
    return this.request(`/api/tagger/batch-tags?${params}`);
  },

  /**
   * Update tags for multiple songs
   */
  async batchUpdateTags(
    updates: Array<{
      songId: string;
      set: Array<{ key: string; value: string }>;
      delete: string[];
    }>,
  ): Promise<BatchUpdateTagsResponse> {
    return this.request("/api/tagger/batch-tags", {
      method: "PATCH",
      body: JSON.stringify({ updates }),
    });
  },

  /**
   * Save staged files to the library
   */
  async saveStagedFiles(
    files: Array<{
      stagedId: string;
      musicFolderId: number;
      targetPath: string;
    }>,
  ): Promise<SaveStagedFilesResponse> {
    return this.request("/api/tagger/save", {
      method: "POST",
      body: JSON.stringify({ files }),
    });
  },

  /**
   * Rescan specific songs after tag changes
   */
  async rescanFiles(songIds: string[]): Promise<RescanFilesResponse> {
    return this.request("/api/tagger/rescan", {
      method: "POST",
      body: JSON.stringify({ songIds }),
    });
  },

  /**
   * Rename/move library files to new paths
   */
  async renameFiles(
    renames: Array<{ songId: string; newPath: string }>,
  ): Promise<RenameFilesResponse> {
    return this.request("/api/tagger/rename", {
      method: "POST",
      body: JSON.stringify({ renames }),
    });
  },

  /**
   * Check if any proposed rename paths would conflict with existing files.
   * Returns conflicts with suggested alternative paths.
   * For staged tracks, include targetMusicFolderId to specify the target library.
   */
  async checkPathConflicts(
    renames: Array<{
      songId: string;
      newPath: string;
      targetMusicFolderId?: number;
    }>,
  ): Promise<CheckPathConflictsResponse> {
    return this.request("/api/tagger/check-conflicts", {
      method: "POST",
      body: JSON.stringify({ renames }),
    });
  },

  /**
   * Get lightweight metadata for all songs (for rename script path comparison)
   */
  async getSongPaths(): Promise<SongPathsResponse> {
    return this.request("/api/tagger/song-paths");
  },
});

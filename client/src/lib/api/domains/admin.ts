import type { CacheUsage } from "../generated/CacheUsage";
import type {
  UserPreferences,
  UpdatePreferencesRequest,
  ServerStats,
  UsersResponse,
  UserInfo,
  CreateUserRequest,
  CreateUserResponse,
  UpdateUserRequest,
  LibraryAccessResponse,
  SetLibraryAccessRequest,
} from "../types";
import type { ServerConfigResponse } from "../generated/ServerConfigResponse";
import type { UpdateServerConfigRequest } from "../generated/UpdateServerConfigRequest";
import type { LibraryIssue } from "../generated/LibraryIssue";
import type { DeleteSongFileResponse } from "../generated/DeleteSongFileResponse";
import type { DeleteSongFilesRequest } from "../generated/DeleteSongFilesRequest";
import type { MarkForDeletionRequest } from "../generated/MarkForDeletionRequest";
import type { MarkForDeletionResponse } from "../generated/MarkForDeletionResponse";
import type { RestoreSongsRequest } from "../generated/RestoreSongsRequest";
import type { RestoreSongsResponse } from "../generated/RestoreSongsResponse";
import type { RecycleBinResponse } from "../generated/RecycleBinResponse";
import type { PermanentDeleteRequest } from "../generated/PermanentDeleteRequest";
import type { PermanentDeleteResponse } from "../generated/PermanentDeleteResponse";
import type { ServerFeatures } from "../generated/ServerFeatures";
import { defineDomain, buildEndpoint } from "../transport";

export const admin = defineDomain({
  cacheUsage(): Promise<CacheUsage[]> {
    return this.request("/api/admin/cache");
  },
  clearCache(kind: "transcodes" | "artwork"): Promise<CacheUsage[]> {
    return this.request(`/api/admin/cache/${kind}`, { method: "DELETE" });
  },
  async deleteSongFromDatabase(
    id: string,
  ): Promise<{ success: boolean; message: string }> {
    return this.request(`/api/songs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  /**
   * Delete song files from disk and database.
   * This is a destructive operation that permanently removes the files.
   * Requires 'allow_file_deletion' setting to be enabled.
   */
  async deleteSongFiles(songIds: string[]): Promise<DeleteSongFileResponse> {
    return this.request("/api/songs/delete-files", {
      method: "POST",
      body: JSON.stringify({ songIds } as DeleteSongFilesRequest),
    });
  },

  // ============ Recycle Bin ============

  /**
   * Mark songs for deletion (soft delete).
   * Songs are moved to recycle bin and will be permanently deleted after 30 days.
   */
  async markForDeletion(songIds: string[]): Promise<MarkForDeletionResponse> {
    return this.request("/api/recycle-bin/mark", {
      method: "POST",
      body: JSON.stringify({ songIds } as MarkForDeletionRequest),
    });
  },

  /**
   * Restore songs from recycle bin.
   */
  async restoreSongs(songIds: string[]): Promise<RestoreSongsResponse> {
    return this.request("/api/recycle-bin/restore", {
      method: "POST",
      body: JSON.stringify({ songIds } as RestoreSongsRequest),
    });
  },

  /**
   * Get songs in the recycle bin.
   */
  async getRecycleBin(params?: {
    offset?: number;
    limit?: number;
  }): Promise<RecycleBinResponse> {
    const endpoint = buildEndpoint("/api/recycle-bin", params ?? {});
    return this.request(endpoint);
  },

  /**
   * Permanently delete songs from recycle bin (from disk and database).
   */
  async deletePermanently(songIds: string[]): Promise<PermanentDeleteResponse> {
    return this.request("/api/recycle-bin/delete-permanently", {
      method: "POST",
      body: JSON.stringify({ songIds } as PermanentDeleteRequest),
    });
  },

  /**
   * Empty the entire recycle bin.
   */
  async emptyRecycleBin(): Promise<PermanentDeleteResponse> {
    return this.request("/api/recycle-bin/empty", {
      method: "POST",
    });
  },

  /**
   * Purge expired songs (older than 30 days).
   */
  async purgeExpired(): Promise<PermanentDeleteResponse> {
    return this.request("/api/recycle-bin/purge-expired", {
      method: "POST",
    });
  },

  // User preferences endpoints (Admin API)
  async getPreferences(): Promise<UserPreferences> {
    return this.request("/api/preferences");
  },

  async updatePreferences(
    request: UpdatePreferencesRequest,
  ): Promise<UserPreferences> {
    return this.request("/api/preferences", {
      method: "PUT",
      body: JSON.stringify(request),
    });
  },

  async getPreference<T = unknown>(
    key: string,
  ): Promise<{ key: string; value: T | null }> {
    return this.request(`/api/preferences/${encodeURIComponent(key)}`);
  },

  async setPreference<T = unknown>(
    key: string,
    value: T,
  ): Promise<{ key: string; value: T }> {
    return this.request(`/api/preferences/${encodeURIComponent(key)}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    });
  },

  async deletePreference(key: string): Promise<void> {
    await this.request(`/api/preferences/${encodeURIComponent(key)}`, {
      method: "DELETE",
    });
  },

  // Server statistics endpoint (Admin API)
  async getStats(): Promise<ServerStats> {
    return this.request("/api/stats");
  },

  async libraryHealth(files = false): Promise<LibraryIssue[]> {
    return this.request(buildEndpoint("/api/library/health", { files }));
  },

  // ============================================================================
  // Server Features API
  // ============================================================================

  /**
   * Get server feature flags (which optional features are compiled in)
   */
  async getFeatures(): Promise<ServerFeatures> {
    return this.request("/api/features");
  },

  // ==========================================
  // User Management (Admin API)
  // ==========================================

  /**
   * Get current user info
   */
  async getCurrentUser(): Promise<UserInfo> {
    return this.request("/api/users/me");
  },

  /**
   * List all users (admin only)
   */
  async getUsers(): Promise<UsersResponse> {
    return this.request("/api/users");
  },

  /**
   * Get a single user by ID (admin only)
   */
  async getUser(id: number): Promise<UserInfo> {
    return this.request(`/api/users/${id}`);
  },

  /**
   * Create a new user (admin only)
   */
  async createUser(request: CreateUserRequest): Promise<CreateUserResponse> {
    return this.request("/api/users", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Update a user (admin only)
   */
  async updateUser(id: number, request: UpdateUserRequest): Promise<UserInfo> {
    return this.request(`/api/users/${id}`, {
      method: "PATCH",
      body: JSON.stringify(request),
    });
  },

  /**
   * Delete a user (admin only)
   */
  async deleteUser(id: number): Promise<void> {
    await this.request(`/api/users/${id}`, {
      method: "DELETE",
    });
  },

  /**
   * Get a user's library access (admin only)
   */
  async getUserLibraryAccess(userId: number): Promise<LibraryAccessResponse> {
    return this.request(`/api/users/${userId}/library-access`);
  },

  /**
   * Set a user's library access (admin only)
   */
  async setUserLibraryAccess(
    userId: number,
    folderIds: number[],
  ): Promise<LibraryAccessResponse> {
    return this.request(`/api/users/${userId}/library-access`, {
      method: "PUT",
      body: JSON.stringify({ folderIds } as SetLibraryAccessRequest),
    });
  },

  // ==========================================
  // Server Configuration (Admin API)
  // ==========================================

  /**
   * Get server configuration (admin only)
   */
  async getServerConfig(): Promise<ServerConfigResponse> {
    return this.request("/api/config");
  },

  /**
   * Update server configuration (admin only)
   */
  async updateServerConfig(
    request: UpdateServerConfigRequest,
  ): Promise<ServerConfigResponse> {
    return this.request("/api/config", {
      method: "PUT",
      body: JSON.stringify(request),
    });
  },
});

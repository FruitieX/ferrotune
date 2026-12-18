import type { SaveProgressEvent } from "../generated/SaveProgressEvent";
import type { TaggerSessionResponse } from "../generated/TaggerSessionResponse";
import type { TaggerPendingEditsResponse } from "../generated/TaggerPendingEditsResponse";
import type { TaggerScriptsResponse } from "../generated/TaggerScriptsResponse";
import type { TaggerScriptData } from "../generated/TaggerScriptData";
import type { ReplacementAudioUploadResponse } from "../generated/ReplacementAudioUploadResponse";
import {
  defineDomain,
  API_VERSION,
  CLIENT_NAME,
  FerrotuneApiError,
} from "../transport";

/**
 * Options for importing from an audio file
 */
export interface ImportFromFileOptions {
  /** Whether to replace the audio (default: true) */
  importAudio?: boolean;
  /** Whether to import tags from the file */
  importTags?: boolean;
  /** Whether to import cover art from the file */
  importCoverArt?: boolean;
}

export const taggerSession = defineDomain({
  // ========================================================================
  // Tagger Session API (Database-backed state)
  // ========================================================================

  /**
   * Get the current tagger session state
   */
  async getTaggerSession(): Promise<TaggerSessionResponse> {
    return this.request("/api/tagger/session");
  },

  /**
   * Update tagger session settings
   */
  async updateTaggerSession(
    updates: Partial<Omit<TaggerSessionResponse, "trackIds">>,
  ): Promise<void> {
    await this.request("/api/tagger/session", {
      method: "PATCH",
      body: JSON.stringify(updates),
    });
  },

  /**
   * Clear the tagger session (tracks and edits)
   */
  async clearTaggerSession(): Promise<void> {
    await this.request("/api/tagger/session", {
      method: "DELETE",
    });
  },

  /**
   * Set the tracks in the tagger session (replaces existing)
   */
  async setTaggerSessionTracks(
    tracks: Array<{ id: string; trackType: string }>,
  ): Promise<void> {
    await this.request("/api/tagger/session/tracks", {
      method: "PUT",
      body: JSON.stringify({ tracks }),
    });
  },

  /**
   * Get all pending edits for the tagger session
   */
  async getTaggerPendingEdits(): Promise<TaggerPendingEditsResponse> {
    return this.request("/api/tagger/session/edits");
  },

  // NOTE: Bulk updateTaggerPendingEdits was removed.
  // Use updateTaggerEdit for individual track edits instead.

  /**
   * Clear all pending edits
   */
  async clearTaggerPendingEdits(): Promise<void> {
    await this.request("/api/tagger/session/edits", {
      method: "DELETE",
    });
  },

  /**
   * Save pending edits for tracks by reading from database.
   * This is the primary save method - reads edits from the server and applies them.
   * Handles both library tracks (tag updates, renames) and staged files (move to library).
   */
  async saveTaggerPendingEdits(
    trackIds: string[],
    pathOverrides?: Record<string, string>,
    targetMusicFolderId?: number,
  ): Promise<{
    success: boolean;
    savedCount: number;
    errors: Array<{ trackId: string; error: string }>;
    rescanRecommended: boolean;
    newSongPaths: string[];
  }> {
    return this.request("/api/tagger/session/save", {
      method: "POST",
      body: JSON.stringify({
        trackIds,
        pathOverrides: pathOverrides ?? {},
        targetMusicFolderId: targetMusicFolderId ?? null,
      }),
    });
  },

  /**
   * Save pending edits for tracks with streaming progress updates.
   * Uses Server-Sent Events to stream progress as each track is saved.
   * Returns an async generator that yields progress events.
   */
  async *saveTaggerPendingEditsStream(
    trackIds: string[],
    pathOverrides?: Record<string, string>,
    targetMusicFolderId?: number,
  ): AsyncGenerator<SaveProgressEvent> {
    const url = this.buildAdminUrl("/api/tagger/session/save-stream");

    // Build auth header
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const authorization = this.getAuthorizationHeader();
    if (authorization) {
      headers["Authorization"] = authorization;
    }

    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        trackIds,
        pathOverrides: pathOverrides ?? {},
        targetMusicFolderId: targetMusicFolderId ?? null,
      }),
    });

    if (!response.ok) {
      throw new Error(`Failed to save: ${response.statusText}`);
    }

    const reader = response.body?.getReader();
    if (!reader) {
      throw new Error("No response body");
    }

    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });

        // Parse SSE events from buffer
        const lines = buffer.split("\n");
        buffer = lines.pop() || ""; // Keep incomplete line in buffer

        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const data = line.slice(6);
            if (data && data !== "keep-alive") {
              try {
                const event = JSON.parse(data) as SaveProgressEvent;
                yield event;
              } catch {
                // Ignore parsing errors
              }
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },

  /**
   * Get all tagger scripts
   */
  async getTaggerScripts(): Promise<TaggerScriptsResponse> {
    return this.request("/api/tagger/scripts");
  },

  /**
   * Save all tagger scripts (replaces existing)
   */
  async saveTaggerScripts(scripts: TaggerScriptData[]): Promise<void> {
    await this.request("/api/tagger/scripts", {
      method: "PUT",
      body: JSON.stringify(scripts),
    });
  },

  /**
   * Delete a tagger script
   */
  async deleteTaggerScript(scriptId: string): Promise<void> {
    await this.request(`/api/tagger/scripts/${encodeURIComponent(scriptId)}`, {
      method: "DELETE",
    });
  },

  // ========================================================================
  // Tagger Session CRUD API (granular operations)
  // ========================================================================

  /**
   * Add tracks to the session (append)
   */
  async addTaggerTracks(
    tracks: Array<{ id: string; trackType: string }>,
  ): Promise<void> {
    await this.request("/api/tagger/session/tracks", {
      method: "POST",
      body: JSON.stringify({ tracks }),
    });
  },

  /**
   * Remove a single track from the session
   */
  async removeTaggerTrack(trackId: string): Promise<void> {
    await this.request(
      `/api/tagger/session/tracks/${encodeURIComponent(trackId)}`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Remove multiple tracks from the session
   */
  async removeTaggerTracks(trackIds: string[]): Promise<void> {
    await this.request("/api/tagger/session/tracks/remove", {
      method: "POST",
      body: JSON.stringify({ trackIds }),
    });
  },

  /**
   * Update or create a pending edit for a single track (upsert)
   */
  async updateTaggerEdit(
    trackId: string,
    edit: {
      editedTags: Record<string, string>;
      computedPath: string | null;
      coverArtRemoved?: boolean;
    },
  ): Promise<void> {
    await this.request(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}`,
      {
        method: "PUT",
        body: JSON.stringify(edit),
      },
    );
  },

  /**
   * Delete a pending edit for a single track
   */
  async deleteTaggerEdit(trackId: string): Promise<void> {
    await this.request(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Upload cover art for a track (multipart binary)
   */
  async uploadTaggerCoverArt(
    trackId: string,
    file: File | Blob,
  ): Promise<void> {
    const formData = new FormData();
    formData.append("file", file);

    const url = this.buildAdminUrl(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/cover`,
    );

    const headers = this.getAuthHeaders();

    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: formData,
    });

    if (!response.ok) {
      throw new Error(`Failed to upload cover art: ${response.statusText}`);
    }
  },

  /**
   * Remove cover art for a track
   */
  async deleteTaggerCoverArt(trackId: string): Promise<void> {
    await this.request(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/cover`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Get the URL for fetching cover art for a track.
   * Use this URL directly in img src or fetch manually.
   * Includes auth params since img src doesn't send Authorization headers.
   */
  getTaggerCoverArtUrl(trackId: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);

    return this.buildAdminUrl(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/cover?${params.toString()}`,
    );
  },

  /**
   * Upload replacement audio for a library track (multipart binary).
   * The replacement file will be staged and applied when the track is saved.
   * Can also import tags and/or cover art from the file.
   */
  async uploadTaggerReplacementAudio(
    trackId: string,
    file: File,
    options?: ImportFromFileOptions,
  ): Promise<ReplacementAudioUploadResponse> {
    const formData = new FormData();
    formData.append("file", file);

    if (options) {
      formData.append(
        "options",
        JSON.stringify({
          importAudio: options.importAudio ?? true,
          importTags: options.importTags ?? false,
          importCoverArt: options.importCoverArt ?? false,
        }),
      );
    }

    const url = this.buildAdminUrl(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/replacement-audio`,
    );

    const headers = this.getAuthHeaders();

    const response = await fetch(url, {
      method: "PUT",
      headers,
      body: formData,
    });

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new FerrotuneApiError(
        response.status,
        data.error ||
          `Failed to upload replacement audio: ${response.statusText}`,
      );
    }

    return response.json();
  },

  /**
   * Remove staged replacement audio for a track
   */
  async deleteTaggerReplacementAudio(trackId: string): Promise<void> {
    await this.request(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/replacement-audio`,
      {
        method: "DELETE",
      },
    );
  },

  /**
   * Get stream URL for replacement audio (for preview playback).
   * Includes auth params since Audio elements can't use HTTP headers.
   */
  getReplacementAudioStreamUrl(trackId: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);

    return this.buildAdminUrl(
      `/api/tagger/session/edits/${encodeURIComponent(trackId)}/replacement-audio/stream?${params.toString()}`,
    );
  },
});

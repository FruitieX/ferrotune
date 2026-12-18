import type {
  PlayHistoryResponse,
  ListeningStatsResponse,
  LogListeningResponse,
} from "../types";
import type { PeriodReviewResponse } from "../generated/PeriodReviewResponse";
import type { ListeningInsights } from "../generated/ListeningInsights";
import type { ImportScrobblesRequest } from "../generated/ImportScrobblesRequest";
import type { ImportScrobblesResponse } from "../generated/ImportScrobblesResponse";
import type { LastfmAuthUrlResponse } from "../generated/LastfmAuthUrlResponse";
import type { LastfmConfigResponse } from "../generated/LastfmConfigResponse";
import type { LastfmConnectResponse } from "../generated/LastfmConnectResponse";
import type { LastfmStatusResponse } from "../generated/LastfmStatusResponse";
import type { ImportWithTimestampsRequest } from "../generated/ImportWithTimestampsRequest";
import type { ImportWithTimestampsResponse } from "../generated/ImportWithTimestampsResponse";
import type { GetPlayCountsRequest } from "../generated/GetPlayCountsRequest";
import type { GetPlayCountsResponse } from "../generated/GetPlayCountsResponse";
import type { CheckImportDuplicateResponse } from "../generated/CheckImportDuplicateResponse";
import type { FerrotunePlayHistoryResponse } from "../generated/FerrotunePlayHistoryResponse";
import type { ManagedHistoryEntriesResponse } from "../generated/ManagedHistoryEntriesResponse";
import type { DeleteManagedHistoryEntriesRequest } from "../generated/DeleteManagedHistoryEntriesRequest";
import type { DeleteMatchingManagedHistoryEntriesRequest } from "../generated/DeleteMatchingManagedHistoryEntriesRequest";
import type { DeleteManagedHistoryEntriesResponse } from "../generated/DeleteManagedHistoryEntriesResponse";
import { defineDomain, buildEndpoint } from "../transport";

export const history = defineDomain({
  async scrobble(
    id: string,
    time?: number,
    submission = true,
    queueSourceType?: string,
    queueSourceId?: string,
  ): Promise<void> {
    await this.request("/api/scrobbles", {
      method: "POST",
      body: JSON.stringify({
        id,
        time,
        submission,
        queueSourceType,
        queueSourceId,
      }),
    });
  },

  // Last.fm integration
  async getLastfmStatus(): Promise<LastfmStatusResponse> {
    return this.request("/api/lastfm/status");
  },

  async getLastfmConfig(): Promise<LastfmConfigResponse> {
    return this.request("/api/lastfm/config");
  },

  async saveLastfmConfig(
    apiKey: string,
    apiSecret: string,
  ): Promise<LastfmConfigResponse> {
    return this.request("/api/lastfm/config", {
      method: "PUT",
      body: JSON.stringify({ apiKey, apiSecret }),
    });
  },

  async getLastfmAuthUrl(callbackUrl: string): Promise<LastfmAuthUrlResponse> {
    const endpoint = buildEndpoint("/api/lastfm/auth-url", {
      callbackUrl,
    });
    return this.request(endpoint);
  },

  async lastfmCallback(token: string): Promise<LastfmConnectResponse> {
    const endpoint = buildEndpoint("/api/lastfm/callback", { token });
    return this.request(endpoint, { method: "POST" });
  },

  async disconnectLastfm(): Promise<LastfmConnectResponse> {
    return this.request("/api/lastfm/disconnect", { method: "POST" });
  },

  // Play History endpoint (migrated to Ferrotune API)
  async getPlayHistory(
    params: {
      size?: number;
      offset?: number;
      sort?: string;
      sortDir?: string;
      filter?: string;
      inlineImages?: "small" | "medium";
    } = {},
  ): Promise<PlayHistoryResponse> {
    const endpoint = buildEndpoint("/api/history", params);

    const res = await this.request<FerrotunePlayHistoryResponse>(endpoint);

    return {
      playHistory: {
        entry: res.entry,
        total: res.total ?? undefined,
      },
    };
  },

  async getManagedHistoryEntries(
    params: {
      from?: string;
      to?: string;
      minDuration?: number;
      maxDuration?: number;
      offset?: number;
      limit?: number;
      includeScrobbles?: boolean;
      includeSessions?: boolean;
      /** One entry per play: a session with its scrobble (`scrobbleId`). */
      combine?: boolean;
    } = {},
  ): Promise<ManagedHistoryEntriesResponse> {
    const endpoint = buildEndpoint("/api/history/entries", params);
    return this.request(endpoint);
  },

  async deleteManagedHistoryEntries(
    request: DeleteManagedHistoryEntriesRequest,
  ): Promise<DeleteManagedHistoryEntriesResponse> {
    return this.request("/api/history/delete", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  async deleteMatchingManagedHistoryEntries(
    request: DeleteMatchingManagedHistoryEntriesRequest,
  ): Promise<DeleteManagedHistoryEntriesResponse> {
    return this.request("/api/history/delete-matching", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  // Listening statistics (Admin API)
  async logListening(
    report: {
      songId: string;
      /** When the play began (Unix ms); repeated reports update its session. */
      startedAt: number;
      durationSeconds: number;
      skipped: boolean;
    },
    options: { keepalive?: boolean } = {},
  ): Promise<LogListeningResponse> {
    return this.request("/api/listening", {
      method: "POST",
      body: JSON.stringify(report),
      keepalive: options.keepalive,
    });
  },

  async getListeningStats(): Promise<ListeningStatsResponse> {
    return this.request("/api/listening/stats");
  },

  async getListeningInsights(ranges: {
    from: string;
    to: string;
    compareFrom: string;
    compareTo: string;
  }): Promise<ListeningInsights> {
    return this.request(buildEndpoint("/api/listening/insights", ranges));
  },

  async getPeriodReview(
    year?: number,
    month?: number,
    inlineImages?: "small" | "medium",
  ): Promise<PeriodReviewResponse> {
    const endpoint = buildEndpoint("/api/listening/review", {
      year,
      month,
      inlineImages,
    });
    return this.request(endpoint);
  },

  // Scrobbles import (Admin API)
  async importScrobbles(
    request: ImportScrobblesRequest,
  ): Promise<ImportScrobblesResponse> {
    return this.request("/api/scrobbles/import", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  /**
   * Import play events with individual timestamps (for JSON imports like Spotify).
   * Inserts into both scrobbles (for play counts) and listening_sessions (for Year in Review).
   */
  async importWithTimestamps(
    request: ImportWithTimestampsRequest,
  ): Promise<ImportWithTimestampsResponse> {
    return this.request("/api/scrobbles/import-with-timestamps", {
      method: "POST",
      body: JSON.stringify(request),
    });
  },

  async getPlayCounts(songIds: string[]): Promise<GetPlayCountsResponse> {
    return this.request("/api/scrobbles/counts", {
      method: "POST",
      body: JSON.stringify({ songIds } as GetPlayCountsRequest),
    });
  },

  /**
   * Check if an import with the given description already exists.
   * Used to detect duplicate imports before proceeding.
   */
  async checkImportDuplicate(
    description: string,
  ): Promise<CheckImportDuplicateResponse> {
    const endpoint = buildEndpoint("/api/scrobbles/check-duplicate", {
      description,
    });
    return this.request(endpoint);
  },
});

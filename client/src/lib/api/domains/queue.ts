import type {
  StartQueueResponse,
  GetQueueResponse,
  QueueSuccessResponse,
} from "../types";
import type { ConnectSessionResponse } from "../generated/ConnectSessionResponse";
import type { SessionResponse } from "../generated/SessionResponse";
import type { ClientListResponse } from "../generated/ClientListResponse";
import type { SessionSuccessResponse } from "../generated/SessionSuccessResponse";
import {
  defineDomain,
  API_VERSION,
  CLIENT_NAME,
  buildEndpoint,
  type QueueSourceInput,
} from "../transport";

export const queue = defineDomain({
  // Play Queue endpoints
  async savePlayQueue(params: {
    songIds: string[];
    current?: string;
    position?: number;
  }): Promise<void> {
    await this.request("/api/play-queue", {
      method: "POST",
      body: JSON.stringify({
        songIds: params.songIds,
        current: params.current,
        position: params.position,
      }),
    });
  },

  // ============================================================================
  // Server-Side Queue API (Admin API)
  // ============================================================================

  /**
   * Start a new queue from a source (album, artist, playlist, etc.)
   *
   * For sources like album, artist, playlist, genre, the server will
   * materialize the songs automatically.
   *
   * For search results or custom queues, provide songIds explicitly.
   */
  async startQueue(params: {
    includeAutoplay?: boolean;
    sourceType: string;
    sourceId?: string;
    sourceName?: string;
    startIndex?: number;
    /** ID of the song to start playing (for verification against index) */
    startSongId?: string;
    shuffle?: boolean;
    repeatMode?: string;
    filters?: Record<string, unknown>;
    sort?: Record<string, unknown>;
    /** Explicit song IDs to use instead of materializing from source */
    songIds?: string[];
    /** Multiple collection sources to concatenate server-side. */
    sources?: QueueSourceInput[];
    /** Request inline cover art thumbnails */
    inlineImages?: "small" | "medium";
    /** Playback session ID for multi-session support */
    sessionId?: string;
    /** Client ID for auto-claiming ownership when no owner exists */
    clientId?: string;
    /** Client name for auto-claiming ownership when no owner exists */
    clientName?: string;
  }): Promise<StartQueueResponse> {
    return this.request("/api/queue/start", {
      method: "POST",
      body: JSON.stringify(params),
    });
  },

  /**
   * Get the current queue state with optional pagination
   */
  async getServerQueue(
    params: {
      includeAutoplay?: boolean;
      offset?: number;
      limit?: number;
      inlineImages?: "small" | "medium";
      signal?: AbortSignal;
      sessionId?: string;
    } = {},
  ): Promise<GetQueueResponse> {
    const query = new URLSearchParams();
    if (params.includeAutoplay) query.set("includeAutoplay", "true");
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.inlineImages !== undefined)
      query.set("inlineImages", params.inlineImages);
    if (params.sessionId !== undefined)
      query.set("sessionId", params.sessionId);
    const queryStr = query.toString();
    return this.request(`/api/queue${queryStr ? `?${queryStr}` : ""}`, {
      signal: params.signal,
    });
  },

  /**
   * Get songs around the current position
   */
  async getQueueCurrentWindow(
    radius: number = 20,
    inlineImages?: "small" | "medium",
    sessionId?: string,
    includeAutoplay = false,
  ): Promise<GetQueueResponse> {
    const params = new URLSearchParams();
    if (includeAutoplay) params.set("includeAutoplay", "true");
    params.set("radius", String(radius));
    if (inlineImages !== undefined) params.set("inlineImages", inlineImages);
    if (sessionId !== undefined) params.set("sessionId", sessionId);
    return this.request(`/api/queue/current-window?${params.toString()}`);
  },

  /**
   * Add songs to the queue
   */
  async addToServerQueue(params: {
    songIds: string[];
    position: "next" | "end" | number;
    currentIndex?: number;
    sourceType?: string;
    sourceId?: string;
    sources?: QueueSourceInput[];
    sessionId?: string;
  }): Promise<QueueSuccessResponse> {
    return this.request("/api/queue/add", {
      method: "POST",
      body: JSON.stringify({
        songIds: params.songIds,
        position: params.position,
        currentIndex: params.currentIndex,
        sourceType: params.sourceType,
        sourceId: params.sourceId,
        sources: params.sources,
        sessionId: params.sessionId,
      }),
    });
  },

  /**
   * Remove a song from the queue at a position
   */
  async removeFromServerQueue(
    position: number,
    sessionId?: string,
  ): Promise<QueueSuccessResponse> {
    const query = sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}`
      : "";
    return this.request(`/api/queue/${position}${query}`, {
      method: "DELETE",
    });
  },

  /**
   * Move a song from one position to another
   */
  async moveInServerQueue(
    fromPosition: number,
    toPosition: number,
    sessionId?: string,
  ): Promise<QueueSuccessResponse> {
    return this.request("/api/queue/move", {
      method: "POST",
      body: JSON.stringify({
        fromPosition,
        toPosition,
        sessionId,
      }),
    });
  },

  /**
   * Toggle shuffle mode
   */
  async toggleServerShuffle(
    enabled: boolean,
    sessionId?: string,
  ): Promise<QueueSuccessResponse> {
    return this.request("/api/queue/shuffle", {
      method: "POST",
      body: JSON.stringify({ enabled, sessionId }),
    });
  },

  /**
   * Update the current playback position
   */
  async updateServerQueuePosition(
    currentIndex: number,
    positionMs: number = 0,
    reshuffle: boolean = false,
    sessionId?: string,
    clientId?: string,
    silent: boolean = false,
    window?: { radius: number; includeAutoplay: boolean },
  ): Promise<QueueSuccessResponse & { queue?: GetQueueResponse }> {
    return this.request(
      window
        ? buildEndpoint("/api/queue/position", {
            ...window,
            inlineImages: "small",
          })
        : "/api/queue/position",
      {
        method: "POST",
        body: JSON.stringify({
          currentIndex,
          positionMs,
          ...(reshuffle && { reshuffle: true }),
          sessionId,
          clientId,
        }),
      },
      silent,
    );
  },

  /**
   * Update repeat mode
   */
  async updateServerRepeatMode(
    mode: "off" | "all" | "one",
    sessionId?: string,
  ): Promise<QueueSuccessResponse> {
    return this.request("/api/queue/repeat", {
      method: "POST",
      body: JSON.stringify({ mode, sessionId }),
    });
  },

  async queueTools(
    sessionId: string,
    query = "",
    offset = 0,
  ): Promise<import("../generated").QueueToolsResponse> {
    return this.request(
      buildEndpoint("/api/queue/tools", { sessionId, query, offset }),
    );
  },

  async saveQueuePlaylist(
    sessionId: string,
    name: string,
    scope: "entire" | "remaining" | "upNext",
  ): Promise<import("../generated").ImportPlaylistResponse> {
    return this.request("/api/queue/playlist", {
      method: "POST",
      body: JSON.stringify({ sessionId, name, scope }),
    });
  },

  async undoQueueEdit(sessionId: string, token: string): Promise<void> {
    await this.request<void>("/api/queue/undo", {
      method: "POST",
      body: JSON.stringify({ sessionId, token }),
    });
  },

  /**
   * Clear the entire queue
   */
  async clearServerQueue(sessionId?: string): Promise<QueueSuccessResponse> {
    const query = sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}`
      : "";
    return this.request(`/api/queue${query}`, {
      method: "DELETE",
    });
  },

  /**
   * Clear only the explicitly queued "up next" entries.
   */
  async clearServerUpNext(sessionId?: string): Promise<QueueSuccessResponse> {
    const query = sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}`
      : "";
    return this.request(`/api/queue/up-next${query}`, {
      method: "DELETE",
    });
  },

  // ============================================================================
  // Playback Sessions API
  // ============================================================================

  /**
   * Connect to (or create) the user's session
   */
  async connectSession(
    clientName: string = "ferrotune-web",
    clientId?: string,
  ): Promise<ConnectSessionResponse> {
    return this.request("/api/sessions", {
      method: "POST",
      body: JSON.stringify({ clientName, clientId }),
    });
  },

  /**
   * Get the user's session info
   */
  async getSessionInfo(): Promise<SessionResponse> {
    return this.request("/api/sessions");
  },

  /**
   * List connected clients for the user's session
   */
  async listClients(): Promise<ClientListResponse> {
    return this.request("/api/sessions/clients");
  },

  /**
   * Send heartbeat for a session (keeps it alive, updates playback state)
   */
  async sessionHeartbeat(
    sessionId: string,
    params: {
      clientId?: string;
      clientName?: string;
      isPlaying?: boolean;
      currentIndex?: number;
      positionMs?: number;
      currentSongId?: string;
      currentSongTitle?: string;
      currentSongArtist?: string;
    } = {},
  ): Promise<SessionSuccessResponse> {
    return this.request(
      `/api/sessions/${encodeURIComponent(sessionId)}/heartbeat`,
      {
        method: "POST",
        body: JSON.stringify(params),
      },
      true, // Silent — session cleanup is handled by recovery, not error toasts
    );
  },

  /**
   * Send a remote command to a session (play, pause, next, etc.)
   */
  async sendSessionCommand(
    sessionId: string,
    action: string,
    positionMs?: number,
    volume?: number,
    isMuted?: boolean,
    clientName?: string,
    clientId?: string,
    resumePlayback?: boolean,
    currentIndex?: number,
    wakeTarget?: boolean,
  ): Promise<SessionSuccessResponse> {
    return this.request(
      `/api/sessions/${encodeURIComponent(sessionId)}/command`,
      {
        method: "POST",
        body: JSON.stringify({
          action,
          positionMs,
          volume,
          isMuted,
          clientName,
          clientId,
          resumePlayback,
          currentIndex,
          wakeTarget,
        }),
      },
      true, // Silent — session errors are recovered automatically
    );
  },

  /**
   * Get the SSE stream URL for session events
   */
  getSessionEventsUrl(
    sessionId: string,
    clientId?: string,
    clientName?: string,
    deviceLabel?: string,
  ): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    if (clientId) params.set("clientId", clientId);
    if (clientName) params.set("clientName", clientName);
    if (deviceLabel) params.set("deviceLabel", deviceLabel);
    return this.buildAdminUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/events?${params.toString()}`,
    );
  },

  /**
   * Get the URL of the beacon endpoint used to explicitly disconnect a client
   * (sent via `navigator.sendBeacon` on tab close). The URL carries the URL
   * token, so the request authenticates without a Bearer header (which
   * `sendBeacon` cannot reliably set).
   */
  getDisconnectClientBeaconUrl(sessionId: string, clientId: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    params.set("clientId", clientId);
    return this.buildAdminUrl(
      `/api/sessions/${encodeURIComponent(sessionId)}/clients/${encodeURIComponent(clientId)}?${params.toString()}`,
    );
  },

  /**
   * Explicitly disconnect a client from a session (server-side cleanup,
   * bypasses the heartbeat grace period). Prefer `sendBeacon` with
   * `getDisconnectClientBeaconUrl` for tab-close, since `fetch` may be
   * cancelled during page unload.
   */
  async disconnectClient(
    sessionId: string,
    clientId: string,
  ): Promise<SessionSuccessResponse> {
    return this.request(
      `/api/sessions/${encodeURIComponent(sessionId)}/clients/${encodeURIComponent(clientId)}`,
      { method: "DELETE" },
      true, // Silent — best-effort cleanup
    );
  },
});

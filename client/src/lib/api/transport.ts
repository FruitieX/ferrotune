import { toast } from "sonner";
import type { OidcConfigResponse } from "./generated/OidcConfigResponse";
import type { QueueSourceRequest } from "./generated/QueueSourceRequest";
import type {
  ServerConnection,
  MusicFoldersResponse,
  AuthLoginResponse,
  AuthMeResponse,
  AuthSessionRefreshResponse,
  AuthUrlTokenResponse,
} from "./types";
import type { TranscodeCacheStatusResponse } from "./generated/TranscodeCacheStatusResponse";
import type { SetupStatusResponse } from "./generated/SetupStatusResponse";

/** A collection source for queue/playlist commands; `sourceId` may be omitted. */
export type QueueSourceInput = Omit<QueueSourceRequest, "sourceId"> & {
  sourceId?: string;
};

// Ping response is empty
type PingResponse = Record<string, never>;

export const API_VERSION = "1.16.1";
export const CLIENT_NAME = "ferrotune-web";

/** Returns the session client name reported by the web client. */
export function getClientName(): string {
  return CLIENT_NAME;
}

/**
 * Utility function to build query string from object params
 * Filters out undefined and null values
 */
function buildQueryString(params: Record<string, unknown>): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      searchParams.set(key, String(value));
    }
  }
  return searchParams.toString();
}

/**
 * Build endpoint URL with optional query string
 */
export function buildEndpoint(
  base: string,
  params: Record<string, unknown>,
): string {
  const queryString = buildQueryString(params);
  return queryString ? `${base}?${queryString}` : base;
}

/**
 * Custom error class for API errors with status code
 */
export class FerrotuneApiError extends Error {
  status: number;
  code: number; // Alias for backwards compatibility

  constructor(status: number, message: string) {
    super(message);
    this.name = "FerrotuneApiError";
    this.status = status;
    this.code = status; // Keep for backwards compatibility
  }
}

// Rate-limit network error toasts to avoid spam when offline
const NETWORK_ERROR_TOAST_INTERVAL_MS = 10_000;
let lastNetworkErrorToastTime = 0;
let networkErrorToastsSuppressedUntil = 0;
let networkErrorToastsSuppressedForOfflineMode = false;

/**
 * Temporarily suppress network error toasts for `durationMs` milliseconds.
 * Useful when resuming from background where the first requests may fail
 * before the network stack is ready.
 */
export function suppressNetworkErrorToasts(durationMs: number) {
  networkErrorToastsSuppressedUntil = Math.max(
    networkErrorToastsSuppressedUntil,
    Date.now() + durationMs,
  );
}

/** Keep expected connection failures silent while reachability checks say offline. */
export function setNetworkErrorToastsSuppressedForOfflineMode(
  suppressed: boolean,
) {
  networkErrorToastsSuppressedForOfflineMode = suppressed;
}

function showNetworkErrorToast(message: string) {
  if (networkErrorToastsSuppressedForOfflineMode) return;
  // Suppress when the browser reports offline — we know the network is down
  if (typeof navigator !== "undefined" && !navigator.onLine) return;
  // Suppress during post-resume grace period
  if (Date.now() < networkErrorToastsSuppressedUntil) return;
  const now = Date.now();
  if (now - lastNetworkErrorToastTime < NETWORK_ERROR_TOAST_INTERVAL_MS) return;
  lastNetworkErrorToastTime = now;
  toast.error(message);
}

/**
 * Get a user-friendly error message based on status code and error details
 */
function getUserFriendlyErrorMessage(
  status: number,
  serverMessage?: string,
): string {
  switch (status) {
    case 400:
      return serverMessage || "Invalid request. Please check your input.";
    case 401:
      return "Session expired. Please log in again.";
    case 403:
      return "You don't have permission to perform this action.";
    case 404:
      return serverMessage || "The requested resource was not found.";
    case 409:
      return serverMessage || "Conflict: The resource already exists.";
    case 413:
      return "Data too large. Please try with less data.";
    case 429:
      return "Too many requests. Please try again later.";
    case 500:
      return "Server error. Please try again later.";
    case 502:
    case 503:
    case 504:
      return "Server is temporarily unavailable. Please try again later.";
    default:
      return serverMessage || `Request failed (${status})`;
  }
}

export class ClientTransport {
  private serverUrl: string;
  private sessionToken?: string;
  private sessionExpiresAt?: string;
  private urlToken?: string;
  private urlTokenExpiresAt?: string;
  private urlTokenRefreshTimer?: ReturnType<typeof setTimeout>;
  private onUrlTokenRefreshed?: (response: AuthUrlTokenResponse) => void;

  constructor(connection: ServerConnection) {
    this.serverUrl = connection.serverUrl.replace(/\/$/, "");
    this.sessionToken = connection.sessionToken;
    this.sessionExpiresAt = connection.sessionExpiresAt;
    this.urlToken = connection.urlToken;
    this.urlTokenExpiresAt = connection.urlTokenExpiresAt;
    this.scheduleUrlTokenAutoRefresh();
  }

  async login(
    username: string,
    password: string,
    clientName: string = getClientName(),
  ): Promise<AuthLoginResponse> {
    return this.request<AuthLoginResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, clientName }),
    });
  }

  /** Whether the server offers "Sign in with passkey" (OIDC). */
  async oidcConfig(): Promise<OidcConfigResponse> {
    return this.request<OidcConfigResponse>("/api/auth/oidc/config", {}, true);
  }

  /** Redeems the single-use code from an OIDC sign-in for a session. */
  async oidcExchange(
    code: string,
    codeVerifier: string | null,
    clientName: string = getClientName(),
  ): Promise<AuthLoginResponse> {
    return this.request<AuthLoginResponse>(
      "/api/auth/oidc/exchange",
      {
        method: "POST",
        body: JSON.stringify({ code, codeVerifier, clientName }),
      },
      true,
    );
  }

  async logout(): Promise<void> {
    await this.request<void>("/api/auth/logout", { method: "POST" });
    this.sessionToken = undefined;
    this.sessionExpiresAt = undefined;
    this.urlToken = undefined;
    this.urlTokenExpiresAt = undefined;
  }

  async me(): Promise<AuthMeResponse> {
    return this.request<AuthMeResponse>("/api/auth/me");
  }

  async refreshSession(): Promise<AuthSessionRefreshResponse> {
    const response = await this.request<AuthSessionRefreshResponse>(
      "/api/auth/refresh",
      { method: "POST" },
      true,
    );
    this.sessionExpiresAt = response.sessionExpiresAt;
    return response;
  }

  async refreshUrlToken(scope: string = "all"): Promise<AuthUrlTokenResponse> {
    const response = await this.request<AuthUrlTokenResponse>(
      "/api/auth/url-token",
      {
        method: "POST",
        body: JSON.stringify({ scope }),
      },
      true, // Mostly runs in the background; callers handle failures
    );
    this.urlToken = response.urlToken;
    this.urlTokenExpiresAt = response.urlTokenExpiresAt;
    this.sessionExpiresAt = response.sessionExpiresAt;
    this.onUrlTokenRefreshed?.(response);
    this.scheduleUrlTokenAutoRefresh();
    return response;
  }

  /** Refresh the URL token if it is about to expire, or anyway with `force`. */
  async ensureUrlToken({
    force = false,
  } = {}): Promise<AuthUrlTokenResponse | null> {
    if (!this.sessionToken || !(force || this.shouldRefreshUrlToken())) {
      return null;
    }

    return this.refreshUrlToken();
  }

  /**
   * Register a listener that is invoked whenever the URL token is refreshed
   * (including proactive background refreshes). Used to persist the new token
   * to the auth store so it survives reloads/account switches.
   */
  setUrlTokenRefreshListener(
    listener: ((response: AuthUrlTokenResponse) => void) | undefined,
  ): void {
    this.onUrlTokenRefreshed = listener;
  }

  /** Whether a URL token is currently available for media/stream requests. */
  hasUrlToken(): boolean {
    return !!this.urlToken;
  }

  /**
   * Rewrite the `urlToken` query parameter of an existing stream/media URL to
   * the current (possibly just-refreshed) token. Returns the URL unchanged if
   * no token is available. Used by playback error recovery so a reload after a
   * token refresh uses the fresh credential instead of the stale one.
   */
  withFreshUrlToken(url: string): string {
    if (!this.urlToken) {
      return url;
    }
    try {
      const parsed = new URL(url);
      parsed.searchParams.set("urlToken", this.urlToken);
      return parsed.toString();
    } catch {
      return url;
    }
  }

  /** Stop the proactive URL-token auto-refresh timer (e.g. on disconnect). */
  stopUrlTokenAutoRefresh(): void {
    if (this.urlTokenRefreshTimer !== undefined) {
      clearTimeout(this.urlTokenRefreshTimer);
      this.urlTokenRefreshTimer = undefined;
    }
  }

  /**
   * Schedule a background refresh of the URL token shortly before it expires.
   * This keeps long-running playback sessions authenticated without relying on
   * window focus/visibility events. Timers can be throttled while the tab is
   * backgrounded, so playback error recovery still force-refreshes as a backstop.
   */
  private scheduleUrlTokenAutoRefresh(): void {
    this.stopUrlTokenAutoRefresh();

    if (typeof window === "undefined" || !this.sessionToken || !this.urlToken) {
      return;
    }

    const expiresAt = this.urlTokenExpiresAt
      ? Date.parse(this.urlTokenExpiresAt)
      : NaN;
    if (!Number.isFinite(expiresAt)) {
      return;
    }

    // Refresh ~2 minutes before expiry, clamped so we never busy-loop and never
    // schedule absurdly far out (setTimeout max is ~24.8 days).
    const REFRESH_SKEW_MS = 2 * 60 * 1000;
    const MIN_DELAY_MS = 15 * 1000;
    const MAX_DELAY_MS = 6 * 60 * 60 * 1000;
    const delay = Math.min(
      Math.max(expiresAt - Date.now() - REFRESH_SKEW_MS, MIN_DELAY_MS),
      MAX_DELAY_MS,
    );

    this.urlTokenRefreshTimer = setTimeout(() => {
      this.urlTokenRefreshTimer = undefined;
      void this.refreshUrlToken().catch((error) => {
        console.warn("[Auth] Proactive URL token refresh failed", error);
        // Retry on a short delay so transient failures don't disable refresh.
        if (typeof window !== "undefined" && this.sessionToken) {
          this.urlTokenRefreshTimer = setTimeout(() => {
            this.urlTokenRefreshTimer = undefined;
            void this.refreshUrlToken().catch(() => {
              // Give up until the next successful refresh reschedules.
            });
          }, 30 * 1000);
        }
      });
    }, delay);
  }

  // System endpoints
  async ping(
    options: { signal?: AbortSignal; silent?: boolean } = {},
  ): Promise<PingResponse> {
    return this.request<PingResponse>(
      "/api/ping",
      { signal: options.signal },
      options.silent,
    );
  }

  async completeSetup(): Promise<SetupStatusResponse> {
    return this.request<SetupStatusResponse>("/api/setup/complete", {
      method: "POST",
    });
  }

  async getMusicFolders(): Promise<MusicFoldersResponse> {
    return this.request<MusicFoldersResponse>("/api/music-folders");
  }

  // Media URL builders (no fetch, returns URL string)
  getStreamUrl(
    id: string,
    options?: {
      maxBitRate?: number;
      format?: string;
      timeOffset?: number;
      seekMode?: "accurate" | "coarse";
    },
  ): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);

    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    params.set("id", id);
    if (options?.maxBitRate)
      params.set("maxBitRate", String(options.maxBitRate));
    if (options?.format) params.set("format", options.format);
    if (options?.timeOffset !== undefined && options.timeOffset > 0)
      params.set("timeOffset", String(Math.floor(options.timeOffset)));
    if (options?.seekMode) params.set("seekMode", options.seekMode);

    return `${this.serverUrl}/api/stream?${params.toString()}`;
  }

  getTranscodeCacheStatus(
    id: string,
    options?: { maxBitRate?: number; format?: string },
  ): Promise<TranscodeCacheStatusResponse> {
    const endpoint = buildEndpoint("/api/transcode-cache/status", {
      id,
      maxBitRate: options?.maxBitRate,
      format: options?.format,
    });
    return this.request<TranscodeCacheStatusResponse>(endpoint, {}, true);
  }

  /**
   * Get cover art URL for a given ID
   * @param id - The cover art ID (album, song, artist, or playlist)
   * @param size - Size tier: "small" (for rows/lists), "medium" (for cards), or "large" (original)
   *               For backwards compatibility, numeric sizes are also accepted and mapped to tiers
   * @param cacheBuster - Optional cache buster (e.g. cover art hash) to force browser refresh
   */
  getCoverArtUrl(
    id: string,
    size?: "small" | "medium" | "large" | number,
    cacheBuster?: string,
  ): string {
    // Convert numeric sizes to tier names for efficiency
    let sizeParam: string | undefined;
    if (typeof size === "number") {
      if (size <= 80) {
        sizeParam = "small";
      } else if (size <= 256) {
        sizeParam = "medium";
      } else {
        sizeParam = "large";
      }
    } else {
      sizeParam = size;
    }

    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    params.set("id", id);
    if (sizeParam) params.set("size", sizeParam);
    if (cacheBuster) params.set("_", cacheBuster);

    return `${this.serverUrl}/api/cover-art?${params.toString()}`;
  }

  getDownloadUrl(id: string): string {
    const params = new URLSearchParams();
    this.addUrlToken(params);
    params.set("v", API_VERSION);
    params.set("c", CLIENT_NAME);
    params.set("id", id);

    return `${this.serverUrl}/api/download?${params.toString()}`;
  }

  // Admin API methods
  buildAdminUrl(endpoint: string): string {
    return `${this.serverUrl}${endpoint}`;
  }

  getAuthorizationHeader(): string | undefined {
    if (!this.sessionToken) {
      return undefined;
    }

    return `Bearer ${this.sessionToken}`;
  }

  addUrlToken(params: URLSearchParams): void {
    if (this.urlToken) {
      params.set("urlToken", this.urlToken);
    }
  }

  private shouldRefreshUrlToken(): boolean {
    if (!this.urlToken || !this.urlTokenExpiresAt) {
      return true;
    }

    const expiresAt = Date.parse(this.urlTokenExpiresAt);
    if (!Number.isFinite(expiresAt)) {
      return true;
    }

    return expiresAt - Date.now() < 2 * 60 * 1000;
  }

  async request<T>(
    endpoint: string,
    options: RequestInit = {},
    /** If true, don't show error toast on failure */
    silent: boolean = false,
  ): Promise<T> {
    const url = this.buildAdminUrl(endpoint);

    // Build auth header
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.headers as Record<string, string>),
    };

    const authorization = this.getAuthorizationHeader();
    if (authorization) {
      headers["Authorization"] = authorization;
    }

    let response: Response;
    try {
      response = await fetch(url, {
        ...options,
        headers,
      });
    } catch (fetchError) {
      // Check if this is an abort error
      if (
        fetchError instanceof DOMException &&
        fetchError.name === "AbortError"
      ) {
        throw fetchError; // Re-throw abort errors without toast
      }
      // Network error (offline, connection refused, etc.)
      const message = "Network error. Please check your connection.";
      if (!silent) {
        showNetworkErrorToast(message);
      }
      throw new FerrotuneApiError(0, message);
    }

    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const serverMessage = data.error as string | undefined;
      const userMessage = getUserFriendlyErrorMessage(
        response.status,
        serverMessage,
      );

      if (!silent) {
        // Rate-limit server unavailability errors (502/503/504) the same as
        // network errors to avoid toast spam during connectivity issues
        if (response.status >= 502 && response.status <= 504) {
          showNetworkErrorToast(userMessage);
        } else {
          toast.error(userMessage);
        }
      }

      throw new FerrotuneApiError(
        response.status,
        serverMessage || `HTTP error: ${response.status}`,
      );
    }

    // Handle 204 No Content responses
    if (response.status === 204) {
      return undefined as T;
    }

    // Handle 200 OK with empty body (some endpoints return just status code)
    const contentLength = response.headers.get("content-length");
    if (contentLength === "0") {
      return undefined as T;
    }

    // Try to parse as JSON, but handle empty responses gracefully
    const text = await response.text();
    if (!text) {
      return undefined as T;
    }

    return JSON.parse(text) as T;
  }
  // Get auth headers for streaming requests
  getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    const authorization = this.getAuthorizationHeader();
    if (authorization) {
      headers["Authorization"] = authorization;
    }
    return headers;
  }
}

// Domain methods share the same session and can call sibling methods.
export function defineDomain<T extends object>(
  methods: T & ThisType<ClientTransport & T>,
): T {
  return methods;
}

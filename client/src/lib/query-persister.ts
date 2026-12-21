import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { del } from "idb-keyval";
import {
  cacheGetForAccount,
  cacheSetForAccount,
  cacheDelForAccount,
} from "@/lib/cache-store";

/**
 * Persists React Query cache to IndexedDB via the unified cache store so the
 * home page and library views can render immediately from cached data on
 * subsequent visits.
 *
 * Only persist the selected query families and Home-specific results.
 */

/** Query key prefixes worth persisting across sessions. */
const PERSISTED_QUERY_PREFIXES = new Set([
  "albums",
  "songs",
  "playlists",
  "artists",
  "playlistFolders",
  "smartPlaylists",
  "queue",
  "continue-listening",
  "home-rediscover",
  "album",
  "artist",
  "smartPlaylist",
]);

/** How long persisted cache entries stay valid (30 days). */
export const PERSIST_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30;

/**
 * Increment whenever a persisted API response changes incompatibly. TanStack
 * removes blobs written with an older buster before hydrating React, so a new
 * bundle cannot render stale DTO shapes while the fresh request is in flight.
 */
export const PERSISTED_QUERY_CACHE_BUSTER = "2";

/**
 * React Query implements gcTime with timers, and JS runtimes clamp timer
 * durations to a signed 32-bit integer. Keep persisted maxAge at 30 days, but
 * clamp in-memory gcTime so production builds do not emit TimeoutOverflowWarning.
 */
const MAX_TIMER_DURATION_MS = 2_147_483_647;
export const PERSIST_GC_TIME_MS = Math.min(
  PERSIST_MAX_AGE_MS,
  MAX_TIMER_DURATION_MS,
);

export function shouldPersistQuery(queryKey: readonly unknown[]): boolean {
  const prefix = queryKey[0];
  if (prefix === "most-liked" && queryKey[1] === "home") return true;
  if (
    prefix === "discovery" &&
    queryKey[1] === "similar-songs" &&
    queryKey[2] === "home"
  )
    return true;
  return typeof prefix === "string" && PERSISTED_QUERY_PREFIXES.has(prefix);
}

function createAccountBackedStorage(accountKeyStr: string) {
  return {
    getItem: async (key: string) =>
      (await cacheGetForAccount<string>(accountKeyStr, key)) ?? null,
    setItem: async (key: string, value: string) => {
      await cacheSetForAccount(accountKeyStr, key, value, { pinned: true });
    },
    removeItem: async (key: string) => {
      await cacheDelForAccount(accountKeyStr, key);
    },
  };
}

const persisterCache = new Map<
  string,
  ReturnType<typeof createAsyncStoragePersister>
>();

/**
 * Returns a per-account IndexedDB persister so each account keeps its own
 * cache. Persisters are cached by account key for reuse.
 */
export function getAccountPersister(accountKeyStr: string) {
  let persister = persisterCache.get(accountKeyStr);
  if (!persister) {
    persister = createAsyncStoragePersister({
      storage: createAccountBackedStorage(accountKeyStr),
      key: `rq-blob`,
      throttleTime: 2000,
    });
    persisterCache.set(accountKeyStr, persister);
  }
  return persister;
}

/**
 * Remove the legacy unified cache key that was used before per-account
 * persistence was introduced. Safe to call multiple times (no-op if missing).
 */
export function cleanupLegacyCache() {
  del("REACT_QUERY_OFFLINE_CACHE").catch(() => {});
}

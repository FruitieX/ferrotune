import { atom } from "jotai";

/**
 * True when the app cannot reach the Ferrotune server at all. Toggled by
 * the network listener + reachability probe in `useOfflineMode`
 * (mounted in providers.tsx).
 *
 * When `true`, the UI dims songs (they cannot be streamed) and the auth
 * bootstrap skips the `/api/auth/me` round-trip.
 */
export const isOfflineModeAtom = atom<boolean>(false);

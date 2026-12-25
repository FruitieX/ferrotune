# Web client guide (`client/`)

Read the root [AGENTS.md](../AGENTS.md) first. Vite, React, React Router,
TailwindCSS, Jotai.

## Conventions

**State Management**: Jotai atoms in `src/lib/store/`
**API Client**: `src/lib/api/client.ts` wraps native `/api` calls
**Components**: Shadcn/ui components in `src/components/ui/`
**Routing**: React Router routes are declared in `src/routes.tsx`; Vite entrypoint is `src/main.tsx`
**Logging**: diagnostics use `console.debug` (hidden unless the console shows verbose messages); ESLint rejects `console.log`/`console.info` in `src/`.
**Navigation**: use React Router directly (`Link to=`, `useNavigate`, `useLocation`, `useSearchParams`). A navigation that shouldn't reset the main scroll position passes `state: { preventScrollReset: true }` (read by `main-content.tsx`).
**Types**: use the generated types in `src/lib/api/generated/`; never write
request/response shapes by hand.
**Lists**: anything from the library (songs, albums, playlists, queue, search
results) is virtualized (`@tanstack/react-virtual`) with infinite scroll. The
server filters and sorts, never the client.
**React Compiler** is on: no `React.memo`, `useMemo` or `useCallback`.
**Event streams**: open every server-sent event stream with `openEventStream()`
(`src/lib/api/event-stream.ts`), never `new EventSource`. It renews the
short-lived URL token before each reconnect.
**Client instance**: call `getClient()` when you need it and don't keep the
result in a long-lived effect: each token refresh replaces the client.
**Admin-only UI**: the tagger is only offered when `canEditLibraryAtom`
(`src/lib/store/user.ts`) allows it.

New features need Playwright tests in `e2e/`. Wait for elements or requests, not
timeouts, and don't use `Promise.race`.

## Shared components (`src/components/shared/`)

| Component                                                  | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media-menu-items.tsx`                                     | Polymorphic menu items for ContextMenu/DropdownMenu                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `details-dialog.tsx`                                       | Unified details dialog for songs/albums/artists                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `media-card.tsx`                                           | Shared media card component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `action-bar.tsx`                                           | Shared action bar component                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `shuffle-mode-picker.tsx` + `../player/shuffle-button.tsx` | `ShuffleModePicker` (modes with descriptions and sliders, for settings and the player) and `ShuffleButton` (click toggles, hold or right-click picks a mode) for every player surface. Names and descriptions: `@/lib/utils/shuffle-modes.ts`, repeated in Android's `ShuffleModePicker.kt`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `../queue/queue.tsx`                                       | `QueueSidebar` (app queue sidebar, xl+) and `FullscreenQueuePanel` (beside the desktop fullscreen player at ≥1280px; toggled by its Queue button, remembered in `fullscreenQueuePanelOpenAtom`), sharing one panel body. The list draws variable-height section headers ("Up next", "Next from <source>"), dims played rows, and draws the up-next rows as one card. Sections follow from positions (`currentIndex`, `upNextCount`); any row can be dragged anywhere and the server decides membership by where it lands (`@/lib/queue/queue-move.ts` `queueMoveResult()` mirrors the rule for optimistic updates). `QueueOptionsMenu` offers Endless autoplay, Clear up next (keeps the playlist) and Clear all |
| `../playlists/smart-playlist-cards.tsx`                    | Smart playlist grid card and list row (Playlists page, search results)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `media-menu-items.tsx` + `@/lib/store/likes.ts`            | Song likes (`POST /api/songs/{id}/like`): Like and Undo Like are in both players’ song menus. `useSongLike(song)` gives `likeCount`, `recentlyLiked` (the next tap undoes, `LIKE_UNDO_WINDOW_MS`) and `toggleLike`, keeps the server's answer in an atom family so every view shows it, and updates the starred store. Song menus show `songLikeMenuLabel()`; Home has a "Most Liked" section (`mostLiked` queue source, `GET /api/songs/most-liked`)                                                                                                                                                                                                                                                            |

**Menu Items Example:**

```tsx
// ✅ Good - Use shared menu items with component adapters
import { AlbumMenuItems, MenuComponents } from "@/components/shared/media-menu-items";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";

const contextMenuComponents: MenuComponents = {
  Item: ContextMenuItem,
  Separator: ContextMenuSeparator,
};

<AlbumMenuItems
  components={contextMenuComponents}
  handlers={{ handlePlay, handleShuffle, ... }}
  state={{ isStarred }}
  album={{ artistId: album.artistId }}
/>

// ❌ Bad - Don't duplicate menu item JSX across ContextMenu and DropdownMenu variants
```

## API client utilities (`src/lib/api/`)

```typescript
// ✅ Good - Use buildEndpoint for query parameters
const endpoint = buildEndpoint(`/api/artists/${id}`, {
  sort: options?.sort,
  sortDir: options?.sortDir,
  filter: options?.filter,
});

// ❌ Bad - Don't manually construct URLSearchParams
const params = new URLSearchParams();
if (options?.sort) params.set("sort", options.sort);
// ... repeated code
```

## Sorting and columns

| Module                          | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@/lib/sorting.ts`              | Every sort menu: option lists typed against the generated sort enums (`LIBRARY_SONG_SORT_OPTIONS`, `SONG_SORT_OPTIONS`, `ALBUM_SONG_SORT_OPTIONS` (Track Number), `ARTIST_SONG_SORT_OPTIONS` (Album Order), `PLAYLIST_SONG_SORT_OPTIONS`/`SMART_PLAYLIST_SONG_SORT_OPTIONS` (Playlist Order), `ALBUM_SORT_OPTIONS`, `HOME_ALBUM_SORT_OPTIONS`, `ARTIST_SORT_OPTIONS`, `GENRE_SORT_OPTIONS`, `PLAYLISTS_SORT_OPTIONS`) with exhaustive label records, plus `nextSortConfig()` (a new field starts in `defaultSortDirection()`: counts, dates and ratings descending; the active field flips; `custom`/`recommended`/`trackNumber` have no direction). Toolbars take `sortOptions` and a `defaultSort` for the reset chip |
| `@/lib/hooks/use-keyed-sort.ts` | `useKeyedSort(mapAtom, id, fallback)`: one sort per item in a server-synced map (`playlistSortsAtom`, `smartPlaylistSortsAtom`, `homeSectionSortsAtom`); choosing the fallback drops the entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `@/lib/store/ui.ts`             | Library tabs keep their own sort (`library-song-sort`, `library-album-sort`, `library-artist-sort`, `library-genre-sort`) and view mode; song lists are always lists (grid/list is for albums, artists, genres and playlists). Column choices (`songColumnsAtom()`) are per browser on purpose, so a phone and a desktop keep different columns; history, favorite songs and smart playlists have their own, search song results follow the library songs columns (`songColumnProps()` in `song-row.tsx`)                                                                                                                                                                                                               |

## Route helpers (`src/lib/utils/source-links.ts`)

| Helper                     | Purpose                                                                    |
| -------------------------- | -------------------------------------------------------------------------- |
| `getPlaylistDetailsHref()` | Route shared playlist/smart-playlist links to the correct page variant     |
| `getSongRadioHref()`       | Build the dedicated Song Radio page URL from a seed song ID                |
| `getQueueSourceHref()`     | Reuse source-to-route mapping for queue banners and other source-linked UI |

## Home customization (`src/lib/utils/`)

| Module             | Purpose                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `home-sections.ts` | Home section defaults, normalization, display presentation, section detail links, queue filters, and playlist-backed custom section creation |
| `home-tiles.ts`    | Home quick tile defaults, normalization, settings requirements, display presentation, and section-aware queue/link actions                   |

The forgotten-favorites thresholds are one global setting (`forgottenFavoritesSettingsAtom`, Settings → Home Sections → `ForgottenFavoritesSettings`); after saving, call `flushPendingWrites()` and `invalidateForgottenFavoritesQueries()` so lists refetch only once the server has the value.

Server-backed UI preferences such as Home tiles and sections use `atomWithServerStorage`. That helper keeps an account-scoped memory cache and mirrors values into the shared IndexedDB cache store, so account switches can render the correct Home/settings state before the fresh server preference fetch completes.

## Persistent query cache (`src/lib/query-persister.ts`)

`PERSISTED_QUERY_CACHE_BUSTER` versions API DTOs stored by TanStack Query in
the account-scoped IndexedDB cache. Increment it whenever a persisted response
shape changes incompatibly; do not hydrate old DTOs and patch them with legacy
field fallbacks in components.

## Hooks (`src/lib/hooks/`)

| Hook                          | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `use-album-actions.ts`        | Album playback/queue/starring actions                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `use-artist-actions.ts`       | Artist playback/queue/starring actions                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `use-song-actions.ts`         | Song playback/queue/starring/rating actions                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `use-session-owner-state.ts`  | Shared session ownership snapshot handling and foreground recovery                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `use-star.ts`                 | Generic starring state management                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `use-list-reorder.tsx`        | Drag-to-reorder for virtualized lists (queue panel, playlist detail): rows carry `data-reorder-row` + `data-reorder-index`, handles spread `handleProps(index)` (pointer drag, Up/Down keys). The floating row and drop line move via direct style writes and the target is hit-tested against rendered rows, so rows re-render only at drag start/end; edge auto-scroll included. Pair with an optimistic move (`moveInQueueAtom`, `useSparsePagination().moveItem`) so drops never snap back |
| `keyboard-shortcut-target.ts` | `resolveShortcut(event, target)`: maps a keydown to a global player shortcut, leaving modified keys to the browser and Space/arrows/letters to focused buttons, menus, sliders and dialogs (used by `use-keyboard-shortcuts.ts`)                                                                                                                                                                                                                                                               |

## Listening history (`src/lib/audio/listening.ts`)

`ListeningTracker` accounts one player's plays (`start`/`track`/`pause`/`finish`, reports to `POST /api/listening` keyed by `startedAt`); `checkAndScrobble()` takes the tracker whose play it checks. The tab's own audio uses `localListening` (the `startListening()`/`logListeningTimeAndReset()` wrappers). `use-cast.ts` keeps its own tracker for the Cast receiver and feeds it the receiver's status (`observe()`), because the tab's track loader follows the shared queue while casting and would end the receiver's plays early. `client/e2e/cast-listening.spec.ts` checks finished, skipped and paused receiver plays against a scriptable fake Cast SDK.

## Queue helpers (`src/lib/queue/`)

| Module                | Purpose                                                            | Key Functions                                                |
| --------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------ |
| `current-position.ts` | Source-aware now-playing matching for virtualized collection views | `queueSourceMatchesView()`, `getCurrentQueuePositionMatch()` |

## Cast receiver (`../cast-receiver/`)

Ferrotune's own Cast Web Receiver (CAF), app ID `3C15F5ED` in the Google Cast
SDK Developer Console, served from GitHub Pages
(`https://fruitiex.github.io/ferrotune/cast-receiver/`, deployed by
`.github/workflows/cast-receiver.yml` on pushes touching it). One app ID serves
every Ferrotune server: senders pass stream/cover URLs with media URL tokens,
and the receiver draws the web fullscreen player from the queue items (cover
backdrop, waveform from `GET /api/songs/{id}/waveform` with the stream's
`urlToken`, which the server accepts as media and allows from
`CAST_RECEIVER_ORIGIN`; up next; accent from `customData.accent`). It seeks
playback stuck buffering for 5 s (`StallWatchdog`, twice per stall) before the
sender-side recovery kicks in. Senders: `FERROTUNE_CAST_RECEIVER_APP_ID` in
`client/src/lib/cast/constants.ts` (`VITE_CHROMECAST_RECEIVER_APP_ID`
overrides it), `android/core/media/.../cast/CastManager.kt` and the Tauri
plugin's `CastOptionsProvider`. The phone or tab still relays commands,
queue extensions and play reports. Preview it in a browser with `?demo`
(`&state=paused|buffering&cover=<url>&accent=%23rrggbb`); e2e:
`client/e2e/cast-receiver.spec.ts` (fake CAF SDK, real server). The app is
published, so every Cast device runs it; changes deploy with the Pages workflow
and need no console step.

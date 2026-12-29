# Backend guide (`src/`)

Read the root [AGENTS.md](../AGENTS.md) first. Rust, Axum, SeaORM (over sqlx),
Tokio. The server runs on **SQLite and Postgres**, and every query and migration
has to work on both.

## Conventions

**Response Format**: Native API endpoints return JSON and use HTTP status codes directly.

**Authentication**: Uses the `FerrotuneAuthenticatedUser` extractor. Browser and app clients use bearer session tokens; tests and command-line tools may use HTTP Basic auth. URL-only browser surfaces use short-lived scoped URL tokens.

**Error Handling**: Use `Error` enum in `error.rs`:
- `Error::NotFound(msg)` → 404
- `Error::InvalidRequest(msg)` → 400
- `Error::Auth(msg)` → 401 (also for missing admin rights)
- `Error::Forbidden(msg)` → 403

**Query Parameters**: Use custom deserializers in `query.rs` where endpoints need duplicate-key query parameters or single-value/array compatibility.

**Types**: request/response structs shared with the clients derive `ts_rs::TS`.
Override `i64` fields with `#[ts(type = "number")]` (they export as `bigint`).
Run `moon run generate-bindings` after changing them, then
`moon run android:generate-bindings`.

**Filtering and sorting** always happen on the server, never in a client:
queues are built from the same source, filter and sort.

**Song files**: libraries can hold files with the same relative path. Resolve a
song only in its own library (`songs.music_folder_id`), never by looking for its
`file_path` in every music folder. `tags::get_song_file_path()` does this with
the user's access checked; streaming has its own `song_file()`. New paths from a
request go through `tagger::resolve_path_within_music_folder()`.
`tests/library_isolation.rs` covers this.

**Permissions**: scope reads to the user's libraries. Anything that changes
library files is admin-only (`users::require_admin`; the `/tagger` routes share
one check in `tagger_routes()`).

## Common tasks

### Adding an API endpoint
1. Add the handler to the matching `src/api/*.rs` module and the route to `src/api/routes.rs`.
2. Put queries in `src/db/repo/`.
3. Write Hurl tests in `tests/hurl/ferrotune/`; use a Rust test in `tests/` when files or several users matter.
4. Run `moon run test-integration`.

### Adding a database field
1. Create paired migrations, `migrations/sqlite/NNN_*.sql` and `migrations/postgres/NNN_*.sql`. They run at server startup; there is no migrate command.
2. Update the entity, the row structs in `src/db/models.rs`, the repository and the response structs.

## Database layer (`src/db/`)

| Module | Purpose |
|--------|---------|
| `entity/` | SeaORM entities generated from the Postgres schema. Use them for simple CRUD. |
| `models.rs`, `dto/` | Row structs (`sea_orm::FromQueryResult` + `serde`) returned by repositories and API responses. |
| `repo/` | One module per domain; the only place for application queries. Handlers, the watcher, thumbnails, bliss etc. call `repo::*` instead of querying themselves. File lookups: `repo::browse::accessible_song_with_folder()` (user-scoped) and `repo::media::get_song_with_folder_path()`. |
| `queries.rs` | Compatibility re-exports only; import from `repo` directly. |
| `dialect.rs` | Expressions that differ between SQLite and Postgres. |
| `repo/song_likes.rs` | Repeatable song likes on top of favorites: one `song_likes` row per like; a tap within `LIKE_UNDO_WINDOW` (12 h) of the newest like undoes it, liking an unfavorited song favorites it and undoing that like unfavorites it. `Song.like_count`/`last_liked` are filled by `attach_song_likes()` in per-user song fetches and by an `lk` join in search and smart playlist SQL (`likes` sort, `minLikes`/`maxLikes` filters, `likes` rule field). Key APIs: `toggle_song_like()`, `song_like_map()`, `attach_song_likes()`, `list_most_liked()`, `count_likes_between()`, `top_liked_between()` |
| `repo/listening.rs` (listening time) | `listening_sessions` hold how long each play was listened to; `POST /api/listening` takes `startedAt` (Unix ms), which with the song identifies the play, so clients repeat reports freely (growing totals, lost responses, offline retries) and the server keeps one session. `Song.listening_seconds` and the `listeningTime` sort (library, albums, artists, genres, playlists, favorites, history, smart playlists) share one expression that counts a session for at most twice the song's length. The `recentPlays`/`recentListeningTime` sorts count only the last `RECENT_STATS_DAYS` (30) days. Key APIs: `listening_seconds_sql()`, `attach_song_listening_time()`, `find_listening_session()`, `RecentStat` (`sql()`, `from_sort_field()`), `recent_stats_map()` |
| `retry.rs` | `with_retry` for SQLite "database is locked" errors. Wraps `DbErr`. |
| `ordering.rs` | `case_insensitive_order(backend, col)` helper; `song_rating_sql()` / `song_starred_at_sql()` subqueries for the `rating`/`starred` sorts. |

Prefer SeaORM's query builder. Where it can't express a query, use
`sea_orm::Statement` with one SQL text per dialect where they differ:

```rust
// In src/db/repo/, with `Track: FromQueryResult`
let backend = database.sea_backend();
let sql = match backend {
    DbBackend::Sqlite => "SELECT ... WHERE user_id = ?",
    _ => "SELECT ... WHERE user_id = $1",
};
let tracks = Track::find_by_statement(Statement::from_sql_and_values(backend, sql, [user.into()]))
    .all(database.conn())
    .await?;
```

Don't use `sqlx::query_*`: only `src/db/mod.rs` (pool setup and migrations)
depends on sqlx.

## Shared API modules (`src/api/common/`)

| Module | Purpose | Key Functions |
|--------|---------|---------------|
| `utils.rs` | Common formatting utilities | `format_datetime_iso()`, `format_datetime_iso_ms()`, `get_content_type_for_format()`, `parse_inline_images()` |
| `starring.rs` | Star/favorite and rating operations | `star_items()`, `unstar_items()`, `set_item_rating()`, `fetch_starred_content()`, `get_starred_map()`, `get_ratings_map()` |
| `history.rs` | Play history operations | `fetch_play_history()` |
| `scrobbling.rs` | Shared scrobble dedupe/insert utilities | `insert_submission_scrobble_if_not_recent_duplicate()` |
| `playqueue.rs` | Queue utilities | `find_current_index()` |
| `browse.rs` | Browse operations | `get_artists_logic()`, `get_album_logic()`, `song_to_response()`, `song_to_response_with_stats()` |
| `lists.rs` | List generation; forgotten-favorites thresholds come from the user's `forgotten-favorites` preference (clients never send them). Queues materialize a list source's whole set (up to `MAX_QUEUE_SIZE`): the `*_song_models()` functions take any size and the endpoints clamp their page size; `repo::browse::get_songs_by_ids_for_user()` / `get_songs_by_albums_for_user()` chunk long id lists under SQLite's parameter limit | `get_album_list_logic()`, `get_random_songs_logic()`, `get_songs_by_genre_logic()`, `get_most_played_recently_song_models()`, `get_forgotten_favorites_song_models()`, `ForgottenFavoritesSettings::for_user()` |
| `search.rs` | Search operations | `search_artists()`, `search_albums()`, `search_songs()` |
| `search/text.rs` | Matches a search text the same way on SQLite and Postgres: every word starts a word in the title, artist or album. A page that isn't full gets similar matches (inside a word, typos) from the same query with the library's own close words added. Postgres queries have to repeat the indexed `search_text()` expressions. Covered on both databases by `tests/search.rs` | `TextSearch` (`exact()`, `widened()`, `append_closest()`), `TextMatch` (`fts5()`, `push_postgres()`) |
| `sort_fields.rs` | The sort fields each list accepts, as ts-rs enums (`SongSortField`, `AlbumSortField`, `ArtistSortField`, `GenreSortField`, `PlaylistsSortField`) exported to TypeScript and, through the Kotlin generator, to Android. Handlers parse `sort` with `SortField::parse()` and `match` on the enum, so a client menu typed against the enum can't offer a field the server ignores (`tests/hurl/ferrotune/list-sort-fields.hurl`, `sort_field_tests` in `search.rs`) | `SortField` (`ALL`, `as_str()`, `parse()`) |
| `sorting.rs` | Server-side sorting. Every song list endpoint (library search, album/artist, playlist, smart playlist, history, home sections) and the queues started from them accept the same song sort fields as the web `song-list-toolbar.tsx` menu (`tests/hurl/ferrotune/song-sort-fields.hurl` checks each one); in-memory sorts that need per-user data (`rating`, `recentPlays`, `recentListeningTime`) go through `filter_and_sort_songs_for_user()`. Sorted or filtered playlist queues take their order from the page query (`playlist_view_order()` in `queue.rs`) | `filter_and_sort_songs()`, `filter_and_sort_songs_for_user()` |
| `tag_io/` | Format-aware tag listing and editing through lofty's concrete tag types (Vorbis comments, ID3v2 frames, MP4 atoms, APE items), used by the tag editor, batch tag updates and the tagger. Never edit tags through lofty's generic `Tag`: it drops non-standard keys. Only the keys a request names change; binary items (ID3 `PRIV`/`UFID`/`MCDI`, opaque MP4 atoms) are listed read-only. Writes go to a temporary copy that must read back as intended before it replaces the file | `read_tags()`, `update_tags()`, `transfer_tags()`, `CoverArtAction`, `TagIoError` |

## Server runtime and collection commands

| Module | Purpose | Key APIs |
|--------|---------|----------|
| `src/lib.rs` | Canonical standalone/embedded server bootstrap and owned maintenance-task lifecycle | `ServerRuntime::bootstrap()`, `ServerRuntime::bootstrap_with_database()`, `ServerRuntimeOptions`, `CorsPolicy` |
| `src/api/queue.rs` and `src/api/queue/` | The parent defines contracts and notifications. The submodules handle commands, materialization, window reads, reorder operations and tools. Server-side materialization of one or more collection descriptors with stable first-occurrence deduplication; each source may carry the view's `filters`/`sort` like a queue start, so "add to queue" matches "play". The queue reads history · current · up next · rest of the source list. Up next (`play_queue_up_next`) holds only songs that haven't played, always right after the current track: `next` prepends, `end` appends, and a song that starts playing moves into the source list (`play_queue_entries`, the snapshot `queue/start` made; library playlists are never touched) as ordinary history. Moves take the row's index after the move and place it by where it lands (`drop_target`): right below the current track or the last up-next song joins up next, anywhere else is a source row; moving the playing track takes up next along. Edits to a live queue's list store it as ids first (`ensure_materialized`). Clearing up next leaves the source list playing. Up next takes whole sources by id (`materialize_queue_source_ids()`). `play_queues.played_count` counts the entries right before the current one played since the queue started (`GetQueueResponse.historyStart` = current − played): cursor moves go through `PlayQueue::played_count_at()` (forward passes count, going back shortens it; repeat-all wrap resets it), live-list shifts keep it, removing a played row shortens it, and shuffling resets it. A playlist started halfway therefore shows its earlier songs as unplayed. | `QueueSourceRequest`, `materialize_queue_sources()`, `materialize_queue_source_ids()`, `resolve_queue()`, `UpNextLayout`, `drop_target()`, `repo::queue::apply_queue_edit()`, `clear_up_next`, `QueueSongEntry.origin` (`source`/`upNext`), `GetQueueResponse.upNextCount` |
| `src/api/queue_live.rs` | Live queue lists: queues started from a playlist (any sort/filter), the library, a search, a genre or a folder store no rows; each request reads a count and the entries it needs through id-only queries (`repo::playlists::playlist_queue_entries()`, `search::live_search_song_ids()`, `repo::queue_sources::directory_queue_song_ids()`), then loads full songs only for the window. The queue follows its playing entry by key (`current_entry_key`) when the list shifts, shuffles by a seeded hash (`shuffle_order()`, anchored at `shuffle_anchor_key`), leaves out disabled songs, and is stored as ids once its list is edited. See `docs/DESIGN_NOTES.md` | `LiveSource` (`for_source()`, `for_queue()`, `count()`, `entries()`), `LiveEntry`, `shuffle_order()`, `queue::LiveList`, `queue::resolve_queue()`, `queue::notify_live_playlist_queues()` |
| `src/api/shuffle.rs` + `queue/shuffling.rs` + `db/repo/shuffle.rs` | Shuffle modes (the user's `shuffle` preference) and shuffle exclusions. Every path that shuffles a queue goes through `shuffle_live()` or `shuffle_stored()`; see `docs/DESIGN_NOTES.md` | `ShuffleSettings::for_user()`, `ShuffleExcludes`, `play_order()`, `shuffle_live()`, `shuffle_stored()` |
| `src/api/media.rs` | IDs-only snapshots for collection commands | `POST /api/sources/song-ids` |
| `src/push.rs` + `src/api/push_devices.rs` + `db/repo/push_devices.rs` | Push wake-ups (FCM, `FERROTUNE_FCM_SERVICE_ACCOUNT`) for idle native apps, whose session event stream is closed: devices register their token, `GET /api/sessions/clients` lists unconnected ones with `isIdle`, a `takeOver` with `wakeTarget` pushes to the target (never set when a client claims playback for itself), player commands (play, pause, seek, next, …) to an owner without a stream are pushed to it, and diagnostics pulls are pushed when the app's stream is closed or silent. A push-reachable owner keeps ownership when its stream closes; the idle-owner sweep frees the session later. The sender signs the service-account JWT with `ring` and caches the OAuth token | `push::sender()`, `FcmSender::send_data()`, `PUT /api/push/device`, `DELETE /api/push/device/{clientId}`, `wake_for_take_over()`, `wake_for_command()`, `push_diagnostics_request()`, `is_push_reachable()`, `PingResponse.pushEnabled` |
| `src/oidc.rs` + `src/api/oidc_routes.rs` + `db/repo/oidc_identities.rs` | Optional passkey sign-in through an OIDC provider (Pocket ID, `FERROTUNE_OIDC_*`, see `docs/ENVIRONMENT.md`). The server is the relying party: `GET /api/auth/oidc/start?redirect=&challenge=&prompt=` (allowlisted client redirect, browser-binding cookie; `prompt` only `select_account`/`login`, forwarded to the provider. Clients send `select_account` (`oidcPromptFor()`, `OidcLogin.promptFor()`) once accounts are saved, i.e. when adding an account: otherwise the provider's session silently signs the same person in again. Pocket ID then shows its user with "Use a different account"; `prompt=login` can't switch users, it only re-verifies the signed-in one) → provider → `GET /api/auth/oidc/callback` (ID token claim + group checks, link by issuer/subject, else username/`FERROTUNE_OIDC_USER_MAP`, else create a password-less user; admin flag from `FERROTUNE_OIDC_ADMIN_GROUP`) → client URI with a single-use code → `POST /api/auth/oidc/exchange` returns the normal `AuthLoginResponse`. Pending sign-ins and codes live in memory. Web: `client/src/lib/auth/oidc.ts` + `/login/callback`; Android: `feature/auth/OidcLogin.kt` (Custom Tab, `OidcRedirectActivity` trampoline for `ferrotune://oidc/callback`; the login screen prefills the last used server (`LastServerStore`, else the newest saved account) so the passkey probe runs right after sign-out). Tests: `tests/oidc.rs`, `client/e2e/oidc.spec.ts` (mock providers) | `Oidc::start()`, `take_pending()`, `finish()`, `issue_code()`, `redeem_code()`, `GET /api/auth/oidc/config`, `OIDC_ONLY_PASSWORD_HASH` |
| `src/thumbnails.rs` (display tier) | `/api/cover-art` serves `size=display` and numeric sizes 257–1024 as the original scaled to `COVER_DISPLAY` (720 px JPEG), made on demand and cached under `<cache>/cover-display/<blake3>.jpg`; `small`/`medium` are the stored 80/256 px thumbnails and `large` (or > 1024) the original. Players and notifications ask for 1024 and get the display tier (a fraction of an original's size) | `display_cover()`, `COVER_DISPLAY` |
| `src/api/history_admin.rs` + `db/repo/history_admin.rs` | Raw scrobbles and listening sessions (`GET /api/history/entries`); `combine=true` lists each play once: a session with the nearest scrobble of the same song within its duration + 2 min (`scrobbleId`), plus scrobbles without a session. Deleting a combined play sends both ids. Web "Manage listening history" combines by default; the Android "Listening activity" screen (History ⋯, Profile → Recent plays) shows the combined list by day | `list_history_entries(…, combine, …)`, `ManagedHistoryEntry.scrobbleId`, `ListeningActivityScreen`, `activityDetails()` |
| `src/api/sessions.rs` (diagnostics) | Remote Android log pulls (`scripts/pull-phone-diagnostics.mjs`, see `docs/ANDROID_EMULATOR.md`): `POST /api/sessions/{id}/diagnostics` (`clientId` optional, `waitSecs`, `maxBytes`) reaches the app by stream or push and answers `202 pending` if the upload is late; uploads (gzip accepted) are kept an hour per request id | `request_android_diagnostics()`, `get_android_diagnostics()`, `diagnostics_target()`, `SessionManager::register_diagnostics_request()` / `diagnostics_upload()` |
| `src/api/sessions.rs` (`session_events`) | Session event streams take `keepAliveSecs` (15 s default, up to 240 s below Envoy's 5-minute stream idle timeout); native apps ask for 240 s because each keep-alive wakes the radio. Position updates broadcast `QueueUpdated { sourceClientId }` so the reporting client skips refetching its own queue. A joining stream's first `PositionUpdate` is the owner's last report advanced by the time since (while playing, capped at the song's length), since native owners report on changes only. Owners move the queue position before the heartbeat on a track change: followers read the queue when the heartbeat's `PositionUpdate` arrives | `sse_keep_alive_interval()`, `SessionEvent::QueueUpdated` |
| `src/api/playlists.rs` | Server-side playlist browser listing: one folder level (subfolders + playlists and smart playlists mixed in the requested order), or every playlist with `recursive` (search). Name filters for genres live on `GET /api/genres?filter=` | `GET /api/playlists/browse` (`folderId`, `recursive`, `filter`, `sort`, `sortDir`), `PlaylistBrowseItem` (exactly one of `playlist`/`smartPlaylist`) |

CLI, desktop, and test launchers must consume `ServerRuntime`; do not recreate
watchers, session maintenance loops, router layers, or startup readiness in a
launcher. Queue, bulk, playlist, and download actions should send collection
source descriptors instead of fetching detail DTOs to extract song IDs.

## Smart playlist random order

Randomly sorted smart playlists are a seeded shuffle (`seeded_random_songs()`
in `src/api/smart_playlists.rs`): `GET /api/smart-playlists/{id}/songs` takes a
`seed` and returns the one it used. Every page of a view must send the same
seed, or pages reshuffle and repeat songs (web: `smartPlaylistSeed(id)` in
`client/src/lib/utils/smart-playlist-seed.ts`; Android: one seed per
`SmartPlaylistDetailViewModel`). Other sorts end with `s.id` so ties page
stably.

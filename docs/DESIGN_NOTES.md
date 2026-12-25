# Design notes

Non-obvious behaviour that has caused bugs before. Read the relevant section before changing playback sessions or the library scanner.

## Playback sessions

- **One session row per user, plus in-memory state** per session: a broadcast channel, the registered clients and the latest owner heartbeat snapshot. Only an owner heartbeat refreshes the live snapshot. The snapshot is deliberately not persisted, because persisting heartbeat positions would race ordered queue mutations. The canonical queue position (written on explicit seeks and track transitions) is the fallback after a restart, or for a client that never saw a heartbeat.
- A newly opened SSE stream receives the live snapshot as its initial position. That is what makes a follower joining mid-song start where the owner actually is.
- **Ownership policy is Spotify-like.** Pressing play in a follower does not take over: `server-queue.ts` checks `isRemoteControllingAtom` and sends a remote `playAtIndex` (or play/pause) to the owner. Queue mutations claim the queue-position owner with `resume_playback: false`, so an edit never restarts playback. A follower whose owner goes away keeps a paused, controllable state (`applyOwnerSnapshot` with a null owner).
- A non-owner gets `403 Only the session owner can update queue position` from the queue paths unless the recorded owner looks disconnected (beacon or heartbeat grace). The app auto-claims ownership through `queue/start` only when the session has no owner.
- **Idle disown:** the server disowns an owner whose playback has been idle for `FERROTUNE_SESSION_IDLE_DISOWN_SECS` (default 600 s; the sweep runs at most every 30 s). Do not exempt owners with a fresh heartbeat: a paused but open tab would then hold the session forever.
- `get_or_create_session` must stay safe under concurrent first requests (unique index on `user_id`); a check-then-insert made `GET /api/sessions` return 500.

## Queue: source list and up next

- The queue reads history · current track · up next · rest of the source list. The **source list** is either live or stored. Playlists, the library, searches, genres and folders start **live** queues (`src/api/queue_live.rs`): the queue initially stores only its source and cursor, and the list follows the playlist or library as it changes. Other sources store a snapshot in `play_queue_entries`. Queue edits never change a library playlist. **Up next** (`play_queue_up_next`) holds the songs the user queued that haven't played yet; it always sits right after the current track, so `currentIndex` is both the source index and the display index of the current track.
- When an up-next song starts playing (`update_position` on an up-next row), it and any up-next songs jumped over move into the source list right after the current track, in order. They are ordinary history from then on: they can be moved and removed like any row and survive shuffle toggles. Display positions don't change. In a shuffled queue, inserted rows get the stored position right after the row they follow (`shuffle_insert`), so turning shuffle off keeps them in place.
- `next` prepends the batch to up next (separate clicks therefore play newest first); `end` appends ("Add to queue", in order). "Clear up next" deletes up next and the source list keeps playing; the full clear deletes the queue.
- Moves send the row's display index after the move. Where it lands decides membership (`drop_target`, mirrored by the web `queueMoveResult()`): anywhere from right below the current track to right below the last up-next song joins up next, so dropping a song just below the current track starts up next; anywhere else makes it a source row. Moving the playing track moves it within the source list and up next stays right after it.
- A live queue keeps the key of the playing entry (`current_entry_key`: the playlist entry id, else the song id). When the list shifts (songs added or removed before it, the entry moved), the next read moves `currentIndex` to where the entry is now (`resolve_queue`). Playlist edits broadcast `QueueUpdated` to sessions playing that playlist, so clients refetch.
- A live shuffle in Random mode stores only a seed and the entry it started from (`shuffle_anchor_key`): that entry first, then every other entry by a stable hash of (seed, key) (`shuffle_order`). A song added later lands at a random spot, possibly before the current track (already "played"), and the others keep their order. Don't change `shuffle_rank()`: every live shuffle would reorder on upgrade.
- The other shuffle modes (`src/api/shuffle.rs`) read the songs' artists, last plays or audio analysis, which change while the queue plays. They work out the order once, when the shuffle starts, and store it in `play_queues.shuffle_order` as hashes of the entry keys in play order. Entries missing from it (added later) land at a random spot. The mode is the user's `shuffle` preference: changing it never touches a running queue, and the players shuffle again after a pick.
- A shuffled queue leaves out songs marked "Exclude from shuffle", except the song it starts on and songs the user queued. If every song is excluded, nothing is left out. In a stored queue `shuffle_indices_json` can therefore list fewer rows than the queue holds, and the shuffled length is the length of that list. Turning shuffle off brings the songs back.
- Live lists leave out songs the user disabled, so counts, pages and positions agree; a queue that starts on a disabled song is stored instead. Text searches with fewer than 50 matches are stored too, because the search page pads them with fuzzy matches. So are lists sorted by the listener's own activity (plays, listening time, likes, last played, rating, favorites) or the personalized `recommended` order (`order_holds_while_playing()`): playing or rating a song would move it, and a live queue sorted by last played would replay the same two songs.
- A live move records the entry key and both destination neighbors in `play_queues.live_moves_json`. Replay follows the drop target, then the opposite neighbor if the target vanished. A move without a surviving neighbor is ignored. Missing entries stay absent. Source moves survive shuffle, while shuffled moves belong to one seed. Moving into Up Next hides the source occurrence and stores an independent Up Next entry. Edited live queues read source IDs to replay placements, loading song details only for the requested window.
- Removing a row hides only that occurrence in the queue. Playing an Up Next pick or dragging one into the source adds a queue-only occurrence anchored between the surrounding entries. Neither operation changes the playlist or breaks the live link. Continuing with autoplay after the source ends or editing legacy playlist rows without stable keys freezes the adjusted order as IDs (`ensure_materialized`, up to `MAX_QUEUE_SIZE`).

## Personalized radio

`POST /api/radio` previews a queue source. Send the same `sourceType`, `sourceId` and `filters` to `POST /api/queue/start` with the playback session ID. Valid types are `songRadio`, `artistRadio`, `albumRadio` and `dailyRadio`. The preview returns `matches` in playback order, each with a `song` and a list of human-readable `reasons`. The existing song similarity endpoint remains acoustic-only.

```json
{
  "sourceType": "artistRadio",
  "sourceId": "artist-id",
  "filters": {
    "count": 100,
    "familiarity": 50,
    "artistSpacing": 2,
    "excludeRecentDays": 7,
    "seed": 0,
    "excludeSongIds": [],
    "excludeArtistIds": [],
    "excludeAlbumIds": []
  }
}
```

All filters are optional. The example shows the defaults. Request 1–200 songs. Familiarity runs from 0 (discovery) to 100 (familiar tracks). Scrobbles and non-skipped listens can represent the same play, so the larger count drives the play bonus. Likes and favorites add weight and skips reduce it. Acoustic ranking compares each candidate with up to eight analyzed seed tracks. Genre, artist and listening signals work without analysis. Changing the integer seed varies close matches. The same seed reproduces the order while the inputs are unchanged. Clients needing an exact snapshot can start with the preview's explicit song IDs.

Artist spacing requests 0–10 intervening songs. When no eligible artist remains, the oldest spacing constraint relaxes first. Recent exclusion covers 0–3650 days of submitted scrobbles and listening sessions, including skips. Zero disables it. An explicit seed song opens its radio even if recently played. Album and artist radio open with an eligible seed track when possible. Folder access, disabled songs, shuffle exclusions and the three explicit exclusion lists always apply to recommendations. A radio can return fewer than the requested number of tracks.

Daily mixes use `dailyRadio` with `sourceId` set to `discover`, `blend` or `familiar`. Familiarity defaults to 10, 50 and 90 respectively. The server picks an anchor using the account, mix and UTC day, preferring favorites, likes and tracks with more plays than skips. The anchor can be recent without appearing in the result. A new preview reflects changes to the library or listening history.

Clients with `endless-autoplay` enabled request `includeAutoplay: true` on queue start or `includeAutoplay=true` on paged and current-window reads. Only windows reaching the end of a nonrepeating queue carry `window.autoplay`. Those suggestions have no editable positions and do not affect counts or duration. The server uses the last five tracks as seeds, excludes the last twenty and keeps eligible suggestions in order. The standalone preview GET remains for older clients.

On Next or natural completion at the end, the owner calls `POST /api/queue/autoplay` with `sessionId`, `clientId`, `instanceId`, `currentIndex` and `songId` to advance one track. Selecting a suggestion adds `through`, the ordered IDs through that song. After validating ownership, preference, repeat mode, queue identity, cursor and selection, the server moves intervening rows into history and advances the cursor in one transaction. A zero `addedCount` leaves the queue unchanged.

## Rediscover on Home

Web and Android request enabled sections together with `GET /api/home/rediscover?sections=onThisDay,neverPlayed`. Omitting `sections` selects all eight. A queue with `sourceType=rediscover` and the section key as `sourceId` rebuilds the selection against current listening history and folder access. Disabled songs, shuffle exclusions and deleted tracks stay out. Play counts use the higher of submitted scrobbles and positive, non-skipped listening sessions. Song lists return up to 40 tracks with ties rotated daily in UTC, except for album continuation.

| Section key | Selection |
| --- | --- |
| `onThisDay` | Same UTC month and day in earlier years, most recent anniversary first |
| `forgottenAlbums` | Up to 20 albums last heard more than 90 days ago, oldest first |
| `hiddenGems` | Favorites or ratings of at least four stars with at most two plays |
| `deepCuts` | At most one play on an album where another song has at least three |
| `heavyRotation` | At least two plays in the last seven days, most played first |
| `rediscoverGenre` | The least recently heard genre with no plays in 30 days |
| `finishAlbum` | The most recent incomplete album heard in 30 days, up to 200 tracks after the last heard song in disc and track order, skipping those heard within 24 hours of that play |
| `neverPlayed` | No recorded plays |

## Lyrics

`GET /api/songs/{id}/lyrics` returns local `sources` in order, first embedded tags, then same-stem `.lrc` and `.txt` files (uppercase extensions also supported). Each source has `text` and sorted `lines` containing `startMs` and `text`. Plain lyrics have no timed lines. The parser expands multiple timestamps, applies a signed millisecond offset and clamps negative times to zero. ID3 SYLT frames using milliseconds are converted to LRC for preview. Frame-count timestamps are skipped. Sidecars must be regular UTF-8 files. Each source is limited to 256 KiB.

When `FERROTUNE_LRCLIB` is enabled, the response also supplies the exact `lookup` metadata for review. Only an explicit `POST /api/songs/{id}/lyrics/lookup` with `consent: true` and matching `metadata` can query [LRCLIB](https://lrclib.net/docs) through its cached lookup endpoint. No automatic fallback, redirects or result persistence. A missing match returns empty sources.

Use the existing tagger session or `PATCH /api/songs/{id}/tags` to set or delete `LYRICS`. The tag layer writes a text tag and preserves binary SYLT frames. Tagger sessions also support editing uploaded tracks before import. Sidecars and remote lookup are available for library tracks only.

## Library scanning and tagging

- **Albums are keyed by (album name, `ALBUMARTIST`)**, read in `src/scanner.rs`. Without `ALBUMARTIST` the scanner falls back to the per-track artist, so compilations and soundtracks split into one album per track artist. Fix the tags; do not special-case the scanner.
- Orphaned album/artist cleanup and the totals refresh run after every scan, not only when files are missing. A rescan after re-tagging is cheap, because `update_song_row` preserves analyzer fields when the payload is absent.
- **`PATCH /api/tagger/batch-tags`:** keep batches to about 8 files. Larger requests hit the ingress timeout and return 504, and a 504 does not mean the write failed: verify with `GET /api/tagger/batch-tags?songIds=...` and re-patch what is missing. The tagger resolves each track in its assigned, accessible library and skips songs marked for deletion.
- Listening statistics and playlist references hang off the song row, so a tag-only fixup plus rescan preserves them.
- **Tag keys** (`src/api/common/tag_io/`): standard fields use the Vorbis field names in every format (`TITLE`, `ALBUMARTIST`, `TRACKNUMBER`/`TRACKTOTAL` split from `TRCK`/`trkn`/`Track`), everything else its native key: Vorbis field names, ID3v2 `TXXX` descriptions (`TXXX:<desc>` when the bare description would mean another frame), `WXXX:`/`COMM:`/`USLT:<desc>`, MP4 atom codes or freeform names (`----:<mean>:<name>` outside `com.apple.iTunes`), `APE:<key>`. `nativeKey` carries the stored key. Repeating a key in `set` writes several values; an empty value deletes. `YEAR` rewrites the year of an existing date field, as lofty's generic tag did.
- ID3v2.3 tags are written back as v2.3 unless they contain v2.4-only frames (iTunes puts `TSOP`/`TSOA` in v2.3 tags), which lofty would drop. The tag layer also works around lofty writing UTF-16 `WXXX` URLs garbled, refusing `COMM` frames with NUL languages, and WAV files whose `id3 ` chunk sits past the RIFF size. A file whose tags do not read back as written (e.g. a RIFF/WAVE file named `.mp3`) is left untouched and the edit fails.

## Play history

Play history lives in two mirrored tables. `scrobbles` drives the user-visible play count (per-song `SUM(play_count)` over `submission` rows). `listening_sessions` drives listening statistics, including sub-threshold sessions that never became scrobbles. Imports such as the Google Play Music import fill both, with `match_dictionary` resolving track names to songs. To correct a misattributed match, reassign the affected rows in both tables.

Listening time is what the playback position and the clock both advanced (web `trackListening()`), never wall-clock time between play and pause: a sleeping computer or a hung stream once logged hours on a three-minute song. Play counts imported without timestamps have no sessions, so they add nothing to a song's listening time.

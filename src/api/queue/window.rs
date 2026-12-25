//! Resolve live cursors and build paged windows in display order.
use super::*;
use crate::api::queue_live::RankedEntries;

/// A live queue's source list as one request sees it (see `queue_live`).
pub(super) struct LiveList {
    pub(super) source: LiveSource,
    pub(super) total: usize,
    pub(super) ordered: Option<Vec<LiveEntry>>,
    ranked: Option<RankedEntries>,
}

impl LiveList {
    pub(super) fn new(source: LiveSource, total: usize, ordered: Option<Vec<LiveEntry>>) -> Self {
        Self {
            source,
            total,
            ordered,
            ranked: None,
        }
    }

    pub(super) async fn load(
        database: &crate::db::Database,
        queue: &PlayQueue,
        user_id: i64,
    ) -> FerrotuneApiResult<Self> {
        let source = LiveSource::for_queue(queue, user_id)?;
        if queue.live_moves_json.is_some() {
            let moves = LiveMoves::load(queue)?;
            let entries = if queue.is_shuffled {
                let mut entries = source.shuffle_entries(database, user_id).await?;
                moves.include_added(&mut entries);
                let mut ordered = shuffle_order(entries, &ShuffleRanks::of(queue));
                moves.apply_shuffled_entries(&mut ordered, queue.shuffle_seed.unwrap_or_default());
                // After the moves: an excluded song may be a moved row's neighbor.
                retain_shuffled(database, queue, user_id, &mut ordered).await?;
                ordered
            } else {
                let mut entries = source.entries(database, user_id, 0, None).await?;
                moves.apply_source(&mut entries);
                entries
            };
            return Ok(Self::new(source, entries.len(), Some(entries)));
        }
        if queue.is_shuffled {
            let mut entries = source.shuffle_entries(database, user_id).await?;
            retain_shuffled(database, queue, user_id, &mut entries).await?;
            let mut list = Self::new(source, entries.len(), None);
            list.ranked = Some(RankedEntries::new(entries, &ShuffleRanks::of(queue)));
            Ok(list)
        } else {
            let total = source.count(database, user_id).await?;
            Ok(Self::new(source, total, None))
        }
    }

    /// The whole list in play order.
    pub(super) async fn ordered(
        &mut self,
        database: &crate::db::Database,
        queue: &PlayQueue,
        user_id: i64,
    ) -> FerrotuneApiResult<&[LiveEntry]> {
        if self.ordered.is_none() {
            let entries = if let Some(ranked) = self.ranked.take() {
                ranked.into_ordered()
            } else if queue.is_shuffled {
                let mut entries = self.source.shuffle_entries(database, user_id).await?;
                retain_shuffled(database, queue, user_id, &mut entries).await?;
                shuffle_order(entries, &ShuffleRanks::of(queue))
            } else {
                self.source.entries(database, user_id, 0, None).await?
            };
            self.total = entries.len();
            self.ordered = Some(entries);
        }
        Ok(self.ordered.as_deref().unwrap_or_default())
    }

    /// `count` entries from play-order index `start`.
    pub(super) async fn range(
        &mut self,
        database: &crate::db::Database,
        queue: &PlayQueue,
        user_id: i64,
        start: usize,
        count: usize,
    ) -> FerrotuneApiResult<Vec<LiveEntry>> {
        if let Some(ranked) = self.ranked.as_mut() {
            return Ok(ranked.range(start, count));
        }
        if queue.is_shuffled || self.ordered.is_some() {
            let ordered = self.ordered(database, queue, user_id).await?;
            let start = start.min(ordered.len());
            let end = (start + count).min(ordered.len());
            return Ok(ordered[start..end].to_vec());
        }
        Ok(self
            .source
            .entries(database, user_id, start, Some(count))
            .await?)
    }

    pub(super) async fn at(
        &mut self,
        database: &crate::db::Database,
        queue: &PlayQueue,
        user_id: i64,
        index: usize,
    ) -> FerrotuneApiResult<Option<LiveEntry>> {
        Ok(self
            .range(database, queue, user_id, index, 1)
            .await?
            .into_iter()
            .next())
    }
}

/// `retain_shuffleable` for a shuffled live queue.
async fn retain_shuffled(
    database: &crate::db::Database,
    queue: &PlayQueue,
    user_id: i64,
    entries: &mut Vec<LiveEntry>,
) -> FerrotuneApiResult<()> {
    let excludes = ShuffleExcludes::for_user(database, user_id).await?;
    let picked = [
        queue.shuffle_anchor_key.as_deref(),
        queue.current_entry_key.as_deref(),
    ];
    retain_shuffleable(entries, &excludes, picked);
    Ok(())
}

/// A queue as of this request: its source-list length and, for a live
/// queue, the list. A shuffled list leaves out the songs excluded from
/// shuffle, so it can be shorter than the rows of a stored queue.
pub(super) struct ResolvedQueue {
    pub(super) queue: PlayQueue,
    pub(super) source_total: usize,
    pub(super) live: Option<LiveList>,
}

/// Load the session's queue. A live queue's cursor follows its playing
/// entry: when the list shifted (songs added or removed before it, or it was
/// moved), `current_index` is moved to where the entry is now.
pub(super) async fn resolve_queue(
    database: &crate::db::Database,
    user_id: i64,
    session_id: &str,
    mut queue: PlayQueue,
) -> FerrotuneApiResult<ResolvedQueue> {
    if !queue.is_lazy {
        let shuffled = queue.is_shuffled.then(|| queue.shuffle_indices()).flatten();
        let source_total = match shuffled {
            Some(indices) => indices.len(),
            None => repo::queue::get_queue_length_by_session(database, session_id).await? as usize,
        };
        return Ok(ResolvedQueue {
            queue,
            source_total,
            live: None,
        });
    }

    let mut live = LiveList::load(database, &queue, user_id).await?;
    if let Some(key) = queue.current_entry_key.clone() {
        let index = queue.current_index.max(0) as usize;
        let at_cursor = live.at(database, &queue, user_id, index).await?;
        if at_cursor.map(|entry| entry.key) != Some(key.clone()) {
            let ordered = live.ordered(database, &queue, user_id).await?;
            let found = ordered.iter().position(|entry| entry.key == key);
            // If the playing row vanished, use its successor or the new last
            // entry. Never transfer an elapsed position to a different song.
            let index = found.unwrap_or_else(|| index.min(ordered.len().saturating_sub(1)));
            if let Some(entry) = ordered.get(index) {
                let reset = found.is_none().then_some(0);
                if !repo::queue::update_live_queue_cursor(
                    database,
                    session_id,
                    index as i64,
                    &entry.key,
                    reset,
                    queue.version,
                )
                .await?
                {
                    return Err(Error::InvalidRequest(
                        "Queue changed while following its source".into(),
                    )
                    .into());
                }
                queue.current_entry_key = Some(entry.key.clone());
                queue.current_index = index as i64;
                queue.position_ms = reset.unwrap_or(queue.position_ms);
                queue.version += 1;
            } else {
                queue.current_index = 0;
                queue.position_ms = 0;
            }
        }
    }
    let source_total = live.total;
    Ok(ResolvedQueue {
        queue,
        source_total,
        live: Some(live),
    })
}

/// Load the session's queue, or 404.
pub(super) async fn require_queue(
    database: &crate::db::Database,
    user_id: i64,
    session_id: &str,
) -> FerrotuneApiResult<ResolvedQueue> {
    let queue = repo::queue::get_play_queue_by_session(database, session_id, user_id)
        .await?
        .ok_or_else(|| Error::NotFound("No queue found".to_string()))?;
    resolve_queue(database, user_id, session_id, queue).await
}

/// Freeze the live order, including any placements, for an edit that
/// needs stored rows. Returns the queue as it is afterwards.
pub(super) async fn ensure_materialized(
    state: &AppState,
    user_id: i64,
    session_id: &str,
    queue: PlayQueue,
    live: Option<LiveList>,
) -> FerrotuneApiResult<PlayQueue> {
    if !queue.is_lazy {
        return Ok(queue);
    }
    let live = match live {
        Some(live) => live,
        None => LiveList::load(&state.database, &queue, user_id).await?,
    };
    let mut entries = live
        .source
        .entries(&state.database, user_id, 0, None)
        .await?;
    let moves = LiveMoves::load(&queue)?;
    let mut indices = moves.snapshot(&mut entries, &queue);
    if let Some(indices) = &mut indices {
        // The rows keep excluded songs for when shuffle is turned off.
        let mut shuffled = entries.clone();
        retain_shuffled(&state.database, &queue, user_id, &mut shuffled).await?;
        if shuffled.len() < entries.len() {
            let kept: std::collections::HashSet<&str> =
                shuffled.iter().map(|entry| entry.key.as_str()).collect();
            indices.retain(|&index| kept.contains(entries[index].key.as_str()));
        }
    }
    if indices.as_ref().map_or(entries.len(), Vec::len) != live.total {
        return Err(Error::InvalidRequest("Queue changed before edit".into()).into());
    }
    if entries.len() > MAX_QUEUE_SIZE {
        return Err(FerrotuneApiError(Error::InvalidRequest(format!(
            "This queue has {} songs; queues of more than {} songs can't be edited",
            entries.len(),
            MAX_QUEUE_SIZE
        ))));
    }
    let shuffle = indices.as_deref().map(shuffle_json).transpose()?;
    let rows: Vec<(String, Option<String>)> = entries
        .into_iter()
        .map(|entry| (entry.song_id, entry.source_entry_id))
        .collect();
    repo::queue::materialize_live_queue_entries(
        &state.database,
        user_id,
        session_id,
        &rows,
        shuffle.as_deref(),
    )
    .await?;
    invalidate_shuffle_cache(state, user_id).await;
    Ok(
        repo::queue::get_play_queue_by_session(&state.database, session_id, user_id)
            .await?
            .ok_or_else(|| Error::NotFound("No queue found".to_string()))?,
    )
}

/// The stored shuffle order of a shuffled queue.
pub(super) fn queue_shuffle_indices(queue: &PlayQueue, source_total: usize) -> Vec<usize> {
    queue
        .shuffle_indices()
        .unwrap_or_else(|| (0..source_total).collect())
}

/// A source-list row loaded for one queue window.
struct SourceWindowItem {
    source_index: usize,
    entry_id: String,
    source_entry_id: Option<String>,
    song: Song,
}

fn song_from_queue_entry(entry: &QueueEntryWithSong) -> Song {
    Song {
        id: entry.id.clone(),
        title: entry.title.clone(),
        album_id: entry.album_id.clone(),
        album_name: entry.album_name.clone(),
        artist_id: entry.artist_id.clone(),
        artist_name: entry.artist_name.clone(),
        track_number: entry.track_number,
        disc_number: entry.disc_number,
        year: entry.year,
        genre: entry.genre.clone(),
        duration: entry.duration,
        bitrate: entry.bitrate,
        file_path: entry.file_path.clone(),
        file_size: entry.file_size,
        file_format: entry.file_format.clone(),
        created_at: entry.created_at,
        updated_at: entry.updated_at,
        play_count: entry.play_count,
        last_played: entry.last_played,
        starred_at: entry.starred_at,
        cover_art_hash: entry.cover_art_hash.clone(),
        cover_art_width: entry.cover_art_width,
        cover_art_height: entry.cover_art_height,
        original_replaygain_track_gain: entry.original_replaygain_track_gain,
        original_replaygain_track_peak: entry.original_replaygain_track_peak,
        computed_replaygain_track_gain: entry.computed_replaygain_track_gain,
        computed_replaygain_track_peak: entry.computed_replaygain_track_peak,
        play_starts: None,
        listening_seconds: None,
        like_count: None,
        last_liked: None,
    }
}

fn source_item_from_entry(entry: QueueEntryWithSong) -> SourceWindowItem {
    let source_index = entry.queue_position.max(0) as usize;
    SourceWindowItem {
        source_index,
        entry_id: entry.entry_id.clone(),
        source_entry_id: entry.source_entry_id.clone(),
        song: song_from_queue_entry(&entry),
    }
}

/// Load source rows for a contiguous source-index range.
#[allow(clippy::too_many_arguments)]
async fn load_source_items(
    database: &crate::db::Database,
    state: &AppState,
    user_id: i64,
    session_id: &str,
    queue: &PlayQueue,
    live: Option<&mut LiveList>,
    source_total: usize,
    start: usize,
    count: usize,
) -> FerrotuneApiResult<Vec<SourceWindowItem>> {
    let end = (start + count).min(source_total);
    if start >= end {
        return Ok(vec![]);
    }

    if queue.is_lazy {
        let live = live.ok_or_else(|| Error::Internal("live queue without its list".into()))?;
        let entries = live
            .range(database, queue, user_id, start, end - start)
            .await?;
        let song_ids: Vec<String> = entries.iter().map(|entry| entry.song_id.clone()).collect();
        let songs: std::collections::HashMap<String, Song> =
            repo::browse::get_songs_by_ids_for_user(database, &song_ids, user_id)
                .await?
                .into_iter()
                .map(|song| (song.id.clone(), song))
                .collect();
        return Ok(entries
            .into_iter()
            .enumerate()
            .filter_map(|(offset, entry)| {
                let song = songs.get(&entry.song_id)?.clone();
                Some(SourceWindowItem {
                    source_index: start + offset,
                    // Keyed by the entry, so it stays when the list shifts.
                    entry_id: format!("live-{}", entry.key),
                    source_entry_id: entry.source_entry_id,
                    song,
                })
            })
            .collect());
    }

    if queue.is_shuffled {
        let indices = get_shuffle_indices(
            state,
            user_id,
            queue.shuffle_seed,
            queue.shuffle_indices_json.as_deref(),
            source_total,
        )
        .await;

        let mapping: Vec<(usize, usize)> = (start..end)
            .filter_map(|source_index| {
                indices
                    .get(source_index)
                    .map(|&original| (source_index, original))
            })
            .collect();
        let original_positions: Vec<usize> =
            mapping.iter().map(|(_, original)| *original).collect();

        let entries = repo::queue::get_queue_entries_at_positions_by_session(
            database,
            session_id,
            &original_positions,
        )
        .await?;
        let mut by_position: std::collections::HashMap<i64, QueueEntryWithSong> = entries
            .into_iter()
            .map(|entry| (entry.queue_position, entry))
            .collect();

        let mut items = Vec::with_capacity(mapping.len());
        for (source_index, original) in mapping {
            if let Some(entry) = by_position.remove(&(original as i64)) {
                let mut item = source_item_from_entry(entry);
                item.source_index = source_index;
                items.push(item);
            }
        }
        Ok(items)
    } else {
        let entries = repo::queue::get_queue_entries_range_by_session(
            database,
            session_id,
            start,
            end - start,
        )
        .await?;
        Ok(entries.into_iter().map(source_item_from_entry).collect())
    }
}

/// Build a window of the queue as clients see it (source list + up next).
#[allow(clippy::too_many_arguments)]
pub(super) async fn build_queue_window(
    database: &crate::db::Database,
    state: &AppState,
    user_id: i64,
    session_id: &str,
    queue: &PlayQueue,
    mut live: Option<&mut LiveList>,
    layout: &UpNextLayout,
    source_total: usize,
    offset: usize,
    limit: usize,
    include_autoplay: bool,
    inline_size: Option<crate::thumbnails::ThumbnailSize>,
) -> FerrotuneApiResult<QueueWindow> {
    let mut window = build_entries_window(
        database,
        state,
        user_id,
        session_id,
        queue,
        live.as_deref_mut(),
        layout,
        source_total,
        offset,
        limit,
        inline_size,
    )
    .await?;
    let total = layout.total(source_total);
    if include_autoplay
        && queue.repeat_mode == "off"
        && total < MAX_QUEUE_SIZE
        && offset < total
        && offset.saturating_add(limit) >= total
    {
        // Recommendations are optional. A failed ranking must never break playback.
        match autoplay::window_suggestions(
            state,
            user_id,
            session_id,
            queue,
            live,
            layout,
            source_total,
            &window,
            inline_size,
        )
        .await
        {
            Ok(songs) => window.autoplay = Some(songs),
            Err(error) => tracing::warn!(%error, "Could not load queue suggestions"),
        }
    }
    Ok(window)
}

/// Build a window of the queue as clients see it (source list + up next).
#[allow(clippy::too_many_arguments)]
pub(super) async fn build_entries_window(
    database: &crate::db::Database,
    state: &AppState,
    user_id: i64,
    session_id: &str,
    queue: &PlayQueue,
    live: Option<&mut LiveList>,
    layout: &UpNextLayout,
    source_total: usize,
    offset: usize,
    limit: usize,
    inline_size: Option<crate::thumbnails::ThumbnailSize>,
) -> FerrotuneApiResult<QueueWindow> {
    let total = layout.total(source_total);
    let end = (offset + limit).min(total);
    if offset >= end {
        return Ok(QueueWindow {
            autoplay: None,
            offset,
            songs: vec![],
        });
    }

    let current_index = queue.current_index.max(0) as usize;
    let display_items: Vec<(usize, QueueDisplayItem)> = (offset..end)
        .filter_map(|display_index| {
            layout
                .display_item_at(display_index, source_total, current_index)
                .map(|item| (display_index, item))
        })
        .collect();

    let mut min_source = usize::MAX;
    let mut max_source = 0usize;
    for (_, item) in &display_items {
        if let QueueDisplayItem::Source(source_index) = item {
            min_source = min_source.min(*source_index);
            max_source = max_source.max(*source_index);
        }
    }

    let source_items = if min_source == usize::MAX {
        vec![]
    } else {
        load_source_items(
            database,
            state,
            user_id,
            session_id,
            queue,
            live,
            source_total,
            min_source,
            max_source - min_source + 1,
        )
        .await?
    };
    let source_by_index: std::collections::HashMap<usize, SourceWindowItem> = source_items
        .into_iter()
        .map(|item| (item.source_index, item))
        .collect();

    let up_next_song_ids: Vec<String> = display_items
        .iter()
        .filter_map(|(_, item)| match item {
            QueueDisplayItem::UpNext(index) => layout.row(*index).map(|row| row.song_id.clone()),
            QueueDisplayItem::Source(_) => None,
        })
        .collect();
    let up_next_songs = if up_next_song_ids.is_empty() {
        vec![]
    } else {
        repo::browse::get_songs_by_ids_for_user(database, &up_next_song_ids, user_id).await?
    };
    let up_next_song_map: std::collections::HashMap<String, Song> = up_next_songs
        .into_iter()
        .map(|song| (song.id.clone(), song))
        .collect();

    let mut items: Vec<(usize, String, Option<String>, &'static str, Song)> =
        Vec::with_capacity(display_items.len());
    for (display_index, item) in display_items {
        match item {
            QueueDisplayItem::Source(source_index) => {
                if let Some(source) = source_by_index.get(&source_index) {
                    items.push((
                        display_index,
                        source.entry_id.clone(),
                        source.source_entry_id.clone(),
                        "source",
                        source.song.clone(),
                    ));
                }
            }
            QueueDisplayItem::UpNext(index) => {
                if let Some(row) = layout.row(index) {
                    if let Some(song) = up_next_song_map.get(&row.song_id) {
                        items.push((
                            display_index,
                            row.entry_id.clone(),
                            None,
                            "upNext",
                            song.clone(),
                        ));
                    }
                }
            }
        }
    }

    build_window_from_items(database, user_id, &items, offset, inline_size).await
}

/// Build a `QueueWindow` from display items.
pub(super) async fn build_window_from_items(
    database: &crate::db::Database,
    user_id: i64,
    items: &[(usize, String, Option<String>, &'static str, Song)],
    offset: usize,
    inline_size: Option<crate::thumbnails::ThumbnailSize>,
) -> FerrotuneApiResult<QueueWindow> {
    if items.is_empty() {
        return Ok(QueueWindow {
            autoplay: None,
            offset,
            songs: vec![],
        });
    }

    let song_ids: Vec<String> = items
        .iter()
        .map(|(_, _, _, _, song)| song.id.clone())
        .collect();
    let starred_map = get_starred_map(database, user_id, ItemType::Song, &song_ids).await?;
    let ratings_map = get_ratings_map(database, user_id, ItemType::Song, &song_ids).await?;
    let likes_map = repo::song_likes::song_like_map(database, user_id, &song_ids).await?;

    let thumbnails = if let Some(size) = inline_size {
        let song_thumbnail_data: Vec<(String, Option<String>)> = items
            .iter()
            .map(|(_, _, _, _, song)| (song.id.clone(), song.album_id.clone()))
            .collect();
        get_song_thumbnails_base64(database, &song_thumbnail_data, size).await
    } else {
        std::collections::HashMap::new()
    };

    let songs = items
        .iter()
        .map(|(display_index, entry_id, source_entry_id, origin, song)| {
            let song_id = song.id.clone();
            let mut owned = song.clone();
            if let Some(likes) = likes_map.get(&song_id) {
                owned.like_count = Some(likes.like_count);
                owned.last_liked = likes.last_liked;
            }
            let song_response = song_to_response_with_stats(
                owned,
                None,
                starred_map.get(&song_id).cloned(),
                ratings_map.get(&song_id).copied(),
                None,
                None,
                thumbnails.get(&song_id).cloned(),
            );
            QueueSongEntry {
                entry_id: entry_id.clone(),
                source_entry_id: source_entry_id.clone(),
                position: *display_index,
                origin: origin.to_string(),
                song: song_response,
            }
        })
        .collect();

    Ok(QueueWindow {
        offset,
        songs,
        autoplay: None,
    })
}

/// GET /api/queue - Get the current queue with pagination
pub async fn get_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<QueuePaginationParams>,
) -> FerrotuneApiResult<Json<GetQueueResponse>> {
    let session_id = require_session_id(params.session_id.as_deref())?;
    let queue =
        match repo::queue::get_play_queue_by_session(&state.database, session_id, user.user_id)
            .await?
        {
            Some(q) => q,
            None => {
                return Ok(Json(GetQueueResponse {
                    total_count: 0,
                    up_next_count: 0,
                    current_index: 0,
                    history_start: 0,
                    position_ms: 0,
                    is_shuffled: false,
                    repeat_mode: "off".to_string(),
                    source: QueueSourceInfo::empty(),
                    window: QueueWindow {
                        autoplay: None,
                        offset: 0,
                        songs: vec![],
                    },
                    version: 0,
                }));
            }
        };

    let offset = params.offset.unwrap_or(0);
    let limit = params.limit.unwrap_or(50).min(200);
    let inline_size = params.inline_images.get_size();

    let ResolvedQueue {
        queue,
        source_total,
        mut live,
    } = resolve_queue(&state.database, user.user_id, session_id, queue).await?;
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let total_count = layout.total(source_total);
    let current_index = queue.current_index.max(0) as usize;
    let window = build_queue_window(
        &state.database,
        &state,
        user.user_id,
        session_id,
        &queue,
        live.as_mut(),
        &layout,
        source_total,
        offset,
        limit,
        params.include_autoplay.unwrap_or_default(),
        inline_size,
    )
    .await?;

    Ok(Json(GetQueueResponse {
        total_count,
        up_next_count: layout.len(),
        current_index,
        history_start: queue.history_start(),
        position_ms: queue.position_ms,
        is_shuffled: queue.is_shuffled,
        repeat_mode: queue.repeat_mode.clone(),
        source: QueueSourceInfo::from_queue(&queue),
        window,
        version: queue.version,
    }))
}

/// GET /api/queue/current-window - Get songs around current position
pub async fn get_current_window(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<CurrentWindowParams>,
) -> FerrotuneApiResult<Json<GetQueueResponse>> {
    let session_id = require_session_id(params.session_id.as_deref())?;
    let queue =
        match repo::queue::get_play_queue_by_session(&state.database, session_id, user.user_id)
            .await?
        {
            Some(q) => q,
            None => {
                return Ok(Json(GetQueueResponse {
                    total_count: 0,
                    up_next_count: 0,
                    current_index: 0,
                    history_start: 0,
                    position_ms: 0,
                    is_shuffled: false,
                    repeat_mode: "off".to_string(),
                    source: QueueSourceInfo::empty(),
                    window: QueueWindow {
                        autoplay: None,
                        offset: 0,
                        songs: vec![],
                    },
                    version: 0,
                }));
            }
        };

    let resolved = resolve_queue(&state.database, user.user_id, session_id, queue).await?;
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    Ok(Json(
        current_window(&state, user.user_id, session_id, resolved, &layout, &params).await?,
    ))
}

/// A jump already resolved the live order. Reuse it for the destination page.
pub(super) async fn current_window(
    state: &AppState,
    user_id: i64,
    session_id: &str,
    resolved: ResolvedQueue,
    layout: &UpNextLayout,
    params: &CurrentWindowParams,
) -> FerrotuneApiResult<GetQueueResponse> {
    let radius = params.radius.unwrap_or(20);
    let inline_size = params.inline_images.get_size();
    let ResolvedQueue {
        queue,
        source_total,
        mut live,
    } = resolved;
    let total_count = layout.total(source_total);
    let current_index = queue.current_index.max(0) as usize;

    let start = current_index.saturating_sub(radius);
    let end = current_index
        .saturating_add(radius)
        .saturating_add(1)
        .min(total_count);
    let window = build_queue_window(
        &state.database,
        state,
        user_id,
        session_id,
        &queue,
        live.as_mut(),
        layout,
        source_total,
        start,
        end - start,
        params.include_autoplay.unwrap_or_default(),
        inline_size,
    )
    .await?;

    Ok(GetQueueResponse {
        total_count,
        up_next_count: layout.len(),
        current_index,
        history_start: queue.history_start(),
        position_ms: queue.position_ms,
        is_shuffled: queue.is_shuffled,
        repeat_mode: queue.repeat_mode.clone(),
        source: QueueSourceInfo::from_queue(&queue),
        window,
        version: queue.version,
    })
}

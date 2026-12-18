//! Start, extend and control playback under the session edit lock.
use super::*;

/// Materializes a queue from the specified source (album, artist, playlist, etc.),
/// optionally applying shuffle and storing the result server-side.
///
/// If `song_ids` is provided, those songs are used directly instead of
/// materializing from the source. This is useful for history or custom queues
/// where the client has an explicit list of songs.
///
/// For library/search sources, the server will use `filters` and `sort` to
/// reproduce the song list. The `source_id` field is used as the search query
/// for search-type sources.
///
/// Playlists, the library, searches, genres and folders start live queues
/// (see `queue_live`): only a count and the first window are read.
pub async fn start_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<StartQueueRequest>,
) -> FerrotuneApiResult<Json<StartQueueResponse>> {
    let source_type: QueueSourceType = request.source_type.parse().map_err(|_| {
        Error::InvalidRequest(format!("Invalid source type: {}", request.source_type))
    })?;

    let session_id = require_session_id(request.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    let repeat_mode = request.repeat_mode.as_deref().unwrap_or("off").to_string();
    let filters_json = request.filters.as_ref().map(|f| f.to_string());
    let sort_json = request.sort.as_ref().map(|s| s.to_string());
    let session = repo::sessions::get_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Session not found".into()))?;
    let claim = if let Some(id) = request.client_id.as_deref() {
        match session.owner_client_id.as_deref() {
            Some(owner)
                if state
                    .session_manager
                    .is_client_connected(session_id, owner)
                    .await =>
            {
                None
            }
            _ => Some((
                id,
                request.client_name.as_deref().unwrap_or("ferrotune-web"),
            )),
        }
    } else {
        None
    };
    let settings = QueueSettings {
        claim,
        session_id,
        source_type,
        repeat_mode: &repeat_mode,
        filters_json: filters_json.as_deref(),
        sort_json: sort_json.as_deref(),
    };

    // Parse inline_images option
    let inline_size = match request.inline_images.as_deref() {
        Some("small") => Some(crate::thumbnails::ThumbnailSize::Small),
        Some("medium") => Some(crate::thumbnails::ThumbnailSize::Medium),
        _ => None,
    };

    let live_source = if request.song_ids.is_none() && request.sources.is_empty() {
        LiveSource::for_source(
            user.user_id,
            source_type,
            request.source_id.as_deref(),
            request.filters.as_ref(),
            request.sort.as_ref(),
        )?
    } else {
        None
    };
    // Keep the previous undo available until replacement actually commits.
    let before =
        repo::queue_undo::capture(&state.database, user.user_id, session_id, false).await?;
    let live_started = match live_source {
        Some(source) => start_live_queue(&state, user.user_id, &request, &settings, source).await?,
        None => None,
    };
    let started = match live_started {
        Some(started) => started,
        None => start_stored_queue(&state, user.user_id, &request, &settings).await?,
    };
    edit.invalidate();
    let StartedQueue {
        total_count,
        current_index,
        is_shuffled,
        starting_song_id,
        mut live,
    } = started;

    // Invalidate shuffle cache since queue changed
    invalidate_shuffle_cache(&state, user.user_id).await;

    // Fetch the queue to get the created_at timestamp
    let queue = repo::queue::get_play_queue_by_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Queue not found after creation".to_string()))?;

    // A fresh queue never carries over the previous queue's up-next entries.
    let layout = UpNextLayout::default();
    let window_start = current_index.saturating_sub(50);
    let window_end = (current_index + 51).min(total_count);
    let window = build_queue_window(
        &state.database,
        &state,
        user.user_id,
        session_id,
        &queue,
        live.as_mut(),
        &layout,
        total_count,
        window_start,
        window_end - window_start,
        inline_size,
    )
    .await?;

    announce_claim(&state, session_id, claim).await;

    // Broadcast to SSE subscribers: QueueUpdated (no playback restart) when
    // keep_playing is set, QueueChanged (full restart) otherwise.
    if request.keep_playing {
        broadcast_queue_updated(&state, session_id).await;
    } else {
        broadcast_queue_changed(&state, session_id).await;
    }

    // Record explicit playback start event
    if let Some(song_id) = starting_song_id {
        let trigger_type = if request.shuffle { "shuffle" } else { "direct" };
        let explicit_start = request.start_song_id.is_some();
        if let Err(e) = repo::listening::create_playback_start(
            &state.database,
            user.user_id,
            &song_id,
            Some(session_id),
            Some(&request.source_type),
            request.source_id.as_deref(),
            request.client_name.as_deref(),
            Some(trigger_type),
            explicit_start,
        )
        .await
        {
            tracing::warn!("Failed to log playback start for song {}: {:?}", song_id, e);
        }
    }

    Ok(Json(StartQueueResponse {
        undo_token: edit.save(before, After::Replaced(queue.instance_id.clone())),
        total_count,
        current_index,
        up_next_count: 0,
        is_shuffled,
        repeat_mode,
        source: QueueSourceInfo::from_queue(&queue),
        window,
    }))
}

/// What starting a queue produced, for the shared tail of `start_queue`.
struct StartedQueue {
    total_count: usize,
    current_index: usize,
    is_shuffled: bool,
    starting_song_id: Option<String>,
    live: Option<LiveList>,
}

/// Settings a new queue takes from the start request.
struct QueueSettings<'a> {
    claim: Option<(&'a str, &'a str)>,
    session_id: &'a str,
    source_type: QueueSourceType,
    repeat_mode: &'a str,
    filters_json: Option<&'a str>,
    sort_json: Option<&'a str>,
}

impl<'a> QueueSettings<'a> {
    async fn store(
        &self,
        db: &crate::db::Database,
        user: i64,
        queue: repo::queue::NewQueue<'_>,
        source: repo::queue::NewQueueSource<'_>,
    ) -> FerrotuneApiResult<()> {
        let tx = repo::sessions::begin_playback(db, user, self.session_id, self.claim).await?;
        let source_id = queue.source_id;
        repo::queue::replace_in(&tx, user, self.session_id, queue, source, 0).await?;
        if let Some(id) = source_id {
            match self.source_type {
                QueueSourceType::Playlist => {
                    repo::playlists::touch_playlist_last_played(&tx, id).await?
                }
                QueueSourceType::SmartPlaylist => {
                    repo::playlists::touch_smart_playlist_last_played(&tx, id).await?
                }
                _ => {}
            }
        }
        tx.commit().await?;
        Ok(())
    }

    fn new_queue(
        &self,
        request: &'a StartQueueRequest,
        current_index: usize,
        shuffle_seed: Option<i64>,
        shuffle_indices_json: Option<&'a str>,
    ) -> repo::queue::NewQueue<'a> {
        repo::queue::NewQueue {
            source_type: self.source_type.as_str(),
            source_id: request.source_id.as_deref(),
            source_name: request.source_name.as_deref(),
            current_index: current_index as i64,
            is_shuffled: shuffle_seed.is_some(),
            shuffle_seed,
            shuffle_indices_json,
            repeat_mode: self.repeat_mode,
            filters_json: self.filters_json,
            sort_json: self.sort_json,
            changed_by: "ferrotune",
        }
    }
}

/// A text search with fewer matches than this is padded with fuzzy matches
/// (`search_songs_for_queue`), so it is stored rather than read live.
const FUZZY_SUPPLEMENT_LIMIT: usize = 50;

/// Start a live queue: count the list, find the start entry and store only
/// the cursor. `None` when the request needs a stored queue instead: it
/// starts on a song the user disabled (which a live list leaves out), or it
/// is a text search small enough to get fuzzy matches.
async fn start_live_queue(
    state: &AppState,
    user_id: i64,
    request: &StartQueueRequest,
    settings: &QueueSettings<'_>,
    source: LiveSource,
) -> FerrotuneApiResult<Option<StartedQueue>> {
    let database = &state.database;
    if let Some(start_song_id) = request.start_song_id.as_ref() {
        if get_disabled_song_ids(database, user_id)
            .await?
            .contains(start_song_id)
        {
            return Ok(None);
        }
    }
    let total = source.count(database, user_id).await?;
    if source.is_text_search() && total < FUZZY_SUPPLEMENT_LIMIT {
        return Ok(None);
    }
    if total == 0 {
        return Err(FerrotuneApiError(Error::NotFound(
            "No songs found for this source".to_string(),
        )));
    }

    // The client's index counts the rows it showed, which may include
    // disabled songs; the start song's id settles which row was meant (the
    // nearest one when a playlist repeats it).
    let requested = request.start_index.min(total - 1);
    let at_requested = source
        .entries(database, user_id, requested, Some(1))
        .await?
        .into_iter()
        .next();
    let (start_index, start_entry) = match (&request.start_song_id, at_requested) {
        (Some(song_id), Some(entry)) if &entry.song_id == song_id => (requested, entry),
        (Some(song_id), at_requested) => {
            let all = source.entries(database, user_id, 0, None).await?;
            match all
                .iter()
                .enumerate()
                .filter(|(_, entry)| &entry.song_id == song_id)
                .min_by_key(|(index, _)| index.abs_diff(requested))
            {
                Some((index, entry)) => (index, entry.clone()),
                None => match at_requested {
                    Some(entry) => (requested, entry),
                    None => return Ok(None),
                },
            }
        }
        (None, Some(entry)) => (requested, entry),
        (None, None) => return Ok(None),
    };

    let (current_index, current_entry, shuffle) = if request.shuffle {
        // Shuffle without a chosen song starts anywhere.
        let anchor = if request.start_song_id.is_none() && request.start_index == 0 {
            use rand::RngExt;
            let index = rand::rng().random_range(0..total);
            source
                .entries(database, user_id, index, Some(1))
                .await?
                .into_iter()
                .next()
                .unwrap_or(start_entry)
        } else {
            start_entry
        };
        (0, anchor, Some(rand::random::<u64>() as i64))
    } else {
        (start_index, start_entry, None)
    };

    settings
        .store(
            database,
            user_id,
            settings.new_queue(request, current_index, shuffle, None),
            repo::queue::NewQueueSource::Live {
                current_entry_key: &current_entry.key,
                shuffle_anchor_key: shuffle.map(|_| current_entry.key.as_str()),
            },
        )
        .await?;

    Ok(Some(StartedQueue {
        total_count: total,
        current_index,
        is_shuffled: shuffle.is_some(),
        starting_song_id: Some(current_entry.song_id),
        live: Some(LiveList {
            source,
            total,
            ordered: None,
        }),
    }))
}

/// Start a queue that stores its source list as rows.
async fn start_stored_queue(
    state: &AppState,
    user_id: i64,
    request: &StartQueueRequest,
    settings: &QueueSettings<'_>,
) -> FerrotuneApiResult<StartedQueue> {
    let source_type = settings.source_type;
    // For playlists with missing entries, we need to track position mappings
    // to correctly translate the client's start_index (based on full playlist positions)
    // to the actual index in the materialized songs array
    let mut position_to_index_map: Option<std::collections::HashMap<i64, usize>> = None;

    // Track playlist entry_ids alongside songs for "now playing" indicator stability
    // These are kept in sync with the songs vec through all transformations
    let mut playlist_entry_ids: Option<Vec<String>> = None;

    // Get songs either from explicit IDs or by materializing from source
    let songs = if let Some(ref song_ids) = request.song_ids {
        // Use explicit song IDs provided by client
        if song_ids.is_empty() {
            return Err(FerrotuneApiError(Error::NotFound(
                "No songs provided".to_string(),
            )));
        }
        repo::browse::get_songs_by_ids_for_user(&state.database, song_ids, user_id).await?
    } else if !request.sources.is_empty() {
        materialize_queue_sources(&state.database, user_id, &request.sources).await?
    } else if source_type == QueueSourceType::Playlist {
        // For playlists, use the position-aware function to handle missing entries
        let playlist_id = request
            .source_id
            .as_deref()
            .ok_or_else(|| Error::InvalidRequest("Playlist ID required".to_string()))?;
        let songs_with_positions = repo::playlist_entries::get_playlist_songs_with_positions(
            &state.database,
            playlist_id,
            user_id,
        )
        .await?;

        // Extract text filter from filters JSON
        let text_filter = request
            .filters
            .as_ref()
            .and_then(|f| f.get("filter"))
            .and_then(|v| v.as_str());

        // Check if custom sorting or filtering is requested
        let has_custom_sort = request
            .sort
            .as_ref()
            .and_then(|s| s.get("field"))
            .and_then(|v| v.as_str())
            .is_some();
        let has_filter = text_filter.is_some();

        // Build position-to-index mapping for start_index translation
        // Only useful when using playlist's natural order (no custom sort or filter)
        if !has_custom_sort && !has_filter {
            let mut mapping = std::collections::HashMap::new();
            for (idx, (position, _, _)) in songs_with_positions.iter().enumerate() {
                mapping.insert(*position, idx);
            }
            position_to_index_map = Some(mapping);
        }

        // A sorted or filtered view takes its order from the playlist page's
        // query, so the queue matches the list the user saw
        let sort_field = request
            .sort
            .as_ref()
            .and_then(|s| s.get("field"))
            .and_then(|v| v.as_str());
        let sort_dir = request
            .sort
            .as_ref()
            .and_then(|s| s.get("direction"))
            .and_then(|v| v.as_str());
        let paired: Vec<(String, crate::db::models::Song)> = if has_custom_sort || has_filter {
            playlist_view_order(
                &state.database,
                playlist_id,
                user_id,
                songs_with_positions,
                sort_field,
                sort_dir,
                text_filter,
            )
            .await?
        } else {
            songs_with_positions
                .into_iter()
                .map(|(_, entry_id, song)| (entry_id, song))
                .collect()
        };

        // Split into separate vecs
        let (entry_ids, songs): (Vec<String>, Vec<crate::db::models::Song>) =
            paired.into_iter().unzip();
        playlist_entry_ids = Some(entry_ids);

        songs
    } else {
        // Materialize songs from the source
        materialize_queue_songs(
            &state.database,
            user_id,
            source_type,
            request.source_id.as_deref(),
            request.filters.as_ref(),
            request.sort.as_ref(),
        )
        .await?
    };

    // Filter out disabled songs UNLESS:
    // 1. The user provided explicit song IDs with only 1 song (direct playback)
    // 2. The start_song_id matches a disabled song (playing a specific disabled track)
    let should_filter_disabled = {
        // Direct single-song playback should NOT filter
        let is_direct_single_playback = request
            .song_ids
            .as_ref()
            .map(|ids| ids.len() == 1)
            .unwrap_or(false);

        !is_direct_single_playback
    };

    let songs = if should_filter_disabled {
        // Get disabled song IDs for this user
        let disabled_ids = get_disabled_song_ids(&state.database, user_id).await?;

        if disabled_ids.is_empty() {
            songs
        } else {
            // Filter out disabled songs, but keep the start_song if it was explicitly requested
            let keep_song_id = request.start_song_id.as_ref();

            // If we have playlist entry_ids, filter them in sync with songs
            if let Some(ref mut entry_ids) = playlist_entry_ids {
                let mut filtered_songs = Vec::new();
                let mut filtered_entry_ids = Vec::new();
                for (song, eid) in songs.into_iter().zip(entry_ids.drain(..)) {
                    if !disabled_ids.contains(&song.id) || Some(&song.id) == keep_song_id {
                        filtered_songs.push(song);
                        filtered_entry_ids.push(eid);
                    }
                }
                *entry_ids = filtered_entry_ids;
                filtered_songs
            } else {
                songs
                    .into_iter()
                    .filter(|s| !disabled_ids.contains(&s.id) || Some(&s.id) == keep_song_id)
                    .collect()
            }
        }
    } else {
        songs
    };

    if songs.is_empty() {
        return Err(FerrotuneApiError(Error::NotFound(
            "No songs found for this source".to_string(),
        )));
    }

    let total_count = songs.len();

    if total_count > MAX_QUEUE_SIZE {
        return Err(FerrotuneApiError(Error::InvalidRequest(format!(
            "Queue size {} exceeds maximum of {}",
            total_count, MAX_QUEUE_SIZE
        ))));
    }

    let song_ids: Vec<String> = songs.iter().map(|s| s.id.clone()).collect();

    // Translate start_index for playlists with missing entries
    // The client sends the position in the full playlist (including gaps),
    // but we need the index in our materialized songs array
    let mut start_index = if let Some(ref mapping) = position_to_index_map {
        // Try to find exact position match first
        if let Some(&idx) = mapping.get(&(request.start_index as i64)) {
            idx
        } else {
            // Position not found (might be a missing entry position)
            // Find the nearest valid position that's <= the requested position
            let requested_pos = request.start_index as i64;
            mapping
                .iter()
                .filter(|(&pos, _)| pos <= requested_pos)
                .max_by_key(|(&pos, _)| pos)
                .map(|(_, &idx)| idx)
                .unwrap_or(0)
        }
    } else {
        request.start_index.min(total_count.saturating_sub(1))
    };

    // Verify start_song_id matches the song at start_index
    // If not, find the correct index for the intended song
    // This handles cases where:
    // - Songs were deleted/changed between client view and server materialization
    // - Duplicates exist in playlists and client clicked on a different instance
    if let Some(ref intended_song_id) = request.start_song_id {
        let song_at_index = song_ids.get(start_index);
        if song_at_index != Some(intended_song_id) {
            // Song at index doesn't match - find the correct index
            if let Some(correct_index) = song_ids.iter().position(|id| id == intended_song_id) {
                start_index = correct_index;
            }
            // If the song isn't found at all, keep the original start_index
            // (the song may have been deleted)
        }
    }

    let mut chosen_start_index = start_index;

    // Handle shuffle - when starting shuffled playback without a specific song selected,
    // pick a random starting position for a true shuffle experience
    let (is_shuffled, shuffle_seed, shuffle_indices, current_index) = if request.shuffle {
        let seed = rand::random::<u64>() as i64;

        // If no specific song was requested (start_song_id is None) and start_index is 0,
        // the user pressed "Shuffle" to start from a random position
        let effective_start =
            if request.start_song_id.is_none() && start_index == 0 && total_count > 0 {
                use rand::RngExt;
                rand::rng().random_range(0..total_count)
            } else {
                start_index
            };
        chosen_start_index = effective_start;

        let indices = generate_shuffle_indices(total_count, effective_start, seed as u64);
        let indices_json = serde_json::to_string(&indices)
            .map_err(|e| Error::Internal(format!("Failed to serialize JSON: {e}")))?;
        // The current song is at position 0 in the shuffled indices
        (true, Some(seed), Some(indices_json), 0i64)
    } else {
        (false, None, None, start_index as i64)
    };

    let starting_song_id = song_ids.get(chosen_start_index).cloned();

    let entries: Vec<(String, Option<String>)> = song_ids
        .into_iter()
        .enumerate()
        .map(|(index, song_id)| {
            let source_entry_id = playlist_entry_ids
                .as_ref()
                .and_then(|ids| ids.get(index))
                .cloned();
            (song_id, source_entry_id)
        })
        .collect();
    settings
        .store(
            &state.database,
            user_id,
            settings.new_queue(
                request,
                current_index as usize,
                shuffle_seed,
                shuffle_indices.as_deref(),
            ),
            repo::queue::NewQueueSource::Stored(&entries),
        )
        .await?;

    Ok(StartedQueue {
        total_count,
        current_index: current_index as usize,
        is_shuffled,
        starting_song_id,
        live: None,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoplayRequest {
    session_id: String,
    client_id: String,
    instance_id: String,
    current_index: usize,
    song_id: String,
}

async fn autoplay_allowed(
    state: &AppState,
    user: i64,
    request: &AutoplayRequest,
) -> FerrotuneApiResult<bool> {
    Ok(
        repo::sessions::get_session(&state.database, &request.session_id, user)
            .await?
            .and_then(|s| s.owner_client_id)
            .as_deref()
            == Some(request.client_id.as_str())
            && repo::users::get_user_preference_value(&state.database, user, "endless-autoplay")
                .await?
                == Some(serde_json::Value::Bool(true)),
    )
}

#[derive(PartialEq)]
struct AutoplayContext {
    instance: Option<String>,
    total: usize,
    current: i64,
    tail: Vec<String>,
}

async fn autoplay_context(
    state: &AppState,
    user: i64,
    session: &str,
) -> FerrotuneApiResult<Option<AutoplayContext>> {
    let db = &state.database;
    let ResolvedQueue {
        queue,
        source_total,
        mut live,
    } = require_queue(db, user, session).await?;
    let layout = UpNextLayout::new(repo::queue::list_up_next_by_session(db, session).await?);
    let total = layout.total(source_total);
    if queue.repeat_mode != "off" || total == 0 || total >= MAX_QUEUE_SIZE {
        return Ok(None);
    }
    let window = build_queue_window(
        db,
        state,
        user,
        session,
        &queue,
        live.as_mut(),
        &layout,
        source_total,
        total.saturating_sub(20),
        20,
        None,
    )
    .await?;
    let tail = window
        .songs
        .into_iter()
        .map(|entry| entry.song.id)
        .collect();
    Ok(Some(AutoplayContext {
        instance: queue.instance_id,
        total,
        current: queue.current_index,
        tail,
    }))
}

impl AutoplayContext {
    async fn picks(&self, state: &AppState, user: i64) -> FerrotuneApiResult<Vec<Song>> {
        let mut picks =
            crate::api::radio::autoplay_songs(&state.database, user, &self.tail, self.total)
                .await?;
        picks.truncate(MAX_QUEUE_SIZE - self.total);
        Ok(picks)
    }
}

/// Read-only suggestions. They have no queue positions or editable entry IDs.
pub async fn autoplay_preview(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<SessionParams>,
) -> FerrotuneApiResult<impl axum::response::IntoResponse> {
    let session = require_session_id(params.session_id.as_deref())?;
    let mut songs = vec![];
    if let Some(context) = autoplay_context(&state, user.user_id, session).await? {
        let picks = context.picks(&state, user.user_id).await?;
        let items: Vec<_> = picks
            .into_iter()
            .take(5)
            .enumerate()
            .map(|(i, song)| (i, song.id.clone(), None, "source", song))
            .collect();
        let window = build_window_from_items(
            &state.database,
            user.user_id,
            &items,
            0,
            Some(crate::thumbnails::ThumbnailSize::Small),
        )
        .await?;
        songs = window.songs.into_iter().map(|entry| entry.song).collect();
    }
    Ok((
        [(axum::http::header::CACHE_CONTROL, "private, no-store")],
        Json(songs),
    ))
}

/// Only an owner finishing the last track can extend a queue. Rank outside
/// the edit lock, then verify the queue and ownership again before appending.
pub async fn autoplay(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<AutoplayRequest>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let unchanged = || {
        Json(QueueSuccessResponse {
            success: true,
            added_count: Some(0),
            undo_token: None,
            new_index: None,
            total_count: None,
            up_next_count: None,
        })
    };
    if !autoplay_allowed(&state, user.user_id, &request).await? {
        return Ok(unchanged());
    }
    let db = &state.database;
    let session_id = &request.session_id;
    let Some(context) = autoplay_context(&state, user.user_id, session_id).await? else {
        return Ok(unchanged());
    };
    if context.instance.as_deref() != Some(&request.instance_id)
        || context.current != request.current_index as i64
        || request.current_index.checked_add(1) != Some(context.total)
        || context.tail.last() != Some(&request.song_id)
    {
        return Ok(unchanged());
    }
    let picks = context.picks(&state, user.user_id).await?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    if autoplay_context(&state, user.user_id, session_id)
        .await?
        .as_ref()
        != Some(&context)
        || !autoplay_allowed(&state, user.user_id, &request).await?
    {
        return Ok(unchanged());
    }
    let rows: Vec<_> = picks
        .into_iter()
        .enumerate()
        .map(|(i, song)| (uuid::Uuid::new_v4().to_string(), song.id, i as i64))
        .collect();
    if rows.is_empty() {
        return Ok(unchanged());
    }
    repo::queue::insert_up_next_entries(db, user.user_id, session_id, &rows).await?;
    edit.invalidate();
    broadcast_position_updated(&state, session_id, &request.client_id).await;
    Ok(Json(QueueSuccessResponse {
        success: true,
        added_count: Some(rows.len()),
        undo_token: None,
        new_index: Some(request.current_index),
        total_count: Some(context.total + rows.len()),
        up_next_count: Some(rows.len()),
    }))
}

/// POST /api/queue/add - Add songs to the up-next queue
///
/// `next` prepends the batch to the up-next list, `end` appends it. The
/// source list is never touched, so a live queue stays live.
pub async fn add_to_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<AddToQueueRequest>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(request.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    let ResolvedQueue {
        queue,
        source_total,
        ..
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let manual_total =
        repo::queue::count_up_next_by_session(&state.database, session_id).await? as usize;

    // Up next is a snapshot of the songs as they are now.
    let song_ids: Vec<String> = if !request.song_ids.is_empty() {
        request.song_ids
    } else if !request.sources.is_empty() {
        materialize_queue_source_ids(&state.database, user.user_id, &request.sources).await?
    } else if let (Some(source_type), Some(source_id)) = (request.source_type, request.source_id) {
        let source = QueueSourceRequest {
            source_type,
            source_id: Some(source_id),
            filters: None,
            sort: None,
        };
        materialize_queue_source_ids(&state.database, user.user_id, &[source]).await?
    } else {
        return Err(FerrotuneApiError(Error::InvalidRequest(
            "Either songIds or sourceType+sourceId required".to_string(),
        )));
    };

    if song_ids.is_empty() {
        let layout = UpNextLayout::new(
            repo::queue::list_up_next_by_session(&state.database, session_id).await?,
        );
        return Ok(Json(QueueSuccessResponse {
            undo_token: None,
            success: true,
            new_index: Some(queue.current_index.max(0) as usize),
            total_count: Some(layout.total(source_total)),
            added_count: Some(0),
            up_next_count: Some(layout.len()),
        }));
    }

    if manual_total + song_ids.len() > MAX_UP_NEXT_SIZE {
        return Err(FerrotuneApiError(Error::InvalidRequest(format!(
            "Adding {} songs would exceed the maximum up-next size of {}",
            song_ids.len(),
            MAX_UP_NEXT_SIZE
        ))));
    }
    // A live source list isn't stored, so only stored ones count here.
    if !queue.is_lazy && source_total + manual_total + song_ids.len() > MAX_QUEUE_SIZE {
        return Err(FerrotuneApiError(Error::InvalidRequest(format!(
            "Adding {} songs would exceed maximum queue size of {}",
            song_ids.len(),
            MAX_QUEUE_SIZE
        ))));
    }

    let added_count = song_ids.len();
    let mut rows: Vec<(String, String, i64)> = Vec::with_capacity(added_count);
    let mut entry_ids: Vec<String> = Vec::with_capacity(added_count);
    for song_id in song_ids {
        let entry_id = uuid::Uuid::new_v4().to_string();
        entry_ids.push(entry_id.clone());
        rows.push((entry_id, song_id, 0));
    }

    match &request.position {
        AddPosition::Named(name) if name == "next" => {
            // Prepend the batch, preserving the selection order.
            let min = repo::queue::min_up_next_sequence(&state.database, session_id)
                .await?
                .unwrap_or(0);
            let base = min - added_count as i64;
            for (offset, row) in rows.iter_mut().enumerate() {
                row.2 = base + offset as i64;
            }
            repo::queue::insert_up_next_entries(&state.database, user.user_id, session_id, &rows)
                .await?;
        }
        AddPosition::Named(name) if name == "end" => {
            let max = repo::queue::max_up_next_sequence(&state.database, session_id)
                .await?
                .unwrap_or(0);
            let base = max + 1;
            for (offset, row) in rows.iter_mut().enumerate() {
                row.2 = base + offset as i64;
            }
            repo::queue::insert_up_next_entries(&state.database, user.user_id, session_id, &rows)
                .await?;
        }
        AddPosition::Index(index) => {
            let existing =
                repo::queue::list_up_next_by_session(&state.database, session_id).await?;
            let mut upcoming: Vec<(String, String, i64)> = existing
                .into_iter()
                .map(|row| (row.entry_id, row.song_id, row.sequence))
                .collect();
            let insert_at = (*index).min(upcoming.len());
            upcoming.splice(insert_at..insert_at, rows.iter().cloned());
            let sequence_rows: Vec<(String, i64)> = upcoming
                .iter()
                .enumerate()
                .map(|(offset, (entry_id, _, _))| (entry_id.clone(), offset as i64))
                .collect();
            repo::queue::insert_and_resequence(
                &state.database,
                user.user_id,
                session_id,
                &rows,
                &sequence_rows,
            )
            .await?;
        }
        AddPosition::Named(_) => {
            // Unknown named positions behave like "end".
            let max = repo::queue::max_up_next_sequence(&state.database, session_id)
                .await?
                .unwrap_or(0);
            let base = max + 1;
            for (offset, row) in rows.iter_mut().enumerate() {
                row.2 = base + offset as i64;
            }
            repo::queue::insert_up_next_entries(&state.database, user.user_id, session_id, &rows)
                .await?;
        }
    }

    edit.invalidate();
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let total_count = layout.total(source_total);
    let new_current_index = queue.current_index.max(0) as usize;

    broadcast_queue_updated(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: None,
        success: true,
        new_index: Some(new_current_index),
        total_count: Some(total_count),
        added_count: Some(added_count),
        up_next_count: Some(layout.len()),
    }))
}

/// POST /api/queue/shuffle - Toggle shuffle mode
pub async fn toggle_shuffle(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<ShuffleRequest>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(request.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    edit.invalidate();
    let ResolvedQueue {
        queue,
        source_total: total_count,
        live,
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let current_index = queue.current_index as usize;

    if let Some(mut live) = live {
        let database = &state.database;
        let current = live
            .at(database, &queue, user.user_id, current_index)
            .await?;
        let current_key = current
            .as_ref()
            .map(|entry| entry.key.clone())
            .or_else(|| queue.current_entry_key.clone());
        let (shuffle, new_index) = if request.enabled {
            // The playing entry starts the new shuffle.
            let shuffle = repo::queue::LiveShuffle {
                is_shuffled: true,
                seed: Some(rand::random::<u64>() as i64),
                anchor_key: current_key.as_deref(),
                current_index: 0,
                current_entry_key: current_key.as_deref(),
                position_ms: queue.position_ms,
            };
            (shuffle, 0)
        } else {
            let source_order = live.source.entries(database, user.user_id, 0, None).await?;
            let index = current_key
                .as_deref()
                .and_then(|key| source_order.iter().position(|entry| entry.key == key))
                .unwrap_or(current_index.min(total_count.saturating_sub(1)));
            let shuffle = repo::queue::LiveShuffle {
                is_shuffled: false,
                seed: None,
                anchor_key: None,
                current_index: index as i64,
                current_entry_key: current_key.as_deref(),
                position_ms: queue.position_ms,
            };
            (shuffle, index)
        };
        if !repo::queue::update_live_queue_shuffle(
            database,
            session_id,
            shuffle,
            Some(queue.version),
        )
        .await?
        {
            return Err(FerrotuneApiError(Error::InvalidRequest(
                "Queue was modified concurrently, please retry".to_string(),
            )));
        }
        let layout =
            UpNextLayout::new(repo::queue::list_up_next_by_session(database, session_id).await?);
        broadcast_queue_updated(&state, session_id).await;
        return Ok(Json(QueueSuccessResponse {
            undo_token: None,
            success: true,
            new_index: Some(new_index),
            total_count: Some(layout.total(total_count)),
            added_count: None,
            up_next_count: Some(layout.len()),
        }));
    }

    if request.enabled {
        // Enable shuffle - current song goes to position 0, all others shuffled after it
        let seed = rand::random::<u64>() as i64;

        // In shuffled mode, current_index is in the shuffled space.
        // We need to find which original index is currently playing.
        // For a non-shuffled queue, current_index IS the original index.
        let original_index = if queue.is_shuffled {
            // Already shuffled — look up the original index from existing shuffle indices
            let indices = get_shuffle_indices(
                &state,
                user.user_id,
                queue.shuffle_seed,
                queue.shuffle_indices_json.as_deref(),
                total_count,
            )
            .await;
            indices.get(current_index).copied().unwrap_or(current_index)
        } else {
            current_index
        };

        let indices = generate_shuffle_indices(total_count, original_index, seed as u64);
        let indices_json = serde_json::to_string(&indices)
            .map_err(|e| Error::Internal(format!("Failed to serialize JSON: {e}")))?;

        // Current song is now at shuffled position 0
        let updated = repo::queue::update_queue_shuffle_by_session(
            &state.database,
            session_id,
            true,
            Some(seed),
            Some(&indices_json),
            0, // Current song is at position 0 in shuffled order
            queue.position_ms,
            Some(queue.version),
        )
        .await?;

        if !updated {
            return Err(FerrotuneApiError(Error::InvalidRequest(
                "Queue was modified concurrently, please retry".to_string(),
            )));
        }

        // Invalidate old cache and prime the new one
        invalidate_shuffle_cache(&state, user.user_id).await;

        let layout = UpNextLayout::new(
            repo::queue::list_up_next_by_session(&state.database, session_id).await?,
        );

        broadcast_queue_updated(&state, session_id).await;

        Ok(Json(QueueSuccessResponse {
            undo_token: None,
            success: true,
            new_index: Some(0),
            total_count: Some(layout.total(total_count)),
            added_count: None,
            up_next_count: Some(layout.len()),
        }))
    } else {
        // Disable shuffle - restore original order
        // Look up the original index of the currently-playing song from shuffle indices
        let indices = get_shuffle_indices(
            &state,
            user.user_id,
            queue.shuffle_seed,
            queue.shuffle_indices_json.as_deref(),
            total_count,
        )
        .await;
        let original_index = indices.get(current_index).copied().unwrap_or(current_index);

        let updated = repo::queue::update_queue_shuffle_by_session(
            &state.database,
            session_id,
            false,
            None,
            None,
            original_index as i64,
            queue.position_ms,
            Some(queue.version),
        )
        .await?;

        if !updated {
            return Err(FerrotuneApiError(Error::InvalidRequest(
                "Queue was modified concurrently, please retry".to_string(),
            )));
        }

        // Invalidate shuffle cache
        invalidate_shuffle_cache(&state, user.user_id).await;

        let layout = UpNextLayout::new(
            repo::queue::list_up_next_by_session(&state.database, session_id).await?,
        );

        broadcast_queue_updated(&state, session_id).await;

        Ok(Json(QueueSuccessResponse {
            undo_token: None,
            success: true,
            new_index: Some(original_index),
            total_count: Some(layout.total(total_count)),
            added_count: None,
            up_next_count: Some(layout.len()),
        }))
    }
}

/// POST /api/queue/position - Update current position
pub async fn update_position(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<UpdatePositionRequest>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(request.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    let request_client_id = request
        .client_id
        .as_deref()
        .filter(|client_id| !client_id.is_empty())
        .ok_or_else(|| {
            FerrotuneApiError(Error::InvalidRequest(
                "clientId is required to update queue position".to_string(),
            ))
        })?;

    let session = repo::sessions::get_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Session not found".to_string()))?;

    let ResolvedQueue {
        queue,
        source_total,
        mut live,
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let display_total = layout.total(source_total);
    let current_source_index = queue.current_index.max(0) as usize;

    if request.current_index >= display_total {
        return Err(FerrotuneApiError(Error::InvalidRequest(
            "Position out of range".to_string(),
        )));
    }

    let claimant = if session.owner_client_id.as_deref() == Some(request_client_id) {
        None
    } else {
        let forbidden =
            || Error::Forbidden("Only the session owner can update queue position".into());
        if let Some(owner) = session.owner_client_id.as_deref() {
            if state
                .session_manager
                .is_client_connected(session_id, owner)
                .await
            {
                return Err(forbidden().into());
            }
        }
        Some(
            state
                .session_manager
                .get_client_name(session_id, request_client_id)
                .await
                .ok_or_else(forbidden)?,
        )
    };
    let claim = claimant.as_deref().map(|name| (request_client_id, name));
    let reshuffle = request.reshuffle && queue.is_shuffled;
    let shuffled = queue.is_shuffled;
    let mut change = repo::queue::QueueEdit {
        position_ms: Some(request.position_ms),
        ..Default::default()
    };
    if reshuffle {
        use rand::RngExt;
        if source_total == 0 {
            return Err(Error::InvalidRequest("Empty source".into()).into());
        }
        let start = rand::rng().random_range(0..source_total);
        let seed = rand::random::<u64>();
        change.reshuffle_seed = Some(seed as i64);
        change.played_count = Some(0);
        change.position_ms = Some(0);
        if let Some(live) = live.as_mut() {
            change.live_cursor = Some(
                live.source
                    .entries(&state.database, user.user_id, start, Some(1))
                    .await?
                    .into_iter()
                    .next()
                    .map(|entry| entry.key),
            );
        } else {
            change.shuffle_indices_json = Some(shuffle_json(&generate_shuffle_indices(
                source_total,
                start,
                seed,
            ))?);
        }
    } else {
        let item = layout
            .display_item_at(request.current_index, source_total, current_source_index)
            .ok_or_else(|| Error::InvalidRequest("Position out of range".into()))?;
        match item {
            QueueDisplayItem::Source(index) => {
                change.current_index = index as i64;
                change.played_count = Some(queue.played_count_at(index));
                if let Some(live) = live.as_mut() {
                    change.live_cursor = Some(
                        live.at(&state.database, &queue, user.user_id, index)
                            .await?
                            .map(|entry| entry.key),
                    );
                }
            }
            QueueDisplayItem::UpNext(index) => {
                // Up Next entries passed by a jump become ordinary source history.
                let queue =
                    ensure_materialized(&state, user.user_id, session_id, queue, live.take())
                        .await?;
                let played: Vec<_> = layout.rows[..=index]
                    .iter()
                    .map(|row| (row.entry_id.clone(), row.song_id.clone()))
                    .collect();
                let insert_at = current_source_index + 1;
                let stored = if shuffled {
                    let mut indices = queue_shuffle_indices(&queue, source_total);
                    let stored = shuffle_insert(&mut indices, insert_at, played.len());
                    change.shuffle_indices_json = Some(shuffle_json(&indices)?);
                    stored
                } else {
                    insert_at
                };
                let index = current_source_index + played.len();
                change.current_index = index as i64;
                change.played_count = Some(queue.played_count_at(index));
                change.remove_up_next = played.iter().map(|(id, _)| id.clone()).collect();
                change.insert_entries = Some((stored as i64, played));
            }
        }
    }
    let new_index = change.current_index as usize;
    let changed_order = reshuffle || change.insert_entries.is_some();
    repo::queue::apply_playback_edit(&state.database, user.user_id, session_id, change, claim)
        .await?;
    if reshuffle || request.current_index != current_source_index {
        edit.invalidate();
    }
    if changed_order && shuffled {
        invalidate_shuffle_cache(&state, user.user_id).await;
    }
    announce_claim(&state, session_id, claim).await;
    let up_next_count =
        repo::queue::count_up_next_by_session(&state.database, session_id).await? as usize;

    if reshuffle {
        broadcast_queue_changed(&state, session_id).await;
    } else {
        broadcast_position_updated(&state, session_id, request_client_id).await;
    }

    Ok(Json(QueueSuccessResponse {
        undo_token: None,
        success: true,
        new_index: Some(new_index),
        total_count: Some(display_total),
        added_count: None,
        up_next_count: Some(up_next_count),
    }))
}

/// POST /api/queue/repeat - Update repeat mode
pub async fn update_repeat_mode(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<RepeatModeRequest>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(request.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    // Verify session belongs to user
    repo::sessions::get_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Session not found".to_string()))?;
    // Validate repeat mode
    let mode: RepeatMode = request
        .mode
        .parse()
        .map_err(|_| Error::InvalidRequest(format!("Invalid repeat mode: {}", request.mode)))?;

    repo::queue::update_queue_repeat_mode_by_session(&state.database, session_id, mode.as_str())
        .await?;

    edit.invalidate();
    broadcast_queue_updated(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: None,
        success: true,
        new_index: None,
        total_count: None,
        added_count: None,
        up_next_count: None,
    }))
}

/// DELETE /api/queue - Clear the entire queue
pub async fn clear_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<SessionParams>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(params.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    // Verify session belongs to user
    repo::sessions::get_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Session not found".to_string()))?;
    let before = edit.before(&state, user.user_id, session_id, false).await?;
    repo::queue::clear_queue_by_session(&state.database, session_id).await?;

    broadcast_queue_changed(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: edit.save(before, After::Cleared),
        success: true,
        new_index: None,
        total_count: Some(0),
        added_count: None,
        up_next_count: Some(0),
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoRequest {
    session_id: String,
    token: String,
}

pub async fn undo(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<UndoRequest>,
) -> FerrotuneApiResult<axum::http::StatusCode> {
    let session_id = &request.session_id;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    repo::sessions::get_session(&state.database, session_id, user.user_id)
        .await?
        .ok_or_else(|| Error::NotFound("Session not found".into()))?;
    let keep_playing = edit.restore(&state, &request.token).await?;
    invalidate_shuffle_cache(&state, user.user_id).await;
    if keep_playing {
        broadcast_queue_updated(&state, session_id).await;
    } else {
        broadcast_queue_changed(&state, session_id).await;
    }
    Ok(axum::http::StatusCode::NO_CONTENT)
}

/// DELETE /api/queue/up-next - Clear the explicitly queued songs
///
/// Removes every up-next song. The source list stays untouched, so playback
/// continues with it.
pub async fn clear_up_next(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<SessionParams>,
) -> FerrotuneApiResult<Json<QueueSuccessResponse>> {
    let session_id = require_session_id(params.session_id.as_deref())?;
    let mut edit = state
        .session_manager
        .queue_history
        .lock(user.user_id, session_id)
        .await;
    let ResolvedQueue {
        queue,
        source_total,
        ..
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let before = edit.before(&state, user.user_id, session_id, true).await?;
    repo::queue::delete_up_next_by_session(&state.database, session_id).await?;

    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let new_index = queue.current_index.max(0) as usize;

    broadcast_queue_updated(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: edit.save(
            before,
            After::Edited {
                keep_position: true,
            },
        ),
        success: true,
        new_index: Some(new_index),
        total_count: Some(layout.total(source_total)),
        added_count: None,
        up_next_count: Some(0),
    }))
}

async fn announce_claim(state: &AppState, session_id: &str, claim: Option<(&str, &str)>) {
    // Announce the committed owner before clients process QueueChanged.
    if let Some((id, name)) = claim {
        state
            .session_manager
            .broadcast(
                session_id,
                SessionEvent::OwnerChanged {
                    owner_client_id: Some(id.to_owned()),
                    owner_client_name: Some(name.to_owned()),
                    resume_playback: None,
                    position_ms: None,
                },
            )
            .await;
    }
}

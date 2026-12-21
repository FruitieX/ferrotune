//! Map display indices to source or Up Next positions and apply edits.
use super::*;

pub(super) fn shifted_current_index_after_remove(
    current_display_index: usize,
    removed_display_position: usize,
    new_len: usize,
) -> usize {
    if new_len == 0 {
        return 0;
    }

    if removed_display_position < current_display_index {
        current_display_index - 1
    } else {
        current_display_index.min(new_len - 1)
    }
}

// ============================================================================
// Up-next queue layout
// ============================================================================

/// Cap on the explicitly queued "up next" list. It is separate from the
/// source list, so it can stay small while the source list is huge.
pub(super) const MAX_UP_NEXT_SIZE: usize = 10_000;

/// One item in the queue as clients see it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum QueueDisplayItem {
    /// A row of the source list (the snapshot `queue/start` made of the
    /// album, playlist, library, …) at this source index (shuffled space).
    Source(usize),
    /// A song in up next at this index.
    UpNext(usize),
}

/// The up-next list and the display-position math around it.
///
/// Display order is `S[0..=current], U[0..n], S[current + 1..]`: up next
/// always sits right after the current track and holds only songs that
/// haven't played. When one starts playing it moves into the source list
/// (see `update_position`), so history is plain source rows and the current
/// track is always a source row: its display index equals `current_index`.
#[derive(Debug, Default, Clone)]
pub(super) struct UpNextLayout {
    pub(super) rows: Vec<PlayQueueUpNext>,
}

impl UpNextLayout {
    pub(super) fn new(rows: Vec<PlayQueueUpNext>) -> Self {
        Self { rows }
    }

    pub(super) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(super) fn total(&self, source_total: usize) -> usize {
        source_total + self.rows.len()
    }

    pub(super) fn display_item_at(
        &self,
        display_index: usize,
        source_total: usize,
        current_index: usize,
    ) -> Option<QueueDisplayItem> {
        if source_total == 0 || display_index >= self.total(source_total) {
            return None;
        }
        Some(display_item(display_index, current_index, self.len()))
    }

    pub(super) fn row(&self, index: usize) -> Option<&PlayQueueUpNext> {
        self.rows.get(index)
    }

    pub(super) fn entry_ids(&self) -> Vec<String> {
        self.rows.iter().map(|row| row.entry_id.clone()).collect()
    }
}

/// Maps a display index to a source row or an up-next row.
pub(super) fn display_item(
    display_index: usize,
    current_index: usize,
    up_next_len: usize,
) -> QueueDisplayItem {
    if display_index <= current_index {
        QueueDisplayItem::Source(display_index)
    } else if display_index <= current_index + up_next_len {
        QueueDisplayItem::UpNext(display_index - current_index - 1)
    } else {
        QueueDisplayItem::Source(display_index - up_next_len)
    }
}

/// Where a moved row lands. `final_index` is the row's display index after
/// the move; `current_index` and `up_next_len` describe the queue with the
/// row taken out. Landing anywhere from right after the current track to
/// right after the last up-next song puts the row in up next, so dropping a
/// song just below the current track (or below up next) queues it. Anywhere
/// else it becomes a source row. Returns the insertion index in that list.
pub(super) fn drop_target(
    final_index: usize,
    current_index: usize,
    up_next_len: usize,
) -> QueueDisplayItem {
    if final_index <= current_index {
        QueueDisplayItem::Source(final_index)
    } else if final_index <= current_index + 1 + up_next_len {
        QueueDisplayItem::UpNext(final_index - current_index - 1)
    } else {
        QueueDisplayItem::Source(final_index - up_next_len)
    }
}

/// Remove the dragged row before interpreting the destination. Moving
/// the playing track carries the whole Up Next block along with it.
pub(super) fn move_target(
    from: usize,
    to: usize,
    current: usize,
    up_next: usize,
) -> (usize, QueueDisplayItem) {
    if from == current {
        let index = if to <= current {
            to
        } else {
            to.saturating_sub(up_next).max(current)
        };
        return (current, QueueDisplayItem::Source(index));
    }
    let current_without = current - usize::from(from < current);
    let remaining = up_next - usize::from(from > current && from <= current + up_next);
    (current_without, drop_target(to, current_without, remaining))
}

/// Removes the row at `source_index` from a shuffle order and returns its
/// stored position; stored positions after it shift down.
pub(super) fn shuffle_remove(indices: &mut Vec<usize>, source_index: usize) -> Option<usize> {
    if source_index >= indices.len() {
        return None;
    }
    let stored = indices.remove(source_index);
    for index in indices.iter_mut() {
        if *index > stored {
            *index -= 1;
        }
    }
    Some(stored)
}

/// Makes room for `count` rows inserted at `source_index` in shuffled order
/// and returns their first stored position. They are stored right after the
/// row they follow, so turning shuffle off keeps them in the same place.
pub(super) fn shuffle_insert(indices: &mut Vec<usize>, source_index: usize, count: usize) -> usize {
    let source_index = source_index.min(indices.len());
    let stored = if source_index == 0 {
        0
    } else {
        indices[source_index - 1] + 1
    };
    for index in indices.iter_mut() {
        if *index >= stored {
            *index += count;
        }
    }
    for offset in 0..count {
        indices.insert(source_index + offset, stored + offset);
    }
    stored
}

pub(super) fn shuffle_json(indices: &[usize]) -> FerrotuneApiResult<String> {
    serde_json::to_string(indices)
        .map_err(|e| FerrotuneApiError(Error::Internal(format!("Failed to serialize JSON: {e}"))))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveParams {
    session_id: Option<String>,
    /// Reject a stale positional delete if another edit shifted this row.
    entry_id: Option<String>,
}

/// DELETE /api/queue/{position} - Remove a song from the queue
pub async fn remove_from_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(position): Path<usize>,
    Query(params): Query<RemoveParams>,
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
        mut live,
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let current_source_index = queue.current_index.max(0) as usize;
    let item = layout
        .display_item_at(position, source_total, current_source_index)
        .ok_or_else(|| Error::NotFound("Position not found in queue".to_string()))?;

    if let Some(expected) = params.entry_id.as_deref() {
        let actual = match item {
            QueueDisplayItem::UpNext(index) => layout.row(index).map(|row| row.entry_id.clone()),
            QueueDisplayItem::Source(index) => {
                if let Some(list) = live.as_mut() {
                    list.range(&state.database, &queue, user.user_id, index, 1)
                        .await?
                        .first()
                        .map(|entry| format!("live-{}", entry.key))
                } else {
                    let stored = if queue.is_shuffled {
                        queue_shuffle_indices(&queue, source_total)
                            .get(index)
                            .copied()
                            .ok_or_else(|| Error::NotFound("Position not found in queue".into()))?
                    } else {
                        index
                    };
                    repo::queue::get_queue_entries_at_positions_by_session(
                        &state.database,
                        session_id,
                        &[stored],
                    )
                    .await?
                    .into_iter()
                    .next()
                    .map(|entry| entry.entry_id)
                }
            }
        };
        if actual.as_deref() != Some(expected) {
            return Err(FerrotuneApiError(Error::InvalidRequest(
                "Queue changed before removal".into(),
            )));
        }
    }

    let mut new_source_total = source_total;
    let mut new_source_index = current_source_index;

    let before = edit
        .before(
            &state,
            user.user_id,
            session_id,
            matches!(item, QueueDisplayItem::UpNext(_)),
        )
        .await?;
    match item {
        QueueDisplayItem::Source(source_index) => {
            new_source_total = source_total.saturating_sub(1);
            new_source_index = shifted_current_index_after_remove(
                current_source_index,
                source_index,
                new_source_total,
            );
            // Removing a played song shortens the history.
            let played_count = (queue.history_start()..current_source_index)
                .contains(&source_index)
                .then(|| queue.played_count - 1);

            let mut change = repo::queue::QueueEdit {
                current_index: new_source_index as i64,
                played_count,
                ..Default::default()
            };
            let mut hidden = false;
            if let Some(list) = live.as_mut() {
                let entries = list.ordered(&state.database, &queue, user.user_id).await?;
                if entries.len() != source_total {
                    return Err(Error::InvalidRequest("Queue changed before removal".into()).into());
                }
                let key = &entries[source_index].key;
                if !key.starts_with("position:") {
                    let mut moves = LiveMoves::load(&queue)?;
                    moves.hide(key.clone());
                    moves.save(&queue, &mut change)?;
                    hidden = true;
                    if source_index == current_source_index {
                        let next = new_source_index + usize::from(new_source_index >= source_index);
                        change.live_cursor = Some(entries.get(next).map(|e| e.key.clone()));
                        change.position_ms = Some(0);
                    }
                }
            }
            let shuffled = queue.is_shuffled;
            if !hidden {
                let queue =
                    ensure_materialized(&state, user.user_id, session_id, queue, live.take())
                        .await?;
                let (stored, shuffle) = if queue.is_shuffled {
                    let mut indices = queue_shuffle_indices(&queue, source_total);
                    let stored = shuffle_remove(&mut indices, source_index).ok_or_else(|| {
                        FerrotuneApiError(Error::NotFound(
                            "Position not found in queue".to_string(),
                        ))
                    })?;
                    (stored, Some(shuffle_json(&indices)?))
                } else {
                    (source_index, None)
                };

                change.remove_entry_at = Some(stored as i64);
                change.shuffle_indices_json = shuffle;
            }
            repo::queue::apply_queue_edit(&state.database, user.user_id, session_id, change)
                .await?;
            if !hidden && shuffled {
                invalidate_shuffle_cache(&state, user.user_id).await;
            }
        }
        QueueDisplayItem::UpNext(index) => {
            let entry_id = layout
                .row(index)
                .map(|row| row.entry_id.clone())
                .ok_or_else(|| Error::NotFound("Position not found in queue".to_string()))?;
            repo::queue::delete_up_next_entry_by_session(&state.database, session_id, &entry_id)
                .await?;
        }
    }

    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);

    broadcast_queue_updated(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: edit.save(
            before,
            After::Edited {
                keep_position: position != current_source_index,
            },
        ),
        success: true,
        new_index: Some(new_source_index),
        total_count: Some(layout.total(new_source_total)),
        added_count: None,
        up_next_count: Some(layout.len()),
    }))
}

/// POST /api/queue/move - Move a song to a new position
pub async fn move_in_queue(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<MoveInQueueRequest>,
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
        mut live,
    } = require_queue(&state.database, user.user_id, session_id).await?;
    let layout =
        UpNextLayout::new(repo::queue::list_up_next_by_session(&state.database, session_id).await?);
    let current_index = queue.current_index.max(0) as usize;
    let display_total = layout.total(source_total);
    let from_item = layout
        .display_item_at(request.from_position, source_total, current_index)
        .ok_or_else(|| Error::InvalidRequest("From position out of range".to_string()))?;
    if request.to_position >= display_total {
        return Err(FerrotuneApiError(Error::InvalidRequest(
            "To position out of range".to_string(),
        )));
    }

    let unchanged = |new_index| {
        Ok(Json(QueueSuccessResponse {
            undo_token: None,
            success: true,
            new_index: Some(new_index),
            total_count: Some(display_total),
            added_count: None,
            up_next_count: Some(layout.len()),
        }))
    };
    if request.from_position == request.to_position {
        return unchanged(current_index);
    }

    let (current_without, target) = move_target(
        request.from_position,
        request.to_position,
        current_index,
        layout.len(),
    );
    if request.from_position == current_index && target == QueueDisplayItem::Source(current_index) {
        return unchanged(current_index);
    }
    let moving_current = request.from_position == current_index;

    let live_change = if let Some(list) = live.as_mut().filter(|_| {
        !matches!(
            (from_item, target),
            (QueueDisplayItem::UpNext(_), QueueDisplayItem::UpNext(_))
        )
    }) {
        let mut moves = LiveMoves::load(&queue)?;
        let entries = list.ordered(&state.database, &queue, user.user_id).await?;
        if entries.len() != source_total {
            return Err(Error::InvalidRequest("Queue changed before move".into()).into());
        }
        match (from_item, target) {
            (QueueDisplayItem::Source(from), _) => {
                moves.record(&queue, entries, from, target, &layout)?
            }
            (QueueDisplayItem::UpNext(from), QueueDisplayItem::Source(to)) => {
                let row = &layout.rows[from];
                moves.insert_up_next(&queue, entries, to, std::slice::from_ref(row))?;
                let mut change = repo::queue::QueueEdit {
                    remove_up_next: vec![row.entry_id.clone()],
                    ..Default::default()
                };
                moves.save(&queue, &mut change)?;
                Some(change)
            }
            _ => None,
        }
    } else {
        None
    };

    let new_current_index = match (from_item, target, live_change) {
        (_, _, Some(mut change)) => {
            let new_current = match target {
                QueueDisplayItem::Source(to) if moving_current => to,
                QueueDisplayItem::Source(to) => {
                    current_without + usize::from(to <= current_without)
                }
                QueueDisplayItem::UpNext(_) => current_without,
            };
            change.current_index = new_current as i64;
            repo::queue::apply_queue_edit(&state.database, user.user_id, session_id, change)
                .await?;
            new_current
        }
        (QueueDisplayItem::UpNext(from), QueueDisplayItem::UpNext(to), None) => {
            let mut order = layout.entry_ids();
            let moved = order.remove(from);
            order.insert(to.min(order.len()), moved);
            let sequence_rows: Vec<(String, i64)> = order
                .into_iter()
                .enumerate()
                .map(|(sequence, entry_id)| (entry_id, sequence as i64))
                .collect();
            repo::queue::update_up_next_sequences(&state.database, session_id, &sequence_rows)
                .await?;
            current_index
        }
        (QueueDisplayItem::Source(from), QueueDisplayItem::Source(to), None) => {
            let queue =
                ensure_materialized(&state, user.user_id, session_id, queue, live.take()).await?;
            let new_current = if moving_current {
                to
            } else {
                current_without + usize::from(to <= current_without)
            };
            if queue.is_shuffled {
                let mut indices = queue_shuffle_indices(&queue, source_total);
                if from >= indices.len() {
                    return Err(FerrotuneApiError(Error::InvalidRequest(
                        "Position out of range".to_string(),
                    )));
                }
                let moved = indices.remove(from);
                indices.insert(to.min(indices.len()), moved);
                repo::queue::apply_queue_edit(
                    &state.database,
                    user.user_id,
                    session_id,
                    repo::queue::QueueEdit {
                        current_index: new_current as i64,
                        shuffle_indices_json: Some(shuffle_json(&indices)?),
                        ..Default::default()
                    },
                )
                .await?;
                invalidate_shuffle_cache(&state, user.user_id).await;
            } else {
                let moved = repo::queue::move_with_cursor(
                    &state.database,
                    session_id,
                    from as i64,
                    to as i64,
                    Some(new_current as i64),
                )
                .await?;
                if !moved {
                    return Err(FerrotuneApiError(Error::NotFound(
                        "Position not found in queue".to_string(),
                    )));
                }
            }
            new_current
        }
        (QueueDisplayItem::Source(from), QueueDisplayItem::UpNext(to), None) => {
            let queue =
                ensure_materialized(&state, user.user_id, session_id, queue, live.take()).await?;
            let (stored, shuffle) = if queue.is_shuffled {
                let mut indices = queue_shuffle_indices(&queue, source_total);
                let stored = shuffle_remove(&mut indices, from).ok_or_else(|| {
                    FerrotuneApiError(Error::NotFound("Position not found in queue".to_string()))
                })?;
                (stored, Some(shuffle_json(&indices)?))
            } else {
                (from, None)
            };
            let entry = repo::queue::get_queue_entries_at_positions_by_session(
                &state.database,
                session_id,
                &[stored],
            )
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| {
                FerrotuneApiError(Error::NotFound("Position not found in queue".to_string()))
            })?;

            let mut order = layout.entry_ids();
            order.insert(to.min(order.len()), entry.entry_id.clone());
            repo::queue::apply_queue_edit(
                &state.database,
                user.user_id,
                session_id,
                repo::queue::QueueEdit {
                    remove_entry_at: Some(stored as i64),
                    insert_up_next: vec![(entry.entry_id.clone(), entry.id.clone())],
                    up_next_order: Some(order),
                    current_index: current_without as i64,
                    shuffle_indices_json: shuffle,
                    ..Default::default()
                },
            )
            .await?;
            if queue.is_shuffled {
                invalidate_shuffle_cache(&state, user.user_id).await;
            }
            current_without
        }
        (QueueDisplayItem::UpNext(from), QueueDisplayItem::Source(to), None) => {
            let queue =
                ensure_materialized(&state, user.user_id, session_id, queue, live.take()).await?;
            let row = layout
                .row(from)
                .ok_or_else(|| FerrotuneApiError(Error::NotFound("Row not found".to_string())))?
                .clone();
            let (stored, shuffle) = if queue.is_shuffled {
                let mut indices = queue_shuffle_indices(&queue, source_total);
                let stored = shuffle_insert(&mut indices, to, 1);
                (stored, Some(shuffle_json(&indices)?))
            } else {
                (to, None)
            };
            let new_current = current_without + usize::from(to <= current_without);
            repo::queue::apply_queue_edit(
                &state.database,
                user.user_id,
                session_id,
                repo::queue::QueueEdit {
                    remove_up_next: vec![row.entry_id.clone()],
                    insert_entries: Some((stored as i64, vec![(row.entry_id, row.song_id)])),
                    current_index: new_current as i64,
                    shuffle_indices_json: shuffle,
                    ..Default::default()
                },
            )
            .await?;
            if queue.is_shuffled {
                invalidate_shuffle_cache(&state, user.user_id).await;
            }
            new_current
        }
    };
    edit.invalidate();

    // A move preserves the total even when the row crosses the Up Next boundary.
    let up_next_count = layout.len()
        - usize::from(matches!(from_item, QueueDisplayItem::UpNext(_)))
        + usize::from(matches!(target, QueueDisplayItem::UpNext(_)));

    broadcast_queue_updated(&state, session_id).await;

    Ok(Json(QueueSuccessResponse {
        undo_token: None,
        success: true,
        new_index: Some(new_current_index),
        total_count: Some(display_total),
        added_count: None,
        up_next_count: Some(up_next_count),
    }))
}

/// Generate shuffle indices that keep played tracks in order and only shuffle upcoming tracks.
///
/// When shuffling:
/// - Tracks from 0 to current_index (inclusive) remain in their original positions (already played)
/// - Tracks after current_index are shuffled
/// - The current track stays at current_index
pub(super) fn generate_shuffle_indices(
    total: usize,
    current_index: usize,
    seed: u64,
) -> Vec<usize> {
    if total == 0 {
        return vec![];
    }

    if total == 1 {
        return vec![0];
    }

    // Place current song at position 0, shuffle ALL other songs after it.
    // This ensures every track in the source is reachable regardless of
    // where playback started.
    let mut others: Vec<usize> = (0..total).filter(|&i| i != current_index).collect();
    let mut rng = StdRng::seed_from_u64(seed);
    others.shuffle(&mut rng);

    let mut indices = Vec::with_capacity(total);
    indices.push(current_index);
    indices.extend(others);
    indices
}

/// Get shuffle indices from the in-memory cache, or parse from JSON and cache.
pub(super) async fn get_shuffle_indices(
    state: &AppState,
    user_id: i64,
    shuffle_seed: Option<i64>,
    shuffle_indices_json: Option<&str>,
    total: usize,
) -> Vec<usize> {
    let seed = match shuffle_seed {
        Some(s) => s,
        None => {
            // No seed → can't cache, parse directly
            return shuffle_indices_json
                .and_then(|json| serde_json::from_str(json).ok())
                .unwrap_or_else(|| (0..total).collect());
        }
    };

    // Try read cache first
    {
        let cache = state.shuffle_cache.read().await;
        if let Some(indices) = cache.get(&(user_id, seed)) {
            return (**indices).clone();
        }
    }

    // Parse and fill cache
    let indices: Vec<usize> = shuffle_indices_json
        .and_then(|json| serde_json::from_str(json).ok())
        .unwrap_or_else(|| (0..total).collect());

    let indices_arc = Arc::new(indices.clone());
    {
        let mut cache = state.shuffle_cache.write().await;
        cache.insert((user_id, seed), indices_arc);
    }

    indices
}

/// Invalidate the shuffle indices cache for a user.
pub(super) async fn invalidate_shuffle_cache(state: &AppState, user_id: i64) {
    let mut cache = state.shuffle_cache.write().await;
    cache.retain(|&(uid, _), _| uid != user_id);
}

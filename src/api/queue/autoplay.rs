//! Queue-aware suggestions and atomic transitions into playback history.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoplayRequest {
    session_id: String,
    client_id: String,
    instance_id: String,
    current_index: usize,
    song_id: String,
    /// Explicit selection includes the displayed prefix through the tapped row.
    #[serde(default)]
    through: Vec<String>,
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

pub(in crate::api) struct AutoplayPlan {
    instance: Option<String>,
    total: usize,
    tail: Vec<String>,
    remaining: Vec<String>,
    ranked_at: Option<std::time::Instant>,
}

#[derive(PartialEq)]
struct AutoplayContext {
    instance: Option<String>,
    total: usize,
    current: i64,
    playing: Option<String>,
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
    let window = build_entries_window(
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
    let current = queue.current_index.max(0) as usize;
    let playing = if current >= window.offset {
        window
            .songs
            .iter()
            .find(|row| row.position == current)
            .map(|row| row.song.id.clone())
    } else {
        build_entries_window(
            db,
            state,
            user,
            session,
            &queue,
            live.as_mut(),
            &layout,
            source_total,
            current,
            1,
            None,
        )
        .await?
        .songs
        .into_iter()
        .next()
        .map(|row| row.song.id)
    };
    let tail = window
        .songs
        .into_iter()
        .map(|entry| entry.song.id)
        .collect();
    Ok(Some(AutoplayContext {
        instance: queue.instance_id,
        total,
        current: queue.current_index,
        playing,
        tail,
    }))
}

impl AutoplayContext {
    async fn picks(
        &self,
        state: &AppState,
        user: i64,
        session: &str,
        preview: bool,
    ) -> FerrotuneApiResult<Vec<Song>> {
        let (pending, fresh) = state
            .session_manager
            .sessions
            .read()
            .await
            .get(session)
            .and_then(|s| s.autoplay.as_ref())
            .filter(|plan| {
                plan.instance == self.instance && plan.total == self.total && plan.tail == self.tail
            })
            .map(|plan| {
                (
                    plan.remaining.clone(),
                    plan.ranked_at.is_some_and(|at| at.elapsed().as_secs() < 60),
                )
            })
            .unwrap_or_default();
        // Rehydrate IDs with current library access. Playback always rechecks
        // eligibility, even if the same page was displayed moments ago.
        if preview && fresh {
            return Ok(
                repo::browse::get_songs_by_ids_for_user(&state.database, &pending, user).await?,
            );
        }
        let mut picks = crate::api::radio::autoplay_songs(
            &state.database,
            user,
            &self.tail,
            self.total,
            pending,
        )
        .await?;
        picks.truncate(MAX_QUEUE_SIZE - self.total);
        if preview {
            state.session_manager.get_or_create_sender(session).await;
            if let Some(entry) = state
                .session_manager
                .sessions
                .write()
                .await
                .get_mut(session)
            {
                entry.autoplay = Some(AutoplayPlan {
                    instance: self.instance.clone(),
                    total: self.total,
                    tail: self.tail.clone(),
                    remaining: picks.iter().map(|song| song.id.clone()).collect(),
                    ranked_at: Some(std::time::Instant::now()),
                });
            }
        }
        Ok(picks)
    }
}

/// Reuse the resolved page. Only a short last page needs extra rows for seeds.
#[allow(clippy::too_many_arguments)]
pub(super) async fn window_suggestions(
    state: &AppState,
    user: i64,
    session: &str,
    queue: &PlayQueue,
    live: Option<&mut LiveList>,
    layout: &UpNextLayout,
    source_total: usize,
    window: &QueueWindow,
    inline_size: Option<crate::thumbnails::ThumbnailSize>,
) -> FerrotuneApiResult<Vec<SongResponse>> {
    let total = layout.total(source_total);
    let start = total.saturating_sub(20);
    let mut tail = Vec::new();
    if window.offset > start {
        let prefix = build_entries_window(
            &state.database,
            state,
            user,
            session,
            queue,
            live,
            layout,
            source_total,
            start,
            window.offset - start,
            None,
        )
        .await?;
        tail.extend(prefix.songs.into_iter().map(|row| row.song.id));
    }
    tail.extend(
        window
            .songs
            .iter()
            .filter(|row| row.position >= start)
            .map(|row| row.song.id.clone()),
    );
    let context = AutoplayContext {
        instance: queue.instance_id.clone(),
        total,
        current: queue.current_index,
        playing: None,
        tail,
    };
    preview_songs(state, user, session, &context, inline_size).await
}

async fn preview_songs(
    state: &AppState,
    user: i64,
    session: &str,
    context: &AutoplayContext,
    inline_size: Option<crate::thumbnails::ThumbnailSize>,
) -> FerrotuneApiResult<Vec<SongResponse>> {
    let picks = context.picks(state, user, session, true).await?;
    let items = picks
        .into_iter()
        .enumerate()
        .map(|(i, song)| (i, song.id.clone(), None, "source", song))
        .collect::<Vec<_>>();
    Ok(
        build_window_from_items(&state.database, user, &items, 0, inline_size)
            .await?
            .songs
            .into_iter()
            .map(|entry| entry.song)
            .collect(),
    )
}

/// Read-only suggestions. They have no queue positions or editable entry IDs.
pub async fn autoplay_preview(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<SessionParams>,
) -> FerrotuneApiResult<impl axum::response::IntoResponse> {
    let session = require_session_id(params.session_id.as_deref())?;
    // Compatibility for clients predating inline queue suggestions.
    let songs = match autoplay_context(&state, user.user_id, session).await? {
        Some(context) => {
            preview_songs(
                &state,
                user.user_id,
                session,
                &context,
                Some(crate::thumbnails::ThumbnailSize::Small),
            )
            .await?
        }
        None => vec![],
    };
    Ok((
        [(axum::http::header::CACHE_CONTROL, "private, no-store")],
        Json(songs),
    ))
}

/// Next consumes one suggestion at the end. An explicit jump consumes the
/// displayed prefix, including all intervening source and Up Next rows.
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
        || (request.through.is_empty()
            && request.current_index.checked_add(1) != Some(context.total))
        || context.playing.as_ref() != Some(&request.song_id)
    {
        return Ok(unchanged());
    }
    let picks = context
        .picks(&state, user.user_id, session_id, false)
        .await?;
    let count = request.through.len().max(1);
    if picks.len() < count
        || !request
            .through
            .iter()
            .zip(&picks)
            .all(|(id, s)| id == &s.id)
    {
        return Ok(unchanged());
    }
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
    let ResolvedQueue {
        queue,
        source_total,
        live,
    } = require_queue(db, user.user_id, session_id).await?;
    let layout = UpNextLayout::new(repo::queue::list_up_next_by_session(db, session_id).await?);
    if layout.total(source_total) != context.total {
        return Ok(unchanged());
    }
    let queue = ensure_materialized(&state, user.user_id, session_id, queue, live).await?;
    let rows = picks
        .iter()
        .take(count)
        .map(|song| (uuid::Uuid::new_v4().to_string(), song.id.clone()))
        .collect();
    let new_index = context.total + count - 1;
    // A shuffled queue may have more rows than it plays (see `ResolvedQueue`).
    let stored_total =
        repo::queue::get_queue_length_by_session(db, session_id).await? as usize + layout.len();
    let mut change = repo::queue::QueueEdit {
        append_entries: Some((stored_total as i64, rows)),
        current_index: new_index as i64,
        played_count: Some(queue.played_count_at(new_index)),
        position_ms: Some(0),
        ..Default::default()
    };
    // Promote Up Next in place, before the remainder of the source. Store
    // autoplay at the end even if the source is currently shuffled.
    let mut insert_at = request.current_index + 1;
    if queue.is_shuffled {
        let mut indices = queue_shuffle_indices(&queue, source_total);
        if layout.len() > 0 {
            insert_at = shuffle_insert(&mut indices, insert_at, layout.len());
        }
        indices.extend(stored_total..stored_total + count);
        change.shuffle_indices_json = Some(shuffle_json(&indices)?);
    }
    if layout.len() > 0 {
        change.remove_up_next = layout.entry_ids();
        change.insert_entries = Some((
            insert_at as i64,
            layout
                .rows
                .iter()
                .map(|r| (r.entry_id.clone(), r.song_id.clone()))
                .collect(),
        ));
    }
    repo::queue::apply_queue_edit(db, user.user_id, session_id, change).await?;
    if queue.is_shuffled {
        invalidate_shuffle_cache(&state, user.user_id).await;
    }
    edit.invalidate();

    let mut tail = context.tail;
    tail.extend(picks.iter().take(count).map(|s| s.id.clone()));
    tail.drain(..tail.len().saturating_sub(20));
    state.session_manager.get_or_create_sender(session_id).await;
    if let Some(session) = state
        .session_manager
        .sessions
        .write()
        .await
        .get_mut(session_id)
    {
        session.autoplay = Some(AutoplayPlan {
            instance: context.instance,
            total: new_index + 1,
            tail,
            ranked_at: None,
            remaining: picks.into_iter().skip(count).map(|s| s.id).collect(),
        });
    }
    broadcast_position_updated(&state, session_id, &request.client_id).await;
    Ok(Json(QueueSuccessResponse {
        success: true,
        added_count: Some(count),
        undo_token: None,
        new_index: Some(new_index),
        total_count: Some(new_index + 1),
        up_next_count: Some(0),
    }))
}

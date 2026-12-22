//! Operations on the complete display order, independent of the player's window.
use super::*;
use crate::api::playlists::ImportPlaylistResponse;

struct Order {
    ids: Vec<String>,
    current: usize,
    up_next: std::ops::Range<usize>,
}

async fn order(state: &AppState, user: i64, session: &str) -> FerrotuneApiResult<Order> {
    let _edit = state
        .session_manager
        .queue_history
        .lock(user, session)
        .await;
    let db = &state.database;
    let ResolvedQueue { queue, live, .. } = require_queue(db, user, session).await?;
    let mut ids = if let Some(mut live) = live {
        live.ordered(db, &queue, user)
            .await?
            .iter()
            .map(|e| e.song_id.clone())
            .collect()
    } else {
        let ids = repo::queue::get_queue_song_ids_by_session(db, session).await?;
        if queue.is_shuffled {
            queue_shuffle_indices(&queue, ids.len())
                .into_iter()
                .filter_map(|index| ids.get(index).cloned())
                .collect()
        } else {
            ids
        }
    };
    let current = (queue.current_index.max(0) as usize).min(ids.len().saturating_sub(1));
    let upcoming = repo::queue::list_up_next_by_session(db, session).await?;
    let start = (current + 1).min(ids.len());
    let up_next = start..start + upcoming.len();
    ids.splice(start..start, upcoming.into_iter().map(|e| e.song_id));
    Ok(Order {
        ids,
        current,
        up_next,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolsParams {
    session_id: String,
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueMatch {
    pub position: usize,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub cover_art: Option<String>,
    #[ts(type = "number | null")]
    pub duration: Option<i64>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueToolsResponse {
    /// Includes the full current track. Clients subtract their local elapsed time.
    #[ts(type = "number")]
    pub remaining_seconds: i64,
    #[ts(type = "number")]
    pub up_next_seconds: i64,
    pub match_count: usize,
    pub matches: Vec<QueueMatch>,
}

pub async fn tools(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<ToolsParams>,
) -> FerrotuneApiResult<Json<QueueToolsResponse>> {
    let order = order(&state, user.user_id, &params.session_id).await?;
    let query = params.query.trim().to_lowercase();
    let terms = query.split_whitespace().collect::<Vec<_>>();
    let metadata =
        repo::browse::queue_metadata(&state.database, user.user_id, &order.ids, !terms.is_empty())
            .await?;
    let mut result = QueueToolsResponse {
        remaining_seconds: 0,
        up_next_seconds: 0,
        match_count: 0,
        matches: Vec::new(),
    };
    for (position, id) in order.ids.iter().enumerate() {
        let Some(song) = metadata.get(id) else {
            continue;
        };
        if position >= order.current {
            result.remaining_seconds += song.duration;
        }
        if order.up_next.contains(&position) {
            result.up_next_seconds += song.duration;
        }
        let duration = song.duration;
        let Some(song) = &song.labels else { continue };
        let text = format!(
            "{} {} {}",
            song.title,
            song.artist,
            song.album.as_deref().unwrap_or_default()
        )
        .to_lowercase();
        if terms.iter().all(|term| text.contains(term)) {
            if result.match_count >= params.offset && result.matches.len() < 25 {
                result.matches.push(QueueMatch {
                    position,
                    title: song.title.clone(),
                    artist: song.artist.clone(),
                    album: song.album.clone(),
                    cover_art: Some(id.clone()),
                    duration: Some(duration),
                });
            }
            result.match_count += 1;
        }
    }
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum Scope {
    Entire,
    Remaining,
    UpNext,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveParams {
    session_id: String,
    name: String,
    scope: Scope,
}

pub async fn save(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(params): Json<SaveParams>,
) -> FerrotuneApiResult<Json<ImportPlaylistResponse>> {
    let name = params.name.trim();
    if name.is_empty() {
        return Err(Error::InvalidRequest("Enter a playlist name".into()).into());
    }
    let order = order(&state, user.user_id, &params.session_id).await?;
    let ids = match params.scope {
        Scope::Entire => &order.ids[..],
        Scope::Remaining => &order.ids[order.current..],
        Scope::UpNext => &order.ids[order.up_next],
    };
    if ids.is_empty() {
        return Err(Error::InvalidRequest("No tracks in this selection".into()).into());
    }
    let metadata = repo::browse::queue_metadata(&state.database, user.user_id, ids, false).await?;
    let mut duration = 0;
    for id in ids {
        duration += metadata
            .get(id)
            .ok_or_else(|| Error::InvalidRequest("A queued track is no longer available".into()))?
            .duration;
    }
    let playlist_id = repo::playlist_entries::create_queue_playlist(
        &state.database,
        user.user_id,
        name,
        ids,
        duration,
    )
    .await?;
    Ok(Json(ImportPlaylistResponse {
        playlist_id,
        matched_count: ids.len() as i32,
        missing_count: 0,
    }))
}

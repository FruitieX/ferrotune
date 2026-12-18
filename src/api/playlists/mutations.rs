//! Playlist import, editing, reordering and matching.
use super::*;

/// Request to reorder songs in a playlist.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReorderPlaylistRequest {
    /// The new order of song IDs. Must contain all existing song IDs.
    pub song_ids: Vec<String>,
}

/// Reorder songs in a playlist.
pub async fn reorder_playlist_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<ReorderPlaylistRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    crate::db::repo::playlist_entries::reorder(&state.database, &playlist_id, &request.song_ids)
        .await?;
    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// Request to match a missing playlist entry to a song
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct MatchMissingEntryRequest {
    /// The entry_id of the playlist entry
    pub entry_id: String,
    /// The song ID to match the entry to
    pub song_id: String,
}

/// Match a missing entry in a playlist to an existing song
pub async fn match_missing_entry(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<MatchMissingEntryRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    // Verify the entry exists with this entry_id and has missing_entry_data
    let entry = crate::db::repo::playlists::get_playlist_entry_by_entry_id(
        &state.database,
        &playlist_id,
        &request.entry_id,
    )
    .await?;

    let Some(entry) = entry else {
        return Err(Error::NotFound("Entry not found".to_string()).into());
    };
    let missing_data = entry.missing_entry_data;

    // Only allow matching if this entry has missing_entry_data (either unmatched or previously matched)
    // This allows re-matching songs that were incorrectly matched
    if missing_data.is_none() {
        return Err(Error::InvalidRequest("Entry has no missing data to match".to_string()).into());
    }

    // Verify the song exists
    if !crate::db::repo::playlists::song_exists(&state.database, &request.song_id).await? {
        return Err(Error::NotFound("Song not found".to_string()).into());
    }

    // Update the entry to link to the song using entry_id
    let matched = crate::db::repo::playlist_entries::match_missing_entry_by_id(
        &state.database,
        &playlist_id,
        &request.entry_id,
        &request.song_id,
    )
    .await?;

    if !matched {
        return Err(Error::NotFound("Entry not found".to_string()).into());
    }

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// Request to unmatch a playlist entry (set back to missing)
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct UnmatchEntryRequest {
    /// The entry_id of the playlist entry
    pub entry_id: String,
}

/// Unmatch a playlist entry - sets it back to missing state
/// while preserving the original missing entry data for re-matching.
pub async fn unmatch_entry(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<UnmatchEntryRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    // Verify the entry exists with this entry_id and has missing_entry_data
    let entry = crate::db::repo::playlists::get_playlist_entry_by_entry_id(
        &state.database,
        &playlist_id,
        &request.entry_id,
    )
    .await?;

    let Some(entry) = entry else {
        return Err(Error::NotFound("Entry not found".to_string()).into());
    };
    let song_id = entry.song_id;
    let missing_data = entry.missing_entry_data;

    // Can only unmatch entries that have missing_entry_data (imported entries)
    if missing_data.is_none() {
        return Err(Error::InvalidRequest(
            "Entry has no missing data - cannot unmatch native entries".to_string(),
        )
        .into());
    }

    // Can only unmatch if currently matched
    if song_id.is_none() {
        return Err(Error::InvalidRequest("Entry is already unmatched".to_string()).into());
    }

    // Unmatch the entry using entry_id
    let unmatched = crate::db::repo::playlist_entries::unmatch_entry_by_id(
        &state.database,
        &playlist_id,
        &request.entry_id,
    )
    .await?;

    if !unmatched {
        return Err(Error::NotFound("Entry not found".to_string()).into());
    }

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// A single entry to match in a batch request
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct BatchMatchEntry {
    /// The entry_id of the playlist entry
    pub entry_id: String,
    /// The song ID to match the entry to
    pub song_id: String,
}

/// Request to match multiple missing playlist entries to songs
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct BatchMatchEntriesRequest {
    /// List of entries to match
    pub entries: Vec<BatchMatchEntry>,
}

/// Response from batch matching entries
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct BatchMatchEntriesResponse {
    /// Number of successfully matched entries
    pub matched_count: i32,
    /// Number of entries that failed to match
    pub failed_count: i32,
}

/// Batch match multiple missing entries in a playlist to songs
pub async fn batch_match_entries(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<BatchMatchEntriesRequest>,
) -> FerrotuneApiResult<Json<BatchMatchEntriesResponse>> {
    use crate::api::common::playlist_access::get_playlist_access;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    // Convert to the format the query function expects
    let matches: Vec<(String, String)> = request
        .entries
        .into_iter()
        .map(|e| (e.entry_id, e.song_id))
        .collect();

    // Update the entries
    let success_count = crate::db::repo::playlist_entries::batch_match_entries(
        &state.database,
        &playlist_id,
        &matches,
    )
    .await?;

    let total = matches.len() as i32;
    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(Json(BatchMatchEntriesResponse {
        matched_count: success_count as i32,
        failed_count: total - success_count as i32,
    }))
}

/// Request to move a playlist entry to a new position
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct MovePlaylistEntryRequest {
    /// The entry_id of the playlist entry to move
    pub entry_id: String,
    /// New position to move to (0-indexed)
    pub to_position: i32,
}

/// Move a playlist entry to a new position
pub async fn move_playlist_entry(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<MovePlaylistEntryRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;

    let to_pos = request.to_position as i64;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    let tx = crate::db::repo::playlist_entries::begin_edit(&state.database, &playlist_id).await?;
    // Look up the current position of the entry by entry_id
    let from_pos_result = crate::db::repo::playlists::get_entry_position_by_entry_id(
        &tx,
        &playlist_id,
        &request.entry_id,
    )
    .await?;

    let Some(from_pos) = from_pos_result else {
        return Err(Error::NotFound("Entry not found".to_string()).into());
    };

    if from_pos == to_pos {
        return Ok(StatusCode::NO_CONTENT);
    }

    // Get count of entries to validate to_position
    let count: i64 = crate::db::repo::playlists::count_playlist_entries(&tx, &playlist_id).await?;

    if to_pos < 0 || to_pos >= count {
        return Err(Error::InvalidRequest("Invalid position".to_string()).into());
    }

    use sea_orm::sea_query::Expr;
    crate::db::repo::playlists::update_entry_position_at(
        &tx,
        &playlist_id,
        from_pos,
        Expr::value(-1i64),
    )
    .await?;

    if from_pos < to_pos {
        for pos in (from_pos + 1)..=to_pos {
            crate::db::repo::playlists::update_entry_position_at(
                &tx,
                &playlist_id,
                pos,
                Expr::col(crate::db::entity::playlist_songs::Column::Position).sub(1i64),
            )
            .await?;
        }
    } else {
        for pos in (to_pos..from_pos).rev() {
            crate::db::repo::playlists::update_entry_position_at(
                &tx,
                &playlist_id,
                pos,
                Expr::col(crate::db::entity::playlist_songs::Column::Position).add(1i64),
            )
            .await?;
        }
    }

    crate::db::repo::playlists::update_entry_position_at(
        &tx,
        &playlist_id,
        -1,
        Expr::value(to_pos),
    )
    .await?;

    tx.commit().await?;

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// A missing entry in an import request
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ImportMissingEntry {
    /// Track title
    pub title: Option<String>,
    /// Artist name
    pub artist: Option<String>,
    /// Album name
    pub album: Option<String>,
    /// Duration in seconds (if known)
    pub duration: Option<i32>,
    /// Original raw line from the playlist file
    pub raw: String,
}

/// Entry for the import request - either a matched song or a missing entry
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ImportPlaylistEntry {
    /// Song ID if matched
    pub song_id: Option<String>,
    /// Missing entry data if not matched
    pub missing: Option<ImportMissingEntry>,
}

/// Request to import a playlist with optional missing entries
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ImportPlaylistRequest {
    /// Name of the playlist to create
    pub name: String,
    /// Optional comment/description
    pub comment: Option<String>,
    /// Entries in the playlist (can include missing entries)
    #[serde(default)]
    pub entries: Vec<ImportPlaylistEntry>,
    /// Collection sources to concatenate server-side. Duplicate song IDs are
    /// kept once, at their first occurrence across the source list.
    #[serde(default)]
    pub sources: Vec<crate::api::queue::QueueSourceRequest>,
    /// Optional folder ID to create the playlist in
    pub folder_id: Option<String>,
}

/// Response from importing a playlist
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ImportPlaylistResponse {
    /// ID of the created playlist
    pub playlist_id: String,
    /// Number of matched tracks
    pub matched_count: i32,
    /// Number of missing/unmatched tracks
    pub missing_count: i32,
}

/// Import a playlist with support for missing entries
pub async fn import_playlist(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Json(request): Json<ImportPlaylistRequest>,
) -> FerrotuneApiResult<Json<ImportPlaylistResponse>> {
    use crate::db::models::MissingEntryData;
    use crate::db::repo::playlist_entries::{
        create_playlist_with_entries, playlist_model, PlaylistEntry,
    };

    /// Build search text from missing entry fields in "artist - album - title" format
    fn build_missing_search_text(
        artist: Option<&str>,
        album: Option<&str>,
        title: Option<&str>,
        raw: &str,
    ) -> String {
        let mut parts = Vec::new();
        if let Some(a) = artist {
            if !a.is_empty() {
                parts.push(a);
            }
        }
        if let Some(a) = album {
            if !a.is_empty() {
                parts.push(a);
            }
        }
        if let Some(t) = title {
            if !t.is_empty() {
                parts.push(t);
            }
        }
        if parts.is_empty() {
            raw.to_string()
        } else {
            parts.join(" - ")
        }
    }

    let ImportPlaylistRequest {
        name,
        comment,
        mut entries,
        sources,
        folder_id,
    } = request;

    if !sources.is_empty() {
        let source_songs =
            crate::api::queue::materialize_queue_sources(&state.database, user.user_id, &sources)
                .await?;
        entries.extend(source_songs.into_iter().map(|song| ImportPlaylistEntry {
            song_id: Some(song.id),
            missing: None,
        }));
    }

    // Generate playlist ID
    let playlist_id = format!("pl-{}", Uuid::new_v4());

    let playlist = playlist_model(
        &playlist_id,
        &name,
        user.user_id,
        comment.as_deref(),
        false,
        folder_id.as_deref(),
    );
    let mut matched_count = 0i32;
    let mut missing_count = 0i32;

    let entries: Vec<PlaylistEntry> = entries
        .into_iter()
        .filter_map(|entry| {
            // Parse missing data if present (used for refine match later)
            let missing_data = entry.missing.map(|m| {
                let search_text = build_missing_search_text(
                    m.artist.as_deref(),
                    m.album.as_deref(),
                    m.title.as_deref(),
                    &m.raw,
                );
                (
                    MissingEntryData {
                        title: m.title,
                        artist: m.artist,
                        album: m.album,
                        duration: m.duration,
                        raw: m.raw,
                    },
                    search_text,
                )
            });

            if let Some(song_id) = entry.song_id {
                matched_count += 1;
                // Store missing data even for matched tracks so they can be refined later
                Some(PlaylistEntry {
                    song_id: Some(song_id),
                    missing_entry_data: missing_data.as_ref().map(|(d, _)| d.clone()),
                    // Don't store search text for matched entries (not needed for filtering)
                    missing_search_text: None,
                })
            } else if let Some((data, search_text)) = missing_data {
                missing_count += 1;
                Some(PlaylistEntry {
                    song_id: None,
                    missing_entry_data: Some(data),
                    missing_search_text: Some(search_text),
                })
            } else {
                // Skip empty entries
                None
            }
        })
        .collect();

    // Add entries to the playlist
    create_playlist_with_entries(&state.database, playlist, &entries).await?;

    Ok(Json(ImportPlaylistResponse {
        playlist_id,
        matched_count,
        missing_count,
    }))
}

/// Request to update a playlist's metadata.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct UpdatePlaylistRequest {
    pub name: Option<String>,
    pub comment: Option<String>,
    pub public: Option<bool>,
}

/// Update a playlist's metadata.
pub async fn update_playlist(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<UpdatePlaylistRequest>,
) -> FerrotuneApiResult<Json<PlaylistSongsResponse>> {
    use crate::api::common::playlist_access::get_playlist_access;

    // Check playlist exists
    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::Forbidden("Not authorized to update this playlist".to_string()).into());
    }

    if request.name.is_some() || request.comment.is_some() || request.public.is_some() {
        crate::db::repo::playlist_entries::update_playlist_metadata(
            &state.database,
            &playlist_id,
            request.name.as_deref(),
            request.comment.as_deref(),
            request.public,
        )
        .await?;
    }

    // Query the updated playlist and return it.
    let updated_playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    // Get owner username for shared playlists
    let owner_name = if access.is_owner {
        user.username.clone()
    } else {
        username_for_user(&state.database, updated_playlist.owner_id).await?
    };

    Ok(Json(PlaylistSongsResponse {
        id: updated_playlist.id.clone(),
        name: updated_playlist.name,
        comment: updated_playlist.comment,
        owner: owner_name,
        public: updated_playlist.is_public,
        total_entries: updated_playlist.song_count,
        matched_count: 0, // Approximate/not calculated here
        missing_count: 0, // Approximate/not calculated here
        duration: updated_playlist.duration,
        filtered_count: 0,
        created: format_datetime_iso_ms(updated_playlist.created_at),
        changed: format_datetime_iso_ms(updated_playlist.updated_at),
        cover_art: if updated_playlist.song_count > 0 {
            Some(updated_playlist.id.clone())
        } else {
            None
        },
        shared_with_me: !access.is_owner,
        can_edit: access.can_edit,
        entries: vec![], // Return empty entries to signal only metadata update
    }))
}

/// Delete a playlist.
pub async fn delete_playlist(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    // Check playlist exists and belongs to user
    let Some(owner_id) = playlists_repo::playlist_owner_id(&state.database, &playlist_id).await?
    else {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    };

    if owner_id != user.user_id {
        return Err(Error::Forbidden("Not authorized to delete this playlist".to_string()).into());
    }

    // Delete the playlist (cascade should handle entries)
    crate::db::repo::playlist_entries::delete_owned_playlist(
        &state.database,
        &playlist_id,
        user.user_id,
    )
    .await?;

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// Request to add songs to a playlist.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct AddPlaylistSongsRequest {
    pub song_ids: Vec<String>,
}

/// Add songs to a playlist.
pub async fn add_playlist_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<AddPlaylistSongsRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;
    use crate::db::repo::playlist_entries::{add_entries_to_playlist, PlaylistEntry};

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::Forbidden("Not authorized to modify this playlist".to_string()).into());
    }

    if request.song_ids.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }

    // Convert to PlaylistEntry
    let entries: Vec<PlaylistEntry> = request
        .song_ids
        .iter()
        .map(|id| PlaylistEntry {
            song_id: Some(id.clone()),
            missing_entry_data: None,
            missing_search_text: None,
        })
        .collect();

    add_entries_to_playlist(&state.database, &playlist_id, &entries).await?;

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

/// Request to remove songs from a playlist by index.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RemovePlaylistSongsRequest {
    pub indexes: Vec<i32>,
}

/// Remove songs from a playlist by index.
pub async fn remove_playlist_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<RemovePlaylistSongsRequest>,
) -> FerrotuneApiResult<StatusCode> {
    use crate::api::common::playlist_access::get_playlist_access;

    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_edit {
        return Err(Error::Forbidden("Not authorized to modify this playlist".to_string()).into());
    }

    if request.indexes.is_empty() {
        return Ok(StatusCode::NO_CONTENT);
    }

    if request.indexes.iter().any(|index| *index < 0) {
        return Err(Error::InvalidRequest("Invalid position".to_string()).into());
    }

    let indexes: Vec<u32> = request
        .indexes
        .into_iter()
        .map(|index| index as u32)
        .collect();
    crate::db::repo::playlist_entries::remove_songs_by_position(
        &state.database,
        &playlist_id,
        &indexes,
    )
    .await?;

    crate::api::queue::notify_live_playlist_queues(&state, &playlist_id).await;

    Ok(StatusCode::NO_CONTENT)
}

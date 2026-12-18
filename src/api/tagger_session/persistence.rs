//! Session state, track order, pending edits and scripts.
use super::*;

async fn insert_tagger_script(
    database: &crate::db::Database,
    script: ScriptInsert<'_>,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::insert_tagger_script(database.conn(), script).await
}

/// Seed default scripts for a new user
async fn seed_default_scripts(
    database: &crate::db::Database,
    user_id: i64,
) -> crate::error::Result<()> {
    let now = chrono::Utc::now();

    let count =
        crate::db::repo::tagger_session::count_tagger_scripts_for_user(database.conn(), user_id)
            .await?;

    if count > 0 {
        return Ok(());
    }

    let defaults = [
        (
            format!("default-rename-{}", user_id),
            "AlbumArtist/Album/Artist - Title",
            "rename",
            DEFAULT_SCRIPT_RENAME_ARTIST_TITLE,
            0i64,
        ),
        (
            format!("default-rename-tracknum-{}", user_id),
            "AlbumArtist/Album/NN - Title",
            "rename",
            DEFAULT_SCRIPT_RENAME_TRACKNUM_TITLE,
            1i64,
        ),
        (
            format!("default-parse-artist-title-{}", user_id),
            "Parse: Artist - Title",
            "tags",
            DEFAULT_SCRIPT_PARSE_ARTIST_TITLE,
            2i64,
        ),
        (
            format!("default-parse-tracknum-{}", user_id),
            "Parse: NN - Artist - Title",
            "tags",
            DEFAULT_SCRIPT_PARSE_TRACKNUM_ARTIST_TITLE,
            3i64,
        ),
        (
            format!("default-trim-{}", user_id),
            "Trim Whitespace",
            "tags",
            DEFAULT_SCRIPT_TRIM_WHITESPACE,
            4i64,
        ),
    ];

    for (id, name, script_type, script, position) in defaults {
        insert_tagger_script(
            database,
            ScriptInsert {
                id: &id,
                user_id,
                name,
                script_type,
                script,
                position,
                now,
            },
        )
        .await?;
    }

    Ok(())
}

/// Get or create a tagger session for the user
pub async fn get_or_create_session(
    database: &crate::db::Database,
    user_id: i64,
) -> crate::error::Result<i64> {
    if let Some(id) =
        crate::db::repo::tagger_session::find_session_id_for_user(database.conn(), user_id).await?
    {
        return Ok(id);
    }

    let session_id =
        crate::db::repo::tagger_session::insert_session_for_user(database, user_id).await?;

    if let Err(e) = seed_default_scripts(database, user_id).await {
        tracing::warn!("Failed to seed default scripts for user {}: {}", user_id, e);
    }

    Ok(session_id)
}

async fn fetch_tagger_session(
    database: &crate::db::Database,
    session_id: i64,
) -> crate::error::Result<Option<crate::db::models::TaggerSession>> {
    crate::db::repo::tagger_session::fetch_tagger_session(database.conn(), session_id).await
}

async fn fetch_tagger_session_track_rows(
    database: &crate::db::Database,
    session_id: i64,
) -> crate::error::Result<Vec<(String, String)>> {
    let rows =
        crate::db::repo::tagger_session::fetch_session_tracks(database.conn(), session_id).await?;
    Ok(rows
        .into_iter()
        .map(|row| (row.track_id, row.track_type))
        .collect())
}

async fn update_tagger_session_field(
    database: &crate::db::Database,
    session_id: i64,
    field: &str,
    value: Value,
) -> crate::error::Result<()> {
    use crate::db::entity::tagger_sessions::Column;
    let col = match field {
        "visible_columns" => Column::VisibleColumns,
        "column_widths" => Column::ColumnWidths,
        "file_column_width" => Column::FileColumnWidth,
        "show_library_prefix" => Column::ShowLibraryPrefix,
        "show_computed_path" => Column::ShowComputedPath,
        "details_panel_open" => Column::DetailsPanelOpen,
        "active_rename_script_id" => Column::ActiveRenameScriptId,
        "active_tag_script_id" => Column::ActiveTagScriptId,
        "target_library_id" => Column::TargetLibraryId,
        "dangerous_char_mode" => Column::DangerousCharMode,
        "dangerous_char_replacement" => Column::DangerousCharReplacement,
        other => {
            return Err(Error::Internal(format!(
                "Unknown tagger session column: {}",
                other
            )));
        }
    };
    crate::db::repo::tagger_session::update_session_field(database.conn(), session_id, col, value)
        .await
}

async fn update_tagger_session_text_field(
    database: &crate::db::Database,
    session_id: i64,
    field: &str,
    value: Option<&str>,
) -> crate::error::Result<()> {
    update_tagger_session_field(
        database,
        session_id,
        field,
        Value::from(value.map(str::to_string)),
    )
    .await
}

async fn update_tagger_session_bool_field(
    database: &crate::db::Database,
    session_id: i64,
    field: &str,
    value: bool,
) -> crate::error::Result<()> {
    update_tagger_session_field(database, session_id, field, Value::from(value)).await
}

async fn update_tagger_session_i64_field(
    database: &crate::db::Database,
    session_id: i64,
    field: &str,
    value: i64,
) -> crate::error::Result<()> {
    update_tagger_session_field(database, session_id, field, Value::from(value)).await
}

async fn fetch_pending_edits_for_session(
    database: &crate::db::Database,
    session_id: i64,
) -> crate::error::Result<Vec<PendingEditRow>> {
    crate::db::repo::tagger_session::fetch_pending_edits_for_session(database.conn(), session_id)
        .await
}

pub(super) async fn fetch_pending_edit_row(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<Option<PendingEditRow>> {
    crate::db::repo::tagger_session::fetch_pending_edit(database.conn(), session_id, track_id).await
}

async fn fetch_cover_art_filenames_for_session(
    database: &crate::db::Database,
    session_id: i64,
) -> crate::error::Result<Vec<(Option<String>,)>> {
    let rows = crate::db::repo::tagger_session::fetch_cover_art_filenames_for_session(
        database.conn(),
        session_id,
    )
    .await?;
    Ok(rows.into_iter().map(|f| (f,)).collect())
}

pub(super) async fn fetch_session_track_type(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<Option<String>> {
    crate::db::repo::tagger_session::fetch_session_track_type(database.conn(), session_id, track_id)
        .await
}

async fn upsert_pending_edit(
    database: &crate::db::Database,
    edit: PendingEditUpsert<'_>,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::upsert_pending_edit(database.conn(), edit).await
}

async fn fetch_session_max_position(
    database: &crate::db::Database,
    session_id: i64,
) -> crate::error::Result<i64> {
    crate::db::repo::tagger_session::fetch_session_max_position(database.conn(), session_id).await
}

async fn insert_session_track_ignore_duplicate(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
    track_type: &str,
    position: i64,
) -> crate::error::Result<u64> {
    crate::db::repo::tagger_session::insert_session_track_ignore_duplicate(
        database.conn(),
        session_id,
        track_id,
        track_type,
        position,
    )
    .await
}

pub(super) async fn delete_pending_edit(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::delete_pending_edit(database.conn(), session_id, track_id)
        .await?;
    Ok(())
}

pub(super) async fn delete_session_track(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::delete_session_track(database.conn(), session_id, track_id)
        .await?;
    Ok(())
}

async fn fetch_track_cleanup_info(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<Option<TrackCleanupInfo>> {
    crate::db::repo::tagger_session::fetch_track_cleanup_info(database.conn(), session_id, track_id)
        .await
}

pub(super) async fn fetch_pending_edit_merge_state(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
) -> crate::error::Result<Option<PendingEditMergeState>> {
    crate::db::repo::tagger_session::fetch_pending_edit_merge_state(
        database.conn(),
        session_id,
        track_id,
    )
    .await
}

pub(super) async fn fetch_existing_tagger_session_id(
    database: &crate::db::Database,
    user_id: i64,
) -> crate::error::Result<Option<i64>> {
    crate::db::repo::tagger_session::find_latest_session_id_for_user(database.conn(), user_id).await
}

pub(super) async fn upsert_pending_edit_cover_art_state(
    database: &crate::db::Database,
    edit: CoverArtStateUpsert<'_>,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::upsert_pending_edit_cover_art_state(database.conn(), edit)
        .await
}

pub(super) async fn upsert_library_pending_edit(
    database: &crate::db::Database,
    edit: LibraryPendingEditUpsert<'_>,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::upsert_library_pending_edit(database.conn(), edit).await
}

pub(super) async fn clear_pending_edit_replacement_audio(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
    now: DateTime<Utc>,
) -> crate::error::Result<()> {
    crate::db::repo::tagger_session::clear_pending_edit_replacement_audio(
        database.conn(),
        session_id,
        track_id,
        now,
    )
    .await
}

// =============================================================================
// Session Endpoints
// =============================================================================

/// GET /api/tagger/session
///
/// Get the current user's tagger session state
pub async fn get_session(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> FerrotuneApiResult<Json<TaggerSessionResponse>> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get session data
    let session: crate::db::models::TaggerSession =
        fetch_tagger_session(&state.database, session_id)
            .await
            .map_err(|e| Error::Internal(format!("Failed to fetch session: {}", e)))?
            .ok_or_else(|| Error::NotFound("Session not found".to_string()))?;

    // Get tracks with types
    // Get tracks with types
    let track_rows = fetch_tagger_session_track_rows(&state.database, session_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to fetch tracks: {}", e)))?;

    let tracks: Vec<TaggerTrackEntry> = track_rows
        .into_iter()
        .map(|(id, track_type)| TaggerTrackEntry { id, track_type })
        .collect();

    // Parse JSON fields
    let visible_columns: Vec<String> = serde_json::from_str(&session.visible_columns)
        .unwrap_or_else(|_| {
            vec![
                "TITLE".to_string(),
                "ARTIST".to_string(),
                "ALBUM".to_string(),
                "ALBUMARTIST".to_string(),
                "TRACKNUMBER".to_string(),
                "DISCNUMBER".to_string(),
                "YEAR".to_string(),
                "GENRE".to_string(),
            ]
        });

    let column_widths: HashMap<String, i64> =
        serde_json::from_str(&session.column_widths).unwrap_or_default();

    Ok(Json(TaggerSessionResponse {
        tracks,
        visible_columns,
        active_rename_script_id: session.active_rename_script_id,
        active_tag_script_id: session.active_tag_script_id,
        target_library_id: session.target_library_id,
        show_library_prefix: session.show_library_prefix,
        show_computed_path: session.show_computed_path,
        column_widths,
        file_column_width: session.file_column_width,
        details_panel_open: session.details_panel_open,
        dangerous_char_mode: session.dangerous_char_mode,
        dangerous_char_replacement: session.dangerous_char_replacement,
    }))
}

/// PATCH /api/tagger/session
///
/// Update the current user's tagger session settings
pub async fn update_session(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<UpdateTaggerSessionRequest>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    let has_updates = request.visible_columns.is_some()
        || request.active_rename_script_id.is_some()
        || request.active_tag_script_id.is_some()
        || request.target_library_id.is_some()
        || request.show_library_prefix.is_some()
        || request.show_computed_path.is_some()
        || request.column_widths.is_some()
        || request.file_column_width.is_some()
        || request.details_panel_open.is_some()
        || request.dangerous_char_mode.is_some()
        || request.dangerous_char_replacement.is_some();

    if !has_updates {
        return Ok(StatusCode::NO_CONTENT);
    }

    // Execute with a simpler approach - rebuild per field
    // Since sqlx doesn't support dynamic binding easily, we'll do individual updates
    if let Some(ref cols) = request.visible_columns {
        let serialized = serde_json::to_string(cols).unwrap_or_default();
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "visible_columns",
            Some(serialized.as_str()),
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update visible columns: {}", e)))?;
    }
    if let Some(ref id) = request.active_rename_script_id {
        // Empty string means clear to NULL
        let value_to_bind: Option<&str> = if id.is_empty() { None } else { Some(id) };
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "active_rename_script_id",
            value_to_bind,
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update active rename script: {}", e)))?;
    }
    if let Some(ref id) = request.active_tag_script_id {
        // Empty string means clear to NULL
        let value_to_bind: Option<&str> = if id.is_empty() { None } else { Some(id) };
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "active_tag_script_id",
            value_to_bind,
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update active tag script: {}", e)))?;
    }
    if request.target_library_id.is_some() {
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "target_library_id",
            request.target_library_id.as_deref(),
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update target library: {}", e)))?;
    }
    if let Some(show) = request.show_library_prefix {
        update_tagger_session_bool_field(&state.database, session_id, "show_library_prefix", show)
            .await
            .map_err(|e| Error::Internal(format!("Failed to update show_library_prefix: {}", e)))?;
    }
    if let Some(show) = request.show_computed_path {
        update_tagger_session_bool_field(&state.database, session_id, "show_computed_path", show)
            .await
            .map_err(|e| Error::Internal(format!("Failed to update show_computed_path: {}", e)))?;
    }
    if let Some(ref widths) = request.column_widths {
        let serialized = serde_json::to_string(widths).unwrap_or_default();
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "column_widths",
            Some(serialized.as_str()),
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update column widths: {}", e)))?;
    }
    if let Some(width) = request.file_column_width {
        update_tagger_session_i64_field(&state.database, session_id, "file_column_width", width)
            .await
            .map_err(|e| Error::Internal(format!("Failed to update file column width: {}", e)))?;
    }
    if let Some(open) = request.details_panel_open {
        update_tagger_session_bool_field(&state.database, session_id, "details_panel_open", open)
            .await
            .map_err(|e| Error::Internal(format!("Failed to update details panel state: {}", e)))?;
    }
    if let Some(ref mode) = request.dangerous_char_mode {
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "dangerous_char_mode",
            Some(mode.as_str()),
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to update dangerous char mode: {}", e)))?;
    }
    if let Some(ref replacement) = request.dangerous_char_replacement {
        update_tagger_session_text_field(
            &state.database,
            session_id,
            "dangerous_char_replacement",
            Some(replacement.as_str()),
        )
        .await
        .map_err(|e| {
            Error::Internal(format!(
                "Failed to update dangerous char replacement: {}",
                e
            ))
        })?;
    }

    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/tagger/session/tracks
///
/// Set the tracks in the current session (replaces existing)
pub async fn set_session_tracks(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<SetTaggerTracksRequest>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Delete existing tracks
    if let Err(e) =
        crate::db::repo::tagger_session::delete_session_tracks(state.database.conn(), session_id)
            .await
    {
        return Err(Error::Internal(format!("Failed to clear tracks: {}", e)).into());
    }

    // Insert new tracks
    for (position, track) in request.tracks.iter().enumerate() {
        if let Err(e) = crate::db::repo::tagger_session::insert_session_track(
            state.database.conn(),
            session_id,
            &track.id,
            &track.track_type,
            position as i64,
        )
        .await
        {
            return Err(Error::Internal(format!("Failed to add track: {}", e)).into());
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

// =============================================================================
// Pending Edits Endpoints
// =============================================================================

/// GET /api/tagger/session/edits
///
/// Get all pending edits for the current session
pub async fn get_pending_edits(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    let session_id = match get_or_create_session(&state.database, user.user_id).await {
        Ok(id) => id,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(ErrorResponse::with_details(
                    "Failed to get session",
                    e.to_string(),
                )),
            )
                .into_response();
        }
    };

    // Query pending edits
    let edits: Vec<PendingEditRow> =
        match fetch_pending_edits_for_session(&state.database, session_id).await {
            Ok(e) => e,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(ErrorResponse::with_details(
                        "Failed to fetch edits",
                        e.to_string(),
                    )),
                )
                    .into_response();
            }
        };

    let mut edits_map = HashMap::new();
    for edit in edits {
        let edited_tags: HashMap<String, String> =
            serde_json::from_str(&edit.edited_tags).unwrap_or_default();

        // has_cover_art is true if there's a cover art filename set
        let has_cover_art = edit.cover_art_filename.is_some();
        // has_replacement_audio is true if there's a replacement audio filename set
        let has_replacement_audio = edit.replacement_audio_filename.is_some();

        edits_map.insert(
            edit.track_id.clone(),
            TaggerPendingEditData {
                edited_tags,
                computed_path: edit.computed_path.clone(),
                cover_art_removed: edit.cover_art_removed,
                has_cover_art,
                has_replacement_audio,
                replacement_audio_filename: edit.replacement_audio_filename.clone(),
                replacement_audio_original_name: edit.replacement_audio_original_name.clone(),
            },
        );
    }

    Json(TaggerPendingEditsResponse { edits: edits_map }).into_response()
}

// NOTE: Bulk PUT /api/tagger/session/edits was removed.
// Use individual PUT /api/tagger/session/edits/:track_id for each track.

/// DELETE /api/tagger/session/edits
///
/// Clear all pending edits for the current session (also cleans up cover art files)
pub async fn clear_pending_edits(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get cover art filenames before deleting
    let cover_art_filenames = fetch_cover_art_filenames_for_session(&state.database, session_id)
        .await
        .unwrap_or_default();

    // Delete the edits
    if let Err(e) = crate::db::repo::tagger_session::delete_pending_edits_for_session(
        state.database.conn(),
        session_id,
    )
    .await
    {
        return Err(Error::Internal(format!("Failed to clear edits: {}", e)).into());
    }

    // Clean up cover art files
    let cover_art_dir = get_cover_art_dir(&user.username);
    for (filename,) in cover_art_filenames {
        if let Some(filename) = filename {
            let _ = fs::remove_file(cover_art_dir.join(&filename)).await;
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

/// PUT /api/tagger/session/edits/:track_id
///
/// Update or create a pending edit for a single track (upsert)
pub async fn update_edit(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
    Json(request): Json<UpdatePendingEditRequest>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    let edited_tags_json = serde_json::to_string(&request.edited_tags).unwrap_or_default();
    let now = Utc::now();

    // Look up the track_type from tagger_session_tracks
    let track_type = fetch_session_track_type(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to lookup track type: {}", e)))?
        .unwrap_or_else(|| "library".to_string());

    if let Err(e) = upsert_pending_edit(
        &state.database,
        PendingEditUpsert {
            session_id,
            track_id: &track_id,
            track_type: &track_type,
            edited_tags_json: &edited_tags_json,
            computed_path: request.computed_path.as_deref(),
            cover_art_removed: request.cover_art_removed,
            now,
        },
    )
    .await
    {
        return Err(Error::Internal(format!("Failed to save edit: {}", e)).into());
    }

    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/tagger/session/edits/:track_id
///
/// Delete a pending edit for a single track
pub async fn delete_edit(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    if let Err(e) = delete_pending_edit(&state.database, session_id, &track_id).await {
        return Err(Error::Internal(format!("Failed to delete edit: {}", e)).into());
    }

    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/tagger/session/tracks
///
/// Add tracks to the session (append)
pub async fn add_tracks(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<AddTracksRequest>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get current max position
    let mut position = fetch_session_max_position(&state.database, session_id)
        .await
        .unwrap_or(-1)
        + 1;

    // Insert new tracks (skip duplicates)
    for track in request.tracks {
        match insert_session_track_ignore_duplicate(
            &state.database,
            session_id,
            &track.id,
            &track.track_type,
            position,
        )
        .await
        {
            Ok(rows_affected) => {
                if rows_affected > 0 {
                    position += 1;
                }
            }
            Err(e) => {
                return Err(Error::Internal(format!("Failed to add track: {}", e)).into());
            }
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/tagger/session/tracks/:track_id
///
/// Remove a single track from the session
pub async fn remove_track(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Delete the track
    if let Err(e) = delete_session_track(&state.database, session_id, &track_id).await {
        return Err(Error::Internal(format!("Failed to remove track: {}", e)).into());
    }

    // Also delete any pending edit for this track
    if let Err(e) = delete_pending_edit(&state.database, session_id, &track_id).await {
        tracing::warn!(
            "Failed to delete pending edit for track {}: {}",
            track_id,
            e
        );
    }

    Ok(StatusCode::NO_CONTENT)
}

/// POST /api/tagger/session/tracks/remove
///
/// Remove multiple tracks from the session (also cleans up cover art and staged files)
pub async fn remove_tracks(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<RemoveTracksRequest>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    let cover_art_dir = get_cover_art_dir(&user.username);
    let replacement_audio_dir = get_replacement_audio_dir(&user.username);
    let staging_dir = crate::config::get_data_dir()
        .join("staging")
        .join(&user.username);

    for track_id in &request.track_ids {
        let track_info = fetch_track_cleanup_info(&state.database, session_id, track_id)
            .await
            .ok()
            .flatten();

        if let Some(track_info) = track_info {
            // Clean up cover art file if it exists
            if let Some(filename) = track_info.cover_art_filename {
                let _ = fs::remove_file(cover_art_dir.join(&filename)).await;
            }

            if let Some(filename) = track_info.replacement_audio_filename {
                let _ = fs::remove_file(replacement_audio_dir.join(&filename)).await;
            }

            // If this is a staged track, also clean up the staged audio file
            if track_info.track_type == "staged" {
                // The track_id IS the filename in format: {uuid}_{original_filename}
                let full_path = staging_dir.join(track_id);
                let _ = fs::remove_file(&full_path).await;
            }
        }

        // Delete the track from session
        if let Err(e) = delete_session_track(&state.database, session_id, track_id).await {
            tracing::warn!("Failed to delete session track {}: {}", track_id, e);
        }

        // Also delete any pending edit
        if let Err(e) = delete_pending_edit(&state.database, session_id, track_id).await {
            tracing::warn!(
                "Failed to delete pending edit during bulk remove for track {}: {}",
                track_id,
                e
            );
        }
    }

    Ok(StatusCode::NO_CONTENT)
}
// =============================================================================
// Scripts Endpoints
// =============================================================================

/// GET /api/tagger/scripts
///
/// Get all scripts for the current user
pub async fn get_scripts(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    let scripts: Vec<crate::db::models::TaggerScript> =
        match crate::db::repo::tagger_session::list_tagger_scripts_for_user(
            state.database.conn(),
            user.user_id,
        )
        .await
        {
            Ok(s) => s,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(ErrorResponse::with_details(
                        "Failed to fetch scripts",
                        e.to_string(),
                    )),
                )
                    .into_response();
            }
        };

    let scripts_data: Vec<TaggerScriptData> = scripts
        .into_iter()
        .map(|s| TaggerScriptData {
            id: s.id,
            name: s.name,
            script_type: s.script_type,
            script: s.script,
        })
        .collect();

    Json(TaggerScriptsResponse {
        scripts: scripts_data,
    })
    .into_response()
}

/// PUT /api/tagger/scripts
///
/// Save all scripts (replaces existing)
pub async fn save_scripts(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(scripts): Json<Vec<TaggerScriptData>>,
) -> FerrotuneApiResult<StatusCode> {
    // Delete existing scripts
    crate::db::repo::tagger_session::delete_tagger_scripts_for_user(
        state.database.conn(),
        user.user_id,
    )
    .await
    .map_err(|e| Error::Internal(format!("Failed to clear scripts: {}", e)))?;

    // Insert new scripts
    let now = Utc::now();
    for (position, script) in scripts.iter().enumerate() {
        insert_tagger_script(
            &state.database,
            ScriptInsert {
                id: &script.id,
                user_id: user.user_id,
                name: &script.name,
                script_type: &script.script_type,
                script: &script.script,
                position: position as i64,
                now,
            },
        )
        .await
        .map_err(|e| Error::Internal(format!("Failed to save script: {}", e)))?;
    }

    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/tagger/scripts/:id
///
/// Delete a specific script
pub async fn delete_script(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(script_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    crate::db::repo::tagger_session::delete_tagger_script_by_id(
        state.database.conn(),
        &script_id,
        user.user_id,
    )
    .await
    .map_err(|e| Error::Internal(format!("Failed to delete script: {}", e)))?;

    Ok(StatusCode::NO_CONTENT)
}

/// DELETE /api/tagger/session
///
/// Clear the entire session (tracks, edits, and reset to defaults)
pub async fn clear_session(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Delete tracks
    crate::db::repo::tagger_session::delete_session_tracks(state.database.conn(), session_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to delete tracks: {}", e)))?;

    // Delete edits
    crate::db::repo::tagger_session::delete_pending_edits_for_session(
        state.database.conn(),
        session_id,
    )
    .await
    .map_err(|e| Error::Internal(format!("Failed to delete edits: {}", e)))?;

    Ok(StatusCode::NO_CONTENT)
}

/// Helper function to get track IDs for a user's session (for orphaned files detection)
pub async fn get_session_track_ids(
    database: &crate::db::Database,
    user_id: i64,
) -> crate::error::Result<Vec<String>> {
    let Some(session_id) =
        crate::db::repo::tagger_session::find_session_id_for_user(database.conn(), user_id).await?
    else {
        return Ok(vec![]);
    };

    crate::db::repo::tagger_session::list_staged_session_track_ids(database.conn(), session_id)
        .await
}

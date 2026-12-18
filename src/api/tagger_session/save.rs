//! One save executor for JSON and streaming requests, including rescans.
use super::*;

/// POST /api/tagger/session/save
///
/// Save pending edits for tracks by reading from the database.
/// This is the primary way to persist tagger changes - it reads edited_tags,
/// computed_path, cover_art_removed, and cover_art_filename from the
/// tagger_pending_edits table and applies them to the audio files.
/// Also handles file renames using computed_path or path_overrides.
pub async fn save_pending_edits(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<SavePendingEditsRequest>,
) -> FerrotuneApiResult<axum::response::Response> {
    if !crate::api::server_config::is_tag_editing_enabled(&state).await {
        return Err(Error::Forbidden("Tag editing is disabled".into()).into());
    }

    let result = execute(&user, &state, &request, None).await?;
    let status = if result.success {
        StatusCode::OK
    } else if result.saved_count == 0 {
        StatusCode::INTERNAL_SERVER_ERROR
    } else {
        StatusCode::MULTI_STATUS
    };
    Ok((status, Json(result)).into_response())
}

/// POST /api/tagger/session/save-stream
///
/// Stream save progress for pending edits using Server-Sent Events.
/// Each track is saved and progress is streamed back to the client.
/// This allows the server to parallelize saves in the future while
/// providing real-time progress feedback.
pub async fn save_pending_edits_stream(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<SavePendingEditsRequest>,
) -> impl IntoResponse {
    use axum::response::sse::{Event, Sse};
    use std::convert::Infallible;
    use tokio_stream::wrappers::ReceiverStream;
    use tokio_stream::StreamExt;

    if !crate::api::server_config::is_tag_editing_enabled(&state).await {
        return Error::Forbidden("Tag editing is disabled".into()).into_response();
    }
    let (tx, rx) = tokio::sync::mpsc::channel::<SaveProgressEvent>(16);

    // Spawn the save work in a background task so events stream as they're produced
    tokio::spawn(async move {
        let total = request.track_ids.len() as i32;
        let (current, error, result) = match execute(&user, &state, &request, Some(&tx)).await {
            Ok(result) => (total, None, result),
            Err(e) => (
                0,
                Some(e.to_string()),
                SavePendingEditsResponse {
                    success: false,
                    saved_count: 0,
                    errors: vec![],
                    rescan_recommended: false,
                    new_song_paths: vec![],
                },
            ),
        };
        let _ = tx
            .send(SaveProgressEvent {
                event_type: "complete".into(),
                current,
                total,
                track_id: None,
                error,
                result: Some(result),
            })
            .await;
    });

    let stream = ReceiverStream::new(rx).map(|event| {
        let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_string());
        Ok::<_, Infallible>(Event::default().data(data))
    });

    Sse::new(stream)
        .keep_alive(
            axum::response::sse::KeepAlive::new()
                .interval(std::time::Duration::from_secs(15))
                .text("keep-alive"),
        )
        .into_response()
}

async fn execute(
    user: &FerrotuneAuthenticatedUser,
    state: &AppState,
    request: &SavePendingEditsRequest,
    progress: Option<&tokio::sync::mpsc::Sender<SaveProgressEvent>>,
) -> crate::error::Result<SavePendingEditsResponse> {
    let total = request.track_ids.len() as i32;
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    let cover_art_dir = get_cover_art_dir(&user.username);
    let staging_dir = crate::api::tagger::get_staging_dir(state, &user.username);

    let mut saved_count = 0i32;
    let mut errors = Vec::<SessionSaveError>::new();
    let mut rescan_recommended = false;
    let mut new_song_ids = Vec::<String>::new();
    let mut saved_library_song_ids = Vec::<String>::new(); // Track library songs to rescan

    // Tags that affect library organization
    let rescan_keys = [
        "ARTIST",
        "ALBUM",
        "ALBUMARTIST",
        "TITLE",
        "TRACKNUMBER",
        "DISCNUMBER",
        "YEAR",
        "GENRE",
    ];

    // Get music folders once for all tracks
    let music_folders = crate::db::repo::users::get_music_folders(&state.database)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get music folders: {}", e)))?;

    for (index, track_id) in request.track_ids.iter().enumerate() {
        if let Some(tx) = progress {
            // Emit progress event for starting this track
            let _ = tx
                .send(SaveProgressEvent {
                    event_type: "progress".to_string(),
                    current: index as i32,
                    total,
                    track_id: Some(track_id.clone()),
                    error: None,
                    result: None,
                })
                .await;
        }
        match save_single_track(
            &state.database,
            session_id,
            track_id,
            &request.path_overrides,
            request.target_music_folder_id,
            &music_folders,
            &cover_art_dir,
            &staging_dir,
            &rescan_keys,
            user,
        )
        .await
        {
            Ok(result) => {
                if result.needs_rescan {
                    rescan_recommended = true;
                }
                if let Some(path) = result.new_song_path {
                    new_song_ids.push(path);
                }
                if let Some(song_id) = result.library_song_id {
                    saved_library_song_ids.push(song_id);
                }
                saved_count += 1;
            }
            Err(error) => {
                errors.push(SessionSaveError {
                    track_id: track_id.clone(),
                    error,
                });
            }
        }
    }

    // Automatically rescan saved library tracks to update database
    // (cover art hashes, thumbnails, metadata)
    if !saved_library_song_ids.is_empty() {
        // Group files by folder for efficient scanning
        let mut files_by_folder: std::collections::HashMap<i64, Vec<std::path::PathBuf>> =
            std::collections::HashMap::new();

        for song_id in &saved_library_song_ids {
            if let Ok((song, path)) =
                crate::api::tags::get_song_file_path(&state.database, user.user_id, song_id).await
            {
                if let Some(folder) = music_folders
                    .iter()
                    .find(|f| Some(&f.path) == song.folder_path.as_ref())
                {
                    files_by_folder.entry(folder.id).or_default().push(path);
                }
            }
        }

        // Scan files grouped by folder
        for (folder_id, file_paths) in files_by_folder {
            if let Err(e) =
                crate::scanner::scan_specific_files(&state.database, folder_id, file_paths).await
            {
                tracing::warn!(
                    "Failed to rescan saved files for folder {}: {}",
                    folder_id,
                    e
                );
            }
        }
    }

    // Streaming imports rescan staged files here. JSON callers use new_song_paths.
    if progress.is_some() && !new_song_ids.is_empty() {
        if let Some(folder_id) = request.target_music_folder_id {
            if let Some(folder) = music_folders.iter().find(|f| f.id == folder_id) {
                let file_paths: Vec<PathBuf> = new_song_ids
                    .iter()
                    .map(|rel_path| PathBuf::from(&folder.path).join(rel_path))
                    .collect();

                if let Err(e) =
                    crate::scanner::scan_specific_files(&state.database, folder_id, file_paths)
                        .await
                {
                    tracing::warn!("Failed to rescan new files: {}", e);
                }
            }
        }
    }

    // Log summary
    if !errors.is_empty() {
        tracing::warn!(
            "Save completed with {} errors out of {} tracks",
            errors.len(),
            saved_count as usize + errors.len()
        );
        for error in &errors {
            tracing::warn!("  - {}: {}", error.track_id, error.error);
        }
    }

    Ok(SavePendingEditsResponse {
        success: errors.is_empty(),
        saved_count,
        errors,
        rescan_recommended,
        new_song_paths: new_song_ids,
    })
}
/// Result of saving a single track
struct SaveSingleTrackResult {
    needs_rescan: bool,
    new_song_path: Option<String>,
    library_song_id: Option<String>,
}

/// Save a single track - extracted from save_pending_edits for reuse
#[allow(clippy::too_many_arguments)]
async fn save_single_track(
    database: &crate::db::Database,
    session_id: i64,
    track_id: &str,
    path_overrides: &HashMap<String, String>,
    target_music_folder_id: Option<i64>,
    music_folders: &[crate::db::models::MusicFolder],
    cover_art_dir: &std::path::Path,
    staging_dir: &std::path::Path,
    rescan_keys: &[&str],
    user: &FerrotuneAuthenticatedUser,
) -> Result<SaveSingleTrackResult, String> {
    let mut result = SaveSingleTrackResult {
        needs_rescan: false,
        new_song_path: None,
        library_song_id: None,
    };

    // First, determine if this is a staged or library track
    let track_type = fetch_session_track_type(database, session_id, track_id)
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    let track_type = match track_type {
        Some(t) => t,
        None => return Err("Track not in session".to_string()),
    };

    let is_staged = track_type == "staged";

    // Get the pending edit from database
    let pending = fetch_pending_edit_row(database, session_id, track_id)
        .await
        .map_err(|e| format!("Database error: {}", e))?;

    // For library tracks, pending edit is required. For staged tracks, it's optional.
    let pending = match pending {
        Some(p) => Some(p),
        None => {
            if !is_staged {
                // Library tracks must have pending edits
                return Err("No pending edits for this track".to_string());
            }
            // Staged files without pending edits can still be saved (just moved to library)
            None
        }
    };

    // Parse edited tags (empty if no pending edit)
    let edited_tags: HashMap<String, String> = pending
        .as_ref()
        .and_then(|p| serde_json::from_str(&p.edited_tags).ok())
        .unwrap_or_default();

    // Check if this update requires rescan
    if edited_tags
        .keys()
        .any(|k| rescan_keys.contains(&k.to_uppercase().as_str()))
    {
        result.needs_rescan = true;
    }

    if is_staged {
        // === STAGED FILE HANDLING ===
        let target_folder = match target_music_folder_id {
            Some(id) => match music_folders.iter().find(|f| f.id == id) {
                Some(f) => f,
                None => return Err("Target music folder not found".to_string()),
            },
            None => return Err("Target music folder required for staged files".to_string()),
        };

        let original_filename = if track_id.len() > 37 && track_id.chars().nth(36) == Some('_') {
            track_id[37..].to_string()
        } else {
            track_id.to_string()
        };

        let staging_path = staging_dir.join(track_id);
        if !staging_path.exists() {
            return Err("Staged file not found".to_string());
        }

        // Determine cover art action
        let cover_art_action = if pending.as_ref().is_some_and(|p| p.cover_art_removed) {
            crate::api::tags::CoverArtAction::Remove
        } else if let Some(ref filename) =
            pending.as_ref().and_then(|p| p.cover_art_filename.as_ref())
        {
            let cover_art_path = cover_art_dir.join(filename);
            match fs::read(&cover_art_path).await {
                Ok(data) => {
                    let mime_type = match filename.rsplit('.').next() {
                        Some("jpg") | Some("jpeg") => "image/jpeg",
                        Some("png") => "image/png",
                        Some("gif") => "image/gif",
                        Some("webp") => "image/webp",
                        _ => "image/jpeg",
                    };
                    crate::api::tags::CoverArtAction::Set(data, mime_type.to_string())
                }
                Err(e) => return Err(format!("Failed to read cover art: {}", e)),
            }
        } else {
            crate::api::tags::CoverArtAction::Keep
        };

        // Build update request for tags
        let update_request = crate::api::tags::UpdateTagsRequest {
            set: edited_tags
                .iter()
                .map(|(k, v)| crate::api::tags::TagEntry::new(k.clone(), v.clone()))
                .collect(),
            delete: vec![],
        };

        // Apply tags and cover art to the staged file (only if there are changes)
        if !update_request.set.is_empty()
            || !matches!(cover_art_action, crate::api::tags::CoverArtAction::Keep)
        {
            crate::api::tags::update_tags_with_cover_art(
                &staging_path,
                &update_request,
                cover_art_action,
            )
            .await
            .map_err(|e| e.to_string())?;
        }

        // Clean up cover art staging file
        if let Some(filename) = pending.as_ref().and_then(|p| p.cover_art_filename.as_ref()) {
            let cover_art_path = cover_art_dir.join(filename);
            let _ = fs::remove_file(&cover_art_path).await;
        }

        // Determine target path
        let target_rel_path = path_overrides
            .get(track_id)
            .cloned()
            .or(pending.as_ref().and_then(|p| p.computed_path.clone()))
            .unwrap_or(original_filename);

        let target_path = resolve_path_within_music_folder(
            std::path::Path::new(&target_folder.path),
            &target_rel_path,
        )
        .await?;

        // Move file from staging to target
        move_file_cross_fs(&staging_path, &target_path)
            .await
            .map_err(|e| format!("Failed to move file: {}", e))?;

        // Remove from session tracks
        let _ = delete_session_track(database, session_id, track_id).await;

        // Clear the pending edit
        let _ = delete_pending_edit(database, session_id, track_id).await;

        result.new_song_path = Some(target_rel_path);
        result.needs_rescan = true;
    } else {
        // === LIBRARY FILE HANDLING ===
        let (song, current_path) =
            crate::api::tags::get_song_file_path(database, user.user_id, track_id)
                .await
                .map_err(|e| e.to_string())?;
        let folder = PathBuf::from(song.folder_path.as_ref().ok_or("Missing music folder")?);

        let mut working_path = current_path.clone();

        // Track if audio was replaced with a different format (e.g. .opus -> .mp3)
        let mut replaced_ext: Option<String> = None;

        // Handle replacement audio if present
        // Note: For library tracks, pending is always Some (checked above)
        let pending_ref = pending.as_ref().unwrap();
        if let Some(ref replacement_filename) = pending_ref.replacement_audio_filename {
            let replacement_dir = get_replacement_audio_dir(&user.username);
            let replacement_file_path = replacement_dir.join(replacement_filename);

            if replacement_file_path.exists() {
                // Keep the original file around until its tags are copied
                // onto the replacement.
                let original_copy = std::env::temp_dir()
                    .join(format!("ferrotune-original-{}", uuid::Uuid::new_v4()));
                fs::copy(&current_path, &original_copy)
                    .await
                    .map_err(|e| format!("Failed to keep original file: {}", e))?;

                // Original front cover, for when the tag transfer cannot carry
                // the pictures over (different formats).
                let original_path_clone = current_path.clone();
                let original_cover = tokio::task::spawn_blocking(move || {
                    use lofty::prelude::*;
                    use lofty::probe::Probe;

                    let tagged_file =
                        match Probe::open(&original_path_clone).and_then(|probe| probe.read()) {
                            Ok(f) => f,
                            Err(e) => {
                                tracing::warn!("Failed to read original file tags: {}", e);
                                return None;
                            }
                        };

                    tagged_file
                        .primary_tag()
                        .and_then(|tag| tag.pictures().first())
                        .or_else(|| {
                            tagged_file
                                .tags()
                                .iter()
                                .find_map(|tag| tag.pictures().first())
                        })
                        .map(|pic| {
                            let mime = pic
                                .mime_type()
                                .map_or_else(|| "image/jpeg".to_string(), |m| m.to_string());
                            (pic.data().to_vec(), mime)
                        })
                })
                .await
                .unwrap_or_else(|e| {
                    tracing::warn!("Failed to spawn blocking task: {}", e);
                    None
                });

                let new_ext = replacement_filename
                    .rsplit('.')
                    .next()
                    .unwrap_or("")
                    .to_lowercase();
                let old_ext = current_path
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("")
                    .to_lowercase();

                let target_path = if new_ext != old_ext {
                    current_path.with_extension(&new_ext)
                } else {
                    current_path.clone()
                };

                let temp_path = target_path.with_extension(format!("{}.tmp", new_ext));

                // Copy replacement file
                let data = fs::read(&replacement_file_path)
                    .await
                    .map_err(|e| format!("Failed to read replacement audio: {}", e))?;
                fs::write(&temp_path, &data)
                    .await
                    .map_err(|e| format!("Failed to write temp file: {}", e))?;

                // Rename temp file to target
                fs::rename(&temp_path, &target_path)
                    .await
                    .map_err(|e| format!("Failed to rename temp file: {}", e))?;

                // Delete old file if extension changed
                if new_ext != old_ext && current_path.exists() {
                    let _ = fs::remove_file(&current_path).await;
                }

                working_path = target_path.clone();

                // Update database path and format if extension changed
                if new_ext != old_ext {
                    replaced_ext = Some(new_ext.clone());
                    let new_rel_path = if let Some(ext_pos) = song.file_path.rfind('.') {
                        format!("{}.{}", &song.file_path[..ext_pos], new_ext)
                    } else {
                        format!("{}.{}", song.file_path, new_ext)
                    };

                    if let Err(e) = crate::db::repo::songs::update_song_path_and_format(
                        database,
                        track_id,
                        &new_rel_path,
                        &new_ext,
                    )
                    .await
                    {
                        tracing::warn!("Failed to update song path in DB: {}", e);
                    }
                }

                // Copy the original tags (all of them, binary frames included
                // when the format is the same) and cover art to the replacement.
                let from = original_copy.clone();
                let to = working_path.clone();
                let pictures_copied = match tokio::task::spawn_blocking(move || {
                    crate::api::common::tag_io::transfer_tags(&from, &to)
                })
                .await
                {
                    Ok(Ok(copied)) => copied,
                    Ok(Err(e)) => {
                        tracing::warn!("Failed to transfer original tags to replacement: {}", e);
                        false
                    }
                    Err(e) => {
                        tracing::warn!("Tag transfer task failed: {}", e);
                        false
                    }
                };
                let _ = fs::remove_file(&original_copy).await;

                if let Some((data, mime)) = original_cover.filter(|_| !pictures_copied) {
                    let no_tags = crate::api::tags::UpdateTagsRequest {
                        set: vec![],
                        delete: vec![],
                    };
                    if let Err(e) = crate::api::tags::update_tags_with_cover_art(
                        &working_path,
                        &no_tags,
                        crate::api::tags::CoverArtAction::Set(data, mime),
                    )
                    .await
                    {
                        tracing::warn!("Failed to transfer original cover art: {}", e);
                    }
                }

                // Clean up replacement audio staging file
                let _ = fs::remove_file(&replacement_file_path).await;

                result.needs_rescan = true;
            }
        }

        // Determine cover art action for edited cover
        let cover_art_action = if pending_ref.cover_art_removed {
            crate::api::tags::CoverArtAction::Remove
        } else if let Some(ref filename) = pending_ref.cover_art_filename {
            let cover_art_path = cover_art_dir.join(filename);
            match fs::read(&cover_art_path).await {
                Ok(data) => {
                    let mime_type = match filename.rsplit('.').next() {
                        Some("jpg") | Some("jpeg") => "image/jpeg",
                        Some("png") => "image/png",
                        Some("gif") => "image/gif",
                        Some("webp") => "image/webp",
                        _ => "image/jpeg",
                    };
                    crate::api::tags::CoverArtAction::Set(data, mime_type.to_string())
                }
                Err(e) => return Err(format!("Failed to read cover art: {}", e)),
            }
        } else {
            crate::api::tags::CoverArtAction::Keep
        };

        // Build update request for tags
        let update_request = crate::api::tags::UpdateTagsRequest {
            set: edited_tags
                .iter()
                .map(|(k, v)| crate::api::tags::TagEntry::new(k.clone(), v.clone()))
                .collect(),
            delete: vec![],
        };

        // Apply tags and cover art
        crate::api::tags::update_tags_with_cover_art(
            &working_path,
            &update_request,
            cover_art_action,
        )
        .await
        .map_err(|e| e.to_string())?;

        // Clean up cover art staging file
        if let Some(ref filename) = pending_ref.cover_art_filename {
            let cover_art_path = cover_art_dir.join(filename);
            let _ = fs::remove_file(&cover_art_path).await;
        }

        // Handle file rename if computed_path is set
        if let Some(new_rel_path) = path_overrides
            .get(track_id)
            .cloned()
            .or(pending_ref.computed_path.clone())
        {
            // If audio was replaced with a different format, update the extension
            // in the rename path (computed_path was calculated before replacement)
            let new_rel_path = if let Some(ref ext) = replaced_ext {
                if let Some(pos) = new_rel_path.rfind('.') {
                    format!("{}.{}", &new_rel_path[..pos], ext)
                } else {
                    new_rel_path
                }
            } else {
                new_rel_path
            };

            // Compare against the current working path rather than stale song.file_path
            let current_rel_path = working_path
                .strip_prefix(&folder)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| song.file_path.clone());

            if new_rel_path != current_rel_path {
                let new_path = folder.join(&new_rel_path);

                // Security check: ensure new path is still within the music folder.
                match new_path.canonicalize().or_else(|_| {
                    new_path
                        .parent()
                        .map(|parent| parent.join(new_path.file_name().unwrap_or_default()))
                        .ok_or(std::io::Error::new(
                            std::io::ErrorKind::NotFound,
                            "No parent",
                        ))
                }) {
                    Ok(canonical) => {
                        if !canonical.starts_with(&folder) {
                            return Err("New path must be within music folder".to_string());
                        }
                    }
                    Err(_) => {
                        if !new_path
                            .to_string_lossy()
                            .starts_with(folder.to_string_lossy().as_ref())
                        {
                            return Err("New path must be within music folder".to_string());
                        }
                    }
                }

                // Create parent directories
                if let Some(parent) = new_path.parent() {
                    fs::create_dir_all(parent)
                        .await
                        .map_err(|e| format!("Failed to create directory: {}", e))?;
                }

                // Move the file
                move_file_cross_fs(&working_path, &new_path)
                    .await
                    .map_err(|e| format!("Failed to move file: {}", e))?;

                // Update database path (and format if audio was replaced)
                let db_result = if replaced_ext.is_some() {
                    let ext = working_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("")
                        .to_lowercase();
                    crate::db::repo::songs::update_song_path_and_format(
                        database,
                        track_id,
                        &new_rel_path,
                        &ext,
                    )
                    .await
                } else {
                    crate::db::repo::songs::update_song_path(database, track_id, &new_rel_path)
                        .await
                };

                if let Err(e) = db_result {
                    // Try to rollback
                    let _ = move_file_cross_fs(&new_path, &working_path).await;
                    return Err(format!("Failed to update database: {}", e));
                }
            }
        }

        // Clear the pending edit (but keep track in session)
        let _ = delete_pending_edit(database, session_id, track_id).await;

        result.library_song_id = Some(track_id.to_string());
    }

    Ok(result)
}

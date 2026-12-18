//! Cover art and replacement audio uploads, reads and cleanup.
use super::*;

/// Get cover art directory for a user
pub(super) fn get_cover_art_dir(username: &str) -> PathBuf {
    crate::config::get_data_dir()
        .join("staging")
        .join(username)
        .join("cover_art")
}

/// Get the mime type extension for a file
fn mime_to_extension(mime: &str) -> &str {
    match mime {
        "image/png" => ".png",
        "image/gif" => ".gif",
        "image/webp" => ".webp",
        _ => ".jpg",
    }
}

/// PUT /api/tagger/session/edits/:track_id/cover
///
/// Upload cover art for a track (multipart binary)
/// Cover art is stored as files with UUID filenames in the staging directory
pub async fn upload_cover_art(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
    mut multipart: axum::extract::Multipart,
) -> FerrotuneApiResult<Json<CoverArtUploadResponse>> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Extract the file from multipart
    let (data, mime_type) = match multipart.next_field().await {
        Ok(Some(field)) => {
            let content_type = field
                .content_type()
                .map(|s| s.to_string())
                .unwrap_or_else(|| "image/jpeg".to_string());

            match field.bytes().await {
                Ok(bytes) => (bytes.to_vec(), content_type),
                Err(e) => {
                    return Err(Error::InvalidRequest(format!("Failed to read file: {}", e)).into());
                }
            }
        }
        Ok(None) => {
            return Err(Error::InvalidRequest("No file provided".to_string()).into());
        }
        Err(e) => {
            return Err(Error::InvalidRequest(format!("Failed to parse multipart: {}", e)).into());
        }
    };

    // Ensure cover art directory exists
    let cover_art_dir = get_cover_art_dir(&user.username);
    if let Err(e) = fs::create_dir_all(&cover_art_dir).await {
        return Err(Error::Internal(format!("Failed to create cover art directory: {}", e)).into());
    }

    // Get existing cover art filename to clean up
    let existing_filename = fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await
        .ok()
        .flatten()
        .and_then(|edit| edit.cover_art_filename);

    // Delete old cover art file if exists
    if let Some(old_filename) = existing_filename {
        let old_path = cover_art_dir.join(old_filename);
        let _ = fs::remove_file(&old_path).await;
    }

    // Generate UUID filename with extension
    let ext = mime_to_extension(&mime_type);
    let uuid = uuid::Uuid::new_v4();
    let filename = format!("{}{}", uuid, ext);
    let cover_art_path = cover_art_dir.join(&filename);

    // Write the new cover art file
    match fs::File::create(&cover_art_path).await {
        Ok(mut file) => {
            if let Err(e) = file.write_all(&data).await {
                return Err(
                    Error::Internal(format!("Failed to write cover art file: {}", e)).into(),
                );
            }
        }
        Err(e) => {
            return Err(Error::Internal(format!("Failed to create cover art file: {}", e)).into());
        }
    }

    // Look up the track_type from tagger_session_tracks
    let track_type = fetch_session_track_type(&state.database, session_id, &track_id)
        .await
        .ok()
        .flatten()
        .unwrap_or_else(|| "library".to_string());

    // Update the database with the filename
    let now = Utc::now();
    if let Err(e) = upsert_pending_edit_cover_art_state(
        &state.database,
        CoverArtStateUpsert {
            session_id,
            track_id: &track_id,
            track_type: &track_type,
            cover_art_filename: Some(&filename),
            cover_art_removed: false,
            now,
        },
    )
    .await
    {
        // Clean up the file we just wrote
        let _ = fs::remove_file(&cover_art_path).await;
        return Err(Error::Internal(format!("Failed to update cover art metadata: {}", e)).into());
    }

    Ok(Json(CoverArtUploadResponse { success: true }))
}

/// DELETE /api/tagger/session/edits/:track_id/cover
///
/// Remove cover art for a track (marks as removed and deletes file)
pub async fn delete_cover_art(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get and delete the cover art file
    let existing = fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

    if let Some(filename) = existing.and_then(|edit| edit.cover_art_filename) {
        let cover_art_dir = get_cover_art_dir(&user.username);
        let _ = fs::remove_file(cover_art_dir.join(&filename)).await;
    }

    // Look up the track_type from tagger_session_tracks
    let track_type = fetch_session_track_type(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to lookup track type: {}", e)))?
        .unwrap_or_else(|| "library".to_string());

    let now = Utc::now();

    // Upsert to mark cover art as removed and clear the filename
    if let Err(e) = upsert_pending_edit_cover_art_state(
        &state.database,
        CoverArtStateUpsert {
            session_id,
            track_id: &track_id,
            track_type: &track_type,
            cover_art_filename: None,
            cover_art_removed: true,
            now,
        },
    )
    .await
    {
        return Err(Error::Internal(format!("Failed to remove cover art: {}", e)).into());
    }

    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/tagger/session/edits/:track_id/cover
///
/// Get cover art for a track (returns binary image from file)
pub async fn get_cover_art(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
) -> FerrotuneApiResult<impl IntoResponse> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get cover art filename from database
    let result = fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

    let filename = match result.and_then(|edit| edit.cover_art_filename) {
        Some(f) => f,
        _ => return Err(Error::NotFound("Cover art not found".to_string()).into()),
    };

    // Determine mime type from extension
    let mime_type = if filename.ends_with(".png") {
        "image/png"
    } else if filename.ends_with(".gif") {
        "image/gif"
    } else if filename.ends_with(".webp") {
        "image/webp"
    } else {
        "image/jpeg"
    };

    // Read the file
    let cover_art_path = get_cover_art_dir(&user.username).join(&filename);
    match fs::read(&cover_art_path).await {
        Ok(data) => Ok((
            [
                (axum::http::header::CONTENT_TYPE, mime_type.to_string()),
                (axum::http::header::CACHE_CONTROL, "no-cache".to_string()),
            ],
            data,
        )
            .into_response()),
        Err(_) => Err(Error::NotFound("Cover art file missing".to_string()).into()),
    }
}

/// Get replacement audio staging directory for a user
pub(super) fn get_replacement_audio_dir(username: &str) -> PathBuf {
    crate::config::get_data_dir()
        .join("staging")
        .join(username)
        .join("replacement_audio")
}

/// Request options for replacement audio upload
#[derive(Debug, Deserialize, Default, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ReplacementAudioUploadOptions {
    /// Whether to replace the audio with the uploaded file (default: true)
    #[serde(default = "default_true")]
    pub import_audio: bool,
    /// Whether to import tags from the uploaded file
    #[serde(default)]
    pub import_tags: bool,
    /// Whether to import cover art from the uploaded file
    #[serde(default)]
    pub import_cover_art: bool,
}

fn default_true() -> bool {
    true
}

/// Response for replacement audio upload
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ReplacementAudioUploadResponse {
    /// Whether the upload was successful
    pub success: bool,
    /// File format (extension) of the uploaded file
    pub file_format: String,
    /// Original filename of the uploaded file (for display)
    pub original_name: String,
    /// Whether audio was imported (replaced)
    pub audio_imported: bool,
    /// Tags imported from the file (if import_tags was true)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imported_tags: Option<HashMap<String, String>>,
    /// Whether cover art was imported from the file
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art_imported: Option<bool>,
}

/// PUT /api/tagger/session/edits/:track_id/replacement-audio
///
/// Upload replacement audio for a library track.
/// The replacement file will be staged and applied on save.
///
/// Multipart fields:
/// - file: The audio file to upload
/// - options: JSON object with import options (optional)
///   - importAudio: boolean (default: true) - Whether to replace the audio
///   - importTags: boolean (default: false) - Whether to import tags from the file
///   - importCoverArt: boolean (default: false) - Whether to import cover art from the file
pub async fn upload_replacement_audio(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
    mut multipart: axum::extract::Multipart,
) -> FerrotuneApiResult<Json<ReplacementAudioUploadResponse>> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Check that this is a library track (not staged)
    match fetch_session_track_type(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to lookup track type: {}", e)))?
    {
        Some(t) if t == "staged" => {
            return Err(
                Error::InvalidRequest("Cannot replace audio for staged files".to_string()).into(),
            );
        }
        None => {
            return Err(Error::NotFound("Track not found in session".to_string()).into());
        }
        _ => {} // library track, proceed
    }

    // Extract file and options from multipart
    let mut file_data: Option<(Vec<u8>, String)> = None;
    let mut options = ReplacementAudioUploadOptions {
        import_audio: true,
        import_tags: false,
        import_cover_art: false,
    };

    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().map(|s| s.to_string()).unwrap_or_default();

        if name == "file" {
            let filename = field
                .file_name()
                .map(|s| s.to_string())
                .unwrap_or_else(|| "audio.mp3".to_string());

            match field.bytes().await {
                Ok(bytes) => {
                    file_data = Some((bytes.to_vec(), filename));
                }
                Err(e) => {
                    return Err(Error::InvalidRequest(format!("Failed to read file: {}", e)).into());
                }
            }
        } else if name == "options" {
            match field.bytes().await {
                Ok(bytes) => {
                    if let Ok(parsed) =
                        serde_json::from_slice::<ReplacementAudioUploadOptions>(&bytes)
                    {
                        options = parsed;
                    }
                }
                Err(_) => {
                    // Ignore options parsing errors, use defaults
                }
            }
        }
    }

    let (data, original_filename) = match file_data {
        Some(d) => d,
        None => {
            return Err(Error::InvalidRequest("No file provided".to_string()).into());
        }
    };

    // Validate file extension
    let ext = original_filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_lowercase();
    let valid_extensions = ["mp3", "flac", "ogg", "m4a", "opus", "wav", "aac", "wma"];
    if !valid_extensions.contains(&ext.as_str()) {
        return Err(Error::InvalidRequest(format!("Extension '{}' is not supported", ext)).into());
    }

    // At least one import option must be enabled
    if !options.import_audio && !options.import_tags && !options.import_cover_art {
        return Err(Error::InvalidRequest(
            "At least one import option must be enabled".to_string(),
        )
        .into());
    }

    // Write to a temporary file so we can parse it with lofty
    let temp_dir = std::env::temp_dir();
    let temp_filename = format!("{}.{}", uuid::Uuid::new_v4(), ext);
    let temp_path = temp_dir.join(&temp_filename);

    if let Err(e) = fs::write(&temp_path, &data).await {
        return Err(Error::Internal(format!("Failed to write temporary file: {}", e)).into());
    }

    // Extract tags and cover art from the file if needed
    let mut imported_tags: Option<HashMap<String, String>> = None;
    let mut cover_art_data: Option<Vec<u8>> = None;

    if options.import_tags || options.import_cover_art {
        let temp_path_clone = temp_path.clone();
        let import_tags = options.import_tags;
        let import_cover_art = options.import_cover_art;

        let extraction_result = tokio::task::spawn_blocking(move || {
            use lofty::config::ParseOptions;
            use lofty::file::TaggedFileExt;
            use lofty::probe::Probe;
            use lofty::tag::Accessor;

            let parse_options = ParseOptions::new().read_properties(false);

            let tagged_file =
                match Probe::open(&temp_path_clone).and_then(|p| p.options(parse_options).read()) {
                    Ok(f) => f,
                    Err(e) => return Err(format!("Failed to read file tags: {}", e)),
                };

            let mut tags: Option<HashMap<String, String>> = None;
            let mut cover: Option<Vec<u8>> = None;

            if import_tags {
                let mut tag_map = HashMap::new();
                if let Some(tag) = tagged_file.primary_tag() {
                    // Extract common tags using standard uppercase key names
                    if let Some(v) = tag.title() {
                        tag_map.insert("TITLE".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.artist() {
                        tag_map.insert("ARTIST".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.album() {
                        tag_map.insert("ALBUM".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.genre() {
                        tag_map.insert("GENRE".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.date() {
                        tag_map.insert("YEAR".to_string(), v.year.to_string());
                    }
                    if let Some(v) = tag.track() {
                        tag_map.insert("TRACKNUMBER".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.disk() {
                        tag_map.insert("DISCNUMBER".to_string(), v.to_string());
                    }
                    if let Some(v) = tag.comment() {
                        tag_map.insert("COMMENT".to_string(), v.to_string());
                    }

                    // Also check for album artist
                    if let Some(v) = tag.get_string(lofty::tag::ItemKey::AlbumArtist) {
                        tag_map.insert("ALBUMARTIST".to_string(), v.to_string());
                    }
                }

                // Always return the tag map when importing tags, even if empty
                // This clears existing tags if the source file has none
                tags = Some(tag_map);
            }

            if import_cover_art {
                // Try to get cover art from any tag
                let picture = tagged_file
                    .primary_tag()
                    .and_then(|tag| tag.pictures().first())
                    .or_else(|| {
                        tagged_file
                            .tags()
                            .iter()
                            .find_map(|tag| tag.pictures().first())
                    });

                if let Some(pic) = picture {
                    cover = Some(pic.data().to_vec());
                }
            }

            Ok((tags, cover))
        })
        .await;

        match extraction_result {
            Ok(Ok((tags, cover))) => {
                imported_tags = tags;
                cover_art_data = cover;
            }
            Ok(Err(e)) => {
                let _ = fs::remove_file(&temp_path).await;
                return Err(
                    Error::InvalidRequest(format!("Failed to extract metadata: {}", e)).into(),
                );
            }
            Err(e) => {
                let _ = fs::remove_file(&temp_path).await;
                return Err(Error::Internal(format!("Failed to process file: {}", e)).into());
            }
        }
    }

    // Clean up temp file
    let _ = fs::remove_file(&temp_path).await;

    let mut replacement_audio_filename: Option<String> = None;
    let mut cover_art_filename: Option<String> = None;

    // Handle audio import
    if options.import_audio {
        let replacement_dir = get_replacement_audio_dir(&user.username);
        if let Err(e) = fs::create_dir_all(&replacement_dir).await {
            return Err(Error::Internal(format!(
                "Failed to create replacement audio directory: {}",
                e
            ))
            .into());
        }

        // Get existing replacement audio filename to clean up
        let existing_filename =
            fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
                .await
                .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

        // Delete old replacement audio file if exists
        if let Some(old_filename) =
            existing_filename.and_then(|edit| edit.replacement_audio_filename)
        {
            let old_path = replacement_dir.join(&old_filename);
            let _ = fs::remove_file(&old_path).await;
        }

        // Generate UUID filename with extension
        let uuid = uuid::Uuid::new_v4();
        let filename = format!("{}.{}", uuid, ext);
        let replacement_path = replacement_dir.join(&filename);

        // Write the new replacement audio file
        if let Err(e) = fs::write(&replacement_path, &data).await {
            return Err(
                Error::Internal(format!("Failed to write replacement audio file: {}", e)).into(),
            );
        }

        replacement_audio_filename = Some(filename);
    }

    // Handle cover art import
    // cover_art_imported: Some(true) = new cover art uploaded, Some(false) = cover art removed, None = no change
    let (cover_art_imported, should_remove_cover_art) = if options.import_cover_art {
        if let Some(cover_data) = cover_art_data {
            let cover_art_dir = get_cover_art_dir(&user.username);
            if let Err(e) = fs::create_dir_all(&cover_art_dir).await {
                return Err(Error::Internal(format!(
                    "Failed to create cover art directory: {}",
                    e
                ))
                .into());
            }

            // Get existing cover art filename to clean up
            let existing_cover =
                fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
                    .await
                    .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

            // Delete old cover art file if exists
            if let Some(old_filename) = existing_cover.and_then(|edit| edit.cover_art_filename) {
                let old_path = cover_art_dir.join(&old_filename);
                let _ = fs::remove_file(&old_path).await;
            }

            // Detect image type and extension
            let img_ext = if cover_data.starts_with(&[0x89, 0x50, 0x4E, 0x47]) {
                ".png"
            } else if cover_data.starts_with(&[0x47, 0x49, 0x46]) {
                ".gif"
            } else if cover_data.starts_with(b"RIFF")
                && cover_data.len() > 12
                && &cover_data[8..12] == b"WEBP"
            {
                ".webp"
            } else {
                ".jpg"
            };

            let uuid = uuid::Uuid::new_v4();
            let filename = format!("{}{}", uuid, img_ext);
            let cover_path = cover_art_dir.join(&filename);

            if let Err(e) = fs::write(&cover_path, &cover_data).await {
                return Err(
                    Error::Internal(format!("Failed to write cover art file: {}", e)).into(),
                );
            }

            cover_art_filename = Some(filename);
            (Some(true), false) // Cover art was added
        } else {
            // Source file has no cover art - mark as removed to clear existing
            (Some(false), true)
        }
    } else {
        (None, false)
    };

    // Update the database
    let now = Utc::now();

    // Get existing pending edit to merge with
    let existing_edit = fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

    // Replace edited tags if importing tags (no merging - clear all existing and replace with imported)
    let final_edited_tags = if let Some(ref new_tags) = imported_tags {
        // Don't merge - just use the imported tags directly, clearing any previously edited tags
        serde_json::to_string(new_tags).unwrap_or_else(|_| "{}".to_string())
    } else if let Some(existing_edit) = existing_edit.as_ref() {
        existing_edit.edited_tags.clone()
    } else {
        "{}".to_string()
    };

    // Determine final cover art filename
    // If should_remove_cover_art is true, we clear the filename and set removed flag
    let final_cover_art_filename = if should_remove_cover_art {
        None // Clear any staged cover art since we're removing it
    } else if cover_art_filename.is_some() {
        cover_art_filename
    } else if let Some(existing_edit) = existing_edit.as_ref() {
        existing_edit.cover_art_filename.clone()
    } else {
        None
    };

    // Determine cover_art_removed
    // Set to 1 if we're marking cover art as removed (source file had no cover art)
    // Reset to 0 if we're adding new cover art
    let cover_art_removed = if should_remove_cover_art {
        true // Mark as removed
    } else if final_cover_art_filename.is_some() {
        false // Adding new cover art, so not removed
    } else if let Some(existing_edit) = existing_edit.as_ref() {
        existing_edit.cover_art_removed
    } else {
        false
    };

    // Determine final replacement audio
    let (final_replacement_filename, final_replacement_original_name) = if options.import_audio {
        (replacement_audio_filename, Some(original_filename.clone()))
    } else if let Some(existing_edit) = existing_edit.as_ref() {
        (
            existing_edit.replacement_audio_filename.clone(),
            existing_edit.replacement_audio_original_name.clone(),
        )
    } else {
        (None, None)
    };

    if let Err(e) = upsert_library_pending_edit(
        &state.database,
        LibraryPendingEditUpsert {
            session_id,
            track_id: &track_id,
            edited_tags_json: &final_edited_tags,
            cover_art_filename: final_cover_art_filename.as_deref(),
            cover_art_removed,
            replacement_audio_filename: final_replacement_filename.as_deref(),
            replacement_audio_original_name: final_replacement_original_name.as_deref(),
            now,
        },
    )
    .await
    {
        return Err(Error::Internal(format!("Failed to update pending edits: {}", e)).into());
    }

    Ok(Json(ReplacementAudioUploadResponse {
        success: true,
        file_format: ext,
        original_name: original_filename,
        audio_imported: options.import_audio,
        imported_tags,
        cover_art_imported,
    }))
}

/// DELETE /api/tagger/session/edits/:track_id/replacement-audio
///
/// Remove staged replacement audio for a track
pub async fn delete_replacement_audio(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    let session_id = get_or_create_session(&state.database, user.user_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to get session: {}", e)))?;

    // Get and delete the replacement audio file
    let existing = fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await
        .map_err(|e| Error::Internal(format!("Failed to fetch pending edit: {}", e)))?;

    if let Some(filename) = existing.and_then(|edit| edit.replacement_audio_filename) {
        let replacement_dir = get_replacement_audio_dir(&user.username);
        let _ = fs::remove_file(replacement_dir.join(&filename)).await;
    }

    // Clear the replacement_audio_filename in database
    let now = Utc::now();
    clear_pending_edit_replacement_audio(&state.database, session_id, &track_id, now)
        .await
        .map_err(|e| Error::Internal(format!("Failed to clear replacement audio: {}", e)))?;

    Ok(StatusCode::NO_CONTENT)
}

/// GET /api/tagger/session/edits/:track_id/replacement-audio/stream
///
/// Stream the replacement audio file for preview playback.
pub async fn stream_replacement_audio(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(track_id): Path<String>,
    headers: HeaderMap,
) -> FerrotuneApiResult<axum::response::Response> {
    use axum::http::header;
    use tokio::io::AsyncReadExt;

    // Get user's session
    let session_id = match fetch_existing_tagger_session_id(&state.database, user.user_id).await? {
        Some(id) => id,
        None => {
            return Err(Error::NotFound("Tagger session not found".to_string()).into());
        }
    };

    // Get replacement audio filename from database
    let filename = match fetch_pending_edit_merge_state(&state.database, session_id, &track_id)
        .await?
        .and_then(|edit| edit.replacement_audio_filename)
    {
        Some(f) => f,
        _ => {
            return Err(Error::NotFound("No replacement audio found".to_string()).into());
        }
    };

    let replacement_dir = get_replacement_audio_dir(&user.username);
    let file_path = replacement_dir.join(&filename);

    if !file_path.exists() {
        return Err(Error::NotFound(
            "The replacement audio file does not exist on disk".to_string(),
        )
        .into());
    }

    // Get file metadata
    let metadata = fs::metadata(&file_path)
        .await
        .map_err(|e| Error::Internal(format!("Failed to read file metadata: {}", e)))?;

    let file_size = metadata.len();

    // Determine content type from extension
    let ext = file_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let content_type = crate::api::common::utils::get_content_type_for_format(&ext);

    // Parse Range header for seeking support
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| {
            if let Some(range_str) = s.strip_prefix("bytes=") {
                let parts: Vec<&str> = range_str.split('-').collect();
                if parts.len() == 2 {
                    let start = parts[0].parse::<u64>().ok()?;
                    let end = if parts[1].is_empty() {
                        file_size - 1
                    } else {
                        parts[1].parse::<u64>().ok()?
                    };
                    Some((start, end))
                } else {
                    None
                }
            } else {
                None
            }
        });

    // Read file content
    let mut file = fs::File::open(&file_path)
        .await
        .map_err(|e| Error::Internal(format!("Failed to open file: {}", e)))?;

    match range {
        Some((start, end)) => {
            // Partial content response
            use tokio::io::AsyncSeekExt;

            file.seek(std::io::SeekFrom::Start(start))
                .await
                .map_err(|e| Error::Internal(format!("Failed to seek in file: {}", e)))?;

            let content_length = end - start + 1;
            let mut buffer = vec![0u8; content_length as usize];
            file.read_exact(&mut buffer)
                .await
                .map_err(|e| Error::Internal(format!("Failed to read file: {}", e)))?;

            Ok((
                StatusCode::PARTIAL_CONTENT,
                [
                    (header::CONTENT_TYPE, content_type.to_string()),
                    (header::CONTENT_LENGTH, content_length.to_string()),
                    (
                        header::CONTENT_RANGE,
                        format!("bytes {}-{}/{}", start, end, file_size),
                    ),
                    (header::CACHE_CONTROL, "no-cache".to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                ],
                buffer,
            )
                .into_response())
        }
        None => {
            // Full content response
            let mut buffer = Vec::new();
            file.read_to_end(&mut buffer)
                .await
                .map_err(|e| Error::Internal(format!("Failed to read file: {}", e)))?;

            Ok((
                StatusCode::OK,
                [
                    (header::CONTENT_TYPE, content_type.to_string()),
                    (header::CONTENT_LENGTH, file_size.to_string()),
                    (header::CACHE_CONTROL, "no-cache".to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                ],
                buffer,
            )
                .into_response())
        }
    }
}

//! Folder management, covers and moves.
use super::*;

async fn fetch_playlist_folder_response(
    database: &Database,
    folder_id: &str,
) -> crate::error::Result<PlaylistFolderResponse> {
    playlists_repo::fetch_playlist_folder(database, folder_id)
        .await?
        .map(|folder| PlaylistFolderResponse {
            id: folder.id,
            name: folder.name,
            parent_id: folder.parent_id,
            position: folder.position,
            created_at: format_datetime_iso(folder.created_at.with_timezone(&Utc)),
            has_cover_art: folder.has_cover_art,
        })
        .ok_or_else(|| Error::NotFound(format!("playlist folder {} not found", folder_id)))
}

pub async fn get_playlist_folders(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
) -> FerrotuneApiResult<Json<PlaylistFoldersResponse>> {
    let folders = playlists_repo::list_playlist_folders_for_user(&state.database, user.user_id)
        .await?
        .into_iter()
        .map(|folder| PlaylistFolderResponse {
            id: folder.id,
            name: folder.name,
            parent_id: folder.parent_id,
            position: folder.position,
            created_at: format_datetime_iso(folder.created_at.with_timezone(&Utc)),
            has_cover_art: folder.has_cover_art,
        })
        .collect();

    let playlists = visible_playlists(&state.database, &user).await?;

    Ok(Json(PlaylistFoldersResponse { folders, playlists }))
}

/// Request to create a playlist folder.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateFolderRequest {
    pub name: String,
    pub parent_id: Option<String>,
}

/// Create a new playlist folder.
pub async fn create_playlist_folder(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Json(request): Json<CreateFolderRequest>,
) -> FerrotuneApiResult<Json<PlaylistFolderResponse>> {
    let id = Uuid::new_v4().to_string();

    // Validate parent if provided
    if let Some(ref parent_id) = request.parent_id {
        if !playlists_repo::playlist_folder_exists(&state.database, parent_id, user.user_id).await?
        {
            return Err(Error::NotFound("Parent folder not found".to_string()).into());
        }
    }

    // Get next position
    let next_position = playlists_repo::next_playlist_folder_position(
        &state.database,
        user.user_id,
        request.parent_id.as_deref(),
    )
    .await?;

    playlists_repo::create_playlist_folder(
        &state.database,
        &id,
        &request.name,
        request.parent_id.as_deref(),
        user.user_id,
        next_position,
    )
    .await?;

    let folder = fetch_playlist_folder_response(&state.database, &id).await?;

    Ok(Json(folder))
}

/// Request to update a playlist folder.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFolderRequest {
    pub name: Option<String>,
    pub parent_id: Option<Option<String>>, // None = don't change, Some(None) = move to root, Some(Some(id)) = move to folder
}

/// Update a playlist folder.
pub async fn update_playlist_folder(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(folder_id): Path<String>,
    Json(request): Json<UpdateFolderRequest>,
) -> FerrotuneApiResult<Json<PlaylistFolderResponse>> {
    // Check folder exists and belongs to user
    if !playlists_repo::playlist_folder_exists(&state.database, &folder_id, user.user_id).await? {
        return Err(Error::NotFound("Folder not found".to_string()).into());
    }

    // Update name if provided
    if let Some(ref name) = request.name {
        playlists_repo::update_playlist_folder_name(&state.database, &folder_id, name).await?;
    }

    // Update parent if provided
    if let Some(new_parent) = request.parent_id {
        // Validate new parent if not moving to root
        if let Some(ref parent_id) = new_parent {
            // Check it's not trying to move to itself
            if parent_id == &folder_id {
                return Err(
                    Error::InvalidRequest("Cannot move folder into itself".to_string()).into(),
                );
            }

            if !playlists_repo::playlist_folder_exists(&state.database, parent_id, user.user_id)
                .await?
            {
                return Err(Error::NotFound("Parent folder not found".to_string()).into());
            }
        }

        playlists_repo::update_playlist_folder_parent(
            &state.database,
            &folder_id,
            new_parent.as_deref(),
        )
        .await?;
    }

    let folder = fetch_playlist_folder_response(&state.database, &folder_id).await?;

    Ok(Json(folder))
}

/// Delete a playlist folder.
pub async fn delete_playlist_folder(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(folder_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    // Check folder exists and belongs to user
    if !playlists_repo::delete_playlist_folder(&state.database, &folder_id, user.user_id).await? {
        return Err(Error::NotFound("Folder not found".to_string()).into());
    }

    // Playlists in this folder will have their folder_id set to NULL due to ON DELETE SET NULL

    Ok(StatusCode::NO_CONTENT)
}

/// Upload cover art for a playlist folder.
pub async fn upload_playlist_folder_cover(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(folder_id): Path<String>,
    body: axum::body::Bytes,
) -> FerrotuneApiResult<StatusCode> {
    // Validate it's an image by checking magic bytes
    if body.len() < 4 {
        return Err(Error::InvalidRequest("Invalid image data".to_string()).into());
    }

    let is_valid_image = body.starts_with(&[0xFF, 0xD8, 0xFF]) // JPEG
        || body.starts_with(&[0x89, 0x50, 0x4E, 0x47]) // PNG
        || body.starts_with(b"GIF8") // GIF
        || (body.starts_with(b"RIFF") && body.len() > 11 && &body[8..12] == b"WEBP"); // WebP

    if !is_valid_image {
        return Err(Error::InvalidRequest(
            "Invalid image format. Supported: JPEG, PNG, GIF, WebP".to_string(),
        )
        .into());
    }

    // Check folder exists and belongs to user
    if !playlists_repo::playlist_folder_exists(&state.database, &folder_id, user.user_id).await? {
        return Err(Error::NotFound("Folder not found".to_string()).into());
    }

    // Update the cover_art blob
    playlists_repo::set_playlist_folder_cover(&state.database, &folder_id, body.to_vec()).await?;

    Ok(StatusCode::NO_CONTENT)
}

/// Delete cover art for a playlist folder.
pub async fn delete_playlist_folder_cover(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(folder_id): Path<String>,
) -> FerrotuneApiResult<StatusCode> {
    // Check folder exists and belongs to user
    if !playlists_repo::clear_playlist_folder_cover(&state.database, &folder_id, user.user_id)
        .await?
    {
        return Err(Error::NotFound("Folder not found".to_string()).into());
    }

    Ok(StatusCode::NO_CONTENT)
}

/// Request to move a playlist to a folder.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovePlaylistRequest {
    pub folder_id: Option<String>, // None = move to root
}

/// Move a playlist to a folder.
///
/// For owned playlists, updates the playlist's folder_id directly.
/// For non-owned playlists (shared/public), stores a per-user override
/// in user_playlist_overrides without affecting the owner's view.
pub async fn move_playlist(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<MovePlaylistRequest>,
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

    if !access.can_read {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    }

    // Validate folder if provided (must belong to the current user)
    if let Some(ref folder_id) = request.folder_id {
        if !playlists_repo::playlist_folder_exists(&state.database, folder_id, user.user_id).await?
        {
            return Err(Error::NotFound("Folder not found".to_string()).into());
        }
    }

    if access.is_owner {
        // Owner: update the playlist's folder_id directly
        crate::db::repo::playlists::set_playlist_folder_id(
            &state.database,
            &playlist_id,
            request.folder_id.clone(),
        )
        .await?;
    } else {
        // Non-owner: store a per-user override
        if request.folder_id.is_some() {
            crate::db::repo::playlists::upsert_user_playlist_override(
                &state.database,
                user.user_id,
                &playlist_id,
                request.folder_id.clone(),
            )
            .await?;
        } else {
            // Moving to root: remove the override
            crate::db::repo::playlists::delete_user_playlist_override(
                &state.database,
                user.user_id,
                &playlist_id,
            )
            .await?;
        }
    }

    Ok(StatusCode::NO_CONTENT)
}

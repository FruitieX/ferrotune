//! Sharing and ownership transfer.
use super::*;

async fn fetch_playlist_shares(
    database: &Database,
    playlist_id: &str,
) -> crate::error::Result<Vec<PlaylistShareResponse>> {
    playlists_repo::fetch_playlist_shares(database, playlist_id)
        .await
        .map(|shares| {
            shares
                .into_iter()
                .map(|share| PlaylistShareResponse {
                    user_id: share.user_id,
                    username: share.username,
                    can_edit: share.can_edit,
                })
                .collect()
        })
}

// ============================================================================
// Playlist sharing types and endpoints
// ============================================================================

/// A single playlist share entry in the response.
#[derive(Debug, Serialize, sea_orm::FromQueryResult, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistShareResponse {
    #[ts(type = "number")]
    pub user_id: i64,
    pub username: String,
    pub can_edit: bool,
}

/// Response containing all shares for a playlist.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistSharesResponse {
    pub shares: Vec<PlaylistShareResponse>,
}

/// A single share entry in the set-shares request.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ShareEntry {
    #[ts(type = "number")]
    pub user_id: i64,
    pub can_edit: bool,
}

/// Request to set all shares for a playlist (replace-all semantics).
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SetPlaylistSharesRequest {
    pub shares: Vec<ShareEntry>,
}

/// GET /api/playlists/{id}/shares - Get all shares for a playlist (owner only).
pub async fn get_playlist_shares(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
) -> FerrotuneApiResult<Json<PlaylistSharesResponse>> {
    let Some(owner_id) = playlists_repo::playlist_owner_id(&state.database, &playlist_id).await?
    else {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    };

    if owner_id != user.user_id {
        return Err(Error::Forbidden(
            "Not authorized to manage shares for this playlist".to_string(),
        )
        .into());
    }

    let shares = fetch_playlist_shares(&state.database, &playlist_id).await?;

    Ok(Json(PlaylistSharesResponse { shares }))
}

/// PUT /api/playlists/{id}/shares - Set all shares for a playlist (owner only).
pub async fn set_playlist_shares(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<SetPlaylistSharesRequest>,
) -> FerrotuneApiResult<Json<PlaylistSharesResponse>> {
    let Some(owner_id) = playlists_repo::playlist_owner_id(&state.database, &playlist_id).await?
    else {
        return Err(Error::NotFound("Playlist not found".to_string()).into());
    };

    if owner_id != user.user_id {
        return Err(Error::Forbidden(
            "Not authorized to manage shares for this playlist".to_string(),
        )
        .into());
    }

    // Cannot share with yourself
    if request.shares.iter().any(|s| s.user_id == user.user_id) {
        return Err(
            Error::InvalidRequest("Cannot share a playlist with yourself".to_string()).into(),
        );
    }

    // Validate all user IDs exist
    for share in &request.shares {
        if !playlists_repo::user_exists(&state.database, share.user_id).await? {
            return Err(
                Error::InvalidRequest(format!("User with id {} not found", share.user_id)).into(),
            );
        }
    }

    let share_inputs = request
        .shares
        .iter()
        .map(|share| playlists_repo::PlaylistShareInput {
            user_id: share.user_id,
            can_edit: share.can_edit,
        })
        .collect::<Vec<_>>();

    playlists_repo::replace_playlist_shares(
        &state.database,
        &playlist_id,
        user.user_id,
        &share_inputs,
    )
    .await?;

    let shares = fetch_playlist_shares(&state.database, &playlist_id).await?;

    Ok(Json(PlaylistSharesResponse { shares }))
}

// ============================================================================
// Playlist ownership transfer
// ============================================================================

/// Request to transfer playlist ownership.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TransferPlaylistOwnershipRequest {
    /// The user ID of the new owner
    #[ts(type = "number")]
    pub new_owner_id: i64,
}

/// Transfer ownership of a playlist to another user.
/// Only the current owner can transfer ownership.
pub async fn transfer_playlist_ownership(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    Json(request): Json<TransferPlaylistOwnershipRequest>,
) -> FerrotuneApiResult<StatusCode> {
    // Get playlist and verify current user is the owner
    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    if playlist.owner_id != user.user_id {
        return Err(
            Error::Forbidden("Only the playlist owner can transfer ownership".to_string()).into(),
        );
    }

    // Verify the new owner exists
    if !playlists_repo::user_exists(&state.database, request.new_owner_id).await? {
        return Err(Error::NotFound("Target user not found".to_string()).into());
    }

    if request.new_owner_id == user.user_id {
        return Err(
            Error::InvalidRequest("Cannot transfer ownership to yourself".to_string()).into(),
        );
    }

    crate::db::repo::playlists::transfer_playlist_ownership(
        &state.database,
        &playlist_id,
        user.user_id,
        request.new_owner_id,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

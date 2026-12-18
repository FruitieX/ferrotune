//! Recycle bin / soft delete API endpoints.
//!
//! This module provides endpoints for managing songs marked for deletion.
//! Instead of immediately deleting files, songs are "marked for deletion"
//! and moved to a recycle bin. After 30 days (or manual confirmation),
//! the files are permanently deleted.

use crate::api::auth::FerrotuneAuthenticatedUser;
use crate::api::users::require_admin;
use crate::api::AppState;
use crate::error::{Error, FerrotuneApiResult};
use axum::extract::{Query, State};
use axum::Json;
use chrono::{DateTime, Duration, Utc};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use ts_rs::TS;

/// Request to mark songs for deletion
#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct MarkForDeletionRequest {
    /// List of song IDs to mark for deletion
    pub song_ids: Vec<String>,
}

/// Response after marking songs for deletion
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct MarkForDeletionResponse {
    pub success: bool,
    pub marked_count: i32,
    pub message: String,
}

/// Request to restore songs from recycle bin
#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RestoreSongsRequest {
    /// List of song IDs to restore
    pub song_ids: Vec<String>,
}

/// Response after restoring songs
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RestoreSongsResponse {
    pub success: bool,
    pub restored_count: i32,
    pub message: String,
}

/// Song in the recycle bin
#[derive(Serialize, TS, sea_orm::FromQueryResult)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RecycleBinSong {
    pub id: String,
    pub title: String,
    pub artist_name: String,
    pub album_name: Option<String>,
    #[ts(type = "number")]
    pub duration: i64,
    pub file_path: String,
    #[ts(type = "number")]
    pub file_size: i64,
    pub cover_art_hash: Option<String>,
    pub marked_for_deletion_at: DateTime<Utc>,
    /// Days remaining before auto-deletion
    #[sea_orm(skip)]
    #[ts(type = "number")]
    pub days_remaining: i32,
}

/// Query params for recycle bin list
#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RecycleBinParams {
    /// Optional offset for pagination
    #[ts(type = "number | undefined")]
    pub offset: Option<i64>,
    /// Optional limit for pagination (default: 100)
    #[ts(type = "number | undefined")]
    pub limit: Option<i64>,
}

/// Response listing songs in recycle bin
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RecycleBinResponse {
    pub songs: Vec<RecycleBinSong>,
    #[ts(type = "number")]
    pub total_count: i64,
}

/// Response after permanently deleting songs
#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PermanentDeleteResponse {
    pub success: bool,
    pub deleted_count: i32,
    pub message: String,
    /// List of errors if any files failed to delete
    pub errors: Vec<String>,
}

/// Request to permanently delete specific songs
#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PermanentDeleteRequest {
    /// List of song IDs to permanently delete
    pub song_ids: Vec<String>,
}

const RETENTION_DAYS: i64 = 30;

/// Mark songs for deletion (soft delete)
/// POST /api/recycle-bin/mark
pub async fn mark_for_deletion(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<MarkForDeletionRequest>,
) -> FerrotuneApiResult<Json<MarkForDeletionResponse>> {
    require_admin(&user)?;

    if request.song_ids.is_empty() {
        return Err(Error::InvalidRequest("No song IDs provided".to_string()).into());
    }

    let marked_count = crate::db::repo::recycle_bin::set_marked(
        &state.database,
        &request.song_ids,
        Some(Utc::now()),
    )
    .await?;
    Ok(Json(MarkForDeletionResponse {
        success: true,
        marked_count,
        message: format!(
            "Marked {} song{} for deletion",
            marked_count,
            if marked_count == 1 { "" } else { "s" }
        ),
    }))
}

/// Restore songs from recycle bin
/// POST /api/recycle-bin/restore
pub async fn restore_songs(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<RestoreSongsRequest>,
) -> FerrotuneApiResult<Json<RestoreSongsResponse>> {
    require_admin(&user)?;

    if request.song_ids.is_empty() {
        return Err(Error::InvalidRequest("No song IDs provided".to_string()).into());
    }

    let restored_count =
        crate::db::repo::recycle_bin::set_marked(&state.database, &request.song_ids, None).await?;
    Ok(Json(RestoreSongsResponse {
        success: true,
        restored_count,
        message: format!(
            "Restored {} song{}",
            restored_count,
            if restored_count == 1 { "" } else { "s" }
        ),
    }))
}

/// List songs in recycle bin
/// GET /api/recycle-bin
pub async fn list_recycle_bin(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<RecycleBinParams>,
) -> FerrotuneApiResult<Json<RecycleBinResponse>> {
    require_admin(&user)?;

    let limit = params.limit.unwrap_or(100).min(500);
    let offset = params.offset.unwrap_or(0);

    // Get total count + songs
    let total_count =
        crate::db::repo::recycle_bin::count_marked_for_deletion(&state.database).await?;
    let songs = crate::db::repo::recycle_bin::list_marked_for_deletion::<RecycleBinSong>(
        &state.database,
        limit,
        offset,
    )
    .await?;

    // Calculate days remaining for each song
    let now = Utc::now();
    let songs_with_days: Vec<RecycleBinSong> = songs
        .into_iter()
        .map(|mut song| {
            let deletion_date = song.marked_for_deletion_at + Duration::days(RETENTION_DAYS);
            let remaining = (deletion_date - now).num_days();
            song.days_remaining = remaining.max(0) as i32;
            song
        })
        .collect();

    Ok(Json(RecycleBinResponse {
        songs: songs_with_days,
        total_count,
    }))
}

/// A same-directory rename is reversible until commit. On rollback or task
/// cancellation, restore without overwriting a replacement at the old name.
struct StagedFile {
    original: std::path::PathBuf,
    pending: Option<std::path::PathBuf>,
}

impl StagedFile {
    fn stage(folder: &str, relative: &str) -> crate::error::Result<Self> {
        use std::path::{Component, Path};
        let invalid = || Error::InvalidRequest("Invalid recycle bin file path".into());
        let rel = Path::new(relative);
        if rel.file_name().is_none() || !rel.components().all(|c| matches!(c, Component::Normal(_)))
        {
            return Err(invalid());
        }
        let root = Path::new(folder).canonicalize()?;
        let original = root.join(rel);
        let mut file = Self {
            original,
            pending: None,
        };
        match file.original.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(file),
            Err(e) => return Err(e.into()),
            Ok(meta) if !meta.is_file() => return Err(invalid()),
            Ok(_) => {}
        }
        if !file.original.canonicalize()?.starts_with(&root) {
            return Err(invalid());
        }
        let pending = file
            .original
            .with_file_name(format!(".ferrotune-delete-{}", uuid::Uuid::new_v4()));
        std::fs::rename(&file.original, &pending)?;
        file.pending = Some(pending);
        Ok(file)
    }
}
impl Drop for StagedFile {
    fn drop(&mut self) {
        if let Some(path) = &self.pending {
            if let Err(e) =
                std::fs::hard_link(path, &self.original).and_then(|_| std::fs::remove_file(path))
            {
                tracing::error!(?path,original=?self.original,%e,"Could not restore file after failed recycle-bin deletion");
            }
        }
    }
}

async fn purge_one(
    db: &crate::db::Database,
    id: &str,
    cutoff: Option<DateTime<Utc>>,
) -> crate::error::Result<Option<std::path::PathBuf>> {
    use sea_orm::TransactionTrait;
    let tx = db.conn().begin().await?;
    let row = crate::db::repo::recycle_bin::get_song_for_permanent_delete(&tx, cutoff, id)
        .await?
        .ok_or_else(|| Error::InvalidRequest("Song is no longer eligible for deletion".into()))?;
    if !crate::db::repo::songs::delete_song_in(&tx, id).await? {
        return Err(Error::NotFound("Song not found".into()));
    }
    let mut staged = StagedFile::stage(&row.folder_path, &row.file_path)?;
    tx.commit().await?;
    Ok(staged.pending.take())
}

/// Internal helper to delete songs - returns the response data
async fn delete_songs_internal(
    state: &AppState,
    song_ids: &[String],
    cutoff: Option<DateTime<Utc>>,
) -> PermanentDeleteResponse {
    let mut deleted_count = 0;
    let mut errors: Vec<String> = Vec::new();

    for song_id in song_ids {
        match purge_one(&state.database, song_id, cutoff).await {
            Ok(staged) => {
                deleted_count += 1;
                if let Some(path) = staged {
                    if let Err(e) = std::fs::remove_file(&path) {
                        tracing::error!(?path, %e,"Failed to unlink committed recycle-bin file");
                        errors.push(format!(
                            "Song {song_id} removed from index, staged file cleanup failed: {e}"
                        ));
                    }
                }
            }
            Err(e) => errors.push(format!("Failed to delete {song_id}: {e}")),
        }
    }

    let message = if errors.is_empty() {
        format!(
            "Permanently deleted {} file{}",
            deleted_count,
            if deleted_count == 1 { "" } else { "s" }
        )
    } else {
        format!(
            "Deleted {} file{}, {} error{}",
            deleted_count,
            if deleted_count == 1 { "" } else { "s" },
            errors.len(),
            if errors.len() == 1 { "" } else { "s" }
        )
    };

    PermanentDeleteResponse {
        success: errors.is_empty(),
        deleted_count,
        message,
        errors,
    }
}

/// Permanently delete songs (from database and disk)
/// POST /api/recycle-bin/delete-permanently
pub async fn delete_permanently(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<PermanentDeleteRequest>,
) -> FerrotuneApiResult<Json<PermanentDeleteResponse>> {
    require_admin(&user)?;

    // Check if file deletion is enabled
    if !super::server_config::is_file_deletion_enabled(&state).await {
        return Err(Error::Forbidden(
            "File deletion is disabled. Enable 'Allow file deletion' in server settings."
                .to_string(),
        )
        .into());
    }

    if request.song_ids.is_empty() {
        return Err(Error::InvalidRequest("No song IDs provided".to_string()).into());
    }

    let response = delete_songs_internal(&state, &request.song_ids, None).await;
    Ok(Json(response))
}

/// Empty the recycle bin - delete all songs marked for deletion
/// POST /api/recycle-bin/empty
pub async fn empty_recycle_bin(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> FerrotuneApiResult<Json<PermanentDeleteResponse>> {
    require_admin(&user)?;

    // Check if file deletion is enabled
    if !super::server_config::is_file_deletion_enabled(&state).await {
        return Err(Error::Forbidden(
            "File deletion is disabled. Enable 'Allow file deletion' in server settings."
                .to_string(),
        )
        .into());
    }

    // Get all songs in recycle bin
    let ids = crate::db::repo::recycle_bin::list_all_marked_ids(&state.database).await?;

    if ids.is_empty() {
        return Ok(Json(PermanentDeleteResponse {
            success: true,
            deleted_count: 0,
            message: "Recycle bin is already empty".to_string(),
            errors: vec![],
        }));
    }

    let response = delete_songs_internal(&state, &ids, None).await;
    Ok(Json(response))
}

/// Purge expired songs (older than 30 days) - called periodically or on startup
/// POST /api/recycle-bin/purge-expired
pub async fn purge_expired(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
) -> FerrotuneApiResult<Json<PermanentDeleteResponse>> {
    require_admin(&user)?;

    // Check if file deletion is enabled
    if !super::server_config::is_file_deletion_enabled(&state).await {
        return Err(Error::Forbidden(
            "File deletion is disabled. Enable 'Allow file deletion' in server settings."
                .to_string(),
        )
        .into());
    }

    let cutoff = Utc::now() - Duration::days(RETENTION_DAYS);

    // Get all expired songs
    let ids =
        crate::db::repo::recycle_bin::list_expired_marked_ids(&state.database, cutoff).await?;

    if ids.is_empty() {
        return Ok(Json(PermanentDeleteResponse {
            success: true,
            deleted_count: 0,
            message: "No expired songs to purge".to_string(),
            errors: vec![],
        }));
    }

    tracing::info!("Purging {} expired songs from recycle bin", ids.len());

    let response = delete_songs_internal(&state, &ids, Some(cutoff)).await;
    Ok(Json(response))
}

#[cfg(test)]
mod tests {
    use super::StagedFile;
    #[test]
    fn rollback_restores_staged_audio_and_rejects_parent_paths() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let song = dir.join("song.mp3");
        std::fs::write(&song, b"audio").unwrap();
        let root = dir.to_str().unwrap();
        assert!(StagedFile::stage(root, "../song.mp3").is_err());
        let staged = StagedFile::stage(root, "song.mp3").unwrap();
        assert!(!song.exists());
        drop(staged);
        assert_eq!(std::fs::read(&song).unwrap(), b"audio");
        std::fs::remove_dir_all(dir).unwrap();
    }
}

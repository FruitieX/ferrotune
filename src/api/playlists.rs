//! Playlist API contracts and domain endpoints.

use crate::api::auth::FerrotuneAuthenticatedUser;
use crate::api::common::models::SongPlayStats;
use crate::api::common::sort_fields::{PlaylistsSortField, SortField};
use crate::api::common::starring::{get_ratings_map, get_starred_map};
use crate::api::common::utils::{format_datetime_iso, format_datetime_iso_ms};
use crate::api::inline_thumbnails::{get_song_thumbnails_base64, InlineImagesParam};
use crate::api::query::QsQuery;
use crate::api::AppState;
use crate::db::models::ItemType;
use crate::db::repo::playlists as playlists_repo;
use crate::db::Database;
use crate::error::{Error, FerrotuneApiResult};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use chrono::Utc;
use sea_orm::ExprTrait;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use ts_rs::TS;
use uuid::Uuid;

mod browsing;
pub use browsing::*;
mod folders;
pub use folders::*;
mod mutations;
pub use mutations::*;
mod sharing;
pub use sharing::*;

/// A playlist folder in the response.
#[derive(Debug, Serialize, sea_orm::FromQueryResult, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistFolderResponse {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    #[ts(type = "number")]
    pub position: i64,
    pub created_at: String,
    /// Whether this folder has custom cover art
    pub has_cover_art: bool,
}

/// A playlist in the folder response.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistInFolder {
    pub id: String,
    pub name: String,
    pub comment: Option<String>,
    pub folder_id: Option<String>,
    pub owner: String,
    pub public: bool,
    #[ts(type = "number")]
    pub position: i64,
    #[ts(type = "number")]
    pub song_count: i64,
    /// Total duration of all songs in the playlist (seconds)
    #[ts(type = "number")]
    pub duration: i64,
    /// Whether this playlist was shared with the current user
    #[serde(default)]
    pub shared_with_me: bool,
    /// Whether the current user can edit this shared playlist
    #[serde(default)]
    pub can_edit: bool,
    pub created: String,
    pub changed: String,
    pub cover_art: Option<String>,
}

/// Response containing all folders and playlists.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistFoldersResponse {
    pub folders: Vec<PlaylistFolderResponse>,
    pub playlists: Vec<PlaylistInFolder>,
}

async fn username_for_user(database: &Database, user_id: i64) -> crate::error::Result<String> {
    playlists_repo::username_for_user(database, user_id)
        .await?
        .ok_or_else(|| Error::NotFound(format!("user {} not found", user_id)))
}

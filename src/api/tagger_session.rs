//! Tagger Session API endpoints - Database-backed session storage
//!
//! This module provides endpoints for persisting tagger session state
//! in the database instead of preferences.

use crate::api::auth::FerrotuneAuthenticatedUser;
use crate::api::AppState;
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    Json,
};
use chrono::{DateTime, Utc};
use sea_orm::Value;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::fs;
use tokio::io::AsyncWriteExt;
use ts_rs::TS;

use super::tagger::resolve_path_within_music_folder;
use super::ErrorResponse;

use crate::error::{Error, FerrotuneApiResult};

use crate::api::common::fs_utils::move_file_cross_fs;
use crate::db::repo::tagger_session::{
    CoverArtStateUpsert, LibraryPendingEditUpsert, PendingEditMergeState, PendingEditRow,
    PendingEditUpsert, ScriptInsert, TrackCleanupInfo,
};
mod persistence;
pub use persistence::*;
mod staging;
pub use staging::*;
mod save;
pub use save::*;
// =============================================================================
// Default Tagger Scripts (embedded at compile time)
// =============================================================================

/// Default rename script: AlbumArtist/Album/Artist - Title
pub const DEFAULT_SCRIPT_RENAME_ARTIST_TITLE: &str =
    include_str!("../../scripts/tagger/rename_albumartist_album_artist_title.js");

/// Default rename script: AlbumArtist/Album/NN - Title (Picard-style)
pub const DEFAULT_SCRIPT_RENAME_TRACKNUM_TITLE: &str =
    include_str!("../../scripts/tagger/rename_albumartist_album_tracknum_artist_title.js");

/// Default tags script: Parse Artist - Title from filename
pub const DEFAULT_SCRIPT_PARSE_ARTIST_TITLE: &str =
    include_str!("../../scripts/tagger/parse_artist_title.js");

/// Default tags script: Parse NN - Artist - Title from filename
pub const DEFAULT_SCRIPT_PARSE_TRACKNUM_ARTIST_TITLE: &str =
    include_str!("../../scripts/tagger/parse_tracknum_artist_title.js");

/// Default tags script: Trim whitespace from tags
pub const DEFAULT_SCRIPT_TRIM_WHITESPACE: &str =
    include_str!("../../scripts/tagger/trim_whitespace.js");

// =============================================================================
// Request/Response Types
// =============================================================================

/// Track entry with type information
#[derive(Debug, Serialize, Deserialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerTrackEntry {
    /// Track ID
    pub id: String,
    /// Track type: 'library' or 'staged'
    pub track_type: String,
}

/// Tagger session state from API
#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerSessionResponse {
    /// Tracks currently in the session with their types
    pub tracks: Vec<TaggerTrackEntry>,
    /// Visible column keys
    pub visible_columns: Vec<String>,
    /// Active rename script ID
    pub active_rename_script_id: Option<String>,
    /// Active tag script ID
    pub active_tag_script_id: Option<String>,
    /// Target library ID for uploaded files
    pub target_library_id: Option<String>,
    /// Whether to show library path prefix
    pub show_library_prefix: bool,
    /// Whether to show computed path
    pub show_computed_path: bool,
    /// Column widths
    #[ts(type = "Record<string, number>")]
    pub column_widths: HashMap<String, i64>,
    /// File column width
    #[ts(type = "number")]
    pub file_column_width: i64,
    /// Details panel open state
    pub details_panel_open: bool,
    /// How to handle dangerous characters: 'ignore', 'strip', or 'replace'
    pub dangerous_char_mode: String,
    /// Character to replace dangerous characters with
    pub dangerous_char_replacement: String,
}

/// Request to update session settings
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct UpdateTaggerSessionRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub visible_columns: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_rename_script_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_tag_script_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_library_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_library_prefix: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub show_computed_path: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(type = "Record<string, number> | null")]
    pub column_widths: Option<HashMap<String, i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(type = "number | undefined")]
    pub file_column_width: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details_panel_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dangerous_char_mode: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dangerous_char_replacement: Option<String>,
}

/// Request to set session tracks
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SetTaggerTracksRequest {
    /// Tracks to set with their types (replaces existing)
    pub tracks: Vec<TaggerTrackEntry>,
}

/// Pending edit for a track
#[derive(Debug, Serialize, Deserialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerPendingEditData {
    /// Edited tags
    pub edited_tags: HashMap<String, String>,
    /// Computed path from rename script
    pub computed_path: Option<String>,
    /// Whether cover art was removed
    pub cover_art_removed: bool,
    /// Whether this edit has cover art to fetch via GET /cover endpoint
    pub has_cover_art: bool,
    /// Whether this edit has replacement audio staged
    pub has_replacement_audio: bool,
    /// The filename of the replacement audio (UUID-based, for internal use)
    pub replacement_audio_filename: Option<String>,
    /// The original filename of the replacement audio (for display)
    pub replacement_audio_original_name: Option<String>,
}

/// Pending edit data without cover art (for update requests where cover is uploaded separately)
#[derive(Debug, Serialize, Deserialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct UpdatePendingEditRequest {
    /// Edited tags
    pub edited_tags: HashMap<String, String>,
    /// Computed path from rename script
    pub computed_path: Option<String>,
    /// Whether cover art was removed (use DELETE /cover endpoint to remove)
    #[serde(default)]
    pub cover_art_removed: bool,
}

/// Response for pending edits
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerPendingEditsResponse {
    /// Map of track_id -> pending edit data
    pub edits: HashMap<String, TaggerPendingEditData>,
}

/// Request to add tracks to session
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct AddTracksRequest {
    /// Tracks to add with their types
    pub tracks: Vec<TaggerTrackEntry>,
}

/// Request to remove tracks from session
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RemoveTracksRequest {
    /// Track IDs to remove
    pub track_ids: Vec<String>,
}

/// Cover art upload response
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct CoverArtUploadResponse {
    /// Whether the upload was successful
    pub success: bool,
}

/// Script from the API
#[derive(Debug, Serialize, Deserialize, TS, Clone)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerScriptData {
    pub id: String,
    pub name: String,
    /// 'rename' or 'tags'
    #[serde(rename = "type")]
    pub script_type: String,
    pub script: String,
}

/// Response for scripts list
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TaggerScriptsResponse {
    pub scripts: Vec<TaggerScriptData>,
}

/// Request to create/update a script
#[allow(dead_code)] // Used for TypeScript type generation
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SaveTaggerScriptRequest {
    pub id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub script_type: String,
    pub script: String,
}

/// Request to save pending edits for specific tracks
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SavePendingEditsRequest {
    /// Track IDs to save (must have pending edits)
    pub track_ids: Vec<String>,
    /// Optional path overrides for conflict resolution (track_id -> new path)
    /// Used when user resolves rename conflicts in the save dialog
    #[serde(default)]
    pub path_overrides: HashMap<String, String>,
    /// Target music folder ID for staged files (required if saving staged files)
    #[ts(type = "number | null")]
    pub target_music_folder_id: Option<i64>,
}

/// Response for save pending edits
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SavePendingEditsResponse {
    /// Whether all saves were successful
    pub success: bool,
    /// Number of tracks successfully saved
    pub saved_count: i32,
    /// Errors for individual tracks
    pub errors: Vec<SessionSaveError>,
    /// Whether a library rescan is recommended (if key tags changed)
    pub rescan_recommended: bool,
    /// New relative paths for staged files that were saved to library (for rescanning)
    pub new_song_paths: Vec<String>,
}

/// Progress event for streaming save endpoint
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SaveProgressEvent {
    /// Event type: 'progress' or 'complete'
    #[serde(rename = "type")]
    pub event_type: String,
    /// Current track index (0-based)
    pub current: i32,
    /// Total number of tracks
    pub total: i32,
    /// Track ID being processed
    #[serde(skip_serializing_if = "Option::is_none")]
    pub track_id: Option<String>,
    /// Error for current track (if any)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Final response (only present on 'complete' event)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<SavePendingEditsResponse>,
}

/// Error for a single track save
/// Error for a single track save (in tagger session save operation)
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SessionSaveError {
    pub track_id: String,
    pub error: String,
}

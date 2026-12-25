//! Server-side playback queue management for Ferrotune Admin API.
//!
//! This module provides endpoints for managing play queues server-side:
//! - Queue creation from various sources (album, artist, playlist, library, etc.)
//! - Paginated queue fetching for virtualized rendering
//! - Queue modifications (add, remove, move)
//! - Shuffle toggle with server-side shuffle state
//! - Repeat mode management
//!
//! The queue is fully server-authoritative - the client sends play intents and
//! the server materializes and stores the queue. Shuffle indices are generated
//! and stored server-side for consistent behavior across sessions.

use crate::api::auth::FerrotuneAuthenticatedUser;
use crate::api::common::browse::song_to_response_with_stats;
use crate::api::common::models::SongResponse;
use crate::api::common::search::{search_songs_for_queue, SearchParams};
use crate::api::common::sorting;
use crate::api::common::starring::{get_ratings_map, get_starred_map};
use crate::api::inline_thumbnails::{get_song_thumbnails_base64, InlineImagesParam};
use crate::api::queue_live::{
    retain_shuffleable, shuffle_order, LiveEntry, LiveSource, ShuffleRanks, QUEUED_KEY_PREFIX,
};
use crate::api::shuffle::{play_order, ShuffleExcludes, ShuffleMode, ShuffleSettings};
use crate::api::smart_playlists::get_smart_playlist_songs_by_id;
use crate::api::{AppState, SessionEvent};
use crate::db::models::{
    ItemType, PlayQueue, PlayQueueUpNext, QueueEntryWithSong, QueueSourceType, RepeatMode, Song,
};
use crate::db::repo;
use crate::db::repo::queue_undo::After;
use crate::error::{Error, FerrotuneApiError, FerrotuneApiResult};
use axum::{
    extract::{Path, Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use ts_rs::TS;
pub(super) mod tools;

mod autoplay;
mod commands;
mod live_moves;
mod materialization;
use live_moves::LiveMoves;
mod reorder;
mod shuffling;
use shuffling::{shuffle_live, shuffle_stored};
mod window;

pub use autoplay::*;
pub use commands::*;
pub use materialization::*;
pub use reorder::*;
pub use window::*;

// ============================================================================
// Request/Response Types
// ============================================================================

/// Request to start a new queue from a source
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct StartQueueRequest {
    /// Include recommendations if this window reaches the end of the queue.
    #[serde(default)]
    #[ts(optional)]
    pub include_autoplay: Option<bool>,
    /// Playback session ID (required for multi-session support)
    pub session_id: Option<String>,
    /// Type of source (library, album, artist, playlist, genre, favorites, etc.)
    pub source_type: String,
    /// ID of the source (album ID, artist ID, playlist ID, genre name, etc.)
    pub source_id: Option<String>,
    /// Display name of the source
    pub source_name: Option<String>,
    /// Index of the song to start playing (0-based, in the original order)
    #[serde(default)]
    #[ts(type = "number")]
    pub start_index: usize,
    /// ID of the song the client intends to play (for verification against index)
    /// If the song at start_index doesn't match this ID, the server will find the
    /// correct index for this song in the materialized queue. This handles cases
    /// where songs are duplicated (e.g., in playlists) or the list changed.
    pub start_song_id: Option<String>,
    /// Whether to enable shuffle when starting
    #[serde(default)]
    pub shuffle: bool,
    /// Repeat mode (off, all, one)
    #[serde(default)]
    pub repeat_mode: Option<String>,
    /// Optional filters to apply (JSON object)
    #[ts(type = "Record<string, unknown> | null")]
    pub filters: Option<serde_json::Value>,
    /// Optional sort criteria (JSON object)
    #[ts(type = "Record<string, unknown> | null")]
    pub sort: Option<serde_json::Value>,
    /// Optional explicit song IDs (for search results, history, or custom queues)
    /// When provided, these songs are used instead of materializing from source_type
    pub song_ids: Option<Vec<String>>,
    /// Multiple sources to concatenate. The first occurrence of each song wins.
    #[serde(default)]
    pub sources: Vec<QueueSourceRequest>,
    /// Whether to include inline cover art thumbnails (small or medium)
    pub inline_images: Option<String>,
    /// Client ID of the requesting client (used for auto-claiming ownership)
    pub client_id: Option<String>,
    /// Client name of the requesting client (used for auto-claiming ownership)
    pub client_name: Option<String>,
    /// When true, the server broadcasts QueueUpdated instead of QueueChanged,
    /// so other clients update their queue UI without restarting playback.
    /// Used when the queue is swapped but the current song should keep playing
    /// (e.g., starting song radio for the currently playing song).
    #[serde(default)]
    pub keep_playing: bool,
}

/// A queue source used by batch collection actions.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueSourceRequest {
    pub source_type: String,
    pub source_id: Option<String>,
    /// Filters to apply when materializing this source, like a queue start's
    /// `filters` (e.g. a view's text filter).
    #[serde(default)]
    #[ts(optional, type = "Record<string, unknown>")]
    pub filters: Option<serde_json::Value>,
    /// Sort to apply when materializing this source.
    #[serde(default)]
    #[ts(optional, type = "Record<string, unknown>")]
    pub sort: Option<serde_json::Value>,
}

/// Response after starting a queue
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct StartQueueResponse {
    /// Single-use recovery token for a destructive edit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_token: Option<String>,
    /// Total number of songs in the queue (source list + up next)
    pub total_count: usize,
    /// Current index in the queue (display order, shuffle-aware)
    pub current_index: usize,
    /// Number of upcoming "up next" songs
    pub up_next_count: usize,
    /// Whether shuffle is enabled
    pub is_shuffled: bool,
    /// Repeat mode
    pub repeat_mode: String,
    /// Queue source information
    pub source: QueueSourceInfo,
    /// Initial window of songs around the current position
    pub window: QueueWindow,
}

/// A window of songs in the queue
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueWindow {
    /// Offset of this window in the queue
    pub offset: usize,
    /// Songs in this window
    pub songs: Vec<QueueSongEntry>,
    /// Suggestions follow the final page without occupying editable positions.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub autoplay: Option<Vec<SongResponse>>,
}

/// A song entry in the queue with its position info
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueSongEntry {
    /// Unique identifier for this queue entry (allows same song multiple times)
    pub entry_id: String,
    /// Original playlist entry_id when queue was materialized from a playlist
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_entry_id: Option<String>,
    /// Position in the queue (display order, accounts for shuffle)
    pub position: usize,
    /// `upNext` for songs in up next (queued by the user, not played yet),
    /// `source` for rows of the source list. Up-next songs that start playing
    /// become `source` rows.
    pub origin: String,
    /// The song data
    #[ts(type = "import('../types').Song")]
    pub song: SongResponse,
}

/// Response for getting the queue state
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct GetQueueResponse {
    /// Total number of songs in the queue (source list + up next)
    pub total_count: usize,
    /// Number of upcoming "up next" songs
    pub up_next_count: usize,
    /// Current index in the queue (display order, shuffle-aware)
    pub current_index: usize,
    /// Where this play-through started: entries from here up to
    /// `current_index` were played, the ones before it never were (a playlist
    /// started halfway). Shuffling starts a new play-through.
    pub history_start: usize,
    /// Current playback position in milliseconds
    #[ts(type = "number")]
    pub position_ms: i64,
    /// Whether shuffle is enabled
    pub is_shuffled: bool,
    /// Repeat mode
    pub repeat_mode: String,
    /// Queue source info
    pub source: QueueSourceInfo,
    /// Requested window of songs
    pub window: QueueWindow,
    /// Optimistic concurrency version — incremented on each queue mutation.
    /// Used by native clients to skip redundant invalidations when both SSE
    /// and explicit invalidation arrive for the same version.
    #[ts(type = "number")]
    pub version: i64,
}

/// Queue source information
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueSourceInfo {
    /// Type of source
    #[serde(rename = "type")]
    pub source_type: String,
    /// Source ID
    pub id: Option<String>,
    /// Source display name
    pub name: Option<String>,
    /// Filters applied when the queue was created (JSON object)
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(type = "Record<string, unknown> | null")]
    pub filters: Option<serde_json::Value>,
    /// Sort configuration applied when the queue was created (JSON object with field/direction)
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(type = "{ field: string; direction: string } | null")]
    pub sort: Option<serde_json::Value>,
    /// Unique identifier for this queue instance (UUID, generated on each queue start)
    pub instance_id: String,
}

impl QueueSourceInfo {
    fn from_queue(queue: &PlayQueue) -> Self {
        Self {
            source_type: queue.source_type.clone(),
            id: queue.source_id.clone(),
            name: queue.source_name.clone(),
            filters: queue
                .filters_json
                .as_ref()
                .and_then(|s| serde_json::from_str(s).ok()),
            sort: queue
                .sort_json
                .as_ref()
                .and_then(|s| serde_json::from_str(s).ok()),
            instance_id: queue.instance_id.clone().unwrap_or_default(),
        }
    }

    fn empty() -> Self {
        Self {
            source_type: "other".to_string(),
            id: None,
            name: None,
            filters: None,
            sort: None,
            instance_id: String::new(),
        }
    }
}

/// Query parameters for paginated queue fetch
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuePaginationParams {
    /// Include recommendations if this window reaches the end of the queue.
    #[serde(default)]
    pub include_autoplay: Option<bool>,
    /// Playback session ID
    pub session_id: Option<String>,
    /// Offset into the queue (0-based)
    #[serde(default)]
    pub offset: Option<usize>,
    /// Maximum number of songs to return
    #[serde(default)]
    pub limit: Option<usize>,
    /// Size of inline thumbnails: "small", "medium", or empty (no inline images)
    #[serde(default, flatten)]
    pub inline_images: InlineImagesParam,
}

/// Query parameters for current window fetch
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurrentWindowParams {
    /// Include recommendations if this window reaches the end of the queue.
    #[serde(default)]
    pub include_autoplay: Option<bool>,
    /// Playback session ID
    pub session_id: Option<String>,
    /// Number of songs to fetch before and after current position
    #[serde(default)]
    pub radius: Option<usize>,
    /// Size of inline thumbnails: "small", "medium", or empty (no inline images)
    #[serde(default, flatten)]
    pub inline_images: InlineImagesParam,
}

/// Request to add songs to the queue
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct AddToQueueRequest {
    /// Playback session ID
    pub session_id: Option<String>,
    /// Song IDs to add (either this OR sourceType+sourceId)
    #[serde(default)]
    pub song_ids: Vec<String>,
    /// Position in display order: "next" (after current), "end", or a number
    #[ts(type = "\"next\" | \"end\" | number")]
    pub position: AddPosition,
    /// Legacy client-provided current index. Kept for wire compatibility;
    /// up-next insertion no longer needs it.
    #[allow(dead_code)]
    pub current_index: Option<usize>,
    /// Source type for server-side materialization (e.g., "directory")
    pub source_type: Option<String>,
    /// Source ID for materialization (e.g., directory ID)
    pub source_id: Option<String>,
    /// Multiple sources to concatenate. The first occurrence of each song wins.
    #[serde(default)]
    pub sources: Vec<QueueSourceRequest>,
}

/// Position for adding songs
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum AddPosition {
    Named(String),
    Index(usize),
}

/// Request to move a song in the queue
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveInQueueRequest {
    /// Playback session ID
    pub session_id: Option<String>,
    /// Position to move from
    pub from_position: usize,
    /// Position to move to
    pub to_position: usize,
}

/// Request to toggle shuffle
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShuffleRequest {
    /// Playback session ID
    pub session_id: Option<String>,
    /// Whether to enable shuffle
    pub enabled: bool,
    /// The player's latest seek position, saved atomically with the new order.
    pub position_ms: Option<i64>,
}

/// Request to update current position
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePositionRequest {
    /// Playback session ID
    pub session_id: Option<String>,
    /// Client ID of the audio owner applying this position update
    pub client_id: Option<String>,
    /// New current index
    pub current_index: usize,
    /// Playback position in milliseconds
    #[serde(default)]
    pub position_ms: i64,
    /// When true, generate new shuffle indices (used for repeat-all wrap-around)
    #[serde(default)]
    pub reshuffle: bool,
}

/// Request to update repeat mode
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepeatModeRequest {
    /// Playback session ID
    pub session_id: Option<String>,
    /// Repeat mode (off, all, one)
    pub mode: String,
}

/// Generic success response
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct QueueSuccessResponse {
    /// Single-use recovery token for a destructive edit.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub undo_token: Option<String>,
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_index: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_count: Option<usize>,
    /// Number of songs added (only for add operations)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added_count: Option<usize>,
    /// Number of upcoming "up next" songs after the operation
    #[serde(skip_serializing_if = "Option::is_none")]
    pub up_next_count: Option<usize>,
}

/// Query parameters for endpoints that need session_id but don't have a request body
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionParams {
    pub session_id: Option<String>,
}

// ============================================================================
// Session-ID requirement helper
// ============================================================================

/// Maximum number of songs allowed in a single queue.
const MAX_QUEUE_SIZE: usize = 50_000;
/// All queue endpoints require a session_id.
/// Returns 400 Bad Request if missing.
fn require_session_id(session_id: Option<&str>) -> FerrotuneApiResult<&str> {
    Ok(session_id.ok_or_else(|| Error::InvalidRequest("session_id is required".to_string()))?)
}

/// Broadcast a QueueChanged event to all SSE subscribers of a session
async fn broadcast_queue_changed(state: &AppState, session_id: &str) {
    state
        .session_manager
        .broadcast(session_id, SessionEvent::QueueChanged)
        .await;
}

/// Broadcast a queue-updated event (metadata change only, no playback restart).
async fn broadcast_queue_updated(state: &AppState, session_id: &str) {
    state
        .session_manager
        .broadcast(
            session_id,
            SessionEvent::QueueUpdated {
                source_client_id: None,
            },
        )
        .await;
}

/// Broadcast that a client moved the queue position. Naming the client lets
/// it skip refetching the queue it just moved.
/// Tell sessions whose live queue plays this playlist to refetch it, after
/// the playlist's songs changed. Best effort: a client that misses it sees
/// the change on its next queue read.
pub(crate) async fn notify_live_playlist_queues(state: &AppState, playlist_id: &str) {
    match repo::queue::live_queue_sessions_for_source(
        &state.database,
        QueueSourceType::Playlist.as_str(),
        playlist_id,
    )
    .await
    {
        Ok(sessions) => {
            for session_id in sessions {
                broadcast_queue_updated(state, &session_id).await;
            }
        }
        Err(e) => tracing::warn!("Failed to find live queues of playlist {playlist_id}: {e}"),
    }
}

async fn broadcast_position_updated(state: &AppState, session_id: &str, client_id: &str) {
    state
        .session_manager
        .broadcast(
            session_id,
            SessionEvent::QueueUpdated {
                source_client_id: Some(client_id.to_string()),
            },
        )
        .await;
}

#[cfg(test)]
mod tests {
    use super::{
        drop_target, shifted_current_index_after_remove, shuffle_insert, shuffle_remove,
        QueueDisplayItem, UpNextLayout,
    };
    use crate::db::models::PlayQueueUpNext;

    #[test]
    fn shared_repeat_and_shuffle_cycles() {
        for row in crate::behavior_cases("skipNext") {
            let mode: super::RepeatMode = row["repeat"].as_str().unwrap().parse().unwrap();
            let total = row["total"].as_u64().unwrap() as usize;
            let current = row["current"].as_u64().unwrap() as usize;
            let wraps = total > 0 && current + 1 == total && mode == super::RepeatMode::All;
            assert_eq!(row["reshuffle"], wraps && row["shuffle"] == true, "{row}");
            if row["shuffle"] == true {
                let order = crate::api::shuffle::random_order(total, current, 42);
                if total > 0 {
                    assert_eq!(order[0], current);
                }
                let mut sorted = order;
                sorted.sort_unstable();
                assert_eq!(sorted, (0..total).collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn shared_queue_layout() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../tests/fixtures/queue/layout.json")).unwrap();
        for row in cases["moves"].as_array().unwrap() {
            let n = |key: &str| row[key].as_u64().unwrap() as usize;
            let (_, target) = super::move_target(n("from"), n("to"), n("current"), n("upNext"));
            let slot = match target {
                QueueDisplayItem::Source(_) => 0,
                QueueDisplayItem::UpNext(i) => i + 1,
            };
            assert_eq!(slot, n("slot"), "{row}");
        }
        for row in cases["history"].as_array().unwrap() {
            let current = row["current"].as_i64().unwrap();
            let played = row["played"].as_i64().unwrap();
            assert_eq!(
                crate::db::models::queue_history_start(current, played),
                row["start"].as_u64().unwrap() as usize,
                "{row}"
            );
        }
    }

    fn up_next(entry_id: &str) -> PlayQueueUpNext {
        PlayQueueUpNext {
            entry_id: entry_id.to_string(),
            song_id: format!("song-{entry_id}"),
            sequence: 0,
        }
    }

    #[test]
    fn empty_up_next_keeps_source_positions() {
        let layout = UpNextLayout::default();
        assert_eq!(layout.total(5), 5);
        for index in 0..5 {
            assert_eq!(
                layout.display_item_at(index, 5, 2),
                Some(QueueDisplayItem::Source(index))
            );
        }
        assert_eq!(layout.display_item_at(5, 5, 2), None);
    }

    #[test]
    fn up_next_sits_between_current_and_next_source_row() {
        let layout = UpNextLayout::new(vec![up_next("a"), up_next("b")]);
        assert_eq!(layout.total(4), 6);
        let items: Vec<_> = (0..6)
            .map(|index| layout.display_item_at(index, 4, 1).unwrap())
            .collect();
        assert_eq!(
            items,
            vec![
                QueueDisplayItem::Source(0),
                QueueDisplayItem::Source(1),
                QueueDisplayItem::UpNext(0),
                QueueDisplayItem::UpNext(1),
                QueueDisplayItem::Source(2),
                QueueDisplayItem::Source(3),
            ]
        );
    }

    // Queue without the moved row: S0 S1(current) U0 U1 S2 S3.
    #[test]
    fn drop_right_after_current_or_up_next_joins_up_next() {
        assert_eq!(drop_target(2, 1, 2), QueueDisplayItem::UpNext(0));
        assert_eq!(drop_target(3, 1, 2), QueueDisplayItem::UpNext(1));
        // Just after the last up-next song.
        assert_eq!(drop_target(4, 1, 2), QueueDisplayItem::UpNext(2));
        // Empty up next: right below the current track starts it.
        assert_eq!(drop_target(2, 1, 0), QueueDisplayItem::UpNext(0));
    }

    #[test]
    fn drop_elsewhere_becomes_a_source_row() {
        assert_eq!(drop_target(0, 1, 2), QueueDisplayItem::Source(0));
        assert_eq!(drop_target(1, 1, 2), QueueDisplayItem::Source(1));
        assert_eq!(drop_target(5, 1, 2), QueueDisplayItem::Source(3));
        assert_eq!(drop_target(6, 1, 2), QueueDisplayItem::Source(4));
        assert_eq!(drop_target(3, 1, 0), QueueDisplayItem::Source(3));
    }

    #[test]
    fn shuffle_insert_stores_rows_after_the_row_they_follow() {
        // Shuffled order of stored rows 0..4.
        let mut indices = vec![2, 0, 3, 1];
        let stored = shuffle_insert(&mut indices, 2, 2);
        // Inserted after stored row 0, so they get stored positions 1 and 2.
        assert_eq!(stored, 1);
        assert_eq!(indices, vec![4, 0, 1, 2, 5, 3]);

        let mut indices = vec![1, 0];
        assert_eq!(shuffle_insert(&mut indices, 0, 1), 0);
        assert_eq!(indices, vec![0, 2, 1]);
    }

    #[test]
    fn shuffle_remove_returns_stored_position_and_compacts() {
        let mut indices = vec![4, 0, 1, 2, 5, 3];
        assert_eq!(shuffle_remove(&mut indices, 2), Some(1));
        assert_eq!(indices, vec![3, 0, 1, 4, 2]);
        assert_eq!(shuffle_remove(&mut indices, 9), None);
    }

    #[test]
    fn remove_after_current_keeps_current_index() {
        assert_eq!(shifted_current_index_after_remove(3, 5, 7), 3);
    }

    #[test]
    fn remove_before_current_shifts_current_index_back() {
        assert_eq!(shifted_current_index_after_remove(3, 1, 7), 2);
    }

    #[test]
    fn remove_current_keeps_position_when_next_song_exists() {
        assert_eq!(shifted_current_index_after_remove(3, 3, 7), 3);
    }

    #[test]
    fn remove_current_last_song_clamps_to_new_end() {
        assert_eq!(shifted_current_index_after_remove(7, 7, 7), 6);
    }

    #[test]
    fn remove_only_song_resets_current_index() {
        assert_eq!(shifted_current_index_after_remove(0, 0, 0), 0);
    }
}

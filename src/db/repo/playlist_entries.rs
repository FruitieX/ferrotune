use crate::db::entity;
use crate::db::models::*;
use crate::db::ordering::case_insensitive_order;
use crate::db::Database;
use sea_orm::sea_query::Expr;
use sea_orm::ExprTrait;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter,
    QueryOrder, QuerySelect, QueryTrait, RelationTrait, TransactionTrait,
};
use uuid::Uuid;

use super::queue::QUEUE_ROW_BATCH;
/// Get all playlists visible to a user (their own + public playlists)
pub async fn get_playlists_for_user(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<Vec<Playlist>> {
    use entity::playlists::Column as P;
    use sea_orm::Condition;
    let name_order =
        case_insensitive_order(database.sea_backend(), (entity::playlists::Entity, P::Name));
    Ok(entity::playlists::Entity::find()
        .filter(
            Condition::any()
                .add(P::OwnerId.eq(user_id))
                .add(P::IsPublic.eq(true))
                .add(
                    P::Id.in_subquery(
                        entity::playlist_shares::Entity::find()
                            .select_only()
                            .column(entity::playlist_shares::Column::PlaylistId)
                            .filter(entity::playlist_shares::Column::SharedWithUserId.eq(user_id))
                            .into_query(),
                    ),
                ),
        )
        .order_by(name_order, sea_orm::Order::Asc)
        .into_model::<Playlist>()
        .all(database.conn())
        .await?)
}

/// Get a playlist by ID
pub async fn get_playlist_by_id(
    database: &Database,
    id: &str,
) -> crate::error::Result<Option<Playlist>> {
    Ok(entity::playlists::Entity::find_by_id(id.to_string())
        .into_model::<Playlist>()
        .one(database.conn())
        .await?)
}

/// Get songs in a playlist, ordered by position (includes play stats for sorting)
pub async fn get_playlist_songs(
    database: &Database,
    playlist_id: &str,
    user_id: i64,
) -> crate::error::Result<Vec<Song>> {
    use crate::db::repo::scrobbles::{fetch_song_play_stats_rows, PlayStatsAggregation};
    use entity::playlist_songs::Column as PS;

    let mut songs: Vec<Song> = crate::db::repo::browse::song_select(database)
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::songs::Relation::PlaylistSongs.def(),
        )
        .filter(PS::PlaylistId.eq(playlist_id))
        .order_by(PS::Position, sea_orm::Order::Asc)
        .into_model::<crate::db::models::Song>()
        .all(database.conn())
        .await?;

    let song_ids: Vec<String> = songs.iter().map(|s| s.id.clone()).collect();
    let stats = fetch_song_play_stats_rows(
        database,
        Some(user_id),
        &song_ids,
        PlayStatsAggregation::CountRows,
    )
    .await?;
    let play_starts =
        crate::db::repo::listening::fetch_song_play_starts_rows(database, Some(user_id), &song_ids)
            .await?;
    crate::db::repo::browse::apply_song_play_stats(&mut songs, stats, play_starts);
    crate::db::repo::song_likes::attach_song_likes(database, user_id, &mut songs).await?;
    crate::db::repo::listening::attach_song_listening_time(database, user_id, &mut songs).await?;
    Ok(songs)
}

/// Get songs in a playlist with their original positions (for queue materialization)
/// Returns tuples of (position, entry_id, song) where position is the original playlist position
/// and entry_id is the stable playlist entry identifier.
/// This is needed to correctly map start_index when playlists have missing entries,
/// and to track the original playlist entry for "now playing" indicators.
pub async fn get_playlist_songs_with_positions(
    database: &Database,
    playlist_id: &str,
    user_id: i64,
) -> crate::error::Result<Vec<(i64, String, Song)>> {
    use crate::db::repo::scrobbles::{fetch_song_play_stats_rows, PlayStatsAggregation};
    use entity::playlist_songs::Column as PS;

    #[derive(sea_orm::FromQueryResult)]
    struct PlaylistSongRow {
        #[sea_orm(nested)]
        song: Song,
        position: i64,
        playlist_entry_id: Option<String>,
    }

    let rows: Vec<PlaylistSongRow> = crate::db::repo::browse::song_select(database)
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::songs::Relation::PlaylistSongs.def(),
        )
        .column_as(PS::Position, "position")
        .column_as(PS::EntryId, "playlist_entry_id")
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(entity::songs::Column::Id.is_not_null())
        .order_by(PS::Position, sea_orm::Order::Asc)
        .into_model::<PlaylistSongRow>()
        .all(database.conn())
        .await?;

    let mut songs: Vec<Song> = rows.iter().map(|r| r.song.clone()).collect();
    let song_ids: Vec<String> = songs.iter().map(|s| s.id.clone()).collect();
    let stats = fetch_song_play_stats_rows(
        database,
        Some(user_id),
        &song_ids,
        PlayStatsAggregation::SumPlayCount,
    )
    .await?;
    let play_starts =
        crate::db::repo::listening::fetch_song_play_starts_rows(database, Some(user_id), &song_ids)
            .await?;
    crate::db::repo::browse::apply_song_play_stats(&mut songs, stats, play_starts);
    crate::db::repo::song_likes::attach_song_likes(database, user_id, &mut songs).await?;
    crate::db::repo::listening::attach_song_listening_time(database, user_id, &mut songs).await?;

    Ok(rows
        .into_iter()
        .zip(songs)
        .map(|(r, s)| (r.position, r.playlist_entry_id.unwrap_or_default(), s))
        .collect())
}

/// Get unique album IDs from the first N songs in a playlist (for cover art)
pub async fn get_playlist_album_ids(
    database: &Database,
    playlist_id: &str,
    limit: i32,
) -> crate::error::Result<Vec<String>> {
    use entity::playlist_songs::Column as PS;

    let rows: Vec<(Option<String>,)> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(entity::songs::Column::AlbumId)
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::playlist_songs::Relation::Songs.def(),
        )
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(entity::songs::Column::AlbumId.is_not_null())
        .order_by(PS::Position, sea_orm::Order::Asc)
        .into_tuple()
        .all(database.conn())
        .await?;

    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for (album_id,) in rows {
        if let Some(id) = album_id {
            if seen.insert(id.clone()) {
                result.push(id);
                if result.len() >= limit as usize {
                    break;
                }
            }
        }
    }
    Ok(result)
}

/// Create a new playlist
pub async fn create_playlist(
    database: &Database,
    id: &str,
    name: &str,
    owner_id: i64,
    comment: Option<&str>,
    is_public: bool,
    folder_id: Option<&str>,
) -> crate::error::Result<()> {
    create_playlist_with_entries(
        database,
        playlist_model(id, name, owner_id, comment, is_public, folder_id),
        &[],
    )
    .await
}

pub(crate) async fn create_playlist_with_entries(
    database: &Database,
    playlist: entity::playlists::ActiveModel,
    entries: &[PlaylistEntry],
) -> crate::error::Result<()> {
    let tx = database.conn().begin().await?;
    let created = playlist.insert(&tx).await?;
    append(&tx, &created.id, entries).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) fn playlist_model(
    id: &str,
    name: &str,
    owner_id: i64,
    comment: Option<&str>,
    is_public: bool,
    folder_id: Option<&str>,
) -> entity::playlists::ActiveModel {
    let now = chrono::Utc::now().fixed_offset();
    entity::playlists::ActiveModel {
        id: Set(id.to_string()),
        name: Set(name.to_string()),
        comment: Set(comment.map(|s| s.to_string())),
        owner_id: Set(owner_id),
        is_public: Set(is_public),
        folder_id: Set(folder_id.map(|s| s.to_string())),
        song_count: Set(0),
        duration: Set(0),
        created_at: Set(now),
        updated_at: Set(now),
        position: Set(0),
        last_played_at: Set(None),
    }
}

/// Save an ordered snapshot atomically. Repeated songs get independent entry IDs.
pub(crate) async fn create_queue_playlist(
    database: &Database,
    owner: i64,
    name: &str,
    ids: &[String],
    duration: i64,
) -> crate::error::Result<String> {
    let id = format!("pl-{}", Uuid::new_v4());
    let mut playlist = playlist_model(&id, name, owner, None, false, None);
    playlist.song_count = Set(ids.len() as i64);
    playlist.duration = Set(duration);
    let tx = database.conn().begin().await?;
    playlist.insert(&tx).await?;
    let now = chrono::Utc::now().fixed_offset();
    for (batch, chunk) in ids.chunks(QUEUE_ROW_BATCH).enumerate() {
        let entries =
            chunk
                .iter()
                .enumerate()
                .map(|(i, song)| entity::playlist_songs::ActiveModel {
                    playlist_id: Set(id.clone()),
                    song_id: Set(Some(song.clone())),
                    position: Set((batch * QUEUE_ROW_BATCH + i) as i64),
                    added_at: Set(now),
                    entry_id: Set(Some(Uuid::new_v4().to_string())),
                    ..Default::default()
                });
        entity::playlist_songs::Entity::insert_many(entries)
            .exec(&tx)
            .await?;
    }
    tx.commit().await?;
    Ok(id)
}

/// Update playlist metadata
pub async fn update_playlist_metadata(
    database: &Database,
    id: &str,
    name: Option<&str>,
    comment: Option<&str>,
    is_public: Option<bool>,
) -> crate::error::Result<()> {
    use entity::playlists::Column as P;
    let mut q = entity::playlists::Entity::update_many()
        .col_expr(P::UpdatedAt, Expr::current_timestamp())
        .filter(P::Id.eq(id));
    if let Some(n) = name {
        q = q.col_expr(P::Name, Expr::value(n.to_string()));
    }
    if let Some(c) = comment {
        q = q.col_expr(P::Comment, Expr::value(c.to_string()));
    }
    if let Some(p) = is_public {
        q = q.col_expr(P::IsPublic, Expr::value(p));
    }
    q.exec(database.conn()).await?;
    Ok(())
}

/// Add songs to end of playlist
pub async fn add_songs_to_playlist(
    database: &Database,
    playlist_id: &str,
    song_ids: &[String],
) -> crate::error::Result<()> {
    let entries = song_ids
        .iter()
        .map(|id| PlaylistEntry {
            song_id: Some(id.clone()),
            missing_entry_data: None,
            missing_search_text: None,
        })
        .collect::<Vec<_>>();
    add_entries_to_playlist(database, playlist_id, &entries).await
}

/// Playlist entry that can be either a matched song or a missing entry
pub struct PlaylistEntry {
    pub song_id: Option<String>,
    pub missing_entry_data: Option<MissingEntryData>,
    /// Denormalized search text for filtering missing entries
    pub missing_search_text: Option<String>,
}

/// Add entries to end of playlist (supports both matched songs and missing entries)
pub async fn add_entries_to_playlist(
    database: &Database,
    playlist_id: &str,
    entries: &[PlaylistEntry],
) -> crate::error::Result<()> {
    if entries.is_empty() {
        return Ok(());
    }

    let tx = begin_edit(database, playlist_id).await?;
    append(&tx, playlist_id, entries).await?;
    tx.commit().await?;
    Ok(())
}

// Serialize read-modify-write edits on the parent before reading positions.
// An UPDATE takes the write lock on SQLite and a row lock on PostgreSQL.
pub(crate) async fn begin_edit(
    database: &Database,
    id: &str,
) -> crate::error::Result<sea_orm::DatabaseTransaction> {
    use entity::playlists::Column as P;
    let tx = database.conn().begin().await?;
    let changed = entity::playlists::Entity::update_many()
        .col_expr(P::UpdatedAt, Expr::current_timestamp())
        .filter(P::Id.eq(id))
        .exec(&tx)
        .await?;
    if changed.rows_affected == 0 {
        return Err(crate::error::Error::NotFound("Playlist not found".into()));
    }
    Ok(tx)
}

async fn append(
    tx: &sea_orm::DatabaseTransaction,
    playlist_id: &str,
    entries: &[PlaylistEntry],
) -> crate::error::Result<()> {
    if entries.is_empty() {
        return Ok(());
    }
    use entity::playlist_songs::Column as PS;
    let max_pos: i64 = entity::playlist_songs::Entity::find()
        .select_only()
        .expr_as(Expr::col(PS::Position).max().cast_as("BIGINT"), "max_pos")
        .filter(PS::PlaylistId.eq(playlist_id))
        .into_tuple::<Option<i64>>()
        .one(tx)
        .await?
        .flatten()
        .unwrap_or(-1);

    let now = chrono::Utc::now().fixed_offset();
    for (position, entry) in (max_pos + 1..).zip(entries) {
        let missing_json = entry
            .missing_entry_data
            .as_ref()
            .map(|data| serde_json::to_string(data).unwrap_or_default());
        let active = entity::playlist_songs::ActiveModel {
            playlist_id: Set(playlist_id.to_string()),
            song_id: Set(entry.song_id.clone()),
            position: Set(position),
            missing_entry_data: Set(missing_json),
            missing_search_text: Set(entry.missing_search_text.clone()),
            added_at: Set(now),
            entry_id: Set(Some(Uuid::new_v4().to_string())),
        };
        active.insert(tx).await?;
    }

    update_playlist_totals(tx, playlist_id).await?;
    Ok(())
}

/// Get all playlist entries including missing entries
pub async fn get_playlist_entries(
    database: &Database,
    playlist_id: &str,
) -> crate::error::Result<Vec<PlaylistSong>> {
    use entity::playlist_songs::Column as PS;
    Ok(entity::playlist_songs::Entity::find()
        .select_only()
        .columns([
            PS::PlaylistId,
            PS::SongId,
            PS::Position,
            PS::MissingEntryData,
            PS::EntryId,
        ])
        .filter(PS::PlaylistId.eq(playlist_id))
        .order_by_asc(PS::Position)
        .into_model::<PlaylistSong>()
        .all(database.conn())
        .await?)
}

/// Update a missing entry to link it to a matched song
pub async fn match_missing_entry(
    database: &Database,
    playlist_id: &str,
    position: i32,
    song_id: &str,
) -> crate::error::Result<()> {
    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;
    entity::playlist_songs::Entity::update_many()
        .col_expr(PS::SongId, Expr::value(song_id.to_string()))
        .col_expr(PS::MissingSearchText, Expr::value(Option::<String>::None))
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::Position.eq(position as i64))
        .exec(&tx)
        .await?;
    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;
    Ok(())
}

/// Unmatch a previously matched entry - sets song_id back to NULL
/// while preserving the missing_entry_data for re-matching later.
/// Also restores missing_search_text for searching.
pub async fn unmatch_entry(
    database: &Database,
    playlist_id: &str,
    position: i32,
) -> crate::error::Result<()> {
    use crate::db::models::MissingEntryData;
    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;

    let missing_json: Option<String> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(PS::MissingEntryData)
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::Position.eq(position as i64))
        .into_tuple::<Option<String>>()
        .one(&tx)
        .await?
        .flatten();

    let search_text = missing_json
        .as_ref()
        .and_then(|json| serde_json::from_str::<MissingEntryData>(json).ok())
        .map(|data| build_missing_search_text(&data));

    entity::playlist_songs::Entity::update_many()
        .col_expr(PS::SongId, Expr::value(Option::<String>::None))
        .col_expr(PS::MissingSearchText, Expr::value(search_text))
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::Position.eq(position as i64))
        .exec(&tx)
        .await?;
    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;
    Ok(())
}

fn build_missing_search_text(data: &MissingEntryData) -> String {
    let mut parts = Vec::new();
    if let Some(a) = &data.artist {
        if !a.is_empty() {
            parts.push(a.as_str());
        }
    }
    if let Some(a) = &data.album {
        if !a.is_empty() {
            parts.push(a.as_str());
        }
    }
    if let Some(t) = &data.title {
        if !t.is_empty() {
            parts.push(t.as_str());
        }
    }
    if parts.is_empty() {
        data.raw.clone()
    } else {
        parts.join(" - ")
    }
}

/// Update a missing entry to link it to a matched song, using entry_id for identification
pub async fn match_missing_entry_by_id(
    database: &Database,
    playlist_id: &str,
    entry_id: &str,
    song_id: &str,
) -> crate::error::Result<bool> {
    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;
    let result = entity::playlist_songs::Entity::update_many()
        .col_expr(PS::SongId, Expr::value(song_id.to_string()))
        .col_expr(PS::MissingSearchText, Expr::value(Option::<String>::None))
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::EntryId.eq(entry_id))
        .exec(&tx)
        .await?;

    if result.rows_affected == 0 {
        return Ok(false);
    }

    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;
    Ok(true)
}

/// Batch match multiple missing entries to songs
/// Returns the number of successfully matched entries
pub async fn batch_match_entries(
    database: &Database,
    playlist_id: &str,
    matches: &[(String, String)], // Vec of (entry_id, song_id)
) -> crate::error::Result<usize> {
    if matches.is_empty() {
        return Ok(0);
    }

    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;
    let mut success_count = 0;
    for (entry_id, song_id) in matches {
        let result = entity::playlist_songs::Entity::update_many()
            .col_expr(PS::SongId, Expr::value(song_id.clone()))
            .col_expr(PS::MissingSearchText, Expr::value(Option::<String>::None))
            .filter(PS::PlaylistId.eq(playlist_id))
            .filter(PS::EntryId.eq(entry_id.clone()))
            .exec(&tx)
            .await?;
        if result.rows_affected > 0 {
            success_count += 1;
        }
    }

    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;
    Ok(success_count)
}

/// Unmatch a previously matched entry by entry_id - sets song_id back to NULL
/// while preserving the missing_entry_data for re-matching later.
/// Also restores missing_search_text for searching.
pub async fn unmatch_entry_by_id(
    database: &Database,
    playlist_id: &str,
    entry_id: &str,
) -> crate::error::Result<bool> {
    use crate::db::models::MissingEntryData;
    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;

    let missing_json: Option<Option<String>> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(PS::MissingEntryData)
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::EntryId.eq(entry_id))
        .into_tuple::<Option<String>>()
        .one(&tx)
        .await?;

    let Some(missing_json) = missing_json else {
        return Ok(false);
    };

    let search_text = missing_json
        .as_ref()
        .and_then(|json| serde_json::from_str::<MissingEntryData>(json).ok())
        .map(|data| build_missing_search_text(&data));

    entity::playlist_songs::Entity::update_many()
        .col_expr(PS::SongId, Expr::value(Option::<String>::None))
        .col_expr(PS::MissingSearchText, Expr::value(search_text))
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::EntryId.eq(entry_id))
        .exec(&tx)
        .await?;

    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;
    Ok(true)
}

/// Remove songs from playlist by position indices
pub async fn remove_songs_by_position(
    database: &Database,
    playlist_id: &str,
    positions: &[u32],
) -> crate::error::Result<()> {
    if positions.is_empty() {
        return Ok(());
    }

    let tx = begin_edit(database, playlist_id).await?;
    use entity::playlist_songs::Column as PS;
    let positions_i64: Vec<i64> = positions.iter().map(|p| *p as i64).collect();
    entity::playlist_songs::Entity::delete_many()
        .filter(PS::PlaylistId.eq(playlist_id))
        .filter(PS::Position.is_in(positions_i64))
        .exec(&tx)
        .await?;

    reindex_playlist_positions(&tx, playlist_id).await?;
    update_playlist_totals(&tx, playlist_id).await?;
    tx.commit().await?;

    Ok(())
}

/// Reindex playlist positions to be sequential (0, 1, 2, ...)
async fn reindex_playlist_positions(
    tx: &sea_orm::DatabaseTransaction,
    playlist_id: &str,
) -> crate::error::Result<()> {
    use entity::playlist_songs::Column as PS;
    let positions: Vec<i64> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(PS::Position)
        .filter(PS::PlaylistId.eq(playlist_id))
        .order_by_asc(PS::Position)
        .into_tuple()
        .all(tx)
        .await?;

    for (new_pos, old_pos) in positions.iter().enumerate() {
        if new_pos as i64 != *old_pos {
            entity::playlist_songs::Entity::update_many()
                .col_expr(PS::Position, Expr::value(new_pos as i64))
                .filter(PS::PlaylistId.eq(playlist_id))
                .filter(PS::Position.eq(*old_pos))
                .exec(tx)
                .await?;
        }
    }

    Ok(())
}

/// Update playlist song_count and duration from its songs
async fn update_playlist_totals(
    tx: &sea_orm::DatabaseTransaction,
    playlist_id: &str,
) -> crate::error::Result<()> {
    use entity::playlist_songs::Column as PS;
    use entity::playlists::Column as P;

    let song_count: i64 = entity::playlist_songs::Entity::find()
        .filter(PS::PlaylistId.eq(playlist_id))
        .count(tx)
        .await? as i64;

    let duration: Option<i64> = entity::playlist_songs::Entity::find()
        .select_only()
        .expr_as(
            Expr::col(entity::songs::Column::Duration)
                .sum()
                .cast_as("BIGINT"),
            "total",
        )
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::playlist_songs::Relation::Songs.def(),
        )
        .filter(PS::PlaylistId.eq(playlist_id))
        .into_tuple::<Option<i64>>()
        .one(tx)
        .await?
        .flatten();

    entity::playlists::Entity::update_many()
        .col_expr(P::SongCount, Expr::value(song_count))
        .col_expr(P::Duration, Expr::value(duration.unwrap_or(0)))
        .col_expr(P::UpdatedAt, Expr::current_timestamp())
        .filter(P::Id.eq(playlist_id))
        .exec(tx)
        .await?;
    Ok(())
}

/// Delete a playlist (cascade deletes playlist_songs)
pub async fn delete_playlist(database: &Database, id: &str) -> crate::error::Result<()> {
    entity::playlists::Entity::delete_by_id(id.to_string())
        .exec(database.conn())
        .await?;
    Ok(())
}

// ============================================================================
// Playlist Folder Helpers
// ============================================================================

/// Parses a path string like "Folder1/Folder2/Playlist Name" and:
/// 1. Creates any missing folders in the hierarchy
/// 2. Returns (folder_id, playlist_name) where folder_id is the deepest folder
///
/// If the path has no slashes, returns (None, full_path) for root placement.
pub async fn resolve_or_create_folder_path(
    database: &Database,
    path: &str,
    owner_id: i64,
) -> crate::error::Result<(Option<String>, String)> {
    if !path.contains('/') {
        return Ok((None, path.to_string()));
    }

    let parts: Vec<&str> = path.split('/').collect();
    if parts.is_empty() {
        return Ok((None, path.to_string()));
    }

    let playlist_name = parts.last().unwrap().to_string();
    let folder_parts = &parts[..parts.len() - 1];

    if folder_parts.is_empty() {
        return Ok((None, playlist_name));
    }

    let mut parent_id: Option<String> = None;

    for folder_name in folder_parts {
        if folder_name.is_empty() {
            continue;
        }

        use entity::playlist_folders::Column as PF;
        let mut existing_q = entity::playlist_folders::Entity::find()
            .select_only()
            .column(PF::Id)
            .filter(PF::OwnerId.eq(owner_id))
            .filter(PF::Name.eq(*folder_name));
        existing_q = if let Some(ref pid) = parent_id {
            existing_q.filter(PF::ParentId.eq(pid.clone()))
        } else {
            existing_q.filter(PF::ParentId.is_null())
        };
        let existing: Option<String> = existing_q.into_tuple().one(database.conn()).await?;

        let folder_id = if let Some(id) = existing {
            id
        } else {
            let new_id = format!("pf-{}", Uuid::new_v4());

            let mut max_q = entity::playlist_folders::Entity::find()
                .select_only()
                .expr_as(Expr::col(PF::Position).max().cast_as("BIGINT"), "max_pos")
                .filter(PF::OwnerId.eq(owner_id));
            max_q = if let Some(ref pid) = parent_id {
                max_q.filter(PF::ParentId.eq(pid.clone()))
            } else {
                max_q.filter(PF::ParentId.is_null())
            };
            let max_pos: Option<i64> = max_q.into_tuple().one(database.conn()).await?.flatten();

            let active = entity::playlist_folders::ActiveModel {
                id: Set(new_id.clone()),
                name: Set(folder_name.to_string()),
                parent_id: Set(parent_id.clone()),
                owner_id: Set(owner_id),
                position: Set(max_pos.unwrap_or(-1) + 1),
                created_at: Set(chrono::Utc::now().fixed_offset()),
                cover_art: Set(None),
            };
            active.insert(database.conn()).await?;

            new_id
        };

        parent_id = Some(folder_id);
    }

    Ok((parent_id, playlist_name))
}

/// Get the full folder path for a given folder_id by walking up the parent hierarchy.
/// Returns the path segments joined by '/' (e.g., "Folder1/Folder2").
/// Returns None if folder_id is None.
pub async fn get_folder_path(
    database: &Database,
    folder_id: Option<&str>,
) -> crate::error::Result<Option<String>> {
    let Some(folder_id) = folder_id else {
        return Ok(None);
    };

    let mut path_segments: Vec<String> = Vec::new();
    let mut current_id = Some(folder_id.to_string());

    while let Some(id) = current_id.clone() {
        use entity::playlist_folders::Column as PF;
        let folder: Option<(String, Option<String>)> = entity::playlist_folders::Entity::find()
            .select_only()
            .column(PF::Name)
            .column(PF::ParentId)
            .filter(PF::Id.eq(id))
            .into_tuple()
            .one(database.conn())
            .await?;

        match folder {
            Some((name, parent_id)) => {
                path_segments.push(name);
                current_id = parent_id;
            }
            None => {
                current_id = None;
            }
        }
    }

    if path_segments.is_empty() {
        return Ok(None);
    }

    path_segments.reverse();
    Ok(Some(path_segments.join("/")))
}

/// Builds the full playlist name including folder path prefix.
/// Returns "Folder1/Folder2/PlaylistName" if in a folder, or just "PlaylistName" if at root.
pub async fn get_playlist_full_name(
    database: &Database,
    name: &str,
    folder_id: Option<&str>,
) -> crate::error::Result<String> {
    match get_folder_path(database, folder_id).await? {
        Some(path) => Ok(format!("{}/{}", path, name)),
        None => Ok(name.to_string()),
    }
}

/// Reorder matched entries in their existing slots. Repeated occurrences
/// keep their original relative identity, and unmatched slots stay put.
pub(crate) async fn reorder(
    database: &Database,
    id: &str,
    order: &[String],
) -> crate::error::Result<()> {
    use super::playlists::update_entry_position_at;
    use entity::playlist_songs::Column as P;
    use std::collections::{HashMap, VecDeque};
    let tx = begin_edit(database, id).await?;
    let rows: Vec<(String, i64)> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(P::SongId)
        .column(P::Position)
        .filter(P::PlaylistId.eq(id))
        .filter(P::SongId.is_not_null())
        .order_by_asc(P::Position)
        .into_tuple()
        .all(&tx)
        .await?;
    let invalid = || {
        crate::error::Error::InvalidRequest("Song IDs must match existing playlist songs".into())
    };
    if rows.len() != order.len() {
        return Err(invalid());
    }
    let mut positions = HashMap::<_, VecDeque<_>>::new();
    for (song, pos) in &rows {
        positions.entry(song).or_default().push_back(*pos);
    }
    let mut moves = Vec::new();
    for (song, (_, target)) in order.iter().zip(&rows) {
        let from = positions
            .get_mut(song)
            .and_then(VecDeque::pop_front)
            .ok_or_else(invalid)?;
        if from != *target {
            moves.push((from, *target));
        }
    }
    // Negative slots avoid collisions with the unique playlist/position key.
    for &(from, to) in &moves {
        update_entry_position_at(&tx, id, from, Expr::value(-1 - to)).await?;
    }
    for (_, to) in moves {
        update_entry_position_at(&tx, id, -1 - to, Expr::value(to)).await?;
    }
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn delete_owned_playlist(
    database: &Database,
    id: &str,
    owner: i64,
) -> crate::error::Result<()> {
    let deleted = entity::playlists::Entity::delete_by_id(id.to_owned())
        .filter(entity::playlists::Column::OwnerId.eq(owner))
        .exec(database.conn())
        .await?;
    if deleted.rows_affected == 0 {
        return Err(crate::error::Error::NotFound("Playlist not found".into()));
    }
    Ok(())
}

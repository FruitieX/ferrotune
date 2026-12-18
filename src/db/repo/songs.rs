use crate::db::entity;
use crate::db::Database;
use sea_orm::sea_query::Expr;
use sea_orm::ExprTrait;
use sea_orm::{
    ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter, QuerySelect, RelationTrait,
    TransactionTrait,
};

// ============================================================================
// Song Query Constants
// ============================================================================
// These constants eliminate duplication across the many song query functions.
// All song queries filter out songs marked for deletion (recycle bin).

/// Base song query with artist and album joins (for simple lookups)
/// Filters out songs in the recycle bin (marked_for_deletion_at IS NOT NULL)
pub const SONG_BASE_QUERY: &str = r#"
    SELECT s.*, ar.name as artist_name, al.name as album_name
    FROM songs s
    INNER JOIN artists ar ON s.artist_id = ar.id
    LEFT JOIN albums al ON s.album_id = al.id
    WHERE s.marked_for_deletion_at IS NULL
"#;

/// Song query with scrobble statistics (play count, last played)
/// Filters out songs in the recycle bin (marked_for_deletion_at IS NOT NULL)
pub const SONG_BASE_QUERY_WITH_SCROBBLES: &str = r#"
    SELECT s.*, ar.name as artist_name, al.name as album_name,
           pc.play_count, pc.last_played, NULL as starred_at
    FROM songs s
    INNER JOIN artists ar ON s.artist_id = ar.id
    LEFT JOIN albums al ON s.album_id = al.id
    LEFT JOIN (SELECT song_id, SUM(play_count) as play_count, MAX(played_at) as last_played
               FROM scrobbles WHERE submission = 1 GROUP BY song_id) pc ON s.id = pc.song_id
    WHERE s.marked_for_deletion_at IS NULL
"#;

/// Standalone scrobble statistics JOIN clause for composing with custom queries.
/// Use this when building dynamic queries that need play count and last played info.
/// Expects the songs table to be aliased as `s`.
/// NOTE: This aggregates across ALL users. For per-user stats, use `scrobble_stats_join_for_user()`.
pub const SCROBBLE_STATS_JOIN: &str = r#"
    LEFT JOIN (SELECT song_id, SUM(play_count) as play_count, MAX(played_at) as last_played
               FROM scrobbles WHERE submission = 1 GROUP BY song_id) pc ON s.id = pc.song_id
"#;

/// Scrobble statistics JOIN clause scoped to a specific user.
/// Returns a SQL fragment with one `?` placeholder for the `user_id` bind parameter.
/// Expects the songs table to be aliased as `s`.
pub fn scrobble_stats_join_for_user() -> &'static str {
    r#"
    LEFT JOIN (SELECT song_id, SUM(play_count) as play_count, MAX(played_at) as last_played
               FROM scrobbles WHERE submission = 1 AND user_id = ? GROUP BY song_id) pc ON s.id = pc.song_id
"#
}

/// Standard WHERE clause for filtering out songs marked for deletion.
/// Use this in custom queries that don't use SONG_BASE_QUERY constants.
pub const SONG_NOT_DELETED_FILTER: &str = "s.marked_for_deletion_at IS NULL";

/// Delete a song from the database
///
/// This function:
/// - Converts playlist entries referencing this song to "missing" entries (preserves metadata)
/// - Deletes scrobbles for the song (CASCADE)
/// - Deletes starred entries for the song
/// - Cleans up FTS entries via trigger
/// - Updates album song_count
/// - Updates affected playlist totals
///
/// Playlist entries are NOT deleted - they become "missing" entries with the song's
/// metadata preserved, allowing them to be re-matched if the song is added again later.
pub async fn delete_song(database: &Database, id: &str) -> crate::error::Result<bool> {
    let tx = database.conn().begin().await?;
    let deleted = delete_song_in(&tx, id).await?;
    if deleted {
        tx.commit().await?;
    }
    Ok(deleted)
}

pub(crate) async fn delete_song_in(
    tx: &sea_orm::DatabaseTransaction,
    id: &str,
) -> crate::error::Result<bool> {
    use entity::playlist_songs::Column as PS;
    use entity::playlists::Column as PL;
    use entity::songs::Column as S;
    use entity::starred::Column as ST;

    #[derive(sea_orm::FromQueryResult)]
    struct SongMeta {
        title: String,
        artist_name: Option<String>,
        album_name: Option<String>,
        duration: i64,
    }

    let meta: Option<SongMeta> = entity::songs::Entity::find()
        .select_only()
        .column(S::Title)
        .column_as(entity::artists::Column::Name, "artist_name")
        .column_as(entity::albums::Column::Name, "album_name")
        .column(S::Duration)
        .join(
            sea_orm::JoinType::LeftJoin,
            entity::songs::Relation::Artists.def(),
        )
        .join(
            sea_orm::JoinType::LeftJoin,
            entity::songs::Relation::Albums.def(),
        )
        .filter(S::Id.eq(id))
        .into_model::<SongMeta>()
        .one(tx)
        .await?;

    let Some(SongMeta {
        title,
        artist_name,
        album_name,
        duration,
    }) = meta
    else {
        return Ok(false);
    };

    let album_id: Option<Option<String>> = entity::songs::Entity::find_by_id(id.to_string())
        .select_only()
        .column(S::AlbumId)
        .into_tuple()
        .one(tx)
        .await?;
    let album_id = album_id.flatten();

    let missing_data = serde_json::json!({
        "title": title,
        "artist": artist_name,
        "album": album_name,
        "duration": duration as i32,
        "raw": format!("{} - {}", artist_name.as_deref().unwrap_or("Unknown Artist"), title)
    });
    let missing_json = serde_json::to_string(&missing_data).unwrap_or_default();

    let mut parts = Vec::new();
    if let Some(ref a) = artist_name {
        parts.push(a.as_str());
    }
    if let Some(ref al) = album_name {
        parts.push(al.as_str());
    }
    parts.push(title.as_str());
    let search_text = parts.join(" - ");

    let affected_playlist_ids: Vec<String> = entity::playlist_songs::Entity::find()
        .select_only()
        .column(PS::PlaylistId)
        .distinct()
        .filter(PS::SongId.eq(id))
        .into_tuple()
        .all(tx)
        .await?;

    entity::playlist_songs::Entity::update_many()
        .col_expr(PS::SongId, Expr::value(sea_orm::Value::String(None)))
        .col_expr(PS::MissingEntryData, Expr::value(missing_json))
        .col_expr(PS::MissingSearchText, Expr::value(search_text))
        .filter(PS::SongId.eq(id))
        .exec(tx)
        .await?;

    entity::starred::Entity::delete_many()
        .filter(ST::ItemType.eq("song"))
        .filter(ST::ItemId.eq(id))
        .exec(tx)
        .await?;

    let result = entity::songs::Entity::delete_by_id(id.to_string())
        .exec(tx)
        .await?;

    if result.rows_affected == 0 {
        return Ok(false);
    }

    if let Some(album_id) = album_id {
        let song_count: i64 = entity::songs::Entity::find()
            .filter(S::AlbumId.eq(&album_id))
            .count(tx)
            .await? as i64;
        let duration_sum: Option<i64> = entity::songs::Entity::find()
            .select_only()
            .expr_as(Expr::col(S::Duration).sum().cast_as("BIGINT"), "s")
            .filter(S::AlbumId.eq(&album_id))
            .into_tuple()
            .one(tx)
            .await?
            .flatten();
        entity::albums::Entity::update_many()
            .col_expr(entity::albums::Column::SongCount, Expr::value(song_count))
            .col_expr(
                entity::albums::Column::Duration,
                Expr::value(duration_sum.unwrap_or(0)),
            )
            .filter(entity::albums::Column::Id.eq(&album_id))
            .exec(tx)
            .await?;
    }

    for playlist_id in &affected_playlist_ids {
        let song_count: i64 = entity::playlist_songs::Entity::find()
            .filter(PS::PlaylistId.eq(playlist_id))
            .filter(PS::SongId.is_not_null())
            .count(tx)
            .await? as i64;
        let duration_sum: Option<i64> = entity::playlist_songs::Entity::find()
            .select_only()
            .expr_as(
                Expr::col((entity::songs::Entity, S::Duration))
                    .sum()
                    .cast_as("BIGINT"),
                "s",
            )
            .join(
                sea_orm::JoinType::InnerJoin,
                entity::playlist_songs::Relation::Songs.def(),
            )
            .filter(PS::PlaylistId.eq(playlist_id))
            .into_tuple()
            .one(tx)
            .await?
            .flatten();
        entity::playlists::Entity::update_many()
            .col_expr(PL::SongCount, Expr::value(song_count))
            .col_expr(PL::Duration, Expr::value(duration_sum.unwrap_or(0)))
            .col_expr(PL::UpdatedAt, Expr::current_timestamp())
            .filter(PL::Id.eq(playlist_id))
            .exec(tx)
            .await?;
    }

    Ok(true)
}

/// Update a song's file path in the database
pub async fn update_song_path(
    database: &Database,
    song_id: &str,
    new_path: &str,
) -> crate::error::Result<bool> {
    use entity::songs::Column as S;
    let result = entity::songs::Entity::update_many()
        .col_expr(S::FilePath, Expr::value(new_path.to_string()))
        .col_expr(S::UpdatedAt, Expr::current_timestamp())
        .filter(S::Id.eq(song_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Update a song's file path and format in the database
/// Used when replacing audio with a different format
pub async fn update_song_path_and_format(
    database: &Database,
    song_id: &str,
    new_path: &str,
    new_format: &str,
) -> crate::error::Result<bool> {
    use entity::songs::Column as S;
    let result = entity::songs::Entity::update_many()
        .col_expr(S::FilePath, Expr::value(new_path.to_string()))
        .col_expr(S::FileFormat, Expr::value(new_format.to_string()))
        .col_expr(S::UpdatedAt, Expr::current_timestamp())
        .filter(S::Id.eq(song_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

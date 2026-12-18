use crate::db::entity;
use crate::db::models::*;
use crate::db::ordering::case_insensitive_order;
use crate::db::Database;
use sea_orm::sea_query::{Expr, Func};
use sea_orm::ExprTrait;
use sea_orm::{
    ColumnTrait, Condition, EntityTrait, JoinType, Order, PaginatorTrait, QueryFilter, QueryOrder,
    QuerySelect, RelationTrait,
};

pub async fn get_disabled_song_ids_for_user(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<Vec<String>> {
    use entity::disabled_songs::Column as D;
    Ok(entity::disabled_songs::Entity::find()
        .select_only()
        .column(D::SongId)
        .filter(D::UserId.eq(user_id))
        .order_by_asc(D::SongId)
        .into_tuple::<String>()
        .all(database.conn())
        .await?)
}

pub async fn get_shuffle_excluded_song_ids_for_user(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<Vec<String>> {
    use entity::shuffle_excludes::Column as S;
    Ok(entity::shuffle_excludes::Entity::find()
        .select_only()
        .column(S::SongId)
        .filter(S::UserId.eq(user_id))
        .order_by_asc(S::SongId)
        .into_tuple::<String>()
        .all(database.conn())
        .await?)
}

// ============================================================================
// Queue source materialization helpers
// ============================================================================

/// Get starred songs for a user (includes play stats for sorting)
pub async fn get_starred_songs(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<Vec<Song>> {
    use crate::db::repo::scrobbles::{fetch_song_play_stats_rows, PlayStatsAggregation};

    let starred =
        crate::db::repo::starring::list_starred_accessible_songs(database, user_id).await?;
    if starred.is_empty() {
        return Ok(Vec::new());
    }

    let song_ids: Vec<String> = starred.iter().map(|(id, _)| id.clone()).collect();

    let mut songs: Vec<Song> = crate::db::repo::browse::song_select(database)
        .filter(entity::songs::Column::Id.is_in(song_ids.clone()))
        .into_model::<Song>()
        .all(database.conn())
        .await?;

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

    // Populate starred_at and order by starred_at DESC (matching original query)
    let order_by_id: std::collections::HashMap<String, (usize, chrono::DateTime<chrono::Utc>)> =
        starred
            .iter()
            .enumerate()
            .map(|(i, (id, ts))| (id.clone(), (i, *ts)))
            .collect();
    for song in &mut songs {
        if let Some((_, ts)) = order_by_id.get(&song.id) {
            song.starred_at = Some(*ts);
        }
    }
    songs.sort_by_key(|s| {
        order_by_id
            .get(&s.id)
            .map(|(i, _)| *i)
            .unwrap_or(usize::MAX)
    });
    Ok(songs)
}

/// Get songs recursively under a directory path (includes play stats for sorting)
/// Supports new format: "libraryId:relativePath" (e.g., "1:Artist/Album")
/// Also accepts the historical directory source format: "dir-<encoded_path>"
pub async fn get_songs_by_directory(
    database: &Database,
    source_id: &str,
    user_id: i64,
) -> crate::error::Result<Vec<Song>> {
    let (library_id, path_prefix) = parse_directory_source_id(source_id);
    directory_songs(database, user_id, library_id, path_prefix.as_deref(), false).await
}

/// Get songs in a directory without recursing into subdirectories
/// Only returns songs whose file_path matches "parentPath/filename" (no additional slashes)
/// Supports new format: "libraryId:relativePath" (e.g., "1:Artist/Album")
pub async fn get_songs_by_directory_flat(
    database: &Database,
    source_id: &str,
    user_id: i64,
) -> crate::error::Result<Vec<Song>> {
    if let Some((library_id_str, relative_path)) = source_id.split_once(':') {
        if let Ok(library_id) = library_id_str.parse::<i64>() {
            let path_prefix = if relative_path.is_empty() {
                None
            } else {
                Some(format!("{}/", relative_path.trim_end_matches('/')))
            };
            return directory_songs(
                database,
                user_id,
                Some(library_id),
                path_prefix.as_deref(),
                true,
            )
            .await;
        }
    }
    Ok(Vec::new())
}

fn parse_directory_source_id(source_id: &str) -> (Option<i64>, Option<String>) {
    if let Some((library_id_str, relative_path)) = source_id.split_once(':') {
        if let Ok(library_id) = library_id_str.parse::<i64>() {
            let path_prefix = if relative_path.is_empty() {
                None
            } else {
                Some(format!("{}/", relative_path.trim_end_matches('/')))
            };
            return (Some(library_id), path_prefix);
        }
    }

    let actual_path = source_id
        .strip_prefix("dir-")
        .map(|p| urlencoding::decode(p).unwrap_or_default().into_owned())
        .unwrap_or_else(|| source_id.to_string());

    let path_prefix = if actual_path.is_empty() {
        None
    } else {
        Some(format!("{}/", actual_path.trim_end_matches('/')))
    };
    (None, path_prefix)
}

async fn directory_songs(
    database: &Database,
    user_id: i64,
    library_id: Option<i64>,
    path_prefix: Option<&str>,
    flat: bool,
) -> crate::error::Result<Vec<Song>> {
    use crate::db::repo::scrobbles::{fetch_song_play_stats_rows, PlayStatsAggregation};
    let mut songs: Vec<Song> =
        directory_song_query(database, user_id, library_id, path_prefix, flat, None)
            .order_by(
                case_insensitive_order(
                    database.sea_backend(),
                    (entity::songs::Entity, entity::songs::Column::FilePath),
                ),
                Order::Asc,
            )
            .order_by_asc(entity::songs::Column::Id)
            .into_model::<Song>()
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

fn directory_song_query(
    database: &Database,
    user_id: i64,
    library_id: Option<i64>,
    path_prefix: Option<&str>,
    flat: bool,
    text_filter: Option<&str>,
) -> sea_orm::Select<entity::songs::Entity> {
    use entity::songs::Column as Song;

    let mut query = crate::db::repo::browse::song_select(database)
        .join(
            JoinType::InnerJoin,
            entity::songs::Relation::MusicFolders.def(),
        )
        .join(
            JoinType::InnerJoin,
            entity::music_folders::Relation::UserLibraryAccess.def(),
        )
        .filter(entity::music_folders::Column::Enabled.eq(true))
        .filter(entity::user_library_access::Column::UserId.eq(user_id))
        .filter(Song::MarkedForDeletionAt.is_null());

    if let Some(library_id) = library_id {
        query = query.filter(Song::MusicFolderId.eq(library_id));
    }
    if let Some(prefix) = path_prefix {
        query = query.filter(Song::FilePath.starts_with(prefix));
        if flat {
            query = query.filter(Song::FilePath.not_like(format!("{prefix}%/%")));
        }
    } else if flat {
        query = query.filter(Song::FilePath.not_like("%/%"));
    }
    if let Some(filter) = text_filter.filter(|value| !value.trim().is_empty()) {
        let pattern = format!("%{}%", filter.to_lowercase());
        query = query.filter(
            Condition::any()
                .add(
                    Expr::expr(Func::lower(Expr::col((entity::songs::Entity, Song::Title))))
                        .like(pattern.clone()),
                )
                .add(
                    Expr::expr(Func::lower(Expr::col((
                        entity::artists::Entity,
                        entity::artists::Column::Name,
                    ))))
                    .like(pattern.clone()),
                )
                .add(
                    Expr::expr(Func::lower(Expr::col((
                        entity::albums::Entity,
                        entity::albums::Column::Name,
                    ))))
                    .like(pattern.clone()),
                )
                .add(Expr::expr(Func::lower(Expr::col(Song::Genre))).like(pattern)),
        );
    }
    query
}

#[allow(clippy::too_many_arguments)]
/// Directory sort fields a live queue can order by in SQL.
pub fn directory_queue_sort_supported(sort_field: Option<&str>) -> bool {
    matches!(
        sort_field,
        None | Some(
            "name"
                | "title"
                | "artist"
                | "album"
                | "year"
                | "duration"
                | "size"
                | "dateAdded"
                | "created"
        )
    )
}

/// Songs of a directory in a directory page's order.
fn ordered_directory_song_query(
    database: &Database,
    source_id: &str,
    user_id: i64,
    flat: bool,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> crate::error::Result<sea_orm::Select<entity::songs::Entity>> {
    use entity::songs::Column as Song;

    let (library_id, path_prefix) = parse_directory_source_id(source_id);
    let direction = if sort_dir == Some("desc") {
        Order::Desc
    } else {
        Order::Asc
    };
    let mut query = directory_song_query(
        database,
        user_id,
        library_id,
        path_prefix.as_deref(),
        flat,
        text_filter,
    );
    query = match sort_field {
        Some("name" | "title") => query.order_by(
            case_insensitive_order(database.sea_backend(), (entity::songs::Entity, Song::Title)),
            direction.clone(),
        ),
        Some("artist") => query.order_by(
            case_insensitive_order(
                database.sea_backend(),
                (entity::artists::Entity, entity::artists::Column::Name),
            ),
            direction.clone(),
        ),
        Some("album") => query.order_by(
            case_insensitive_order(
                database.sea_backend(),
                (entity::albums::Entity, entity::albums::Column::Name),
            ),
            direction.clone(),
        ),
        Some("year") => query.order_by(
            Expr::col((entity::songs::Entity, Song::Year)).if_null(0),
            direction.clone(),
        ),
        Some("duration") => query.order_by(
            Expr::col((entity::songs::Entity, Song::Duration)),
            direction.clone(),
        ),
        Some("size") => query.order_by(
            Expr::col((entity::songs::Entity, Song::FileSize)),
            direction.clone(),
        ),
        Some("dateAdded" | "created") => query.order_by(
            Expr::col((entity::songs::Entity, Song::CreatedAt)),
            direction.clone(),
        ),
        Some(value) => {
            return Err(crate::error::Error::InvalidRequest(format!(
                "unsupported directory queue sort field: {value}"
            )))
        }
        None => query.order_by(
            case_insensitive_order(
                database.sea_backend(),
                (entity::songs::Entity, Song::FilePath),
            ),
            direction.clone(),
        ),
    };

    Ok(query.order_by_asc(Song::Id))
}

/// Excludes songs the user disabled, as live queues do.
fn without_disabled_songs(
    query: sea_orm::Select<entity::songs::Entity>,
    user_id: i64,
) -> sea_orm::Select<entity::songs::Entity> {
    let disabled = sea_orm::sea_query::Query::select()
        .column(entity::disabled_songs::Column::SongId)
        .from(entity::disabled_songs::Entity)
        .and_where(Expr::col(entity::disabled_songs::Column::UserId).eq(user_id))
        .to_owned();
    query.filter(
        Expr::col((entity::songs::Entity, entity::songs::Column::Id)).not_in_subquery(disabled),
    )
}

/// Song ids of a live directory queue, `limit` from `offset` (all when
/// `limit` is `None`).
#[allow(clippy::too_many_arguments)]
pub async fn directory_queue_song_ids(
    database: &Database,
    source_id: &str,
    user_id: i64,
    flat: bool,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
    offset: usize,
    limit: Option<usize>,
) -> crate::error::Result<Vec<String>> {
    let query = ordered_directory_song_query(
        database,
        source_id,
        user_id,
        flat,
        text_filter,
        sort_field,
        sort_dir,
    )?;
    let mut query = without_disabled_songs(query, user_id)
        .select_only()
        .column(entity::songs::Column::Id)
        .offset(offset as u64);
    if let Some(limit) = limit {
        query = query.limit(limit as u64);
    }
    Ok(query.into_tuple::<String>().all(database.conn()).await?)
}

/// Number of songs in a live directory queue.
pub async fn count_directory_queue_songs(
    database: &Database,
    source_id: &str,
    user_id: i64,
    flat: bool,
    text_filter: Option<&str>,
) -> crate::error::Result<u64> {
    let (library_id, path_prefix) = parse_directory_source_id(source_id);
    let query = directory_song_query(
        database,
        user_id,
        library_id,
        path_prefix.as_deref(),
        flat,
        text_filter,
    );
    Ok(without_disabled_songs(query, user_id)
        .count(database.conn())
        .await?)
}

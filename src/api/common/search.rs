//! Common search logic and utilities.
//!
//! This module provides shared search-related functionality used by both
//! the native API API and the Ferrotune Admin API.
//!
//! DB-bound functions execute dialect-specific SQL directly via
//! `sea_orm::Statement`. The text of a search is matched in `text`: SQLite
//! uses FTS5 (`MATCH`), PostgreSQL `to_tsvector` / `to_tsquery`.

mod recommended;
mod text;
use crate::api::common::sort_fields::{AlbumSortField, ArtistSortField, SortField};
use crate::db::Database;
use recommended::Kind;
use sea_orm::Value;
use serde::{Deserialize, Serialize};
use text::{Target, TextMatch, SIMILAR_CANDIDATES};
use ts_rs::TS;

pub use text::TextSearch;

/// Execute a SELECT whose SQL and bind-order have been built for the
/// backend `database` is currently using, deserialising every row into `T`.
async fn query_all_for_backend<T: sea_orm::FromQueryResult>(
    database: &Database,
    sql: &str,
    binds: Vec<Value>,
) -> Result<Vec<T>, sea_orm::DbErr> {
    use sea_orm::{ConnectionTrait, Statement, Values};
    let stmt = Statement::from_sql_and_values(database.sea_backend(), sql, Values(binds));
    let rows = database.conn().query_all_raw(stmt).await?;
    rows.into_iter()
        .map(|row| T::from_query_result(&row, ""))
        .collect()
}

async fn query_one_for_backend<T: sea_orm::FromQueryResult>(
    database: &Database,
    sql: &str,
    binds: Vec<Value>,
) -> Result<Option<T>, sea_orm::DbErr> {
    use sea_orm::{ConnectionTrait, Statement, Values};
    let stmt = Statement::from_sql_and_values(database.sea_backend(), sql, Values(binds));
    database
        .conn()
        .query_one_raw(stmt)
        .await?
        .map(|row| T::from_query_result(&row, ""))
        .transpose()
}

#[derive(sea_orm::FromQueryResult)]
struct CountRow {
    count: i64,
}

fn is_postgres(database: &Database) -> bool {
    matches!(database.sea_backend(), sea_orm::DbBackend::Postgres)
}

/// Append a dialect-appropriate placeholder (`?` or `$N`) to `sql` and
/// record the bind value. Returns the 1-based parameter index (useful
/// for re-referencing the same bind multiple times on Postgres).
fn push_bind(sql: &mut String, binds: &mut Vec<Value>, value: impl Into<Value>, pg: bool) -> usize {
    binds.push(value.into());
    if pg {
        sql.push('$');
        sql.push_str(&binds.len().to_string());
    } else {
        sql.push('?');
    }
    binds.len()
}

/// Parse a query string into search tokens.
/// Returns lowercase tokens for case-insensitive matching.
pub fn parse_search_tokens(query: &str) -> Vec<String> {
    query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        // Filter out reserved words for consistency with FTS
        .filter(|s| !matches!(s.to_uppercase().as_str(), "AND" | "OR" | "NOT" | "NEAR"))
        .map(|s| s.to_lowercase())
        .collect()
}

fn sqlite_case_insensitive_sql_to_postgres(fragment: &str) -> String {
    fragment
        .replace(" LIKE ", " ILIKE ")
        .replace(" COLLATE NOCASE", "")
}

/// A query that lists everything.
fn is_wildcard(query: &str) -> bool {
    matches!(query, "" | "*")
}

fn is_starred_sort(sort: Option<&String>) -> bool {
    matches!(sort.map(|value| value.as_str()), Some("starred"))
}

fn append_extra_join_with_user_binds(
    sql: &mut String,
    binds: &mut Vec<Value>,
    extra_join: &str,
    user_ids: &[i64],
    pg: bool,
) {
    sql.push(' ');

    let mut remaining = extra_join;
    for uid in user_ids {
        if let Some(pos) = remaining.find('?') {
            sql.push_str(&remaining[..pos]);
            push_bind(sql, binds, *uid, pg);
            remaining = &remaining[pos + 1..];
        }
    }
    sql.push_str(remaining);
}

async fn search_songs_unified<T: sea_orm::FromQueryResult>(
    database: &Database,
    user_id: i64,
    text: Option<&TextMatch>,
    filter_conds: &SongFilterConditions,
    song_order: &str,
    limit_offset: Option<(i64, i64)>,
) -> crate::error::Result<Vec<T>> {
    let pg = is_postgres(database);
    let mut sql = String::new();
    let mut binds: Vec<Value> = Vec::new();

    sql.push_str(
        "SELECT s.*, ar.name AS artist_name, al.name AS album_name, pc.play_count, pc.last_played, ",
    );
    sql.push_str(if pg {
        "COALESCE(ps.play_starts, 0)::BIGINT AS play_starts, "
    } else {
        "COALESCE(ps.play_starts, 0) AS play_starts, "
    });
    sql.push_str(&crate::db::repo::listening::listening_seconds_sql(
        "s",
        "ula.user_id",
    ));
    sql.push_str(" AS listening_seconds, ");
    sql.push_str(if pg {
        "lk.like_count::BIGINT AS like_count, lk.last_liked AS last_liked, "
    } else {
        "lk.like_count AS like_count, lk.last_liked AS last_liked, "
    });
    sql.push_str(if filter_conds.has_starred_filter {
        "st.starred_at AS starred_at"
    } else if pg {
        "NULL::TIMESTAMPTZ AS starred_at"
    } else {
        "NULL AS starred_at"
    });
    sql.push_str(
        " FROM songs s \
         INNER JOIN artists ar ON s.artist_id = ar.id \
         LEFT JOIN albums al ON s.album_id = al.id \
         INNER JOIN music_folders mf ON s.music_folder_id = mf.id \
         INNER JOIN user_library_access ula ON ula.music_folder_id = mf.id \
         LEFT JOIN (SELECT song_id, ",
    );
    sql.push_str(if pg {
        "SUM(play_count)::BIGINT AS play_count"
    } else {
        "SUM(play_count) AS play_count"
    });
    sql.push_str(", MAX(played_at) AS last_played FROM scrobbles WHERE ");
    sql.push_str(if pg { "submission" } else { "submission = 1" });
    sql.push_str(" AND user_id = ");
    push_bind(&mut sql, &mut binds, user_id, pg);
    sql.push_str(" GROUP BY song_id) pc ON s.id = pc.song_id");
    sql.push_str(
        " LEFT JOIN (SELECT song_id, COUNT(*) AS play_starts FROM playback_starts WHERE user_id = ",
    );
    push_bind(&mut sql, &mut binds, user_id, pg);
    sql.push_str(if pg {
        " AND explicit_start GROUP BY song_id) ps ON s.id = ps.song_id"
    } else {
        " AND explicit_start = 1 GROUP BY song_id) ps ON s.id = ps.song_id"
    });
    sql.push_str(
        " LEFT JOIN (SELECT song_id, COUNT(*) AS like_count, MAX(liked_at) AS last_liked \
         FROM song_likes WHERE user_id = ",
    );
    push_bind(&mut sql, &mut binds, user_id, pg);
    sql.push_str(" GROUP BY song_id) lk ON s.id = lk.song_id");

    if filter_conds.recommended_query.is_some() {
        sql.push_str(&recommended::join(Kind::Song, user_id, pg));
    }
    if filter_conds.has_rating_filter {
        sql.push_str(
            " LEFT JOIN ratings r ON r.item_id = s.id AND r.item_type = 'song' AND r.user_id = ",
        );
        push_bind(&mut sql, &mut binds, user_id, pg);
    }
    if filter_conds.has_starred_filter {
        sql.push_str(
            " LEFT JOIN starred st ON st.item_id = s.id AND st.item_type = 'song' AND st.user_id = ",
        );
        push_bind(&mut sql, &mut binds, user_id, pg);
    }
    // Only the relevance order needs the join. SQLite plans the recommended
    // order many times slower with it than with a set of ids.
    let ranked = !pg && text.is_some() && song_order.contains("fts.rank");
    if ranked {
        sql.push_str(" INNER JOIN songs_fts fts ON s.id = fts.song_id");
    }

    sql.push_str(" WHERE ");
    sql.push_str(if pg { "mf.enabled" } else { "mf.enabled = 1" });
    sql.push_str(" AND ula.user_id = ");
    push_bind(&mut sql, &mut binds, user_id, pg);

    if let Some(text) = text {
        if pg {
            text.push_postgres(&mut sql, &mut binds, Target::Song, "s.id");
        } else if ranked {
            sql.push_str(" AND songs_fts MATCH ");
            push_bind(&mut sql, &mut binds, text.fts5(), false);
        } else {
            sql.push_str(" AND s.id IN (SELECT song_id FROM songs_fts WHERE songs_fts MATCH ");
            push_bind(&mut sql, &mut binds, text.fts5(), false);
            sql.push(')');
        }
    }

    for condition in &filter_conds.conditions {
        sql.push_str(" AND ");
        if pg {
            sql.push_str(&sqlite_case_insensitive_sql_to_postgres(condition));
        } else {
            sql.push_str(condition);
        }
    }

    append_song_order(
        &mut sql,
        &mut binds,
        pg,
        song_order,
        limit_offset,
        filter_conds.recommended_query.as_deref(),
    );
    Ok(query_all_for_backend::<T>(database, &sql, binds).await?)
}

fn append_song_order(
    sql: &mut String,
    binds: &mut Vec<Value>,
    pg: bool,
    song_order: &str,
    limit_offset: Option<(i64, i64)>,
    query: Option<&str>,
) {
    sql.push_str(" ORDER BY ");
    if let Some(query) = query {
        recommended::prioritize_name(sql, binds, pg, "s.title", query);
    }
    if pg {
        sql.push_str(&sqlite_case_insensitive_sql_to_postgres(song_order));
    } else {
        sql.push_str(song_order);
    }

    if let Some((limit, offset)) = limit_offset {
        sql.push_str(" LIMIT ");
        push_bind(sql, binds, limit, pg);
        sql.push_str(" OFFSET ");
        push_bind(sql, binds, offset, pg);
    }
}

async fn count_songs_unified(
    database: &Database,
    user_id: i64,
    text: Option<&TextMatch>,
    filter_conds: &SongFilterConditions,
) -> crate::error::Result<i64> {
    let pg = is_postgres(database);
    let mut sql = String::new();
    let mut binds: Vec<Value> = Vec::new();

    sql.push_str(
        "SELECT COUNT(*) AS count FROM songs s \
         INNER JOIN artists ar ON s.artist_id = ar.id \
         LEFT JOIN albums al ON s.album_id = al.id \
         INNER JOIN music_folders mf ON s.music_folder_id = mf.id \
         INNER JOIN user_library_access ula ON ula.music_folder_id = mf.id \
         LEFT JOIN (SELECT song_id, ",
    );
    sql.push_str(if pg {
        "SUM(play_count)::BIGINT AS play_count"
    } else {
        "SUM(play_count) AS play_count"
    });
    sql.push_str(", MAX(played_at) AS last_played FROM scrobbles WHERE ");
    sql.push_str(if pg { "submission" } else { "submission = 1" });
    sql.push_str(" AND user_id = ");
    push_bind(&mut sql, &mut binds, user_id, pg);
    sql.push_str(" GROUP BY song_id) pc ON s.id = pc.song_id");

    if filter_conds.has_rating_filter {
        sql.push_str(
            " LEFT JOIN ratings r ON r.item_id = s.id AND r.item_type = 'song' AND r.user_id = ",
        );
        push_bind(&mut sql, &mut binds, user_id, pg);
    }
    if filter_conds.has_starred_filter {
        sql.push_str(
            " LEFT JOIN starred st ON st.item_id = s.id AND st.item_type = 'song' AND st.user_id = ",
        );
        push_bind(&mut sql, &mut binds, user_id, pg);
    }
    if filter_conds.has_likes_filter {
        sql.push_str(
            " LEFT JOIN (SELECT song_id, COUNT(*) AS like_count FROM song_likes WHERE user_id = ",
        );
        push_bind(&mut sql, &mut binds, user_id, pg);
        sql.push_str(" GROUP BY song_id) lk ON s.id = lk.song_id");
    }

    sql.push_str(" WHERE ");
    sql.push_str(if pg { "mf.enabled" } else { "mf.enabled = 1" });
    sql.push_str(" AND ula.user_id = ");
    push_bind(&mut sql, &mut binds, user_id, pg);

    if let Some(text) = text {
        if pg {
            text.push_postgres(&mut sql, &mut binds, Target::Song, "s.id");
        } else {
            sql.push_str(" AND s.id IN (SELECT song_id FROM songs_fts WHERE songs_fts MATCH ");
            push_bind(&mut sql, &mut binds, text.fts5(), false);
            sql.push(')');
        }
    }

    for condition in &filter_conds.conditions {
        sql.push_str(" AND ");
        if pg {
            sql.push_str(&sqlite_case_insensitive_sql_to_postgres(condition));
        } else {
            sql.push_str(condition);
        }
    }

    let row = query_one_for_backend::<CountRow>(database, &sql, binds).await?;
    Ok(row.map(|r| r.count).unwrap_or(0))
}

/// Search parameters shared by both native API search3 and Ferrotune search endpoints.
#[derive(Clone, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SearchParams {
    #[serde(default)]
    pub query: String,
    pub artist_count: Option<u32>,
    pub artist_offset: Option<u32>,
    pub album_count: Option<u32>,
    pub album_offset: Option<u32>,
    pub song_count: Option<u32>,
    pub song_offset: Option<u32>,
    /// Ferrotune extension: sort field for songs (name, artist, album, year, duration, playCount, dateAdded)
    pub song_sort: Option<String>,
    /// Ferrotune extension: sort direction (asc, desc)
    pub song_sort_dir: Option<String>,
    /// Ferrotune extension: sort field for albums (name, artist, year, dateAdded, lastPlayed)
    pub album_sort: Option<String>,
    /// Ferrotune extension: sort direction for albums (asc, desc)
    pub album_sort_dir: Option<String>,
    /// Ferrotune extension: sort field for artists (name, albumCount, songCount, lastPlayed, recommended)
    pub artist_sort: Option<String>,
    /// Ferrotune extension: sort direction for artists (asc, desc)
    pub artist_sort_dir: Option<String>,
    /// Ferrotune extension: inline thumbnail size ("small" or "medium")
    pub inline_images: Option<String>,
    // ===== Advanced Filter Parameters (Ferrotune extension) =====
    /// Filter songs/albums by minimum year
    pub min_year: Option<i32>,
    /// Filter songs/albums by maximum year
    pub max_year: Option<i32>,
    /// Filter songs/albums by genre (exact match)
    pub genre: Option<String>,
    /// Filter songs by minimum duration in seconds
    pub min_duration: Option<i32>,
    /// Filter songs by maximum duration in seconds
    pub max_duration: Option<i32>,
    /// Filter songs/albums by minimum user rating (1-5)
    pub min_rating: Option<i32>,
    /// Filter songs/albums by maximum user rating (1-5)
    pub max_rating: Option<i32>,
    /// Filter to only starred items
    pub starred_only: Option<bool>,
    /// Filter songs by minimum play count
    pub min_play_count: Option<i32>,
    /// Filter songs by maximum play count
    pub max_play_count: Option<i32>,
    /// Filter songs by minimum number of likes
    pub min_likes: Option<i32>,
    /// Filter songs by maximum number of likes
    pub max_likes: Option<i32>,
    /// Filter to only shuffle-excluded songs
    pub shuffle_excluded_only: Option<bool>,
    /// Filter to only disabled songs
    pub disabled_only: Option<bool>,
    /// Filter songs by minimum bitrate in kbps
    pub min_bitrate: Option<i32>,
    /// Filter songs by maximum bitrate in kbps
    pub max_bitrate: Option<i32>,
    /// Filter songs added after this ISO 8601 date (e.g., "2024-01-01")
    pub added_after: Option<String>,
    /// Filter songs added before this ISO 8601 date (e.g., "2024-12-31")
    pub added_before: Option<String>,
    /// Filter to only songs missing embedded cover art
    pub missing_cover_art: Option<bool>,
    /// Filter songs by file format (e.g., "mp3", "flac", "opus")
    pub file_format: Option<String>,
    /// Filter songs by artist name (case-insensitive substring match)
    pub artist_filter: Option<String>,
    /// Filter songs by album name (case-insensitive substring match)
    pub album_filter: Option<String>,
    /// Filter songs by title (case-insensitive substring match)
    pub title_filter: Option<String>,
    /// Filter songs last played after this ISO 8601 date (e.g., "2024-01-01")
    pub last_played_after: Option<String>,
    /// Filter songs last played before this ISO 8601 date (e.g., "2024-12-31")
    pub last_played_before: Option<String>,
    /// Filter by music folder (library) ID
    #[ts(type = "number | null")]
    pub music_folder_id: Option<i64>,
}

/// Get ORDER BY clause for song sorting with FTS rank support.
/// When `has_text` is true and no explicit sort is specified, use FTS5 rank for relevance sorting.
pub fn get_song_order_clause_for_search(
    backend: sea_orm::DbBackend,
    sort: Option<&String>,
    sort_dir: Option<&String>,
    has_text: bool,
) -> String {
    let dir = match sort_dir.map(|s| s.as_str()) {
        Some("desc") => "DESC",
        _ => "ASC",
    };

    match sort.map(|s| s.as_str()) {
        Some("artist") => format!("ar.name COLLATE NOCASE {dir}, s.title COLLATE NOCASE {dir}"),
        Some("album") => format!("al.name COLLATE NOCASE {dir}, s.title COLLATE NOCASE {dir}"),
        Some("year") => format!("s.year {dir}, s.title COLLATE NOCASE {dir}"),
        Some("trackNumber") => format!(
            "COALESCE(s.disc_number, 0) {dir}, COALESCE(s.track_number, 0) {dir}, s.title COLLATE NOCASE {dir}"
        ),
        Some("duration") => format!("s.duration {dir}, s.title COLLATE NOCASE {dir}"),
        Some("playCount") => format!("COALESCE(play_count, 0) {dir}, s.title COLLATE NOCASE {dir}"),
        Some("playStarts") => {
            format!("COALESCE(play_starts, 0) {dir}, s.title COLLATE NOCASE {dir}")
        }
        Some("listeningTime") => format!("listening_seconds {dir}, s.title COLLATE NOCASE {dir}"),
        Some(field @ ("recentPlays" | "recentListeningTime")) => {
            let stat = crate::db::repo::listening::RecentStat::from_sort_field(field)
                .expect("recent sort field");
            format!(
                "{} {dir}, s.title COLLATE NOCASE {dir}",
                stat.sql(backend, "s", "ula.user_id")
            )
        }
        Some("likes") => format!(
            "COALESCE(like_count, 0) {dir}, last_liked {dir} NULLS LAST, s.title COLLATE NOCASE {dir}"
        ),
        Some("lastPlayed") => format!("last_played {dir} NULLS LAST, s.title COLLATE NOCASE {dir}"),
        // Subqueries: `starred_at` is only selected with a starred filter
        Some("starred") => format!(
            "{} {dir} NULLS LAST, s.title COLLATE NOCASE {dir}",
            crate::db::ordering::song_starred_at_sql("s", "ula.user_id")
        ),
        Some("rating") => format!(
            "{} {dir} NULLS LAST, s.title COLLATE NOCASE {dir}",
            crate::db::ordering::song_rating_sql("s", "ula.user_id")
        ),
        Some("genre") => format!(
            "s.genre COLLATE NOCASE {dir} NULLS LAST, s.title COLLATE NOCASE {dir}"
        ),
        Some("bitRate") => format!("s.bitrate {dir} NULLS LAST, s.title COLLATE NOCASE {dir}"),
        Some("format") => format!("s.file_format COLLATE NOCASE {dir}, s.title COLLATE NOCASE {dir}"),
        Some("dateAdded") => format!("s.created_at {dir}, s.title COLLATE NOCASE {dir}"),
        Some("recommended") => recommended::order(Kind::Song),
        Some("relevance") => "fts.rank".to_string(), // explicit relevance sort
        None if has_text => "fts.rank, s.title COLLATE NOCASE ASC".to_string(), // default to relevance for FTS
        _ => format!("s.title COLLATE NOCASE {dir}"),                               // default: name
    }
}

/// Result of album order clause generation, including any extra JOINs needed.
pub struct AlbumOrderClause {
    pub order_by: String,
    /// Extra JOIN clause to prepend (for pre-aggregated stats).
    pub extra_join: Option<String>,
    /// User IDs to bind for the extra JOIN (in order).
    pub extra_join_user_ids: Vec<i64>,
}

/// Get ORDER BY clause for album sorting.
/// The last-played aggregate is scoped to the listener.
pub fn get_album_order_clause(
    sort: Option<&String>,
    sort_dir: Option<&String>,
    user_id: Option<i64>,
) -> AlbumOrderClause {
    let dir = match sort_dir.map(|s| s.as_str()) {
        Some("desc") => "DESC",
        _ => "ASC",
    };

    match AlbumSortField::parse(sort.map(|s| s.as_str())) {
        Some(AlbumSortField::Artist) => AlbumOrderClause {
            order_by: format!("ar.name COLLATE NOCASE {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::Year) => AlbumOrderClause {
            order_by: format!("a.year {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::DateAdded) => AlbumOrderClause {
            order_by: format!("a.created_at {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::Genre) => AlbumOrderClause {
            order_by: format!(
                "a.genre COLLATE NOCASE {dir} NULLS LAST, a.name COLLATE NOCASE {dir}"
            ),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::SongCount) => AlbumOrderClause {
            order_by: format!("a.song_count {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::Duration) => AlbumOrderClause {
            order_by: format!("a.duration {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::LastPlayed) => {
            let uid = user_id.unwrap_or(0);
            let extra_join = "LEFT JOIN (\
                    SELECT si.album_id, MAX(sc.played_at) AS last_album_play \
                    FROM scrobbles sc \
                    JOIN songs si ON sc.song_id = si.id \
                    WHERE sc.user_id = ? AND sc.submission \
                    GROUP BY si.album_id\
                ) _album_last_play ON _album_last_play.album_id = a.id"
                .to_string();

            AlbumOrderClause {
                order_by: format!(
                    "_album_last_play.last_album_play {dir} NULLS LAST, a.name COLLATE NOCASE {dir}"
                ),
                extra_join: Some(extra_join),
                extra_join_user_ids: vec![uid],
            }
        }
        Some(AlbumSortField::Starred) => AlbumOrderClause {
            order_by: format!("st.starred_at {dir} NULLS LAST, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::Recommended) => AlbumOrderClause {
            order_by: recommended::order(Kind::Album),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(AlbumSortField::Name) | None => AlbumOrderClause {
            order_by: format!("a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
    }
}

/// Get ORDER BY clause for artist sorting.
/// The last-played aggregate is scoped to the listener.
pub struct ArtistOrderClause {
    pub order_by: String,
    /// Extra JOIN clause to prepend (for pre-aggregated stats).
    pub extra_join: Option<String>,
    /// User IDs to bind for the extra JOIN (in order).
    pub extra_join_user_ids: Vec<i64>,
}

pub fn get_artist_order_clause(
    sort: Option<&String>,
    sort_dir: Option<&String>,
    user_id: i64,
) -> ArtistOrderClause {
    let dir = match sort_dir.map(|s| s.as_str()) {
        Some("desc") => "DESC",
        _ => "ASC",
    };

    match ArtistSortField::parse(sort.map(|s| s.as_str())) {
        Some(ArtistSortField::AlbumCount) => ArtistOrderClause {
            order_by: format!("a.album_count {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(ArtistSortField::SongCount) => ArtistOrderClause {
            order_by: format!("a.song_count {dir}, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(ArtistSortField::LastPlayed) => {
            let extra_join = "LEFT JOIN (\
                    SELECT si.artist_id, MAX(sc.played_at) AS last_artist_play \
                    FROM scrobbles sc \
                    JOIN songs si ON sc.song_id = si.id \
                    WHERE sc.user_id = ? AND sc.submission \
                    GROUP BY si.artist_id\
                ) _artist_last_play ON _artist_last_play.artist_id = a.id"
                .to_string();

            ArtistOrderClause {
                order_by: format!(
                    "_artist_last_play.last_artist_play {dir} NULLS LAST, a.name COLLATE NOCASE {dir}"
                ),
                extra_join: Some(extra_join),
                extra_join_user_ids: vec![user_id],
            }
        }
        Some(ArtistSortField::Starred) => ArtistOrderClause {
            order_by: format!("st.starred_at {dir} NULLS LAST, a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(ArtistSortField::Recommended) => ArtistOrderClause {
            order_by: recommended::order(Kind::Artist),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
        Some(ArtistSortField::Name) | None => ArtistOrderClause {
            order_by: format!("a.name COLLATE NOCASE {dir}"),
            extra_join: None,
            extra_join_user_ids: vec![],
        },
    }
}

/// Build WHERE clause conditions for song filters
pub struct SongFilterConditions {
    recommended_query: Option<String>,
    has_user_filters: bool,
    pub conditions: Vec<String>,
    pub has_rating_filter: bool,
    pub has_starred_filter: bool,
    /// The conditions reference the user's like counts (`lk`).
    pub has_likes_filter: bool,
}

pub fn build_song_filter_conditions(params: &SearchParams, user_id: i64) -> SongFilterConditions {
    let mut conditions = Vec::new();
    let has_rating_filter = params.min_rating.is_some() || params.max_rating.is_some();
    let has_starred_filter =
        params.starred_only.unwrap_or(false) || is_starred_sort(params.song_sort.as_ref());
    let has_shuffle_exclude_filter = params.shuffle_excluded_only.unwrap_or(false);

    if let Some(min_year) = params.min_year {
        conditions.push(format!("s.year >= {}", min_year));
    }
    if let Some(max_year) = params.max_year {
        conditions.push(format!("s.year <= {}", max_year));
    }
    if let Some(ref genre) = params.genre {
        // Escape single quotes for SQL safety
        let escaped_genre = genre.replace('\'', "''");
        conditions.push(format!("s.genre = '{}'", escaped_genre));
    }
    if let Some(min_duration) = params.min_duration {
        conditions.push(format!("s.duration >= {}", min_duration));
    }
    if let Some(max_duration) = params.max_duration {
        conditions.push(format!("s.duration <= {}", max_duration));
    }
    if let Some(min_rating) = params.min_rating {
        conditions.push(format!("COALESCE(r.rating, 0) >= {}", min_rating));
    }
    if let Some(max_rating) = params.max_rating {
        conditions.push(format!("COALESCE(r.rating, 0) <= {}", max_rating));
    }
    if params.starred_only.unwrap_or(false) {
        // starred table uses composite PK (user_id, item_type, item_id) - no 'id' column
        conditions.push("st.item_id IS NOT NULL".to_string());
    }
    if let Some(min_pc) = params.min_play_count {
        conditions.push(format!("COALESCE(pc.play_count, 0) >= {}", min_pc));
    }
    if let Some(max_pc) = params.max_play_count {
        conditions.push(format!("COALESCE(pc.play_count, 0) <= {}", max_pc));
    }
    if let Some(min_likes) = params.min_likes {
        conditions.push(format!("COALESCE(lk.like_count, 0) >= {}", min_likes));
    }
    if let Some(max_likes) = params.max_likes {
        conditions.push(format!("COALESCE(lk.like_count, 0) <= {}", max_likes));
    }
    if has_shuffle_exclude_filter {
        // Filter to only show songs that are in the shuffle_excludes table for this user
        conditions.push(format!(
            "EXISTS (SELECT 1 FROM shuffle_excludes se WHERE se.song_id = s.id AND se.user_id = {})",
            user_id
        ));
    }
    // Disabled filter
    if params.disabled_only.unwrap_or(false) {
        // Filter to only show songs that are in the disabled_songs table for this user
        conditions.push(format!(
            "EXISTS (SELECT 1 FROM disabled_songs ds WHERE ds.song_id = s.id AND ds.user_id = {})",
            user_id
        ));
    }
    // Bitrate filters
    if let Some(min_bitrate) = params.min_bitrate {
        conditions.push(format!("COALESCE(s.bitrate, 0) >= {}", min_bitrate));
    }
    if let Some(max_bitrate) = params.max_bitrate {
        conditions.push(format!("COALESCE(s.bitrate, 999999) <= {}", max_bitrate));
    }
    // Date added filters (ISO 8601 date strings)
    if let Some(ref added_after) = params.added_after {
        let escaped_date = added_after.replace('\'', "''");
        conditions.push(format!("date(s.created_at) >= '{}'", escaped_date));
    }
    if let Some(ref added_before) = params.added_before {
        let escaped_date = added_before.replace('\'', "''");
        conditions.push(format!("date(s.created_at) <= '{}'", escaped_date));
    }
    // Missing cover art filter - checks for songs without a thumbnail in the cache
    if params.missing_cover_art.unwrap_or(false) {
        conditions.push(
            "NOT EXISTS (SELECT 1 FROM thumbnails t WHERE t.item_id = s.id AND t.item_type = 'song')"
                .to_string(),
        );
    }
    // File format filter
    if let Some(ref format) = params.file_format {
        let escaped_format = format.replace('\'', "''").to_lowercase();
        conditions.push(format!("LOWER(s.file_format) = '{}'", escaped_format));
    }
    // Text field filters (case-insensitive substring match)
    if let Some(ref artist_filter) = params.artist_filter {
        let escaped = artist_filter.replace('\'', "''");
        conditions.push(format!("ar.name LIKE '%{}%' COLLATE NOCASE", escaped));
    }
    if let Some(ref album_filter) = params.album_filter {
        let escaped = album_filter.replace('\'', "''");
        conditions.push(format!("al.name LIKE '%{}%' COLLATE NOCASE", escaped));
    }
    if let Some(ref title_filter) = params.title_filter {
        let escaped = title_filter.replace('\'', "''");
        conditions.push(format!("s.title LIKE '%{}%' COLLATE NOCASE", escaped));
    }
    // Last played date filters
    if let Some(ref last_played_after) = params.last_played_after {
        let escaped_date = last_played_after.replace('\'', "''");
        conditions.push(format!("date(pc.last_played) >= '{}'", escaped_date));
    }
    if let Some(ref last_played_before) = params.last_played_before {
        let escaped_date = last_played_before.replace('\'', "''");
        conditions.push(format!("date(pc.last_played) <= '{}'", escaped_date));
    }
    // Music folder (library) filter
    if let Some(music_folder_id) = params.music_folder_id {
        conditions.push(format!("s.music_folder_id = {}", music_folder_id));
    }

    let has_user_filters = !conditions.is_empty();
    conditions.push("s.marked_for_deletion_at IS NULL".to_string());
    SongFilterConditions {
        recommended_query: None,
        has_user_filters,
        conditions,
        has_rating_filter,
        has_starred_filter,
        has_likes_filter: params.min_likes.is_some() || params.max_likes.is_some(),
    }
}

/// Build WHERE clause conditions for album filters
pub fn build_album_filter_conditions(params: &SearchParams) -> Vec<String> {
    let mut conditions = Vec::new();

    if let Some(min_year) = params.min_year {
        conditions.push(format!("a.year >= {}", min_year));
    }
    if let Some(max_year) = params.max_year {
        conditions.push(format!("a.year <= {}", max_year));
    }
    if let Some(ref genre) = params.genre {
        let escaped_genre = genre.replace('\'', "''");
        conditions.push(format!("a.genre = '{}'", escaped_genre));
    }
    if params.min_rating.is_some() || params.max_rating.is_some() {
        if let Some(min_rating) = params.min_rating {
            conditions.push(format!("COALESCE(r.rating, 0) >= {}", min_rating));
        }
        if let Some(max_rating) = params.max_rating {
            conditions.push(format!("COALESCE(r.rating, 0) <= {}", max_rating));
        }
    }
    if params.starred_only.unwrap_or(false) {
        // starred table uses composite PK (user_id, item_type, item_id) - no 'id' column
        conditions.push("st.item_id IS NOT NULL".to_string());
    }
    // Music folder (library) filter - albums have songs from a specific folder
    if let Some(music_folder_id) = params.music_folder_id {
        conditions.push(format!(
            "EXISTS (SELECT 1 FROM songs s_mf WHERE s_mf.album_id = a.id AND s_mf.music_folder_id = {})",
            music_folder_id
        ));
    }
    // Artist name filter (case-insensitive substring match on album artist)
    if let Some(ref artist_filter) = params.artist_filter {
        let escaped = artist_filter.replace('\'', "''");
        conditions.push(format!("ar.name LIKE '%{}%' COLLATE NOCASE", escaped));
    }

    conditions
}

/// The ORDER BY of a song search.
fn song_search_order(
    database: &Database,
    params: &SearchParams,
    has_text: bool,
) -> crate::error::Result<String> {
    if is_postgres(database) {
        if params.song_sort.as_deref() == Some("relevance") {
            return Err(crate::error::Error::InvalidRequest(
                "relevance song sorting is not supported on PostgreSQL".to_string(),
            ));
        }
        if has_text && params.song_sort.is_none() {
            // PostgreSQL and SQLite use different full-text ranking functions.
            // Use a stable documented fallback instead of hydrating every match
            // and pretending the backends share a relevance score.
            return Ok("s.title COLLATE NOCASE ASC, s.id ASC".to_string());
        }
    }
    Ok(format!(
        "{}, s.id ASC",
        get_song_order_clause_for_search(
            database.sea_backend(),
            params.song_sort.as_ref(),
            params.song_sort_dir.as_ref(),
            has_text,
        )
    ))
}

/// Fill a page that isn't full with songs that match the text less exactly:
/// inside a word, or despite typos.
#[allow(clippy::too_many_arguments)]
async fn add_similar_songs(
    database: &Database,
    user_id: i64,
    text: &TextSearch,
    filter_conds: &SongFilterConditions,
    song_order: &str,
    songs: &mut Vec<crate::db::models::Song>,
    limit: i64,
) -> crate::error::Result<()> {
    if songs.len() as i64 >= limit {
        return Ok(());
    }
    let Some(widened) = text.widened(database, songs.is_empty()).await? else {
        return Ok(());
    };
    let candidates = search_songs_unified(
        database,
        user_id,
        Some(&widened),
        filter_conds,
        song_order,
        Some((limit + SIMILAR_CANDIDATES, 0)),
    )
    .await?;
    text.append_closest(
        songs,
        candidates,
        limit,
        |song: &crate::db::models::Song| &song.id,
        |song| {
            format!(
                "{} {} {}",
                song.title,
                song.artist_name,
                song.album_name.as_deref().unwrap_or_default()
            )
        },
    );
    Ok(())
}

/// Search songs with filters and sorting, returning the raw Song models.
/// This is a reusable function for materializing search-based queues.
///
/// If `query` is empty or "*", returns all songs matching the filters.
pub async fn search_songs_for_queue(
    database: &Database,
    user_id: i64,
    query: &str,
    params: &SearchParams,
) -> crate::error::Result<Vec<crate::db::models::Song>> {
    let trimmed_query = query.trim_matches('"');
    let text = TextSearch::new(database, trimmed_query).await?;
    if text.is_none() && !is_wildcard(trimmed_query) {
        return Ok(vec![]);
    }

    let mut filter_conds = build_song_filter_conditions(params, user_id);
    if params.song_sort.as_deref() == Some("recommended") {
        filter_conds.recommended_query = Some(trimmed_query.to_owned());
    }
    let song_order = song_search_order(database, params, text.is_some())?;

    let mut songs = search_songs_unified::<crate::db::models::Song>(
        database,
        user_id,
        text.as_ref().map(TextSearch::exact).as_ref(),
        &filter_conds,
        &song_order,
        None,
    )
    .await?;

    // Similar matches keep search-based queues consistent with the search endpoint.
    if let Some(text) = &text {
        let limit = params.song_count.map(|c| c as i64).unwrap_or(50);
        add_similar_songs(
            database,
            user_id,
            text,
            &filter_conds,
            &song_order,
            &mut songs,
            limit,
        )
        .await?;
    }

    Ok(songs)
}

/// A song search as a live queue runs it (see `api::queue_live`): the same
/// query, filters and order as `search_songs_for_queue`, without songs the
/// user disabled.
struct LiveSongSearch {
    text: Option<TextMatch>,
    filter_conds: SongFilterConditions,
    song_order: String,
}

impl LiveSongSearch {
    /// `None` when the query can't match anything.
    async fn new(
        database: &Database,
        user_id: i64,
        query: &str,
        params: &SearchParams,
    ) -> crate::error::Result<Option<Self>> {
        let trimmed_query = query.trim_matches('"');
        let text = TextSearch::new(database, trimmed_query).await?;
        if text.is_none() && !is_wildcard(trimmed_query) {
            return Ok(None);
        }
        let song_order = song_search_order(database, params, text.is_some())?;
        let mut filter_conds = build_song_filter_conditions(params, user_id);
        if params.song_sort.as_deref() == Some("recommended") {
            filter_conds.recommended_query = Some(trimmed_query.to_owned());
        }
        filter_conds.conditions.push(format!(
            "NOT EXISTS (SELECT 1 FROM disabled_songs ds \
             WHERE ds.song_id = s.id AND ds.user_id = {user_id})"
        ));
        Ok(Some(Self {
            text: text.as_ref().map(TextSearch::exact),
            filter_conds,
            song_order,
        }))
    }
}

#[derive(sea_orm::FromQueryResult)]
struct SongIdRow {
    id: String,
}

/// Shuffle supplies its own order. A whole-library shuffle only needs visible IDs,
/// so avoid loading audio metadata and aggregating listening history for every song.
pub(crate) async fn unordered_library_ids(
    database: &Database,
    user_id: i64,
    query: &str,
    params: &SearchParams,
) -> crate::error::Result<Option<Vec<String>>> {
    if !matches!(query, "" | "*") {
        return Ok(None);
    }
    let filters = build_song_filter_conditions(params, user_id);
    if filters.has_user_filters {
        return Ok(None);
    }
    Ok(Some(library_ids(database, user_id, None, None).await?))
}

/// A stored recommended queue needs only the ordered ids. The inner
/// recommendation join already scopes songs to enabled, accessible folders.
/// Disabled tracks are removed by the caller, preserving an explicit start.
pub(crate) async fn recommended_library_ids(
    database: &Database,
    user_id: i64,
    params: &SearchParams,
) -> crate::error::Result<Option<Vec<String>>> {
    if params.song_sort.as_deref() != Some("recommended")
        || build_song_filter_conditions(params, user_id).has_user_filters
    {
        return Ok(None);
    }
    let sql = format!(
        "SELECT s.id FROM songs s {} ORDER BY {}, s.id ASC",
        recommended::join(Kind::Song, user_id, is_postgres(database)),
        recommended::order(Kind::Song)
    );
    let rows = query_all_for_backend::<SongIdRow>(database, &sql, vec![]).await?;
    Ok(Some(rows.into_iter().map(|row| row.id).collect()))
}

/// Default library pages use the same narrow projection as shuffle. Keep
/// their server-defined order and tie breaker, including on deep offsets.
async fn library_ids(
    database: &Database,
    user_id: i64,
    order: Option<&str>,
    page: Option<(i64, i64)>,
) -> crate::error::Result<Vec<String>> {
    let pg = is_postgres(database);
    let mut sql = String::from(
        "SELECT s.id FROM songs s
        INNER JOIN artists ar ON s.artist_id = ar.id
        INNER JOIN music_folders mf ON s.music_folder_id = mf.id
        INNER JOIN user_library_access ula ON ula.music_folder_id = mf.id
        WHERE mf.enabled AND s.marked_for_deletion_at IS NULL AND ula.user_id = ",
    );
    let mut binds = Vec::new();
    push_bind(&mut sql, &mut binds, user_id, pg);
    sql.push_str(
        " AND NOT EXISTS (SELECT 1 FROM disabled_songs ds
        WHERE ds.song_id = s.id AND ds.user_id = ula.user_id)",
    );
    if let Some(order) = order {
        append_song_order(&mut sql, &mut binds, pg, order, page, None);
    }
    let rows = query_all_for_backend::<SongIdRow>(database, &sql, binds).await?;
    Ok(rows.into_iter().map(|row| row.id).collect())
}

/// Song ids of a live song-search queue, `limit` from `offset` (all when
/// `limit` is `None`).
pub async fn live_search_song_ids(
    database: &Database,
    user_id: i64,
    query: &str,
    params: &SearchParams,
    offset: usize,
    limit: Option<usize>,
) -> crate::error::Result<Vec<String>> {
    let Some(search) = LiveSongSearch::new(database, user_id, query, params).await? else {
        return Ok(vec![]);
    };
    let page = limit.map(|limit| (limit as i64, offset as i64));
    if search.text.is_none()
        && !search.filter_conds.has_user_filters
        && matches!(params.song_sort.as_deref(), None | Some("title" | "name"))
    {
        // The first edit snapshots the entire live list in its original order.
        let mut ids = library_ids(database, user_id, Some(&search.song_order), page).await?;
        if limit.is_none() {
            ids.drain(..offset.min(ids.len()));
        }
        return Ok(ids);
    }
    let rows: Vec<SongIdRow> = search_songs_unified(
        database,
        user_id,
        search.text.as_ref(),
        &search.filter_conds,
        &search.song_order,
        page,
    )
    .await?;
    let rows = if limit.is_none() && offset > 0 {
        rows.into_iter().skip(offset).collect()
    } else {
        rows
    };
    Ok(rows.into_iter().map(|row| row.id).collect())
}

/// Number of songs in a live song-search queue.
pub async fn count_live_search_songs(
    database: &Database,
    user_id: i64,
    query: &str,
    params: &SearchParams,
) -> crate::error::Result<i64> {
    let Some(search) = LiveSongSearch::new(database, user_id, query, params).await? else {
        return Ok(0);
    };
    count_songs_unified(
        database,
        user_id,
        search.text.as_ref(),
        &search.filter_conds,
    )
    .await
}

/// Result type for artist search
pub struct ArtistSearchResult {
    pub artists: Vec<crate::db::models::Artist>,
    pub total: Option<i64>,
}

/// Search artists with filtering support.
/// Returns artists along with optional total count for pagination.
pub async fn search_artists(
    database: &Database,
    user_id: i64,
    query: &str,
    text: Option<&TextSearch>,
    params: &SearchParams,
    limit: i64,
    offset: i64,
) -> crate::error::Result<ArtistSearchResult> {
    let trimmed_query = query.trim_matches('"');

    let artist_has_starred_filter =
        params.starred_only.unwrap_or(false) || is_starred_sort(params.artist_sort.as_ref());
    let artist_has_rating_filter = params.min_rating.is_some() || params.max_rating.is_some();

    // Filter conditions (reused by every query below).
    let mut artist_filter_conds: Vec<String> = Vec::new();
    if params.starred_only.unwrap_or(false) {
        artist_filter_conds.push("st.item_id IS NOT NULL".to_string());
    }
    if let Some(min_rating) = params.min_rating {
        artist_filter_conds.push(format!("COALESCE(r.rating, 0) >= {}", min_rating));
    }
    if let Some(max_rating) = params.max_rating {
        artist_filter_conds.push(format!("COALESCE(r.rating, 0) <= {}", max_rating));
    }
    if let Some(music_folder_id) = params.music_folder_id {
        artist_filter_conds.push(format!(
            "EXISTS (SELECT 1 FROM songs s_mf WHERE s_mf.artist_id = a.id AND s_mf.music_folder_id = {})",
            music_folder_id
        ));
    }
    if let Some(ref artist_filter) = params.artist_filter {
        let escaped = artist_filter.replace('\'', "''");
        artist_filter_conds.push(format!("a.name LIKE '%{}%' COLLATE NOCASE", escaped));
    }

    let artist_order_clause = get_artist_order_clause(
        params.artist_sort.as_ref(),
        params.artist_sort_dir.as_ref(),
        user_id,
    );
    let artist_order = &artist_order_clause.order_by;

    // Returns SQL+binds for the primary query (when `count_only` = false)
    // or its COUNT(*) equivalent.
    let build_query = |text: Option<&TextMatch>,
                       page: Option<(i64, i64)>|
     -> (String, Vec<Value>) {
        let count_only = page.is_none();
        let pg = is_postgres(database);
        let mut sql = String::new();
        let mut binds: Vec<Value> = Vec::new();

        if count_only {
            sql.push_str("SELECT COUNT(*) AS count FROM artists a");
        } else {
            sql.push_str("SELECT a.* FROM artists a");
        }

        if !count_only {
            if params.artist_sort.as_deref() == Some("recommended") {
                sql.push_str(&recommended::join(Kind::Artist, user_id, pg));
            }
            if let Some(ref extra_join) = artist_order_clause.extra_join {
                append_extra_join_with_user_binds(
                    &mut sql,
                    &mut binds,
                    extra_join,
                    &artist_order_clause.extra_join_user_ids,
                    pg,
                );
            }
        }

        if artist_has_rating_filter {
            sql.push_str(
                " LEFT JOIN ratings r ON r.item_id = a.id AND r.item_type = 'artist' AND r.user_id = ",
            );
            push_bind(&mut sql, &mut binds, user_id, pg);
        }
        if artist_has_starred_filter {
            sql.push_str(
                " LEFT JOIN starred st ON st.item_id = a.id AND st.item_type = 'artist' AND st.user_id = ",
            );
            push_bind(&mut sql, &mut binds, user_id, pg);
        }
        if !pg && text.is_some() {
            sql.push_str(" INNER JOIN artists_fts fts ON a.id = fts.artist_id");
        }

        // Enabled-library EXISTS predicate.
        sql.push_str(" WHERE EXISTS (SELECT 1 FROM songs s_check \
                       JOIN music_folders mf_check ON s_check.music_folder_id = mf_check.id \
                       JOIN user_library_access ula_check ON ula_check.music_folder_id = mf_check.id \
                       WHERE s_check.artist_id = a.id AND ");
        sql.push_str(if pg {
            "mf_check.enabled"
        } else {
            "mf_check.enabled = 1"
        });
        sql.push_str(" AND ula_check.user_id = ");
        push_bind(&mut sql, &mut binds, user_id, pg);
        sql.push(')');

        if let Some(text) = text {
            if pg {
                text.push_postgres(&mut sql, &mut binds, Target::Artist, "a.id");
            } else {
                sql.push_str(" AND artists_fts MATCH ");
                push_bind(&mut sql, &mut binds, text.fts5(), false);
            }
        }

        for condition in &artist_filter_conds {
            sql.push_str(" AND ");
            if pg {
                sql.push_str(&sqlite_case_insensitive_sql_to_postgres(condition));
            } else {
                sql.push_str(condition);
            }
        }

        if let Some((limit, offset)) = page {
            sql.push_str(" ORDER BY ");
            if params.artist_sort.as_deref() == Some("recommended") {
                recommended::prioritize_name(&mut sql, &mut binds, pg, "a.name", trimmed_query);
            }
            if pg {
                sql.push_str(&sqlite_case_insensitive_sql_to_postgres(artist_order));
            } else {
                sql.push_str(artist_order);
            }
            sql.push_str(", a.id ASC");
            sql.push_str(" LIMIT ");
            push_bind(&mut sql, &mut binds, limit, pg);
            sql.push_str(" OFFSET ");
            push_bind(&mut sql, &mut binds, offset, pg);
        }
        (sql, binds)
    };

    let exact = text.map(TextSearch::exact);
    let (sql, binds) = build_query(exact.as_ref(), Some((limit, offset)));
    let mut artists =
        query_all_for_backend::<crate::db::models::Artist>(database, &sql, binds).await?;
    let (count_sql, count_binds) = build_query(exact.as_ref(), None);
    let total = query_one_for_backend::<CountRow>(database, &count_sql, count_binds)
        .await?
        .map_or(0, |row| row.count);

    let original_len = artists.len();
    if let Some(text) = text.filter(|_| offset == 0 && (artists.len() as i64) < limit) {
        if let Some(widened) = text.widened(database, artists.is_empty()).await? {
            let (sql, binds) = build_query(Some(&widened), Some((limit + SIMILAR_CANDIDATES, 0)));
            let candidates =
                query_all_for_backend::<crate::db::models::Artist>(database, &sql, binds).await?;
            text.append_closest(
                &mut artists,
                candidates,
                limit,
                |artist| &artist.id,
                |artist| artist.name.clone(),
            );
        }
    }

    // Similar matches are appended on the first page; include them in the total.
    let total = Some(total + (artists.len() - original_len) as i64);

    Ok(ArtistSearchResult { artists, total })
}

/// Result type for album search
pub struct AlbumSearchResult {
    pub albums: Vec<crate::db::models::Album>,
    pub total: Option<i64>,
}

/// Search albums with filtering support.
/// Returns albums along with optional total count for pagination.
pub async fn search_albums(
    database: &Database,
    user_id: i64,
    query: &str,
    text: Option<&TextSearch>,
    params: &SearchParams,
    limit: i64,
    offset: i64,
) -> crate::error::Result<AlbumSearchResult> {
    let trimmed_query = query.trim_matches('"');

    let album_order_clause = get_album_order_clause(
        params.album_sort.as_ref(),
        params.album_sort_dir.as_ref(),
        Some(user_id),
    );
    let album_order = &album_order_clause.order_by;

    let album_filter_conds = build_album_filter_conditions(params);
    let album_has_rating_filter = params.min_rating.is_some() || params.max_rating.is_some();
    let album_has_starred_filter =
        params.starred_only.unwrap_or(false) || is_starred_sort(params.album_sort.as_ref());
    let pg = is_postgres(database);

    // Helper to build the primary or count query.
    let build_query = |text: Option<&TextMatch>,
                       page: Option<(i64, i64)>|
     -> (String, Vec<Value>) {
        let count_only = page.is_none();
        let mut sql = String::new();
        let mut binds: Vec<Value> = Vec::new();

        if count_only {
            sql.push_str("SELECT COUNT(*) AS count FROM albums a INNER JOIN artists ar ON a.artist_id = ar.id");
        } else {
            sql.push_str("SELECT a.*, ar.name AS artist_name FROM albums a INNER JOIN artists ar ON a.artist_id = ar.id");
        }

        if !count_only {
            if params.album_sort.as_deref() == Some("recommended") {
                sql.push_str(&recommended::join(Kind::Album, user_id, pg));
            }
            if let Some(ref extra_join) = album_order_clause.extra_join {
                append_extra_join_with_user_binds(
                    &mut sql,
                    &mut binds,
                    extra_join,
                    &album_order_clause.extra_join_user_ids,
                    pg,
                );
            }
        }

        if album_has_rating_filter {
            sql.push_str(
                " LEFT JOIN ratings r ON r.item_id = a.id AND r.item_type = 'album' AND r.user_id = ",
            );
            push_bind(&mut sql, &mut binds, user_id, pg);
        }
        if album_has_starred_filter {
            sql.push_str(
                " LEFT JOIN starred st ON st.item_id = a.id AND st.item_type = 'album' AND st.user_id = ",
            );
            push_bind(&mut sql, &mut binds, user_id, pg);
        }
        if !pg && text.is_some() {
            sql.push_str(" INNER JOIN albums_fts fts ON a.id = fts.album_id");
        }

        sql.push_str(" WHERE EXISTS (SELECT 1 FROM songs s_check \
                       JOIN music_folders mf_check ON s_check.music_folder_id = mf_check.id \
                       JOIN user_library_access ula_check ON ula_check.music_folder_id = mf_check.id \
                       WHERE s_check.album_id = a.id AND ");
        sql.push_str(if pg {
            "mf_check.enabled"
        } else {
            "mf_check.enabled = 1"
        });
        sql.push_str(" AND ula_check.user_id = ");
        push_bind(&mut sql, &mut binds, user_id, pg);
        sql.push(')');

        if let Some(text) = text {
            if pg {
                text.push_postgres(&mut sql, &mut binds, Target::Album, "a.id");
            } else {
                sql.push_str(" AND albums_fts MATCH ");
                push_bind(&mut sql, &mut binds, text.fts5(), false);
            }
        }

        for condition in &album_filter_conds {
            sql.push_str(" AND ");
            if pg {
                sql.push_str(&sqlite_case_insensitive_sql_to_postgres(condition));
            } else {
                sql.push_str(condition);
            }
        }

        if let Some((limit, offset)) = page {
            sql.push_str(" ORDER BY ");
            if params.album_sort.as_deref() == Some("recommended") {
                recommended::prioritize_name(&mut sql, &mut binds, pg, "a.name", trimmed_query);
            }
            if pg {
                sql.push_str(&sqlite_case_insensitive_sql_to_postgres(album_order));
            } else {
                sql.push_str(album_order);
            }
            sql.push_str(", a.id ASC");
            sql.push_str(" LIMIT ");
            push_bind(&mut sql, &mut binds, limit, pg);
            sql.push_str(" OFFSET ");
            push_bind(&mut sql, &mut binds, offset, pg);
        }
        (sql, binds)
    };

    let exact = text.map(TextSearch::exact);
    let (sql, binds) = build_query(exact.as_ref(), Some((limit, offset)));
    let mut albums =
        query_all_for_backend::<crate::db::models::Album>(database, &sql, binds).await?;
    let (count_sql, count_binds) = build_query(exact.as_ref(), None);
    let total = query_one_for_backend::<CountRow>(database, &count_sql, count_binds)
        .await?
        .map_or(0, |row| row.count);

    let original_len = albums.len();
    if let Some(text) = text.filter(|_| offset == 0 && (albums.len() as i64) < limit) {
        if let Some(widened) = text.widened(database, albums.is_empty()).await? {
            let (sql, binds) = build_query(Some(&widened), Some((limit + SIMILAR_CANDIDATES, 0)));
            let candidates =
                query_all_for_backend::<crate::db::models::Album>(database, &sql, binds).await?;
            text.append_closest(
                &mut albums,
                candidates,
                limit,
                |album| &album.id,
                |album| format!("{} {}", album.name, album.artist_name),
            );
        }
    }

    // Similar matches are appended on the first page; include them in the total.
    let total = Some(total + (albums.len() - original_len) as i64);

    Ok(AlbumSearchResult { albums, total })
}

/// Result type for song search
pub struct SongSearchResult {
    pub songs: Vec<crate::db::models::Song>,
    pub total: Option<i64>,
}

/// Search songs with filtering and sorting support.
/// Returns songs along with optional total count for pagination.
pub async fn search_songs(
    database: &Database,
    user_id: i64,
    query: &str,
    text: Option<&TextSearch>,
    params: &SearchParams,
    limit: i64,
    offset: i64,
) -> crate::error::Result<SongSearchResult> {
    let trimmed_query = query.trim_matches('"');

    let mut filter_conds = build_song_filter_conditions(params, user_id);
    if params.song_sort.as_deref() == Some("recommended") {
        filter_conds.recommended_query = Some(trimmed_query.to_owned());
    }
    let song_order = song_search_order(database, params, text.is_some())?;

    let exact = text.map(TextSearch::exact);
    let mut songs = search_songs_unified::<crate::db::models::Song>(
        database,
        user_id,
        exact.as_ref(),
        &filter_conds,
        &song_order,
        Some((limit, offset)),
    )
    .await?;
    let total = count_songs_unified(database, user_id, exact.as_ref(), &filter_conds).await?;

    let original_len = songs.len();
    if let Some(text) = text.filter(|_| offset == 0) {
        add_similar_songs(
            database,
            user_id,
            text,
            &filter_conds,
            &song_order,
            &mut songs,
            limit,
        )
        .await?;
    }

    // Similar matches are appended on the first page; include them in the total.
    let total = Some(total + (songs.len() - original_len) as i64);

    Ok(SongSearchResult { songs, total })
}

#[cfg(test)]
mod sort_field_tests {
    use super::*;
    use crate::api::common::sort_fields::SongSortField;

    fn s(value: &str) -> String {
        value.to_string()
    }

    /// Every album sort field orders differently from the name default, so a
    /// field the menus offer is never silently ignored.
    #[test]
    fn every_album_sort_field_has_its_own_order() {
        let name = get_album_order_clause(Some(&s("name")), None, Some(1)).order_by;
        for field in AlbumSortField::ALL {
            if *field == AlbumSortField::Name {
                continue;
            }
            let order = get_album_order_clause(Some(&s(field.as_str())), None, Some(1)).order_by;
            assert_ne!(order, name, "album sort {field:?} falls back to name");
        }
    }

    #[test]
    fn every_artist_sort_field_has_its_own_order() {
        let name = get_artist_order_clause(Some(&s("name")), None, 1).order_by;
        for field in ArtistSortField::ALL {
            if *field == ArtistSortField::Name {
                continue;
            }
            let order = get_artist_order_clause(Some(&s(field.as_str())), None, 1).order_by;
            assert_ne!(order, name, "artist sort {field:?} falls back to name");
        }
    }

    /// Library search orders by every song field except the ones that only
    /// mean something in views with their own order.
    #[test]
    fn every_song_sort_field_has_its_own_search_order() {
        let backend = sea_orm::DbBackend::Sqlite;
        let name = get_song_order_clause_for_search(backend, Some(&s("name")), None, false);
        for field in SongSortField::ALL {
            if matches!(
                field,
                SongSortField::Name | SongSortField::Custom | SongSortField::AddedToPlaylist
            ) {
                continue;
            }
            let order =
                get_song_order_clause_for_search(backend, Some(&s(field.as_str())), None, false);
            assert_ne!(order, name, "song sort {field:?} falls back to name");
        }
    }
}

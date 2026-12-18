//! Compact, access-scoped inputs for all Rediscover sections in one read.
use crate::db::Database;
use crate::error::Result;
use chrono::{DateTime, Utc};
use sea_orm::{DbBackend, FromQueryResult, Statement};

#[derive(Default, FromQueryResult)]
pub(crate) struct Track {
    pub id: String,
    pub album_id: Option<String>,
    pub genre: Option<String>,
    pub disc_number: i32,
    pub track_number: Option<i32>,
    pub plays: i64,
    pub recent: i64,
    pub last_heard: Option<i64>,
    pub anniversary: Option<i64>,
    pub favorite: bool,
    pub rating: Option<i32>,
}

pub(crate) async fn tracks(db: &Database, user: i64, now: DateTime<Utc>) -> Result<Vec<Track>> {
    let backend = db.sea_backend();
    let (uid, played, listened, month_day) = match backend {
        DbBackend::Postgres => (
            "$1",
            "EXTRACT(EPOCH FROM played_at)",
            "EXTRACT(EPOCH FROM listened_at)",
            "to_char(to_timestamp(stamp) AT TIME ZONE 'UTC', 'MM-DD')",
        ),
        _ => (
            "?1",
            "unixepoch(played_at)",
            "unixepoch(listened_at)",
            "strftime('%m-%d',stamp,'unixepoch')",
        ),
    };
    let today = now.format("%m-%d");
    let midnight = now
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .unwrap()
        .and_utc()
        .timestamp();
    let week = now.timestamp() - 7 * 86400;
    let sql = format!(
        r#"
        WITH events AS (
            SELECT song_id, CAST({played} AS BIGINT) AS stamp, play_count AS plays, 0 AS listens
            FROM scrobbles WHERE user_id = {uid} AND submission = TRUE AND play_count > 0
            UNION ALL
            SELECT song_id, CAST({listened} AS BIGINT), 0, 1
            FROM listening_sessions WHERE user_id = {uid} AND NOT skipped AND duration_seconds > 0
        ), history AS (
            SELECT song_id, MAX(stamp) AS last_heard,
                MAX(CASE WHEN stamp < {midnight} AND {month_day} = '{today}' THEN stamp END) AS anniversary,
                CAST(SUM(plays) AS BIGINT) AS plays, CAST(SUM(listens) AS BIGINT) AS listens,
                CAST(SUM(CASE WHEN stamp >= {week} THEN plays ELSE 0 END) AS BIGINT) AS recent_plays,
                CAST(SUM(CASE WHEN stamp >= {week} THEN listens ELSE 0 END) AS BIGINT) AS recent_listens
            FROM events GROUP BY song_id
        )
        SELECT s.id, s.album_id, s.genre, s.disc_number, s.track_number, h.last_heard, h.anniversary,
               COALESCE(CASE WHEN h.plays > h.listens THEN h.plays ELSE h.listens END,0) AS plays,
               COALESCE(CASE WHEN h.recent_plays > h.recent_listens THEN h.recent_plays ELSE h.recent_listens END,0) AS recent,
               (f.item_id IS NOT NULL) AS favorite, r.rating
        FROM songs s
        JOIN music_folders m ON m.id=s.music_folder_id AND m.enabled=TRUE
        JOIN user_library_access a ON a.music_folder_id=m.id AND a.user_id={uid}
        LEFT JOIN history h ON h.song_id=s.id
        LEFT JOIN starred f ON f.item_id=s.id AND f.item_type='song' AND f.user_id={uid}
        LEFT JOIN ratings r ON r.item_id=s.id AND r.item_type='song' AND r.user_id={uid}
        WHERE s.marked_for_deletion_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM disabled_songs d WHERE d.song_id=s.id AND d.user_id={uid})
          AND NOT EXISTS (SELECT 1 FROM shuffle_excludes x WHERE x.song_id=s.id AND x.user_id={uid})
    "#
    );
    Ok(
        Track::find_by_statement(Statement::from_sql_and_values(backend, sql, [user.into()]))
            .all(db.conn())
            .await?,
    )
}

//! Group sessions before returning them to the application. Prior scrobbles count
//! as evidence of familiarity, never as additional timed sessions.
use crate::db::Database;
use crate::error::Result;
use chrono::NaiveDate;
use sea_orm::{DbBackend, FromQueryResult, Statement};

#[derive(FromQueryResult)]
pub(crate) struct DaySong {
    pub day: String,
    pub song: String,
    pub artist_id: String,
    pub artist: String,
    pub genre: String,
    pub first_day: String,
    pub sessions: i64,
    pub seconds: i64,
    pub skips: i64,
    pub completions: i64,
}

pub(crate) async fn activity(
    db: &Database,
    user: i64,
    ranges: [(NaiveDate, NaiveDate); 2],
) -> Result<Vec<DaySong>> {
    let backend = db.sea_backend();
    let (uid, day, play_day) = match backend {
        DbBackend::Postgres => (
            "$1",
            "to_char(listened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
            "to_char(played_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
        ),
        _ => ("?1", "date(listened_at)", "date(played_at)"),
    };
    let [(a, b), (c, d)] = ranges;
    // Only validated calendar dates are interpolated. Aggregate earlier history
    // once per song, rather than issuing a history lookup for each calendar cell.
    let sql = format!(
        r#"
        WITH firsts AS (
            SELECT song_id, MIN(first_day) AS first_day FROM (
                SELECT song_id, MIN({day}) AS first_day FROM listening_sessions
                WHERE user_id = {uid} AND duration_seconds > 0 GROUP BY song_id
                UNION ALL
                SELECT song_id, MIN({play_day}) FROM scrobbles
                WHERE user_id = {uid} AND submission = TRUE AND play_count > 0 GROUP BY song_id
            ) history GROUP BY song_id
        ), timed AS (
            SELECT {day} AS day, song_id, duration_seconds, skipped
            FROM listening_sessions WHERE user_id = {uid} AND duration_seconds > 0
        )
        SELECT t.day, s.id AS song, s.artist_id, ar.name AS artist,
               COALESCE(NULLIF(TRIM(s.genre), ''), 'Unknown genre') AS genre,
               f.first_day, COUNT(*) AS sessions, CAST(SUM(t.duration_seconds) AS BIGINT) AS seconds,
               SUM(CASE WHEN t.skipped THEN 1 ELSE 0 END) AS skips,
               SUM(CASE WHEN NOT t.skipped AND s.duration > 0 AND
                   t.duration_seconds * 10.0 >= s.duration * 9.0 THEN 1 ELSE 0 END) AS completions
        FROM timed t JOIN firsts f ON f.song_id = t.song_id
        JOIN songs s ON s.id = t.song_id
        JOIN artists ar ON ar.id = s.artist_id
        JOIN music_folders m ON m.id = s.music_folder_id AND m.enabled = TRUE
        JOIN user_library_access a ON a.music_folder_id = m.id AND a.user_id = {uid}
        WHERE s.marked_for_deletion_at IS NULL AND
            (t.day BETWEEN '{a}' AND '{b}' OR t.day BETWEEN '{c}' AND '{d}')
        GROUP BY t.day, s.id, s.artist_id, ar.name, s.genre, f.first_day
    "#
    );
    Ok(
        DaySong::find_by_statement(Statement::from_sql_and_values(backend, sql, [user.into()]))
            .all(db.conn())
            .await?,
    )
}

//! One narrow row per accessible track. Aggregate each history independently
//! so repeated likes, scrobbles and listening reports never multiply each other.
use crate::db::Database;
use crate::error::Result;
use sea_orm::{DbBackend, FromQueryResult, Statement};

#[derive(Default, FromQueryResult)]
pub(crate) struct Track {
    pub id: String,
    pub title: String,
    pub artist_id: String,
    pub album_id: Option<String>,
    pub album_artist_id: Option<String>,
    pub genre: Option<String>,
    pub bliss_features: Option<Vec<u8>>,
    pub likes: i64,
    pub favorite: bool,
    pub plays: i64,
    pub listens: i64,
    pub skips: i64,
    pub last_play: Option<i64>,
    pub last_listen: Option<i64>,
}

pub(crate) async fn tracks(database: &Database, user: i64) -> Result<Vec<Track>> {
    let backend = database.sea_backend();
    let (uid, played, listened) = match backend {
        DbBackend::Postgres => (
            "$1",
            "EXTRACT(EPOCH FROM played_at)",
            "EXTRACT(EPOCH FROM listened_at)",
        ),
        _ => ("?1", "unixepoch(played_at)", "unixepoch(listened_at)"),
    };
    let sql = format!(
        r#"
        WITH plays AS (
            SELECT song_id, CAST(SUM(play_count) AS BIGINT) AS plays,
                   CAST(MAX({played}) AS BIGINT) AS last_play
            FROM scrobbles WHERE user_id = {uid} AND submission = TRUE GROUP BY song_id
        ), sessions AS (
            SELECT song_id, CAST(MAX({listened}) AS BIGINT) AS last_listen,
                   COUNT(CASE WHEN skipped THEN 1 END) AS skips,
                   COUNT(CASE WHEN NOT skipped AND duration_seconds > 0 THEN 1 END) AS listens
            FROM listening_sessions WHERE user_id = {uid} GROUP BY song_id
        ), likes AS (
            SELECT song_id, COUNT(*) AS likes FROM song_likes WHERE user_id = {uid} GROUP BY song_id
        )
        SELECT s.id, s.title, s.artist_id, s.album_id, al.artist_id AS album_artist_id, s.genre, s.bliss_features,
               COALESCE(l.likes, 0) AS likes, (f.item_id IS NOT NULL) AS favorite,
               COALESCE(p.plays, 0) AS plays, COALESCE(h.listens, 0) AS listens,
               COALESCE(h.skips, 0) AS skips, p.last_play, h.last_listen
        FROM songs s
        JOIN music_folders m ON m.id = s.music_folder_id AND m.enabled = TRUE
        JOIN user_library_access a ON a.music_folder_id = m.id AND a.user_id = {uid}
        LEFT JOIN albums al ON al.id = s.album_id
        LEFT JOIN plays p ON p.song_id = s.id
        LEFT JOIN sessions h ON h.song_id = s.id
        LEFT JOIN likes l ON l.song_id = s.id
        LEFT JOIN starred f ON f.item_id = s.id AND f.item_type = 'song' AND f.user_id = {uid}
        WHERE s.marked_for_deletion_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM disabled_songs d WHERE d.song_id = s.id AND d.user_id = {uid})
          AND NOT EXISTS (SELECT 1 FROM shuffle_excludes x WHERE x.song_id = s.id AND x.user_id = {uid})
    "#
    );
    Ok(
        Track::find_by_statement(Statement::from_sql_and_values(backend, sql, [user.into()]))
            .all(database.conn())
            .await?,
    )
}

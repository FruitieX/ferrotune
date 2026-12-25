//! What the shuffle modes know about the songs they order.
use crate::db::Database;
use crate::error::Result;
use sea_orm::{DbBackend, FromQueryResult, Statement, Value};
use std::collections::HashMap;

#[derive(FromQueryResult)]
pub(crate) struct Track {
    pub id: String,
    pub artist_id: String,
    pub album_id: Option<String>,
    /// Unix time of the latest play that wasn't skipped.
    pub last_heard: Option<i64>,
    pub bliss_features: Option<Vec<u8>>,
}

/// Lists longer than this read every song instead of binding each id.
const MAX_BOUND_IDS: usize = 2_000;

/// The songs of `ids` by id. Listening history and acoustic features are
/// only read when asked for.
pub(crate) async fn tracks(
    database: &Database,
    user_id: i64,
    ids: &[&str],
    history: bool,
    features: bool,
) -> Result<HashMap<String, Track>> {
    let backend = database.sea_backend();
    let postgres = backend == DbBackend::Postgres;
    let mut binds: Vec<Value> = Vec::new();

    let (last_heard, history_join) = if history {
        binds.push(user_id.into());
        let (uid, played, listened) = if postgres {
            (
                "$1",
                "EXTRACT(EPOCH FROM played_at)",
                "EXTRACT(EPOCH FROM listened_at)",
            )
        } else {
            ("?1", "unixepoch(played_at)", "unixepoch(listened_at)")
        };
        (
            "h.last_heard",
            format!(
                "LEFT JOIN (
                    SELECT song_id, MAX(stamp) AS last_heard FROM (
                        SELECT song_id, CAST({played} AS BIGINT) AS stamp FROM scrobbles
                        WHERE user_id = {uid} AND submission = TRUE AND play_count > 0
                        UNION ALL
                        SELECT song_id, CAST({listened} AS BIGINT) FROM listening_sessions
                        WHERE user_id = {uid} AND NOT skipped AND duration_seconds > 0
                    ) events GROUP BY song_id
                ) h ON h.song_id = s.id"
            ),
        )
    } else {
        ("CAST(NULL AS BIGINT)", String::new())
    };
    let bliss = match (features, postgres) {
        (true, _) => "s.bliss_features",
        (false, true) => "CAST(NULL AS BYTEA)",
        (false, false) => "CAST(NULL AS BLOB)",
    };
    let filter = if ids.len() <= MAX_BOUND_IDS {
        let marker = if postgres { '$' } else { '?' };
        let first = binds.len() + 1;
        let list: Vec<String> = (first..first + ids.len())
            .map(|n| format!("{marker}{n}"))
            .collect();
        binds.extend(ids.iter().map(|id| Value::from(*id)));
        format!("WHERE s.id IN ({})", list.join(","))
    } else {
        String::new()
    };
    let sql = format!(
        "SELECT s.id, s.artist_id, s.album_id, {last_heard} AS last_heard,
                {bliss} AS bliss_features
         FROM songs s {history_join} {filter}"
    );
    Ok(
        Track::find_by_statement(Statement::from_sql_and_values(backend, sql, binds))
            .all(database.conn())
            .await?
            .into_iter()
            .map(|track| (track.id.clone(), track))
            .collect(),
    )
}

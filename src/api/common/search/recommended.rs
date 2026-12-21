//! Personal library order. Aggregate each event stream before joining so
//! several likes and sessions on one song cannot multiply its play count.
use super::{push_bind, Value};

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Song,
    Album,
    Artist,
}

pub(super) fn prioritize_name(
    sql: &mut String,
    binds: &mut Vec<Value>,
    pg: bool,
    column: &str,
    query: &str,
) {
    let q = query.trim();
    if q.is_empty() || q == "*" {
        return;
    }
    sql.push_str(&format!("CASE WHEN LOWER({column}) = LOWER("));
    push_bind(sql, binds, q, pg);
    sql.push_str(&format!(") THEN 0 WHEN LOWER(SUBSTR({column},1,"));
    push_bind(sql, binds, q.chars().count() as i32, pg);
    sql.push_str(")) = LOWER(");
    push_bind(sql, binds, q, pg);
    sql.push_str(") THEN 1 ELSE 2 END, ");
}

pub(super) fn order(kind: Kind) -> String {
    let (name, artist) = match kind {
        Kind::Song => ("s.title", "s.artist_id"),
        Kind::Album => ("a.name", "a.artist_id"),
        Kind::Artist => ("a.name", "a.id"),
    };
    // Interleave equally scored releases/tracks by artist for new listeners.
    format!("rec.score DESC NULLS LAST, ROW_NUMBER() OVER (PARTITION BY {artist} ORDER BY rec.score DESC NULLS LAST, rec.added ASC, LOWER({name}), rec.item_id), rec.added ASC, LOWER({name})")
}

pub(super) fn join(kind: Kind, user: i64, pg: bool) -> String {
    let (key, ty, outer) = match kind {
        Kind::Song => ("s.id", "song", "s"),
        Kind::Album => ("s.album_id", "album", "a"),
        Kind::Artist => ("s.artist_id", "artist", "a"),
    };
    let today = chrono::Utc::now().timestamp() / 86400;
    let age = |column: &str| {
        let epoch = if pg {
            format!("EXTRACT(EPOCH FROM {column})")
        } else {
            format!("CAST(strftime('%s',{column}) AS INTEGER)")
        };
        format!("({today} - CAST(({epoch}) AS BIGINT) / 86400)")
    };
    let added = age("s.created_at");
    let last = age("events.last_play");
    let cap = if pg { "LEAST" } else { "MIN" };
    let floor = if pg { "GREATEST" } else { "MAX" };
    let recent = match kind {
        Kind::Album => "CASE WHEN heard > 0 AND heard < tracks THEN 25 ELSE 20 END",
        _ => "25",
    };
    let affinity = match kind {
        Kind::Artist => "plays + seconds / 240.0 + heard * 2",
        Kind::Album => "plays + seconds / 240.0 + heard",
        Kind::Song => "2 * plays + seconds / 120.0",
    };
    let artist_join = if matches!(kind, Kind::Album) {
        format!("LEFT JOIN starred af ON af.item_type='artist' AND af.item_id=s.artist_id AND af.user_id={user}")
    } else {
        String::new()
    };
    let artist_star = if matches!(kind, Kind::Album) {
        "MAX(CASE WHEN af.item_id IS NULL THEN 0 ELSE 1 END)"
    } else {
        "0"
    };
    let artist_bonus = if matches!(kind, Kind::Album) {
        " + CASE WHEN added < 30 AND artist_star > 0 THEN 5 ELSE 0 END"
    } else {
        ""
    };
    // Day buckets keep paging stable. Positive listening signals decay over
    // 30 days, then familiar music gradually earns rediscovery credit.
    let join_type = if matches!(kind, Kind::Song) {
        "INNER"
    } else {
        "LEFT"
    };
    format!(
        r#" {join_type} JOIN (
      SELECT item_id, added,
        {recent} * {floor}(0.0, 1.0 - COALESCE(days,30) / 30.0)
        + {cap}(20.0, {affinity})
        + {cap}(20.0, 12 * favorite + 4 * liked + 2 * starred_tracks {artist_bonus})
        + 15 * {floor}(0.0, 1.0 - added / 30.0)
        + 10.0 * (finished - skips) / (sessions + 2.0)
        + CASE WHEN plays > 0 OR finished > 0 THEN {cap}(10.0, {floor}(0.0, (days - 30) / 15.0)) ELSE 0 END AS score
      FROM (
        SELECT {key} AS item_id, MIN({added}) AS added, MIN({last}) AS days,
          COUNT(*) AS tracks, COUNT(events.last_play) AS heard,
          COALESCE(SUM(events.plays),0) AS plays, COALESCE(SUM(events.seconds),0) AS seconds,
          COALESCE(SUM(events.sessions),0) AS sessions, COALESCE(SUM(events.finished),0) AS finished,
          COALESCE(SUM(events.skips),0) AS skips, COALESCE(SUM(l.likes),0) AS liked,
          MAX(CASE WHEN f.item_id IS NULL THEN 0 ELSE 1 END) AS favorite,
          {artist_star} AS artist_star,
          COUNT(sf.item_id) AS starred_tracks
        FROM songs s
        JOIN music_folders mf ON mf.id=s.music_folder_id AND mf.enabled
        JOIN user_library_access ua ON ua.music_folder_id=mf.id AND ua.user_id={user}
        LEFT JOIN (
          SELECT song_id, MAX(played) AS last_play, SUM(plays) AS plays, SUM(seconds) AS seconds,
                 SUM(sessions) AS sessions, SUM(finished) AS finished, SUM(skips) AS skips
          FROM (
            SELECT song_id, played_at AS played, play_count AS plays, 0 AS seconds, 0 AS sessions, 0 AS finished, 0 AS skips
            FROM scrobbles WHERE user_id={user} AND submission
            UNION ALL
            SELECT ls.song_id, CASE WHEN NOT ls.skipped AND ls.duration_seconds >= 10 THEN ls.listened_at END,
                   0, {cap}(ls.duration_seconds, 2 * t.duration), 1,
                   CASE WHEN NOT ls.skipped AND t.duration > 0 AND ls.duration_seconds >= t.duration * 0.9 THEN 1 ELSE 0 END,
                   CASE WHEN ls.skipped THEN 1 ELSE 0 END
            FROM listening_sessions ls JOIN songs t ON t.id=ls.song_id WHERE ls.user_id={user}
          ) plays_and_sessions GROUP BY song_id
        ) events ON events.song_id=s.id
        LEFT JOIN (SELECT song_id, COUNT(*) AS likes FROM song_likes WHERE user_id={user} GROUP BY song_id) l ON l.song_id=s.id
        LEFT JOIN starred f ON f.item_type='{ty}' AND f.item_id={key} AND f.user_id={user}
        {artist_join}
        LEFT JOIN starred sf ON sf.item_type='song' AND sf.item_id=s.id AND sf.user_id={user}
        WHERE s.marked_for_deletion_at IS NULL
        GROUP BY {key}
      ) signals
    ) rec ON rec.item_id={outer}.id "#
    )
}

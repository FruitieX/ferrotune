use crate::db::entity;
use crate::db::models::*;
use crate::db::Database;
use sea_orm::sea_query::{Expr, SimpleExpr};
use sea_orm::ExprTrait;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, EntityTrait, QueryFilter, TransactionTrait,
};
use uuid::Uuid;

// ============================================================================
// Playback Session queries
// ============================================================================

/// Get or create the single session for a user.
/// Returns the existing session if one exists, otherwise creates a new one.
pub async fn get_or_create_session(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<PlaybackSession> {
    Ok(connect(database, user_id, None, "ferrotune-web").await?.0)
}

/// Only the winning INSERT may assign an initial owner.
pub(crate) async fn connect(
    database: &Database,
    user_id: i64,
    client: Option<&str>,
    name: &str,
) -> crate::error::Result<(PlaybackSession, bool)> {
    if let Some(session) = entity::playback_sessions::Entity::find()
        .filter(entity::playback_sessions::Column::UserId.eq(user_id))
        .into_model::<PlaybackSession>()
        .one(database.conn())
        .await?
    {
        return Ok((session, false));
    }

    let id = Uuid::new_v4().to_string();
    let active = entity::playback_sessions::ActiveModel {
        id: Set(id.clone()),
        user_id: Set(user_id),
        name: Set(String::new()),
        client_name: Set(name.to_string()),
        is_playing: Set(false),
        current_song_id: Set(None),
        current_song_title: Set(None),
        current_song_artist: Set(None),
        last_heartbeat: Set(chrono::Utc::now().fixed_offset()),
        created_at: Set(chrono::Utc::now().fixed_offset()),
        owner_client_id: Set(client.map(str::to_owned)),
        owner_client_name: Set(name.to_string()),
        last_playing_at: Set(None),
    };
    if let Err(insert_error) = active.insert(database.conn()).await {
        // Two concurrent first requests for the same user race here: the unique
        // index on user_id rejects one of the inserts, and the session the
        // other request created is the one to return.
        if let Some(session) = entity::playback_sessions::Entity::find()
            .filter(entity::playback_sessions::Column::UserId.eq(user_id))
            .into_model::<PlaybackSession>()
            .one(database.conn())
            .await?
        {
            return Ok((session, false));
        }

        return Err(insert_error.into());
    }

    let session = entity::playback_sessions::Entity::find_by_id(id)
        .into_model::<PlaybackSession>()
        .one(database.conn())
        .await?
        .ok_or_else(|| {
            crate::error::Error::Orm(sea_orm::DbErr::RecordNotFound(
                "playback_session insert missing".to_string(),
            ))
        })?;
    Ok((session, true))
}

/// Get a specific session by id (only if it belongs to the given user)
pub async fn get_session(
    database: &Database,
    session_id: &str,
    user_id: i64,
) -> crate::error::Result<Option<PlaybackSession>> {
    Ok(
        entity::playback_sessions::Entity::find_by_id(session_id.to_string())
            .filter(entity::playback_sessions::Column::UserId.eq(user_id))
            .into_model::<PlaybackSession>()
            .one(database.conn())
            .await?,
    )
}

/// Update the session heartbeat liveness + display metadata.
///
/// Heartbeats NO LONGER write `play_queues.current_index` / `position_ms`.
/// Those columns are mutated only by the canonical queue endpoints
/// (`start_queue`, `add_to_queue`, `remove_from_queue`, `move_in_queue`,
/// `update_position`, `update_queue_shuffle_*`). Writing them from heartbeats
/// caused data races: heartbeats are sent over HTTP without ordering
/// guarantees relative to those mutations, so a stale heartbeat arriving
/// after a `Next`/`Play Next` click would silently overwrite the freshly-written
/// canonical position and corrupt the in-memory queue state on every tab
/// observing the next `queueUpdated` SSE event.
///
/// Followers still receive live position via the `PositionUpdate` SSE event
/// broadcast in `session_heartbeat` — that path is independent of the DB.
#[allow(clippy::too_many_arguments)]
pub async fn update_session_heartbeat_with_position(
    database: &Database,
    session_id: &str,
    is_playing: bool,
    current_song_id: Option<&str>,
    current_song_title: Option<&str>,
    current_song_artist: Option<&str>,
    _current_index: Option<i64>,
    _position_ms: Option<i64>,
) -> crate::error::Result<bool> {
    record_heartbeat(
        database,
        session_id,
        is_playing,
        current_song_id,
        current_song_title,
        current_song_artist,
        None,
    )
    .await
}

pub(crate) async fn record_heartbeat(
    database: &Database,
    session_id: &str,
    is_playing: bool,
    current_song_id: Option<&str>,
    current_song_title: Option<&str>,
    current_song_artist: Option<&str>,
    expected: Option<&str>,
) -> crate::error::Result<bool> {
    use entity::playback_sessions::Column as S;
    let tx = database.conn().begin().await?;

    // A pause ends a playing stretch now. Owners report only on changes (not
    // on a timer), so the last "playing" heartbeat may be a whole track old.
    let last_playing_at_expr: SimpleExpr = if is_playing {
        Expr::current_timestamp()
    } else {
        Expr::case(Expr::col(S::IsPlaying).eq(true), Expr::current_timestamp())
            .finally(Expr::col(S::LastPlayingAt))
            .into()
    };

    let mut update = entity::playback_sessions::Entity::update_many()
        .col_expr(S::LastHeartbeat, Expr::current_timestamp())
        .col_expr(S::IsPlaying, Expr::value(is_playing))
        .col_expr(
            S::CurrentSongId,
            Expr::value(current_song_id.map(|s| s.to_string())),
        )
        .col_expr(
            S::CurrentSongTitle,
            Expr::value(current_song_title.map(|s| s.to_string())),
        )
        .col_expr(
            S::CurrentSongArtist,
            Expr::value(current_song_artist.map(|s| s.to_string())),
        )
        .col_expr(S::LastPlayingAt, last_playing_at_expr)
        .filter(S::Id.eq(session_id));
    if let Some(owner) = expected {
        update = update.filter(S::OwnerClientId.eq(owner));
    }
    let result = update.exec(&tx).await?;

    tx.commit().await?;
    Ok(result.rows_affected > 0)
}

/// Update only the heartbeat timestamp (for follower keepalive)
pub async fn update_session_heartbeat_timestamp(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<bool> {
    use entity::playback_sessions::Column as S;
    let result = entity::playback_sessions::Entity::update_many()
        .col_expr(S::LastHeartbeat, Expr::current_timestamp())
        .filter(S::Id.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Update only last_playing_at (used to reset inactivity timeout on queue start).
pub async fn touch_session_last_playing_at(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<bool> {
    use entity::playback_sessions::Column as S;
    let result = entity::playback_sessions::Entity::update_many()
        .col_expr(S::LastPlayingAt, Expr::current_timestamp())
        .filter(S::Id.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Update the owner of a session (on takeover)
pub async fn update_session_owner(
    database: &Database,
    session_id: &str,
    owner_client_id: Option<&str>,
    owner_client_name: &str,
) -> crate::error::Result<bool> {
    transfer_owner(
        database,
        session_id,
        owner_client_id,
        owner_client_name,
        None,
    )
    .await
}

pub(crate) async fn transfer_owner(
    database: &Database,
    session_id: &str,
    owner_client_id: Option<&str>,
    owner_client_name: &str,
    position: Option<i64>,
) -> crate::error::Result<bool> {
    use entity::playback_sessions::Column as S;
    let tx = database.conn().begin().await?;
    let result = entity::playback_sessions::Entity::update_many()
        .col_expr(
            S::OwnerClientId,
            Expr::value(owner_client_id.map(|s| s.to_string())),
        )
        .col_expr(
            S::OwnerClientName,
            Expr::value(owner_client_name.to_string()),
        )
        .col_expr(S::ClientName, Expr::value(owner_client_name.to_string()))
        .filter(S::Id.eq(session_id))
        .exec(&tx)
        .await?;
    if result.rows_affected == 0 {
        return Ok(false);
    }
    if let Some(ms) = position {
        use entity::play_queues::Column as Q;
        entity::play_queues::Entity::update_many()
            .col_expr(Q::PositionMs, Expr::value(ms))
            .col_expr(Q::UpdatedAt, Expr::current_timestamp())
            .filter(Q::SessionId.eq(session_id))
            .exec(&tx)
            .await?;
    }
    tx.commit().await?;
    Ok(true)
}

/// Get the user's session (single session per user)
pub async fn get_user_session(
    database: &Database,
    user_id: i64,
) -> crate::error::Result<Option<PlaybackSession>> {
    Ok(entity::playback_sessions::Entity::find()
        .filter(entity::playback_sessions::Column::UserId.eq(user_id))
        .into_model::<PlaybackSession>()
        .one(database.conn())
        .await?)
}

/// Find sessions whose owner has been inactive (not playing) for at least the
/// given number of seconds. Returns the session IDs that should be disowned.
pub async fn get_sessions_with_inactive_owners(
    database: &Database,
    inactivity_seconds: i64,
) -> crate::error::Result<Vec<PlaybackSession>> {
    let cutoff = chrono::Utc::now() - chrono::Duration::seconds(inactivity_seconds);
    use entity::playback_sessions::Column as S;
    // SQLite stores `last_playing_at` as text written by CURRENT_TIMESTAMP
    // ("2026-01-01 12:00:00"), while a bound chrono value is RFC 3339
    // ("2026-01-01T11:50:00+00:00"). Compared as text, any timestamp from the
    // same day sorts before the cutoff (' ' < 'T'), which disowned paused
    // owners on the first sweep instead of after `inactivity_seconds`.
    // `datetime()` normalizes both sides.
    let idle_since_cutoff: SimpleExpr = match database.sea_backend() {
        sea_orm::DbBackend::Sqlite => Expr::cust_with_values(
            "datetime(\"last_playing_at\") < datetime(?)",
            [sea_orm::Value::from(cutoff.to_rfc3339())],
        ),
        _ => S::LastPlayingAt.lt(cutoff),
    };
    Ok(entity::playback_sessions::Entity::find()
        .filter(S::OwnerClientId.is_not_null())
        .filter(S::IsPlaying.eq(false))
        .filter(
            sea_orm::Condition::any()
                .add(S::LastPlayingAt.is_null())
                .add(idle_since_cutoff),
        )
        .into_model::<PlaybackSession>()
        .all(database.conn())
        .await?)
}

/// Clear ownership from a session (set owner_client_id to NULL).
pub async fn clear_session_owner(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<bool> {
    release_owner(database, session_id, None).await
}

pub(crate) async fn release_owner(
    database: &Database,
    session_id: &str,
    expected: Option<&str>,
) -> crate::error::Result<bool> {
    use entity::playback_sessions::Column as S;
    let mut update = entity::playback_sessions::Entity::update_many()
        .col_expr(S::OwnerClientId, Expr::value(Option::<String>::None))
        .filter(S::Id.eq(session_id));
    if let Some(owner) = expected {
        update = update.filter(S::OwnerClientId.eq(owner));
    }
    let result = update.exec(database.conn()).await?;
    Ok(result.rows_affected > 0)
}

/// Start playback under the same transaction as the queue replacement.
/// The session lock serializes explicit takeovers with this implicit claim.
pub(crate) async fn begin_playback(
    db: &Database,
    user: i64,
    session: &str,
    claim: Option<(&str, &str)>,
) -> crate::error::Result<sea_orm::DatabaseTransaction> {
    use entity::playback_sessions::Column as S;
    let tx = db.conn().begin().await?;
    let mut update = entity::playback_sessions::Entity::update_many()
        .col_expr(S::LastPlayingAt, Expr::current_timestamp())
        .filter(S::Id.eq(session))
        .filter(S::UserId.eq(user));
    if let Some((id, name)) = claim {
        update = update
            .col_expr(S::OwnerClientId, Expr::value(id.to_owned()))
            .col_expr(S::OwnerClientName, Expr::value(name.to_owned()))
            .col_expr(S::ClientName, Expr::value(name.to_owned()));
    }
    if update.exec(&tx).await?.rows_affected == 0 {
        return Err(crate::error::Error::NotFound("Session not found".into()));
    }
    Ok(tx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::repo::users;

    #[tokio::test]
    async fn sqlite_inactive_owner_lookup_keeps_recently_paused_owners() {
        let database = Database::new_sqlite_in_memory()
            .await
            .expect("in-memory database should migrate");
        let user_id = users::create_user(&database, "owner", "hash", None, false)
            .await
            .expect("user should be created");
        let session = get_or_create_session(&database, user_id)
            .await
            .expect("session should be created");
        update_session_owner(&database, &session.id, Some("tab"), "ferrotune-web")
            .await
            .expect("owner should be set");

        // Play, then pause: last_playing_at is now (CURRENT_TIMESTAMP).
        for is_playing in [true, false] {
            update_session_heartbeat_with_position(
                &database,
                &session.id,
                is_playing,
                None,
                None,
                None,
                Some(0),
                Some(1_000),
            )
            .await
            .expect("heartbeat should update");
        }

        let inactive = get_sessions_with_inactive_owners(&database, 600)
            .await
            .expect("inactive owner lookup should succeed");
        assert!(
            inactive.iter().all(|candidate| candidate.id != session.id),
            "an owner paused just now is not idle for 10 minutes"
        );

        entity::playback_sessions::Entity::update_many()
            .col_expr(
                entity::playback_sessions::Column::LastPlayingAt,
                Expr::cust("datetime('now', '-11 minutes')"),
            )
            .filter(entity::playback_sessions::Column::Id.eq(session.id.clone()))
            .exec(database.conn())
            .await
            .expect("session should age");
        let inactive = get_sessions_with_inactive_owners(&database, 600)
            .await
            .expect("inactive owner lookup should succeed");
        assert!(inactive.iter().any(|candidate| candidate.id == session.id));
    }
}

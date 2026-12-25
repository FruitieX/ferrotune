use crate::db::entity;
use crate::db::models::*;
use crate::db::Database;
use sea_orm::sea_query::Expr;
use sea_orm::ExprTrait;
use sea_orm::{
    ActiveModelTrait, ActiveValue::Set, ColumnTrait, EntityTrait, PaginatorTrait, QueryFilter,
    QueryOrder, QuerySelect, QueryTrait, RelationTrait, TransactionTrait,
};
use uuid::Uuid;

// ============================================================================
// Play Queue queries (server-side queue management)
// ============================================================================

/// Get the play queue for a session, verifying it belongs to the given user
pub async fn get_play_queue_by_session(
    database: &Database,
    session_id: &str,
    user_id: i64,
) -> crate::error::Result<Option<PlayQueue>> {
    use entity::play_queues::Column as Q;
    Ok(entity::play_queues::Entity::find()
        .filter(Q::SessionId.eq(session_id))
        .filter(Q::UserId.eq(user_id))
        .into_model::<PlayQueue>()
        .one(database.conn())
        .await?)
}

/// Get queue length by session
pub async fn get_queue_length_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<i64> {
    use entity::play_queue_entries::Column as P;
    let count: i64 = entity::play_queue_entries::Entity::find()
        .select_only()
        .expr_as(P::SessionId.count(), "c")
        .filter(P::SessionId.eq(session_id))
        .into_tuple()
        .one(database.conn())
        .await?
        .unwrap_or(0);
    Ok(count)
}

fn queue_entry_with_song_select() -> sea_orm::Select<entity::play_queue_entries::Entity> {
    use entity::play_queue_entries::Column as P;
    entity::play_queue_entries::Entity::find()
        .select_only()
        .column(P::EntryId)
        .column(P::SourceEntryId)
        .column(P::QueuePosition)
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::play_queue_entries::Relation::Songs.def(),
        )
        .join(
            sea_orm::JoinType::InnerJoin,
            entity::songs::Relation::Artists.def(),
        )
        .join(
            sea_orm::JoinType::LeftJoin,
            entity::songs::Relation::Albums.def(),
        )
        .columns([
            entity::songs::Column::Id,
            entity::songs::Column::Title,
            entity::songs::Column::AlbumId,
            entity::songs::Column::ArtistId,
            entity::songs::Column::TrackNumber,
            entity::songs::Column::DiscNumber,
            entity::songs::Column::Year,
            entity::songs::Column::Genre,
            entity::songs::Column::Duration,
            entity::songs::Column::Bitrate,
            entity::songs::Column::FilePath,
            entity::songs::Column::FileSize,
            entity::songs::Column::FileFormat,
            entity::songs::Column::CreatedAt,
            entity::songs::Column::UpdatedAt,
            entity::songs::Column::CoverArtHash,
            entity::songs::Column::CoverArtWidth,
            entity::songs::Column::CoverArtHeight,
            entity::songs::Column::OriginalReplaygainTrackGain,
            entity::songs::Column::OriginalReplaygainTrackPeak,
            entity::songs::Column::ComputedReplaygainTrackGain,
            entity::songs::Column::ComputedReplaygainTrackPeak,
        ])
        .column_as(entity::artists::Column::Name, "artist_name")
        .column_as(entity::albums::Column::Name, "album_name")
}

/// Get queue entries with full song data by session
pub async fn get_queue_entries_with_songs_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<Vec<QueueEntryWithSong>> {
    use entity::play_queue_entries::Column as P;
    Ok(queue_entry_with_song_select()
        .filter(P::SessionId.eq(session_id))
        .order_by_asc(P::QueuePosition)
        .into_model::<QueueEntryWithSong>()
        .all(database.conn())
        .await?)
}

/// Get queue entries at specific positions by session
pub async fn get_queue_entries_at_positions_by_session(
    database: &Database,
    session_id: &str,
    positions: &[usize],
) -> crate::error::Result<Vec<QueueEntryWithSong>> {
    if positions.is_empty() {
        return Ok(vec![]);
    }
    use entity::play_queue_entries::Column as P;
    let positions_i64: Vec<i64> = positions.iter().map(|p| *p as i64).collect();
    Ok(queue_entry_with_song_select()
        .filter(P::SessionId.eq(session_id))
        .filter(P::QueuePosition.is_in(positions_i64))
        .order_by_asc(P::QueuePosition)
        .into_model::<QueueEntryWithSong>()
        .all(database.conn())
        .await?)
}

/// Get queue entries in a contiguous range by session
pub async fn get_queue_entries_range_by_session(
    database: &Database,
    session_id: &str,
    offset: usize,
    limit: usize,
) -> crate::error::Result<Vec<QueueEntryWithSong>> {
    use entity::play_queue_entries::Column as P;
    Ok(queue_entry_with_song_select()
        .filter(P::SessionId.eq(session_id))
        .filter(P::QueuePosition.gte(offset as i64))
        .filter(P::QueuePosition.lt((offset + limit) as i64))
        .order_by_asc(P::QueuePosition)
        .into_model::<QueueEntryWithSong>()
        .all(database.conn())
        .await?)
}

/// Get all song IDs in queue order by session
pub async fn get_queue_song_ids_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<Vec<String>> {
    use entity::play_queue_entries::Column as P;
    let rows: Vec<String> = entity::play_queue_entries::Entity::find()
        .select_only()
        .column(P::SongId)
        .filter(P::SessionId.eq(session_id))
        .order_by_asc(P::QueuePosition)
        .into_tuple()
        .all(database.conn())
        .await?;
    Ok(rows)
}

/// Bound the source JSON payload and keep Up Next inserts under the bind limit.
pub(crate) const QUEUE_ROW_BATCH: usize = 2000;

/// Insert source rows `(song_id, source_entry_id)` at positions `0..`.
async fn insert_queue_entry_rows<C: sea_orm::ConnectionTrait>(
    conn: &C,
    user_id: i64,
    session_id: &str,
    entries: &[(String, Option<String>)],
) -> crate::error::Result<()> {
    for (chunk_index, chunk) in entries.chunks(QUEUE_ROW_BATCH).enumerate() {
        let base = chunk_index * QUEUE_ROW_BATCH;
        // A single bound array keeps the statement small and reusable. Building
        // thousands of ActiveModels and returning their keys dominates large edits.
        let rows: Vec<_> = chunk
            .iter()
            .map(|(song, source)| (song, source, Uuid::new_v4().to_string()))
            .collect();
        let data = serde_json::to_string(&rows)
            .map_err(|e| crate::error::Error::Internal(e.to_string()))?;
        let backend = conn.get_database_backend();
        let select = match backend {
            sea_orm::DbBackend::Sqlite => {
                "SELECT ?1, ?2, ?3 + key, json_extract(value, '$[0]'),
                json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?4)"
            }
            _ => {
                "SELECT $1, $2, $3::bigint + ord - 1, item->>0, item->>1, item->>2
                FROM json_array_elements($4::json) WITH ORDINALITY AS rows(item, ord)"
            }
        };
        conn.execute_raw(sea_orm::Statement::from_sql_and_values(
            backend,
            format!(
                "INSERT INTO play_queue_entries
                (user_id, session_id, queue_position, song_id, source_entry_id, entry_id) {select}"
            ),
            [
                user_id.into(),
                session_id.into(),
                (base as i64).into(),
                data.into(),
            ],
        ))
        .await?;
    }
    Ok(())
}

pub(crate) async fn delete_session_queue<C: sea_orm::ConnectionTrait>(
    conn: &C,
    session_id: &str,
) -> crate::error::Result<()> {
    entity::play_queue_entries::Entity::delete_many()
        .filter(entity::play_queue_entries::Column::SessionId.eq(session_id))
        .exec(conn)
        .await?;
    entity::play_queue_up_next::Entity::delete_many()
        .filter(entity::play_queue_up_next::Column::SessionId.eq(session_id))
        .exec(conn)
        .await?;
    entity::play_queues::Entity::delete_many()
        .filter(entity::play_queues::Column::SessionId.eq(session_id))
        .exec(conn)
        .await?;
    Ok(())
}

/// How a new queue reads its source list.
pub enum NewQueueSource<'a> {
    /// Stored rows `(song_id, source_entry_id)` in source order.
    Stored(&'a [(String, Option<String>)]),
    /// A live list read on demand; the cursor follows `current_entry_key`
    /// and a shuffle starts from `shuffle_anchor_key`, in `shuffle_order`
    /// unless it is plain random.
    Live {
        current_entry_key: &'a str,
        shuffle_anchor_key: Option<&'a str>,
        shuffle_order: Option<Vec<u8>>,
    },
}

/// Settings of a new queue.
pub struct NewQueue<'a> {
    pub source_type: &'a str,
    pub source_id: Option<&'a str>,
    pub source_name: Option<&'a str>,
    pub current_index: i64,
    pub is_shuffled: bool,
    pub shuffle_seed: Option<i64>,
    pub shuffle_indices_json: Option<&'a str>,
    pub repeat_mode: &'a str,
    pub filters_json: Option<&'a str>,
    pub sort_json: Option<&'a str>,
    pub changed_by: &'a str,
}

/// Create or replace the play queue for a session
pub async fn create_queue_for_session(
    database: &Database,
    user_id: i64,
    session_id: &str,
    queue: NewQueue<'_>,
    source: NewQueueSource<'_>,
) -> crate::error::Result<()> {
    create_queue_at(database, user_id, session_id, queue, source, 0).await
}

pub(crate) async fn create_queue_at(
    database: &Database,
    user_id: i64,
    session_id: &str,
    queue: NewQueue<'_>,
    source: NewQueueSource<'_>,
    position_ms: i64,
) -> crate::error::Result<()> {
    let tx = database.conn().begin().await?;
    replace_in(&tx, user_id, session_id, queue, source, position_ms).await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn replace_in(
    tx: &sea_orm::DatabaseTransaction,
    user_id: i64,
    session_id: &str,
    queue: NewQueue<'_>,
    source: NewQueueSource<'_>,
    position_ms: i64,
) -> crate::error::Result<()> {
    delete_session_queue(tx, session_id).await?;

    let (is_lazy, current_entry_key, shuffle_anchor_key, shuffle_order) = match source {
        NewQueueSource::Stored(entries) => {
            insert_queue_entry_rows(tx, user_id, session_id, entries).await?;
            (false, None, None, None)
        }
        NewQueueSource::Live {
            current_entry_key,
            shuffle_anchor_key,
            shuffle_order,
        } => (
            true,
            Some(current_entry_key.to_string()),
            shuffle_anchor_key.map(String::from),
            shuffle_order,
        ),
    };

    let now = chrono::Utc::now().fixed_offset();
    let model = entity::play_queues::ActiveModel {
        user_id: Set(user_id),
        session_id: Set(session_id.to_string()),
        source_type: Set(queue.source_type.to_string()),
        source_id: Set(queue.source_id.map(String::from)),
        source_name: Set(queue.source_name.map(String::from)),
        current_index: Set(queue.current_index),
        position_ms: Set(position_ms),
        is_shuffled: Set(queue.is_shuffled),
        shuffle_seed: Set(queue.shuffle_seed),
        shuffle_indices_json: Set(queue.shuffle_indices_json.map(String::from)),
        repeat_mode: Set(queue.repeat_mode.to_string()),
        filters_json: Set(queue.filters_json.map(String::from)),
        sort_json: Set(queue.sort_json.map(String::from)),
        created_at: Set(now),
        updated_at: Set(now),
        changed_by: Set(queue.changed_by.to_string()),
        is_lazy: Set(is_lazy),
        instance_id: Set(Some(Uuid::new_v4().to_string())),
        version: Set(1),
        source_api: Set(String::new()),
        current_entry_key: Set(current_entry_key),
        shuffle_anchor_key: Set(shuffle_anchor_key),
        played_count: Set(0),
        live_moves_json: Set(None),
        shuffle_order: Set(shuffle_order),
    };
    model.insert(tx).await?;
    Ok(())
}

/// Update queue position by session
pub async fn update_queue_position_by_session(
    database: &Database,
    session_id: &str,
    current_index: i64,
    position_ms: i64,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let result = entity::play_queues::Entity::update_many()
        .col_expr(Q::CurrentIndex, Expr::value(current_index))
        .col_expr(Q::PositionMs, Expr::value(position_ms))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Update only position_ms by session (without changing current_index)
pub async fn update_queue_position_ms_by_session(
    database: &Database,
    session_id: &str,
    position_ms: i64,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let result = entity::play_queues::Entity::update_many()
        .col_expr(Q::PositionMs, Expr::value(position_ms))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Update queue shuffle state by session
#[allow(clippy::too_many_arguments)]
pub async fn update_queue_shuffle_by_session(
    database: &Database,
    session_id: &str,
    is_shuffled: bool,
    shuffle_seed: Option<i64>,
    shuffle_indices_json: Option<&str>,
    current_index: i64,
    position_ms: i64,
    expected_version: Option<i64>,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let mut q = entity::play_queues::Entity::update_many()
        .col_expr(Q::IsShuffled, Expr::value(is_shuffled))
        .col_expr(Q::ShuffleSeed, Expr::value(shuffle_seed))
        .col_expr(
            Q::ShuffleIndicesJson,
            Expr::value(shuffle_indices_json.map(String::from)),
        )
        .col_expr(Q::CurrentIndex, Expr::value(current_index))
        .col_expr(Q::PositionMs, Expr::value(position_ms))
        // A new order: the songs played before it are spread through it.
        .col_expr(Q::PlayedCount, Expr::value(0i64))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id));
    if let Some(ver) = expected_version {
        q = q.filter(Q::Version.eq(ver));
    }
    let result = q.exec(database.conn()).await?;
    Ok(result.rows_affected > 0)
}

/// Update queue repeat mode by session
pub async fn update_queue_repeat_mode_by_session(
    database: &Database,
    session_id: &str,
    repeat_mode: &str,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let result = entity::play_queues::Entity::update_many()
        .col_expr(Q::RepeatMode, Expr::value(repeat_mode.to_string()))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Add songs to queue by session
pub async fn add_to_queue_by_session(
    database: &Database,
    user_id: i64,
    session_id: &str,
    song_ids: &[String],
    position: i64,
) -> crate::error::Result<i64> {
    if song_ids.is_empty() {
        return get_queue_length_by_session(database, session_id).await;
    }

    use entity::play_queue_entries::Column as PE;
    use entity::play_queues::Column as Q;

    let tx = database.conn().begin().await?;

    let queue_len: i64 = entity::play_queue_entries::Entity::find()
        .filter(PE::SessionId.eq(session_id))
        .count(&tx)
        .await? as i64;

    let insert_pos = if position < 0 { queue_len } else { position };

    if insert_pos < queue_len {
        let shift_amount = song_ids.len() as i64;
        // Two-phase shift to avoid UNIQUE(session_id, queue_position) violation:
        // move affected rows into a disjoint range first, then back.
        const TEMP_OFFSET: i64 = 1_000_000_000;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).add(TEMP_OFFSET + shift_amount),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(insert_pos))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(insert_pos + TEMP_OFFSET + shift_amount))
            .exec(&tx)
            .await?;
    }

    for (i, song_id) in song_ids.iter().enumerate() {
        let active = entity::play_queue_entries::ActiveModel {
            user_id: Set(user_id),
            song_id: Set(song_id.clone()),
            queue_position: Set(insert_pos + i as i64),
            entry_id: Set(Uuid::new_v4().to_string()),
            session_id: Set(session_id.to_string()),
            source_entry_id: Set(None),
        };
        active.insert(&tx).await?;
    }

    entity::play_queues::Entity::update_many()
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(&tx)
        .await?;

    tx.commit().await?;
    Ok(queue_len + song_ids.len() as i64)
}

/// Remove song from queue by session
pub async fn remove_from_queue_by_session(
    database: &Database,
    session_id: &str,
    position: i64,
) -> crate::error::Result<bool> {
    use entity::play_queue_entries::Column as PE;
    use entity::play_queues::Column as Q;

    let tx = database.conn().begin().await?;

    let result = entity::play_queue_entries::Entity::delete_many()
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.eq(position))
        .exec(&tx)
        .await?;

    if result.rows_affected == 0 {
        return Ok(false);
    }

    // Two-phase shift: a single `position - 1` update collides with the
    // UNIQUE position constraint when rows are stored out of position order.
    const TEMP_OFFSET: i64 = 1_000_000_000;
    entity::play_queue_entries::Entity::update_many()
        .col_expr(
            PE::QueuePosition,
            Expr::col(PE::QueuePosition).add(TEMP_OFFSET - 1),
        )
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.gt(position))
        .exec(&tx)
        .await?;
    entity::play_queue_entries::Entity::update_many()
        .col_expr(
            PE::QueuePosition,
            Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
        )
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.gte(position + TEMP_OFFSET))
        .exec(&tx)
        .await?;

    entity::play_queues::Entity::update_many()
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(&tx)
        .await?;

    tx.commit().await?;
    Ok(true)
}

/// Move song in queue by session
pub async fn move_in_queue_by_session(
    database: &Database,
    session_id: &str,
    from_position: i64,
    to_position: i64,
) -> crate::error::Result<bool> {
    move_with_cursor(database, session_id, from_position, to_position, None).await
}

pub(crate) async fn move_with_cursor(
    database: &Database,
    session_id: &str,
    from_position: i64,
    to_position: i64,
    current: Option<i64>,
) -> crate::error::Result<bool> {
    if from_position == to_position {
        return Ok(true);
    }

    use entity::play_queue_entries::Column as PE;
    use entity::play_queues::Column as Q;

    let tx = database.conn().begin().await?;

    let exists = entity::play_queue_entries::Entity::find()
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.eq(from_position))
        .count(&tx)
        .await?;

    if exists == 0 {
        return Ok(false);
    }

    let temp_position = -1i64;

    entity::play_queue_entries::Entity::update_many()
        .col_expr(PE::QueuePosition, Expr::value(temp_position))
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.eq(from_position))
        .exec(&tx)
        .await?;

    // Shifts go through a temporary offset in two phases: a single
    // `position ± 1` update collides with the UNIQUE position constraint
    // whenever rows are stored out of position order (after earlier moves).
    const TEMP_OFFSET: i64 = 1_000_000_000;
    if from_position < to_position {
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).add(TEMP_OFFSET - 1),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gt(from_position))
            .filter(PE::QueuePosition.lte(to_position))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(from_position + TEMP_OFFSET))
            .filter(PE::QueuePosition.lt(to_position + TEMP_OFFSET))
            .exec(&tx)
            .await?;
    } else {
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).add(TEMP_OFFSET + 1),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(to_position))
            .filter(PE::QueuePosition.lt(from_position))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(to_position + TEMP_OFFSET + 1))
            .filter(PE::QueuePosition.lt(from_position + TEMP_OFFSET + 1))
            .exec(&tx)
            .await?;
    }

    entity::play_queue_entries::Entity::update_many()
        .col_expr(PE::QueuePosition, Expr::value(to_position))
        .filter(PE::SessionId.eq(session_id))
        .filter(PE::QueuePosition.eq(temp_position))
        .exec(&tx)
        .await?;

    let mut update = entity::play_queues::Entity::update_many()
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id));
    if let Some(index) = current {
        update = update.col_expr(Q::CurrentIndex, Expr::value(index));
    }
    if update.exec(&tx).await?.rows_affected == 0 {
        return Ok(false);
    }
    tx.commit().await?;
    Ok(true)
}

/// Clear queue by session
pub async fn clear_queue_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<()> {
    let tx = database.conn().begin().await?;

    delete_session_queue(&tx, session_id).await?;
    tx.commit().await?;
    Ok(())
}

/// List the session's "up next" queue (songs that haven't played yet) in play
/// order.
pub async fn list_up_next_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<Vec<PlayQueueUpNext>> {
    use entity::play_queue_up_next::Column as U;
    Ok(entity::play_queue_up_next::Entity::find()
        .select_only()
        .column(U::EntryId)
        .column(U::SongId)
        .column(U::Sequence)
        .filter(U::SessionId.eq(session_id))
        .order_by_asc(U::Sequence)
        .order_by_asc(U::EntryId)
        .into_model::<PlayQueueUpNext>()
        .all(database.conn())
        .await?)
}

/// Number of songs in the session's up-next list.
pub async fn count_up_next_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<i64> {
    use entity::play_queue_up_next::Column as U;
    let count: i64 = entity::play_queue_up_next::Entity::find()
        .select_only()
        .expr_as(U::SessionId.count(), "c")
        .filter(U::SessionId.eq(session_id))
        .into_tuple()
        .one(database.conn())
        .await?
        .unwrap_or(0);
    Ok(count)
}

/// Smallest up-next sequence, if any.
pub async fn min_up_next_sequence(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<Option<i64>> {
    use entity::play_queue_up_next::Column as U;
    Ok(entity::play_queue_up_next::Entity::find()
        .select_only()
        .column(U::Sequence)
        .filter(U::SessionId.eq(session_id))
        .order_by_asc(U::Sequence)
        .into_tuple::<i64>()
        .one(database.conn())
        .await?)
}

/// Largest up-next sequence, if any.
pub async fn max_up_next_sequence(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<Option<i64>> {
    use entity::play_queue_up_next::Column as U;
    Ok(entity::play_queue_up_next::Entity::find()
        .select_only()
        .column(U::Sequence)
        .filter(U::SessionId.eq(session_id))
        .order_by_desc(U::Sequence)
        .into_tuple::<i64>()
        .one(database.conn())
        .await?)
}

/// Insert up-next rows `(entry_id, song_id, sequence)` in one transaction.
pub async fn insert_up_next_entries(
    database: &Database,
    user_id: i64,
    session_id: &str,
    rows: &[(String, String, i64)],
) -> crate::error::Result<()> {
    insert_and_resequence(database, user_id, session_id, rows, &[]).await
}

pub(crate) async fn insert_and_resequence(
    database: &Database,
    user_id: i64,
    session_id: &str,
    rows: &[(String, String, i64)],
    order: &[(String, i64)],
) -> crate::error::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let tx = database.conn().begin().await?;
    for chunk in rows.chunks(QUEUE_ROW_BATCH) {
        let models: Vec<entity::play_queue_up_next::ActiveModel> = chunk
            .iter()
            .map(
                |(entry_id, song_id, sequence)| entity::play_queue_up_next::ActiveModel {
                    session_id: Set(session_id.to_string()),
                    entry_id: Set(entry_id.clone()),
                    user_id: Set(user_id),
                    song_id: Set(song_id.clone()),
                    sequence: Set(*sequence),
                },
            )
            .collect();
        entity::play_queue_up_next::Entity::insert_many(models)
            .exec(&tx)
            .await?;
    }
    entity::play_queues::Entity::update_many()
        .col_expr(
            entity::play_queues::Column::UpdatedAt,
            Expr::current_timestamp(),
        )
        .filter(entity::play_queues::Column::SessionId.eq(session_id))
        .exec(&tx)
        .await?;
    resequence(&tx, session_id, order).await?;
    tx.commit().await?;
    Ok(())
}

/// Delete the whole up-next list.
pub async fn delete_up_next_by_session(
    database: &Database,
    session_id: &str,
) -> crate::error::Result<u64> {
    use entity::play_queue_up_next::Column as U;
    let result = entity::play_queue_up_next::Entity::delete_many()
        .filter(U::SessionId.eq(session_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected)
}

/// Delete one up-next row.
pub async fn delete_up_next_entry_by_session(
    database: &Database,
    session_id: &str,
    entry_id: &str,
) -> crate::error::Result<bool> {
    use entity::play_queue_up_next::Column as U;
    let result = entity::play_queue_up_next::Entity::delete_many()
        .filter(U::SessionId.eq(session_id))
        .filter(U::EntryId.eq(entry_id))
        .exec(database.conn())
        .await?;
    Ok(result.rows_affected > 0)
}

/// Rewrite the up-next order.
pub async fn update_up_next_sequences(
    database: &Database,
    session_id: &str,
    rows: &[(String, i64)],
) -> crate::error::Result<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let tx = database.conn().begin().await?;
    resequence(&tx, session_id, rows).await?;
    tx.commit().await?;
    Ok(())
}

async fn resequence(
    tx: &sea_orm::DatabaseTransaction,
    session_id: &str,
    rows: &[(String, i64)],
) -> crate::error::Result<()> {
    for (entry_id, sequence) in rows {
        entity::play_queue_up_next::Entity::update_many()
            .col_expr(
                entity::play_queue_up_next::Column::Sequence,
                Expr::value(*sequence),
            )
            .filter(entity::play_queue_up_next::Column::SessionId.eq(session_id))
            .filter(entity::play_queue_up_next::Column::EntryId.eq(entry_id))
            .exec(tx)
            .await?;
    }
    Ok(())
}

/// Store a live queue's source list as `play_queue_entries` rows
/// `(song_id, source_entry_id)` in source order, with the shuffle order of a
/// shuffled queue, and make it an ordinary stored queue. Edits to the source
/// list need stored rows.
pub async fn materialize_live_queue_entries(
    database: &Database,
    user_id: i64,
    session_id: &str,
    entries: &[(String, Option<String>)],
    shuffle_indices_json: Option<&str>,
) -> crate::error::Result<()> {
    use entity::play_queues::Column as Q;
    let tx = database.conn().begin().await?;

    entity::play_queue_entries::Entity::delete_many()
        .filter(entity::play_queue_entries::Column::SessionId.eq(session_id))
        .exec(&tx)
        .await?;
    insert_queue_entry_rows(&tx, user_id, session_id, entries).await?;

    entity::play_queues::Entity::update_many()
        .col_expr(Q::IsLazy, Expr::value(false))
        .col_expr(Q::LiveMovesJson, Expr::value(Option::<String>::None))
        .col_expr(Q::CurrentEntryKey, Expr::value(Option::<String>::None))
        .col_expr(Q::ShuffleAnchorKey, Expr::value(Option::<String>::None))
        .col_expr(Q::ShuffleOrder, Expr::value(Option::<Vec<u8>>::None))
        .col_expr(
            Q::ShuffleIndicesJson,
            Expr::value(shuffle_indices_json.map(String::from)),
        )
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .filter(Q::SessionId.eq(session_id))
        .exec(&tx)
        .await?;

    tx.commit().await?;
    Ok(())
}

/// Move a live queue's cursor to `current_index`, the entry `current_entry_key`.
/// A concurrent move must not be overwritten by a stale window read.
pub async fn update_live_queue_cursor(
    database: &Database,
    session_id: &str,
    current_index: i64,
    current_entry_key: &str,
    position_ms: Option<i64>,
    expected_version: i64,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let mut update = entity::play_queues::Entity::update_many()
        .col_expr(Q::CurrentIndex, Expr::value(current_index))
        .col_expr(
            Q::CurrentEntryKey,
            Expr::value(current_entry_key.to_owned()),
        )
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id))
        .filter(Q::IsLazy.eq(true))
        .filter(Q::Version.eq(expected_version));
    if let Some(position_ms) = position_ms {
        update = update.col_expr(Q::PositionMs, Expr::value(position_ms));
    }
    Ok(update.exec(database.conn()).await?.rows_affected > 0)
}

/// Shuffle state of a live queue: `order`, or a seeded hash order without
/// one, that starts from `anchor_key`; the source order when `is_shuffled` is
/// false.
pub struct LiveShuffle<'a> {
    pub is_shuffled: bool,
    pub seed: Option<i64>,
    pub anchor_key: Option<&'a str>,
    pub order: Option<Vec<u8>>,
    pub current_index: i64,
    pub current_entry_key: Option<&'a str>,
    pub position_ms: i64,
}

pub async fn update_live_queue_shuffle(
    database: &Database,
    session_id: &str,
    shuffle: LiveShuffle<'_>,
    expected_version: Option<i64>,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let mut update = entity::play_queues::Entity::update_many()
        .col_expr(Q::IsShuffled, Expr::value(shuffle.is_shuffled))
        .col_expr(Q::ShuffleSeed, Expr::value(shuffle.seed))
        .col_expr(Q::ShuffleIndicesJson, Expr::value(Option::<String>::None))
        .col_expr(
            Q::ShuffleAnchorKey,
            Expr::value(shuffle.anchor_key.map(String::from)),
        )
        .col_expr(Q::ShuffleOrder, Expr::value(shuffle.order))
        .col_expr(Q::CurrentIndex, Expr::value(shuffle.current_index))
        .col_expr(
            Q::CurrentEntryKey,
            Expr::value(shuffle.current_entry_key.map(String::from)),
        )
        .col_expr(Q::PositionMs, Expr::value(shuffle.position_ms))
        // A new order: the songs played before it are spread through it.
        .col_expr(Q::PlayedCount, Expr::value(0i64))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id));
    if let Some(version) = expected_version {
        update = update.filter(Q::Version.eq(version));
    }
    Ok(update.exec(database.conn()).await?.rows_affected > 0)
}

/// Sessions whose live queue reads this source.
pub async fn live_queue_sessions_for_source(
    database: &Database,
    source_type: &str,
    source_id: &str,
) -> crate::error::Result<Vec<String>> {
    use entity::play_queues::Column as Q;
    Ok(entity::play_queues::Entity::find()
        .select_only()
        .column(Q::SessionId)
        .filter(Q::IsLazy.eq(true))
        .filter(Q::SourceType.eq(source_type))
        .filter(Q::SourceId.eq(source_id))
        .into_tuple::<String>()
        .all(database.conn())
        .await?)
}

/// One atomic queue edit across the source rows (`play_queue_entries`) and
/// the up-next list. Entry positions are stored positions (source order, not
/// shuffled order).
#[derive(Debug, Default)]
pub struct QueueEdit {
    /// Expected version and new placements, committed with the cursor and Up Next.
    pub live_moves: Option<(i64, String)>,
    /// For a live cursor move, set (or clear) the key together with the index.
    pub live_cursor: Option<Option<String>>,
    /// A repeat-all wrap replaces the shuffle seed and resets history.
    pub reshuffle_seed: Option<i64>,
    /// With `reshuffle_seed`: a live queue's new order, unless plain random.
    pub shuffle_order: Option<Vec<u8>>,
    /// Stored position of a source row to delete; later rows shift down.
    pub remove_entry_at: Option<i64>,
    /// `(entry_id, song_id)` rows to insert starting at this stored position,
    /// applied after the removal; rows at or after it shift up.
    pub insert_entries: Option<(i64, Vec<(String, String)>)>,
    /// Append after any insertion, in the same transaction as the cursor change.
    pub append_entries: Option<(i64, Vec<(String, String)>)>,
    /// Up-next entry ids to delete.
    pub remove_up_next: Vec<String>,
    /// `(entry_id, song_id)` rows to add to up next; placed by `up_next_order`.
    pub insert_up_next: Vec<(String, String)>,
    /// The complete new up-next order, when it changes.
    pub up_next_order: Option<Vec<String>>,
    /// New `current_index` (in shuffled space when shuffled).
    pub current_index: i64,
    /// New shuffle order, when the queue is shuffled.
    pub shuffle_indices_json: Option<String>,
    /// New playback position, when it changes.
    pub position_ms: Option<i64>,
    /// New `played_count`, when it changes.
    pub played_count: Option<i64>,
}

pub async fn apply_queue_edit(
    database: &Database,
    user_id: i64,
    session_id: &str,
    edit: QueueEdit,
) -> crate::error::Result<()> {
    apply_playback_edit(database, user_id, session_id, edit, None).await
}

pub(crate) async fn apply_playback_edit(
    database: &Database,
    user_id: i64,
    session_id: &str,
    edit: QueueEdit,
    claim: Option<(&str, &str)>,
) -> crate::error::Result<()> {
    use entity::play_queue_entries::Column as PE;
    use entity::play_queue_up_next::Column as U;
    use entity::play_queues::Column as Q;

    // Shifts go through a temporary offset in two phases: a single `± n`
    // update collides with the UNIQUE position constraint.
    const TEMP_OFFSET: i64 = 1_000_000_000;

    let mut queue_update = entity::play_queues::Entity::update_many()
        .col_expr(Q::CurrentIndex, Expr::value(edit.current_index))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id))
        .filter(Q::UserId.eq(user_id));
    if let Some((version, moves)) = edit.live_moves {
        queue_update = queue_update
            .filter(Q::IsLazy.eq(true))
            .filter(Q::Version.eq(version))
            .col_expr(Q::LiveMovesJson, Expr::value(moves));
    }
    if let Some(key) = edit.live_cursor {
        if edit.reshuffle_seed.is_some() {
            queue_update = queue_update.col_expr(Q::ShuffleAnchorKey, Expr::value(key.clone()));
        }
        queue_update = queue_update.col_expr(Q::CurrentEntryKey, Expr::value(key));
    }
    if let Some(seed) = edit.reshuffle_seed {
        queue_update = queue_update
            .col_expr(Q::ShuffleSeed, Expr::value(seed))
            .col_expr(Q::ShuffleOrder, Expr::value(edit.shuffle_order))
            .col_expr(
                Q::ShuffleIndicesJson,
                Expr::value(edit.shuffle_indices_json),
            );
    } else if let Some(json) = edit.shuffle_indices_json {
        queue_update = queue_update.col_expr(Q::ShuffleIndicesJson, Expr::value(json));
    }
    if let Some(position_ms) = edit.position_ms {
        queue_update = queue_update.col_expr(Q::PositionMs, Expr::value(position_ms));
    }
    if let Some(played_count) = edit.played_count {
        queue_update = queue_update.col_expr(Q::PlayedCount, Expr::value(played_count));
    }

    // Ordinary position reports remain one statement. Claims and structural
    // edits commit with the cursor, before an owner change is announced.
    let tx = if claim.is_some() {
        super::sessions::begin_playback(database, user_id, session_id, claim).await?
    } else if edit.remove_entry_at.is_none()
        && edit.insert_entries.is_none()
        && edit.append_entries.is_none()
        && edit.remove_up_next.is_empty()
        && edit.insert_up_next.is_empty()
        && edit.up_next_order.is_none()
    {
        if queue_update.exec(database.conn()).await?.rows_affected == 0 {
            return Err(crate::error::Error::NotFound(
                "Queue no longer exists".into(),
            ));
        }
        return Ok(());
    } else {
        database.conn().begin().await?
    };

    if let Some(position) = edit.remove_entry_at {
        entity::play_queue_entries::Entity::delete_many()
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.eq(position))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).add(TEMP_OFFSET - 1),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gt(position))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(position + TEMP_OFFSET))
            .exec(&tx)
            .await?;
    }

    if !edit.remove_up_next.is_empty() {
        entity::play_queue_up_next::Entity::delete_many()
            .filter(U::SessionId.eq(session_id))
            .filter(U::EntryId.is_in(edit.remove_up_next.iter().cloned()))
            .exec(&tx)
            .await?;
    }

    for (position, rows) in [edit.insert_entries, edit.append_entries]
        .into_iter()
        .flatten()
        .filter(|(_, rows)| !rows.is_empty())
    {
        let count = rows.len() as i64;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).add(TEMP_OFFSET + count),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(position))
            .exec(&tx)
            .await?;
        entity::play_queue_entries::Entity::update_many()
            .col_expr(
                PE::QueuePosition,
                Expr::col(PE::QueuePosition).sub(TEMP_OFFSET),
            )
            .filter(PE::SessionId.eq(session_id))
            .filter(PE::QueuePosition.gte(position + TEMP_OFFSET + count))
            .exec(&tx)
            .await?;
        let models: Vec<entity::play_queue_entries::ActiveModel> = rows
            .into_iter()
            .enumerate()
            .map(
                |(offset, (entry_id, song_id))| entity::play_queue_entries::ActiveModel {
                    user_id: Set(user_id),
                    song_id: Set(song_id),
                    queue_position: Set(position + offset as i64),
                    entry_id: Set(entry_id),
                    source_entry_id: Set(None),
                    session_id: Set(session_id.to_string()),
                },
            )
            .collect();
        entity::play_queue_entries::Entity::insert_many(models)
            .exec(&tx)
            .await?;
    }

    for (entry_id, song_id) in edit.insert_up_next {
        entity::play_queue_up_next::ActiveModel {
            session_id: Set(session_id.to_string()),
            entry_id: Set(entry_id),
            user_id: Set(user_id),
            song_id: Set(song_id),
            sequence: Set(0),
        }
        .insert(&tx)
        .await?;
    }

    if let Some(order) = edit.up_next_order {
        for (index, entry_id) in order.iter().enumerate() {
            entity::play_queue_up_next::Entity::update_many()
                .col_expr(U::Sequence, Expr::value(index as i64))
                .filter(U::SessionId.eq(session_id))
                .filter(U::EntryId.eq(entry_id))
                .exec(&tx)
                .await?;
        }
    }

    if queue_update.exec(&tx).await?.rows_affected == 0 {
        return Err(crate::error::Error::NotFound(
            "Queue no longer exists".into(),
        ));
    }
    tx.commit().await?;
    Ok(())
}

/// Update the queue cursor and playback position (and `played_count`, when given).
pub async fn update_queue_cursor_by_session(
    database: &Database,
    session_id: &str,
    current_index: i64,
    position_ms: i64,
    played_count: Option<i64>,
) -> crate::error::Result<bool> {
    use entity::play_queues::Column as Q;
    let mut update = entity::play_queues::Entity::update_many()
        .col_expr(Q::CurrentIndex, Expr::value(current_index))
        .col_expr(Q::PositionMs, Expr::value(position_ms))
        .col_expr(Q::UpdatedAt, Expr::current_timestamp())
        .col_expr(Q::Version, Expr::col(Q::Version).add(1i64))
        .filter(Q::SessionId.eq(session_id));
    if let Some(played_count) = played_count {
        update = update.col_expr(Q::PlayedCount, Expr::value(played_count));
    }
    Ok(update.exec(database.conn()).await?.rows_affected > 0)
}

/// Delete orphaned queues — queues whose session has no matching playback_sessions
/// row and that haven't been updated in `older_than_days` days.
/// Skips detached saved queues (playqueue-*) as those are stateless.
pub async fn cleanup_orphaned_queues(
    database: &Database,
    older_than_days: i64,
) -> crate::error::Result<u64> {
    use entity::play_queues::Column as Q;
    let cutoff = chrono::Utc::now() - chrono::Duration::days(older_than_days);

    let tx = database.conn().begin().await?;
    // Find the session_ids to clean up first
    let orphaned_sessions: Vec<String> = entity::play_queues::Entity::find()
        .select_only()
        .column(Q::SessionId)
        .filter(Q::SessionId.is_not_null())
        .filter(Q::SessionId.not_like("playqueue-%"))
        .filter(Q::UpdatedAt.lt(cutoff))
        .filter(
            Q::SessionId.not_in_subquery(
                entity::playback_sessions::Entity::find()
                    .select_only()
                    .column(entity::playback_sessions::Column::Id)
                    .into_query(),
            ),
        )
        .into_tuple::<Option<String>>()
        .all(&tx)
        .await?
        .into_iter()
        .flatten()
        .collect();

    if orphaned_sessions.is_empty() {
        return Ok(0);
    }

    let upcoming = entity::play_queue_up_next::Entity::delete_many()
        .filter(entity::play_queue_up_next::Column::SessionId.is_in(orphaned_sessions.clone()))
        .exec(&tx)
        .await?;
    let entries_deleted = entity::play_queue_entries::Entity::delete_many()
        .filter(entity::play_queue_entries::Column::SessionId.is_in(orphaned_sessions.clone()))
        .exec(&tx)
        .await?;

    let queues_deleted = entity::play_queues::Entity::delete_many()
        .filter(Q::SessionId.is_in(orphaned_sessions))
        .exec(&tx)
        .await?;

    tx.commit().await?;
    Ok(upcoming.rows_affected + entries_deleted.rows_affected + queues_deleted.rows_affected)
}

//! Soft-delete (recycle bin) queries for songs marked for deletion.

use chrono::{DateTime, Utc};
use sea_orm::sea_query::Expr;
use sea_orm::{
    ColumnTrait, EntityTrait, FromQueryResult, JoinType, Order, PaginatorTrait, QueryFilter,
    QueryOrder, QuerySelect, RelationTrait,
};

use crate::db::entity;
use crate::db::Database;
use crate::error::Result;

/// Count of songs currently in the recycle bin.
pub async fn count_marked_for_deletion(database: &Database) -> Result<i64> {
    let n = entity::songs::Entity::find()
        .filter(entity::songs::Column::MarkedForDeletionAt.is_not_null())
        .count(database.conn())
        .await?;
    Ok(n as i64)
}

/// Mark or restore a selection in one transaction. Duplicate and already
/// transitioned IDs do not inflate the count.
pub async fn set_marked(
    database: &Database,
    ids: &[String],
    at: Option<DateTime<Utc>>,
) -> Result<i32> {
    use entity::songs::Column as S;
    use sea_orm::TransactionTrait;
    let tx = database.conn().begin().await?;
    let mut count = 0;
    for chunk in ids.chunks(500) {
        let update = entity::songs::Entity::update_many()
            .col_expr(S::MarkedForDeletionAt, Expr::value(at))
            .filter(S::Id.is_in(chunk.iter().cloned()));
        let update = if at.is_some() {
            update.filter(S::MarkedForDeletionAt.is_null())
        } else {
            update.filter(S::MarkedForDeletionAt.is_not_null())
        };
        count += update.exec(&tx).await?.rows_affected as i32;
    }
    tx.commit().await?;
    Ok(count)
}

/// Fetch a page of recycle-bin songs joined with artist/album metadata.
/// The `days_remaining` field is not computed here; callers derive it
/// from `marked_for_deletion_at` + a retention constant.
pub async fn list_marked_for_deletion<T: FromQueryResult>(
    database: &Database,
    limit: i64,
    offset: i64,
) -> Result<Vec<T>> {
    entity::songs::Entity::find()
        .select_only()
        .column(entity::songs::Column::Id)
        .column(entity::songs::Column::Title)
        .column_as(entity::artists::Column::Name, "artist_name")
        .column_as(entity::albums::Column::Name, "album_name")
        .column(entity::songs::Column::Duration)
        .column(entity::songs::Column::FilePath)
        .column(entity::songs::Column::FileSize)
        .column(entity::songs::Column::CoverArtHash)
        .column(entity::songs::Column::MarkedForDeletionAt)
        .join(JoinType::InnerJoin, entity::songs::Relation::Artists.def())
        .join(JoinType::LeftJoin, entity::songs::Relation::Albums.def())
        .filter(entity::songs::Column::MarkedForDeletionAt.is_not_null())
        .order_by(entity::songs::Column::MarkedForDeletionAt, Order::Desc)
        .limit(limit as u64)
        .offset(offset as u64)
        .into_model::<T>()
        .all(database.conn())
        .await
        .map_err(Into::into)
}

/// Fetch song + folder path metadata used by the permanent-delete flow.
#[derive(Debug, Clone, FromQueryResult)]
pub struct SongDeletionRow {
    pub file_path: String,
    pub folder_path: String,
}

pub async fn get_song_for_permanent_delete(
    tx: &sea_orm::DatabaseTransaction,
    cutoff: Option<DateTime<Utc>>,
    song_id: &str,
) -> Result<Option<SongDeletionRow>> {
    // Claim only a still-marked row. This also serializes restores and purges.
    use entity::songs::Column as S;
    let mut claim = entity::songs::Entity::update_many()
        .col_expr(S::MarkedForDeletionAt, Expr::col(S::MarkedForDeletionAt))
        .filter(S::Id.eq(song_id))
        .filter(S::MarkedForDeletionAt.is_not_null());
    if let Some(limit) = cutoff {
        claim = claim.filter(S::MarkedForDeletionAt.lt(limit));
    }
    if claim.exec(tx).await?.rows_affected == 0 {
        return Ok(None);
    }
    entity::songs::Entity::find_by_id(song_id.to_string())
        .select_only()
        .column(entity::songs::Column::FilePath)
        .column_as(entity::music_folders::Column::Path, "folder_path")
        .join(
            JoinType::InnerJoin,
            entity::songs::Relation::MusicFolders.def(),
        )
        .into_model::<SongDeletionRow>()
        .one(tx)
        .await
        .map_err(Into::into)
}

/// Fetch all song ids currently in the recycle bin.
pub async fn list_all_marked_ids(database: &Database) -> Result<Vec<String>> {
    entity::songs::Entity::find()
        .select_only()
        .column(entity::songs::Column::Id)
        .filter(entity::songs::Column::MarkedForDeletionAt.is_not_null())
        .into_tuple::<String>()
        .all(database.conn())
        .await
        .map_err(Into::into)
}

/// Fetch ids of songs marked for deletion whose retention period has elapsed.
pub async fn list_expired_marked_ids(
    database: &Database,
    cutoff: DateTime<Utc>,
) -> Result<Vec<String>> {
    entity::songs::Entity::find()
        .select_only()
        .column(entity::songs::Column::Id)
        .filter(entity::songs::Column::MarkedForDeletionAt.is_not_null())
        .filter(entity::songs::Column::MarkedForDeletionAt.lt(cutoff))
        .into_tuple::<String>()
        .all(database.conn())
        .await
        .map_err(Into::into)
}

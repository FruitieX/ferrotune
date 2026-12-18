//! Short-lived recovery snapshots. Keep the exact row identities, including
//! duplicates, shuffle state and the cursor of a live source (no materialization).
use crate::db::{entity, Database};
use crate::error::{Error, Result};
use sea_orm::{ColumnTrait, EntityTrait, QueryFilter, TransactionTrait};

pub(crate) struct Snapshot {
    queue: entity::play_queues::Model,
    // None for an Up Next edit: leave even a very large source untouched.
    entries: Option<Vec<entity::play_queue_entries::Model>>,
    upcoming: Vec<entity::play_queue_up_next::Model>,
}

pub(crate) async fn capture(
    db: &Database,
    user: i64,
    session: &str,
    upcoming_only: bool,
) -> Result<Option<Snapshot>> {
    use entity::{play_queue_entries as e, play_queue_up_next as u, play_queues as q};
    let Some(queue) = q::Entity::find_by_id((user, session.to_owned()))
        .one(db.conn())
        .await?
    else {
        return Ok(None);
    };
    let entries = if upcoming_only {
        None
    } else if queue.is_lazy {
        Some(Vec::new())
    } else {
        Some(
            e::Entity::find()
                .filter(e::Column::SessionId.eq(session))
                .all(db.conn())
                .await?,
        )
    };
    let upcoming = u::Entity::find()
        .filter(u::Column::SessionId.eq(session))
        .all(db.conn())
        .await?;
    Ok(Some(Snapshot {
        queue,
        entries,
        upcoming,
    }))
}

/// The queue expected to be present when undo is requested.
pub(crate) enum After {
    Cleared,
    Replaced(Option<String>),
    Edited { keep_position: bool },
}

impl Snapshot {
    pub(crate) async fn restore(mut self, db: &Database, after: After) -> Result<bool> {
        use entity::{play_queue_entries as e, play_queue_up_next as u, play_queues as q};
        let tx = db.conn().begin().await?;
        let current = q::Entity::find_by_id((self.queue.user_id, self.queue.session_id.clone()))
            .one(&tx)
            .await?;
        let keep_position = match (&after, current) {
            (After::Cleared, None) => false,
            (After::Replaced(id), Some(row)) if row.instance_id == *id => false,
            (After::Edited { keep_position }, Some(row))
                if row.instance_id == self.queue.instance_id =>
            {
                if *keep_position {
                    self.queue.position_ms = row.position_ms;
                }
                self.queue.version = self.queue.version.max(row.version);
                *keep_position
            }
            _ => {
                return Err(Error::InvalidRequest(
                    "Queue changed since this action".into(),
                ))
            }
        };
        if let Some(entries) = self.entries {
            crate::db::repo::queue::delete_session_queue(&tx, &self.queue.session_id).await?;
            self.queue.updated_at = chrono::Utc::now().fixed_offset();
            self.queue.version += 1;
            q::Entity::insert(q::ActiveModel::from(self.queue))
                .exec(&tx)
                .await?;
            for chunk in entries.chunks(crate::db::repo::queue::QUEUE_ROW_BATCH) {
                e::Entity::insert_many(chunk.iter().cloned().map(e::ActiveModel::from))
                    .exec(&tx)
                    .await?;
            }
        } else {
            u::Entity::delete_many()
                .filter(u::Column::SessionId.eq(self.queue.session_id))
                .exec(&tx)
                .await?;
        }
        for chunk in self
            .upcoming
            .chunks(crate::db::repo::queue::QUEUE_ROW_BATCH)
        {
            u::Entity::insert_many(chunk.iter().cloned().map(u::ActiveModel::from))
                .exec(&tx)
                .await?;
        }
        tx.commit().await?;
        Ok(keep_position)
    }
}

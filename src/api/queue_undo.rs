//! Serialize edits per session, including the snapshot and the undo check.
//! An undo token belongs to one successful mutation and is consumed once.
use super::AppState;
use crate::db::repo::queue_undo::{capture, After, Snapshot};
use crate::error::{Error, Result};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, OwnedMutexGuard};

const TTL: Duration = Duration::from_secs(30);
const MAX_IDLE: usize = 16;

struct Saved {
    token: String,
    saved_at: Instant,
    snapshot: Snapshot,
    after: After,
}

#[derive(Default)]
pub(super) struct Edit(Option<Saved>);

type Slots = HashMap<(i64, String), Arc<Mutex<Edit>>>;

#[derive(Default)]
pub(super) struct History(Mutex<Slots>);

impl History {
    pub(super) async fn lock(&self, user: i64, session: &str) -> OwnedMutexGuard<Edit> {
        let mut slots = self.0.lock().await;
        // Never evict a running or queued edit. Bound idle snapshots even if
        // many clients start and abandon sessions in a short time.
        slots.retain(|_, slot| {
            Arc::strong_count(slot) > 1
                || slot
                    .try_lock()
                    .is_ok_and(|edit| edit.0.as_ref().is_some_and(|s| s.saved_at.elapsed() < TTL))
        });
        let key = (user, session.to_owned());
        if slots.len() >= MAX_IDLE && !slots.contains_key(&key) {
            let oldest = slots
                .iter()
                .filter(|(_, slot)| Arc::strong_count(slot) == 1)
                .filter_map(|(key, slot)| {
                    Some((key.clone(), slot.try_lock().ok()?.0.as_ref()?.saved_at))
                })
                .min_by_key(|(_, time)| *time);
            if let Some((key, _)) = oldest {
                slots.remove(&key);
            }
        }
        let slot = slots.entry(key).or_default().clone();
        drop(slots);
        slot.lock_owned().await
    }
}

impl Edit {
    pub(super) fn invalidate(&mut self) {
        self.0 = None;
    }

    pub(super) async fn before(
        &mut self,
        state: &AppState,
        user: i64,
        session: &str,
        upcoming_only: bool,
    ) -> Result<Option<Snapshot>> {
        let snapshot = capture(&state.database, user, session, upcoming_only).await?;
        self.invalidate();
        Ok(snapshot)
    }

    pub(super) fn save(&mut self, snapshot: Option<Snapshot>, after: After) -> Option<String> {
        let token = uuid::Uuid::new_v4().to_string();
        self.0 = Some(Saved {
            token: token.clone(),
            saved_at: Instant::now(),
            snapshot: snapshot?,
            after,
        });
        Some(token)
    }

    pub(super) async fn restore(&mut self, state: &AppState, token: &str) -> Result<bool> {
        if !self
            .0
            .as_ref()
            .is_some_and(|s| s.token == token && s.saved_at.elapsed() < TTL)
        {
            return Err(Error::InvalidRequest(
                "Queue changed or undo expired".into(),
            ));
        }
        let saved = self.0.take().expect("checked above");
        saved.snapshot.restore(&state.database, saved.after).await
    }
}

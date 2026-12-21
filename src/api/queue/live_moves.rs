//! Persist a sequence of queue-local moves against stable entry keys.
//! The numerical positions of a playlist can change between any two requests.
use super::*;

#[derive(Default, Deserialize, Serialize)]
pub(super) struct LiveMoves {
    placements: Vec<Placement>,
    // Queue-only occurrences moved out of Up Next (entry key, song ID).
    added: Vec<(String, String)>,
    // Removed or promoted source occurrences.
    hidden: std::collections::BTreeSet<String>,
}

#[derive(Deserialize, Serialize)]
struct Placement {
    key: String,
    after: Option<String>,
    before: Option<String>,
    prefer_after: bool,
    // Source moves survive toggling shuffle. Shuffled moves belong to one seed.
    seed: Option<i64>,
}

impl Placement {
    fn resolve(&self, find: impl Fn(&str) -> Option<usize>) -> Option<(usize, usize, bool)> {
        let from = find(&self.key)?;
        let after = || self.after.as_deref().and_then(&find).map(|i| (i, true));
        let before = || self.before.as_deref().and_then(&find).map(|i| (i, false));
        let (anchor, after) = if self.prefer_after {
            after().or_else(before)
        } else {
            before().or_else(after)
        }?;
        (anchor != from).then_some((from, anchor, after))
    }
}

impl LiveMoves {
    pub(super) fn load(queue: &PlayQueue) -> crate::error::Result<Self> {
        let Some(json) = &queue.live_moves_json else {
            return Ok(Self::default());
        };
        let mut moves: Self = serde_json::from_str(json)
            .map_err(|e| Error::Internal(format!("Invalid live queue moves: {e}")))?;
        moves
            .placements
            .retain(|p| p.seed.is_none() || p.seed == queue.shuffle_seed);
        Ok(moves)
    }

    pub(super) fn save(
        &self,
        queue: &PlayQueue,
        change: &mut repo::queue::QueueEdit,
    ) -> crate::error::Result<()> {
        let json = serde_json::to_string(self).map_err(|e| Error::Internal(e.to_string()))?;
        change.live_moves = Some((queue.version, json));
        Ok(())
    }

    pub(super) fn hide(&mut self, key: String) {
        self.hidden.insert(key);
    }

    // Only explicit picks live outside the source. Never add missing playlist
    // entries back just because a placement still references them.
    pub(super) fn include_added(&self, entries: &mut Vec<LiveEntry>) {
        entries.extend(self.added.iter().map(|(key, song_id)| LiveEntry {
            key: key.clone(),
            song_id: song_id.clone(),
            source_entry_id: None,
        }));
    }

    pub(super) fn insert_up_next(
        &mut self,
        queue: &PlayQueue,
        entries: &[LiveEntry],
        to: usize,
        rows: &[PlayQueueUpNext],
    ) -> crate::error::Result<String> {
        if to > entries.len() || rows.is_empty() {
            return Err(Error::InvalidRequest(
                "Queue changed before insertion".into(),
            ));
        }
        let mut after = to.checked_sub(1).map(|i| entries[i].key.clone());
        let before = entries.get(to).map(|e| e.key.clone());
        for row in rows {
            let key = format!("queued:{}", row.entry_id);
            self.added.push((key.clone(), row.song_id.clone()));
            // The same neighbors preserve an explicit pick when unshuffling.
            for seed in std::iter::once(None).chain(queue.is_shuffled.then_some(queue.shuffle_seed))
            {
                self.placements.push(Placement {
                    key: key.clone(),
                    after: after.clone(),
                    before: before.clone(),
                    prefer_after: true,
                    seed,
                });
            }
            after = Some(key);
        }
        Ok(after.expect("nonempty up next block"))
    }

    pub(super) fn apply_source(&self, entries: &mut Vec<LiveEntry>) {
        self.include_added(entries);
        self.apply(entries, None, |entry| &entry.key);
        self.exclude_hidden(entries);
    }

    fn exclude_hidden(&self, entries: &mut Vec<LiveEntry>) {
        entries.retain(|entry| !self.hidden.contains(&entry.key));
    }

    pub(super) fn apply_shuffled_entries(&self, entries: &mut Vec<LiveEntry>, seed: i64) {
        self.apply(entries, Some(seed), |entry| &entry.key);
        self.exclude_hidden(entries);
    }

    /// Compute both orders before filtering hidden rows. A hidden entry
    /// can still be the anchor of an earlier move, even after it leaves the list.
    pub(super) fn snapshot(
        &self,
        entries: &mut Vec<LiveEntry>,
        queue: &PlayQueue,
    ) -> Option<Vec<usize>> {
        self.include_added(entries);
        self.apply(entries, None, |entry| &entry.key);
        let shuffle = queue.is_shuffled.then(|| {
            let seed = queue.shuffle_seed.unwrap_or_default();
            let mut indices = crate::api::queue_live::shuffled_positions(
                entries,
                seed,
                queue.shuffle_anchor_key.as_deref(),
            );
            if self.placements.iter().any(|p| p.seed == Some(seed)) {
                let mut keyed: Vec<_> = indices
                    .iter()
                    .map(|&i| (i, entries[i].key.as_str()))
                    .collect();
                self.apply(&mut keyed, Some(seed), |row| row.1);
                for (index, (i, _)) in indices.iter_mut().zip(keyed) {
                    *index = i;
                }
            }
            if !self.hidden.is_empty() {
                let mut removed = 0;
                let offsets: Vec<_> = entries
                    .iter()
                    .map(|row| {
                        let hidden = self.hidden.contains(&row.key);
                        removed += usize::from(hidden);
                        (!hidden).then_some(removed)
                    })
                    .collect();
                indices.retain_mut(|i| match offsets[*i] {
                    Some(offset) => {
                        *i -= offset;
                        true
                    }
                    None => false,
                });
            }
            indices
        });
        self.exclude_hidden(entries);
        shuffle
    }

    fn apply<T>(&self, rows: &mut Vec<T>, seed: Option<i64>, key: impl Fn(&T) -> &str) {
        let moves = self.placements.iter().filter(|p| p.seed == seed);
        // Keep the common one-drag path allocation-free. For long edit lists
        // or a jump through a whole Up Next block, link positions once so each
        // placement only relinks its two neighbors.
        if moves.clone().take(9).count() <= 8 {
            for p in moves {
                let find = |k: &str| rows.iter().position(|row| key(row) == k);
                if let Some((from, anchor, after)) = p.resolve(find) {
                    let row = rows.remove(from);
                    rows.insert(
                        anchor + usize::from(after) - usize::from(from < anchor),
                        row,
                    );
                }
            }
            return;
        }

        let positions: std::collections::HashMap<_, _> = rows
            .iter()
            .enumerate()
            .map(|(i, row)| (key(row), i))
            .collect();
        let end = rows.len();
        let mut links: Vec<_> = (0..=end)
            .map(|i| ((i + end) % (end + 1), (i + 1) % (end + 1)))
            .collect();
        for p in moves {
            let Some((from, anchor, after)) = p.resolve(|k| positions.get(k).copied()) else {
                continue;
            };
            let (left, right) = links[from];
            links[left].1 = right;
            links[right].0 = left;
            let left = if after { anchor } else { links[anchor].0 };
            let right = links[left].1;
            links[from] = (left, right);
            links[left].1 = from;
            links[right].0 = from;
        }
        let mut slots: Vec<_> = rows.drain(..).map(Some).collect();
        let mut next = links[end].1;
        while next != end {
            rows.push(slots[next].take().expect("each position occurs once"));
            next = links[next].1;
        }
    }

    pub(super) fn record(
        mut self,
        queue: &PlayQueue,
        entries: &[LiveEntry],
        from: usize,
        target: QueueDisplayItem,
        layout: &UpNextLayout,
    ) -> crate::error::Result<Option<repo::queue::QueueEdit>> {
        let changed = || Error::InvalidRequest("Queue changed before move".into());
        let entry = entries.get(from).ok_or_else(changed)?;
        // Legacy playlist rows keyed by position cannot safely follow edits.
        if entry.key.starts_with("position:") {
            return Ok(None);
        }
        let mut change = repo::queue::QueueEdit::default();
        match target {
            QueueDisplayItem::Source(to) => {
                if to >= entries.len() {
                    return Err(changed());
                }
                // Neighbor positions in the list with the dragged row taken out.
                let at = |i: usize| {
                    entries
                        .get(i + usize::from(i >= from))
                        .map(|e| e.key.clone())
                };
                let after = to.checked_sub(1).and_then(at);
                let before = at(to);
                if after
                    .iter()
                    .chain(&before)
                    .any(|k| k.starts_with("position:"))
                {
                    return Ok(None);
                }
                self.placements.push(Placement {
                    key: entry.key.clone(),
                    after,
                    before,
                    prefer_after: from < to,
                    seed: queue
                        .is_shuffled
                        .then_some(queue.shuffle_seed.unwrap_or_default()),
                });
            }
            QueueDisplayItem::UpNext(to) => {
                self.hidden.insert(entry.key.clone());
                let id = uuid::Uuid::new_v4().to_string();
                let mut order = layout.entry_ids();
                order.insert(to.min(order.len()), id.clone());
                change.insert_up_next.push((id, entry.song_id.clone()));
                change.up_next_order = Some(order);
            }
        }
        self.save(queue, &mut change)?;
        Ok(Some(change))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries(keys: &str) -> Vec<LiveEntry> {
        keys.chars()
            .map(|k| LiveEntry {
                song_id: k.to_string(),
                key: k.to_string(),
                source_entry_id: None,
            })
            .collect()
    }

    #[test]
    fn replay_many_moves_matches_individual_drags() {
        let mut moves = LiveMoves::default();
        let mut expected = entries("abcdefghijklmnop");
        for i in 0usize..96 {
            let from = (i * 7 + 1) % 16;
            let to = (i * 11 + 4) % 16;
            let row = expected.remove(from);
            moves.placements.push(Placement {
                key: row.key.clone(),
                after: to.checked_sub(1).map(|j| expected[j].key.clone()),
                before: expected.get(to).map(|e| e.key.clone()),
                prefer_after: from < to,
                seed: None,
            });
            expected.insert(to, row);
            let mut rows = entries("abcdefghijklmnop");
            moves.apply_source(&mut rows);
            assert_eq!(rows, expected);
        }
    }

    #[test]
    fn moves_follow_neighbors_and_ignore_missing_keys() {
        let moves = LiveMoves {
            placements: vec![Placement {
                key: "e".into(),
                before: Some("c".into()),
                after: Some("b".into()),
                prefer_after: false,
                seed: None,
            }],
            ..Default::default()
        };
        for (initial, expected) in [
            ("abcde", "abecd"),
            ("acbde", "aecbd"),
            ("abde", "abed"),
            ("ade", "ade"),
            ("abcd", "abcd"),
        ] {
            let mut rows = entries(initial);
            moves.apply_source(&mut rows);
            assert_eq!(rows, entries(expected));
        }
    }

    #[test]
    fn promotion_keeps_earlier_moves_anchored_and_does_not_leak_between_shuffles() {
        let moves = LiveMoves {
            placements: vec![Placement {
                key: "a".into(),
                after: Some("d".into()),
                before: None,
                prefer_after: true,
                seed: Some(12),
            }],
            hidden: ["d".to_string()].into_iter().collect(),
            ..Default::default()
        };
        let mut rows = entries("abcd");
        moves.apply_shuffled_entries(&mut rows, 12);
        assert_eq!(rows, entries("bca"));
        let mut rows = entries("abcd");
        moves.apply_shuffled_entries(&mut rows, 13);
        assert_eq!(rows, entries("abc"));
    }
}

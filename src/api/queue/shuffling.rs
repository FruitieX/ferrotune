//! Settle the order of a new shuffle, for live and stored queues.
use super::*;

/// A new shuffle of a live queue.
pub(super) struct NewLiveShuffle {
    pub(super) seed: i64,
    /// `PlayQueue::shuffle_order`; `None` for plain random.
    pub(super) order: Option<Vec<u8>>,
    /// The list in play order, unless it wasn't needed.
    pub(super) entries: Option<Vec<LiveEntry>>,
}

/// Shuffle a live list the way the user's settings say, starting from the
/// entry `first` or, without one, from an entry the shuffle picks. `entries`
/// is always set in that case.
pub(super) async fn shuffle_live(
    database: &crate::db::Database,
    user_id: i64,
    source: &LiveSource,
    moves: Option<&LiveMoves>,
    first: Option<&str>,
) -> FerrotuneApiResult<NewLiveShuffle> {
    let settings = ShuffleSettings::for_user(database, user_id).await?;
    let excludes = ShuffleExcludes::for_user(database, user_id).await?;
    let seed = rand::random::<u64>() as i64;
    let random = settings.mode == ShuffleMode::Random;
    if random && first.is_some() && excludes.is_empty() {
        // The seed says it all, so there's no need to read the list.
        return Ok(NewLiveShuffle {
            seed,
            order: None,
            entries: None,
        });
    }

    let mut entries = if settings.mode == ShuffleMode::Drift {
        source.entries(database, user_id, 0, None).await?
    } else {
        source.shuffle_entries(database, user_id).await?
    };
    if let Some(moves) = moves {
        moves.apply_source(&mut entries);
    }
    retain_shuffleable(&mut entries, &excludes, [first, None]);

    if random {
        use rand::RngExt;
        let anchor = match first {
            Some(key) => Some(key.to_string()),
            None if entries.is_empty() => None,
            None => Some(
                entries[rand::rng().random_range(0..entries.len())]
                    .key
                    .clone(),
            ),
        };
        let ranks = ShuffleRanks::new(seed, anchor.as_deref(), None);
        return Ok(NewLiveShuffle {
            seed,
            order: None,
            entries: Some(shuffle_order(entries, &ranks)),
        });
    }

    let first = first.and_then(|key| entries.iter().position(|entry| entry.key == key));
    let song_ids: Vec<&str> = entries.iter().map(|entry| entry.song_id.as_str()).collect();
    let order = play_order(database, user_id, settings, &song_ids, first).await?;
    let ordered: Vec<LiveEntry> = order.into_iter().map(|i| entries[i].clone()).collect();
    Ok(NewLiveShuffle {
        seed,
        order: Some(ShuffleRanks::stored_order(seed, &ordered)),
        entries: Some(ordered),
    })
}

/// Shuffle the rows of a stored queue: the positions to play, starting from
/// `first` or one the shuffle picks. Songs excluded from shuffle are left out.
pub(super) async fn shuffle_stored(
    database: &crate::db::Database,
    user_id: i64,
    song_ids: &[String],
    first: Option<usize>,
) -> FerrotuneApiResult<Vec<usize>> {
    let settings = ShuffleSettings::for_user(database, user_id).await?;
    let excludes = ShuffleExcludes::for_user(database, user_id).await?;
    let mut rows: Vec<(usize, &str)> = song_ids.iter().map(String::as_str).enumerate().collect();
    excludes.apply(&mut rows, |row| row.1, |row| Some(row.0) == first);
    let ids: Vec<&str> = rows.iter().map(|row| row.1).collect();
    let first = first.and_then(|first| rows.iter().position(|row| row.0 == first));
    let order = play_order(database, user_id, settings, &ids, first).await?;
    Ok(order.into_iter().map(|i| rows[i].0).collect())
}

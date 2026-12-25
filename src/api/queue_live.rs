//! Live queue lists.
//!
//! A queue started from a playlist, the library, a search, a genre or a
//! folder doesn't store its source list. It reads the songs it needs when a
//! window is shown or playback moves on, so starting one costs a count and
//! one page however long the list is, and the list follows the playlist or
//! library as it changes. The queue keeps the key of the playing entry
//! (`current_entry_key`: a playlist entry id, else the song id) and finds it
//! again when the list shifts.
//!
//! A random shuffle is a seeded hash order: the entry the shuffle started
//! from (`shuffle_anchor_key`) first, then every other entry sorted by a hash
//! of the seed and its key. The other shuffle modes (see `shuffle`) store the
//! order they settled on (`shuffle_order`). Either way a song added later
//! lands at a random spot and the rest keep their order.
//!
//! Songs the user disabled are left out of the list itself, so positions
//! agree between counts, pages and lookups, and songs excluded from shuffle
//! are left out while it is on (`retain_shuffleable`). Queue moves are replayed by
//! entry key (queue::live_moves). Autoplay and legacy rows can freeze that
//! order in queue::ensure_materialized.

use crate::api::common::search::{count_live_search_songs, live_search_song_ids, SearchParams};
use crate::api::shuffle::ShuffleExcludes;
use crate::db::models::{PlayQueue, QueueSourceType};
use crate::db::repo::playlists::{
    count_playlist_queue_entries, playlist_queue_entries, PlaylistEntryPageOptions,
    PlaylistEntryTypeFilter,
};
use crate::db::Database;
use crate::error::{Error, Result};
use std::collections::HashMap;

/// One song of a live list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LiveEntry {
    pub song_id: String,
    /// Identity within the list: the playlist entry id, else the song id.
    pub key: String,
    /// The playlist entry id, which playlist views use to mark the playing row.
    pub source_entry_id: Option<String>,
}

impl LiveEntry {
    fn song(song_id: String) -> Self {
        Self {
            key: song_id.clone(),
            song_id,
            source_entry_id: None,
        }
    }
}

/// The query behind a live list.
pub(crate) enum LiveSource {
    Playlist {
        playlist_id: String,
        options: PlaylistEntryPageOptions,
    },
    /// Library, search and genre lists: a song search.
    Songs {
        query: String,
        params: Box<SearchParams>,
    },
    Directory {
        source_id: String,
        flat: bool,
        filter: Option<String>,
        sort: Option<String>,
        sort_dir: Option<String>,
    },
}

impl LiveSource {
    /// The live list for a queue source, or `None` when the source has to be
    /// stored as rows: its songs aren't a stable server-side query (random
    /// mixes, radio, Home lists), or it is small (albums, artists).
    pub(crate) fn for_source(
        user_id: i64,
        source_type: QueueSourceType,
        source_id: Option<&str>,
        filters: Option<&serde_json::Value>,
        sort: Option<&serde_json::Value>,
    ) -> Result<Option<Self>> {
        let (sort_field, sort_dir) = crate::api::common::sorting::parse_sort_from_json(sort);
        if !order_holds_while_playing(sort_field.as_deref()) {
            return Ok(None);
        }
        let text_filter = filters
            .and_then(|f| f.get("filter"))
            .and_then(|v| v.as_str())
            .filter(|value| !value.trim().is_empty());

        Ok(match source_type {
            QueueSourceType::Playlist => {
                let Some(playlist_id) = source_id else {
                    return Ok(None);
                };
                Some(Self::Playlist {
                    playlist_id: playlist_id.to_string(),
                    options: PlaylistEntryPageOptions {
                        offset: 0,
                        limit: i64::MAX as u64,
                        sort: crate::api::playlists::playlist_entry_sort(
                            sort_field.as_deref(),
                            user_id,
                        )
                        .map_err(|e| e.0)?,
                        descending: sort_dir.as_deref() == Some("desc"),
                        search_tokens: text_filter
                            .map(crate::api::common::search::parse_search_tokens)
                            .unwrap_or_default(),
                        entry_type: PlaylistEntryTypeFilter::Song,
                    },
                })
            }
            QueueSourceType::Library | QueueSourceType::Search | QueueSourceType::Genre => {
                let mut params = crate::api::queue::build_search_params_from_json(filters, sort);
                let query = if source_type == QueueSourceType::Genre {
                    let Some(genre) = source_id else {
                        return Ok(None);
                    };
                    params.genre = Some(genre.to_string());
                    text_filter.unwrap_or("*")
                } else {
                    filters
                        .and_then(|f| f.get("query"))
                        .and_then(|v| v.as_str())
                        .or(source_id)
                        .unwrap_or("*")
                };
                Some(Self::Songs {
                    query: query.to_string(),
                    params: Box::new(params),
                })
            }
            QueueSourceType::Directory | QueueSourceType::DirectoryFlat => {
                let Some(source_id) = source_id else {
                    return Ok(None);
                };
                if !crate::db::repo::queue_sources::directory_queue_sort_supported(
                    sort_field.as_deref(),
                ) {
                    return Ok(None);
                }
                Some(Self::Directory {
                    source_id: source_id.to_string(),
                    flat: source_type == QueueSourceType::DirectoryFlat,
                    filter: text_filter.map(String::from),
                    sort: sort_field,
                    sort_dir,
                })
            }
            _ => None,
        })
    }

    /// The live list of a stored live queue.
    pub(crate) fn for_queue(queue: &PlayQueue, user_id: i64) -> Result<Self> {
        let filters: Option<serde_json::Value> = queue
            .filters_json
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok());
        let sort: Option<serde_json::Value> = queue
            .sort_json
            .as_deref()
            .and_then(|json| serde_json::from_str(json).ok());
        Self::for_source(
            user_id,
            queue.source_type_enum(),
            queue.source_id.as_deref(),
            filters.as_ref(),
            sort.as_ref(),
        )?
        .ok_or_else(|| {
            Error::Internal(format!(
                "queue source {} can't be read live",
                queue.source_type
            ))
        })
    }

    /// A text search that matches only a few songs is padded with fuzzy
    /// matches by the search page, which a live list can't reproduce.
    pub(crate) fn is_text_search(&self) -> bool {
        match self {
            Self::Songs { query, .. } => {
                let query = query.trim_matches('"');
                !query.is_empty() && query != "*"
            }
            _ => false,
        }
    }

    /// Number of songs in the list.
    pub(crate) async fn count(&self, database: &Database, user_id: i64) -> Result<usize> {
        Ok(match self {
            Self::Playlist {
                playlist_id,
                options,
            } => {
                count_playlist_queue_entries(database, playlist_id, user_id, options).await?
                    as usize
            }
            Self::Songs { query, params } => {
                count_live_search_songs(database, user_id, query, params).await? as usize
            }
            Self::Directory {
                source_id,
                flat,
                filter,
                ..
            } => {
                crate::db::repo::queue_sources::count_directory_queue_songs(
                    database,
                    source_id,
                    user_id,
                    *flat,
                    filter.as_deref(),
                )
                .await? as usize
            }
        })
    }

    pub(crate) async fn shuffle_entries(
        &self,
        database: &Database,
        user_id: i64,
    ) -> Result<Vec<LiveEntry>> {
        if let Self::Songs { query, params } = self {
            if let Some(ids) =
                crate::api::common::search::unordered_library_ids(database, user_id, query, params)
                    .await?
            {
                return Ok(ids.into_iter().map(LiveEntry::song).collect());
            }
        }
        self.entries(database, user_id, 0, None).await
    }

    /// `limit` songs from `offset` in source order, or all from `offset`.
    pub(crate) async fn entries(
        &self,
        database: &Database,
        user_id: i64,
        offset: usize,
        limit: Option<usize>,
    ) -> Result<Vec<LiveEntry>> {
        Ok(match self {
            Self::Playlist {
                playlist_id,
                options,
            } => {
                let options = PlaylistEntryPageOptions {
                    offset: offset as u64,
                    limit: limit.map_or(i64::MAX as u64, |limit| limit as u64),
                    sort: options.sort,
                    descending: options.descending,
                    search_tokens: options.search_tokens.clone(),
                    entry_type: options.entry_type,
                };
                playlist_queue_entries(database, playlist_id, user_id, &options)
                    .await?
                    .into_iter()
                    .map(|entry| {
                        // Entries without an id are keyed by position, which
                        // holds until the playlist is reordered.
                        let key = entry
                            .entry_id
                            .clone()
                            .filter(|id| !id.is_empty())
                            .unwrap_or_else(|| format!("position:{}", entry.position));
                        LiveEntry {
                            song_id: entry.song_id,
                            key,
                            source_entry_id: entry.entry_id,
                        }
                    })
                    .collect()
            }
            Self::Songs { query, params } => {
                live_search_song_ids(database, user_id, query, params, offset, limit)
                    .await?
                    .into_iter()
                    .map(LiveEntry::song)
                    .collect()
            }
            Self::Directory {
                source_id,
                flat,
                filter,
                sort,
                sort_dir,
            } => crate::db::repo::queue_sources::directory_queue_song_ids(
                database,
                source_id,
                user_id,
                *flat,
                filter.as_deref(),
                sort.as_deref(),
                sort_dir.as_deref(),
                offset,
                limit,
            )
            .await?
            .into_iter()
            .map(LiveEntry::song)
            .collect(),
        })
    }
}

/// Whether a list keeps its order while it plays. Orders by the listener's
/// own activity don't: in a list sorted by last played each song jumps to
/// the top once it plays, so a live queue would replay the same songs (or
/// end early). Ratings, favorites and likes move the song being rated, and
/// recommendations respond to listening activity. Those lists are stored.
fn order_holds_while_playing(sort_field: Option<&str>) -> bool {
    use crate::api::common::sort_fields::{SongSortField, SortField};
    !matches!(
        SongSortField::parse(sort_field),
        Some(
            SongSortField::Recommended
                | SongSortField::PlayCount
                | SongSortField::PlayStarts
                | SongSortField::ListeningTime
                | SongSortField::RecentPlays
                | SongSortField::RecentListeningTime
                | SongSortField::Likes
                | SongSortField::LastPlayed
                | SongSortField::Starred
                | SongSortField::Rating
        )
    )
}

/// Prefix of the keys of songs that came from Up Next: rows of the queue only.
pub(crate) const QUEUED_KEY_PREFIX: &str = "queued:";

/// Leave out songs excluded from shuffle, except the ones the user picked:
/// the song a shuffle started from, the one playing and those from Up Next.
pub(crate) fn retain_shuffleable(
    entries: &mut Vec<LiveEntry>,
    excludes: &ShuffleExcludes,
    picked: [Option<&str>; 2],
) {
    excludes.apply(
        entries,
        |entry| &entry.song_id,
        |entry| {
            picked.contains(&Some(entry.key.as_str())) || entry.key.starts_with(QUEUED_KEY_PREFIX)
        },
    );
}

/// Where each entry of a live shuffle goes: the anchor first, then the
/// others in the stored order, or by a seeded hash of their key when the
/// shuffle is plain random. An entry the stored order doesn't know was added
/// later and goes to a random spot.
pub(crate) struct ShuffleRanks<'a> {
    seed: i64,
    anchor: Option<&'a str>,
    stored: Option<HashMap<u64, u32>>,
}

impl<'a> ShuffleRanks<'a> {
    /// `stored` is the order from `stored_order`, `None` for plain random.
    pub(crate) fn new(seed: i64, anchor: Option<&'a str>, stored: Option<&[u8]>) -> Self {
        Self {
            seed,
            anchor,
            stored: stored.map(|order| {
                let hashes = order.as_chunks::<8>().0.iter();
                hashes
                    .zip(0..)
                    .map(|(hash, place)| (u64::from_le_bytes(*hash), place))
                    .collect()
            }),
        }
    }

    pub(crate) fn of(queue: &'a PlayQueue) -> Self {
        Self::new(
            queue.shuffle_seed.unwrap_or_default(),
            queue.shuffle_anchor_key.as_deref(),
            queue.shuffle_order.as_deref(),
        )
    }

    /// The value to store for entries in play order (`PlayQueue::shuffle_order`).
    pub(crate) fn stored_order(seed: i64, ordered: &[LiveEntry]) -> Vec<u8> {
        ordered
            .iter()
            .flat_map(|entry| shuffle_rank(seed, &entry.key).to_le_bytes())
            .collect()
    }

    fn rank(&self, entry: &LiveEntry) -> Option<u64> {
        if Some(entry.key.as_str()) == self.anchor {
            return None;
        }
        let hash = shuffle_rank(self.seed, &entry.key);
        let Some(stored) = &self.stored else {
            return Some(hash);
        };
        Some(match stored.get(&hash) {
            Some(&place) => u64::from(place) << 32,
            None => {
                // The upper bits pick a place, the lower ones keep several
                // songs added there apart.
                let place = (u128::from(hash) * stored.len() as u128) >> 64;
                ((place as u64) << 32) | (hash & 0xffff_ffff).max(1)
            }
        })
    }
}

/// The shuffled order of a live list.
pub(crate) fn shuffle_order(entries: Vec<LiveEntry>, ranks: &ShuffleRanks) -> Vec<LiveEntry> {
    RankedEntries::new(entries, ranks).into_ordered()
}

/// Snapshot the live shuffle as source positions without cloning the songs
/// or building a second key-to-position map.
pub(crate) fn shuffled_positions(entries: &[LiveEntry], ranks: &ShuffleRanks) -> Vec<usize> {
    let mut positions: Vec<_> = (0..entries.len()).collect();
    positions.sort_by_cached_key(|&index| {
        let entry = &entries[index];
        (ranks.rank(entry), entry.key.as_str())
    });
    positions
}

/// Rank each song once per request. A jump needs just the old cursor, the
/// destination and its neighbors. Partition around those ranks in linear time
/// and sort only the requested page. The anchor sorts before every hash.
pub(crate) struct RankedEntries(Vec<(Option<u64>, LiveEntry)>);

impl RankedEntries {
    pub(crate) fn new(entries: Vec<LiveEntry>, ranks: &ShuffleRanks) -> Self {
        Self(
            entries
                .into_iter()
                .map(|entry| (ranks.rank(&entry), entry))
                .collect(),
        )
    }

    fn compare(a: &(Option<u64>, LiveEntry), b: &(Option<u64>, LiveEntry)) -> std::cmp::Ordering {
        a.0.cmp(&b.0).then_with(|| a.1.key.cmp(&b.1.key))
    }

    pub(crate) fn range(&mut self, start: usize, count: usize) -> Vec<LiveEntry> {
        if start >= self.0.len() || count == 0 {
            return vec![];
        }
        if start > 0 {
            self.0.select_nth_unstable_by(start, Self::compare);
        }
        let tail = &mut self.0[start..];
        let count = count.min(tail.len());
        if count < tail.len() && !(start > 0 && count == 1) {
            tail.select_nth_unstable_by(count, Self::compare);
        }
        let page = &mut tail[..count];
        page.sort_unstable_by(Self::compare);
        page.iter().map(|(_, entry)| entry.clone()).collect()
    }

    pub(crate) fn into_ordered(mut self) -> Vec<LiveEntry> {
        self.0.sort_unstable_by(Self::compare);
        self.0.into_iter().map(|(_, entry)| entry).collect()
    }
}

/// A stable 64-bit hash of `(seed, key)`: FNV-1a with a SplitMix64 finish.
/// It must not change between releases, or live shuffles reorder on upgrade.
fn shuffle_rank(seed: i64, key: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in seed.to_le_bytes().iter().chain(key.as_bytes()) {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash = (hash ^ (hash >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    hash = (hash ^ (hash >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    hash ^ (hash >> 31)
}

#[cfg(test)]
mod tests {
    use super::{order_holds_while_playing, shuffle_rank, LiveEntry, ShuffleRanks};

    fn entries(keys: &[&str]) -> Vec<LiveEntry> {
        keys.iter()
            .map(|key| LiveEntry::song(key.to_string()))
            .collect()
    }

    fn keys(entries: &[LiveEntry]) -> Vec<&str> {
        entries.iter().map(|entry| entry.key.as_str()).collect()
    }

    fn shuffle_order(entries: Vec<LiveEntry>, seed: i64, anchor: Option<&str>) -> Vec<LiveEntry> {
        super::shuffle_order(entries, &ShuffleRanks::new(seed, anchor, None))
    }

    #[test]
    fn partial_shuffle_matches_full_order_across_distant_jumps() {
        let entries: Vec<_> = (0..4096)
            .map(|i| LiveEntry::song(format!("song-{i}")))
            .collect();
        for anchor in [None, Some("song-3950"), Some("missing")] {
            let expected = shuffle_order(entries.clone(), 42, anchor);
            let positions =
                super::shuffled_positions(&entries, &ShuffleRanks::new(42, anchor, None));
            assert!(positions.iter().map(|&i| &entries[i]).eq(expected.iter()));
            let mut ranked =
                super::RankedEntries::new(entries.clone(), &ShuffleRanks::new(42, anchor, None));
            for (start, count) in [
                (0, 1),
                (3900, 1),
                (3850, 101),
                (4, 20),
                (4095, 50),
                (4096, 1),
                (0, 0),
                (0, 90),
            ] {
                assert_eq!(
                    ranked.range(start, count),
                    expected[start..(start + count).min(expected.len())]
                );
            }
            assert_eq!(ranked.into_ordered(), expected);
        }
    }

    #[test]
    fn shuffle_rank_is_stable() {
        // Changing the hash reorders every live shuffle on upgrade.
        assert_eq!(shuffle_rank(42, "song-1"), shuffle_rank(42, "song-1"));
        assert_ne!(shuffle_rank(42, "song-1"), shuffle_rank(43, "song-1"));
        assert_eq!(shuffle_rank(7, "a"), 0x8a95_4861_dd12_e9b7);
    }

    #[test]
    fn activity_orders_are_stored() {
        for stable in [
            None,
            Some("name"),
            Some("custom"),
            Some("year"),
            Some("dateAdded"),
        ] {
            assert!(order_holds_while_playing(stable), "{stable:?}");
        }
        for moving in [
            "lastPlayed",
            "playCount",
            "rating",
            "starred",
            "recommended",
        ] {
            assert!(!order_holds_while_playing(Some(moving)), "{moving}");
        }
    }

    #[test]
    fn shuffle_starts_from_the_anchor_and_keeps_every_entry() {
        let list: Vec<String> = (0..200).map(|i| format!("song-{i}")).collect();
        let refs: Vec<&str> = list.iter().map(String::as_str).collect();
        let order = shuffle_order(entries(&refs), 99, Some("song-150"));
        assert_eq!(order[0].key, "song-150");
        assert_eq!(order.len(), 200);
        let mut sorted = keys(&order);
        sorted.sort();
        let mut expected = refs.clone();
        expected.sort();
        assert_eq!(sorted, expected);
        assert_ne!(keys(&order)[1..20], refs[0..19], "the rest is shuffled");
    }

    #[test]
    fn adding_a_song_keeps_the_order_of_the_others() {
        let before = shuffle_order(entries(&["a", "b", "c", "d", "e"]), 5, Some("c"));
        let after = shuffle_order(entries(&["a", "b", "x", "c", "d", "e"]), 5, Some("c"));
        let without_new: Vec<&str> = keys(&after).into_iter().filter(|k| *k != "x").collect();
        assert_eq!(without_new, keys(&before));
    }

    #[test]
    fn a_stored_order_replays_and_places_new_songs_between_the_others() {
        let order = entries(&["d", "a", "c", "b"]);
        let stored = ShuffleRanks::stored_order(9, &order);
        let ranks = ShuffleRanks::new(9, Some("d"), Some(&stored));
        let replayed = super::shuffle_order(entries(&["a", "b", "c", "d"]), &ranks);
        assert_eq!(keys(&replayed), ["d", "a", "c", "b"]);

        let grown = super::shuffle_order(entries(&["x", "a", "b", "y", "c", "d", "z"]), &ranks);
        assert_eq!(grown[0].key, "d");
        let known: Vec<&str> = keys(&grown)
            .into_iter()
            .filter(|key| !["x", "y", "z"].contains(key))
            .collect();
        assert_eq!(known, ["d", "a", "c", "b"]);
    }
}

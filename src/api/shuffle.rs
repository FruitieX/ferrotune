//! Shuffle modes: the order a queue plays in once shuffle is on.
//!
//! The mode is one per-user setting (the `shuffle` client preference), read
//! when a shuffle starts: shuffle is turned on, a queue starts shuffled, or
//! repeat-all wraps around. The resulting order is stored with the queue, so
//! neither listening nor changing the setting moves songs around later.

use crate::db::repo;
use crate::db::Database;
use crate::error::{Error, Result};
use rand::{rngs::StdRng, seq::SliceRandom, RngExt, SeedableRng};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

/// Preference key holding the user's [`ShuffleSettings`].
const SHUFFLE_PREFERENCE_KEY: &str = "shuffle";

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub enum ShuffleMode {
    /// Every order is equally likely.
    #[default]
    Random,
    /// Songs by one artist, and from one album, are spaced out evenly.
    Spread,
    /// Songs not heard for longest tend to come first.
    Rediscover,
    /// Roughly the list's own order, from the current song on.
    Drift,
    /// Each song is followed by one that sounds similar.
    Smooth,
}

/// How shuffle orders a queue, stored as the `shuffle` client preference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct ShuffleSettings {
    pub mode: ShuffleMode,
    /// Rediscover: 0 (random) to 100 (strictly longest unheard first).
    pub rediscover_strength: i32,
    /// Drift: how many places a song may move, 0 to 100.
    pub drift_looseness: i32,
    /// Drift: percentage of songs that come from anywhere in the list, 0 to 100.
    pub drift_detours: i32,
}

impl Default for ShuffleSettings {
    fn default() -> Self {
        Self {
            mode: ShuffleMode::Random,
            rediscover_strength: 60,
            drift_looseness: 5,
            drift_detours: 10,
        }
    }
}

impl ShuffleSettings {
    fn from_value(value: &serde_json::Value) -> Self {
        let settings: Self = serde_json::from_value(value.clone()).unwrap_or_default();
        Self {
            mode: settings.mode,
            rediscover_strength: settings.rediscover_strength.clamp(0, 100),
            drift_looseness: settings.drift_looseness.clamp(0, 100),
            drift_detours: settings.drift_detours.clamp(0, 100),
        }
    }

    /// The user's saved settings, or the defaults.
    pub(crate) async fn for_user(database: &Database, user_id: i64) -> Result<Self> {
        let value =
            repo::users::get_user_preference_value(database, user_id, SHUFFLE_PREFERENCE_KEY)
                .await?;
        Ok(value.as_ref().map(Self::from_value).unwrap_or_default())
    }
}

/// Songs the user excluded from shuffle.
pub(crate) struct ShuffleExcludes(HashSet<String>);

impl ShuffleExcludes {
    pub(crate) async fn for_user(database: &Database, user_id: i64) -> Result<Self> {
        let ids =
            repo::queue_sources::get_shuffle_excluded_song_ids_for_user(database, user_id).await?;
        Ok(Self(ids.into_iter().collect()))
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Drop excluded songs, except the ones to `keep` (songs the user picked).
    /// A list of nothing but excluded songs stays as it is: there would be
    /// nothing to play.
    pub(crate) fn apply<T>(
        &self,
        rows: &mut Vec<T>,
        song_id: impl Fn(&T) -> &str,
        keep: impl Fn(&T) -> bool,
    ) {
        if self.is_empty() || rows.iter().all(|row| self.0.contains(song_id(row))) {
            return;
        }
        rows.retain(|row| !self.0.contains(song_id(row)) || keep(row));
    }
}

/// The order to play `song_ids` in (given in source order) as indices into
/// it: `first`, or a song the mode picks, then every other one once.
pub(crate) async fn play_order(
    database: &Database,
    user_id: i64,
    settings: ShuffleSettings,
    song_ids: &[&str],
    first: Option<usize>,
) -> Result<Vec<usize>> {
    let seed = rand::random::<u64>();
    let songs = match settings.mode {
        ShuffleMode::Random | ShuffleMode::Drift => vec![SongTraits::default(); song_ids.len()],
        mode => {
            let tracks = repo::shuffle::tracks(
                database,
                user_id,
                song_ids,
                mode == ShuffleMode::Rediscover,
                mode == ShuffleMode::Smooth,
            )
            .await?;
            SongTraits::for_songs(song_ids, &tracks)
        }
    };
    if settings.mode != ShuffleMode::Smooth {
        return Ok(order(settings, &songs, first, seed));
    }
    // Comparing every song with hundreds of others takes a while for a whole
    // library, so keep it off the async threads.
    tokio::task::spawn_blocking(move || order(settings, &songs, first, seed))
        .await
        .map_err(|e| Error::Internal(format!("Shuffle failed: {e}")))
}

/// Place `current` at position 0 and shuffle all other songs after it, so
/// every song in the source is reachable wherever playback started.
pub(crate) fn random_order(total: usize, current: usize, seed: u64) -> Vec<usize> {
    if total == 0 {
        return vec![];
    }
    let mut rng = StdRng::seed_from_u64(seed);
    let mut others: Vec<usize> = (0..total).filter(|&i| i != current).collect();
    others.shuffle(&mut rng);
    others.insert(0, current);
    others
}

const FEATURE_COUNT: usize = 23;
/// Acoustic features, padded so they can be compared eight at a time.
type Features = [f32; FEATURE_COUNT + 1];

/// Squared euclidean distance: orders songs the same as the distance itself.
fn distance(a: &Features, b: &Features) -> f32 {
    let mut sums = [0.0f32; 8];
    for (a, b) in a.as_chunks::<8>().0.iter().zip(b.as_chunks::<8>().0) {
        for ((sum, a), b) in sums.iter_mut().zip(a).zip(b) {
            *sum += (a - b) * (a - b);
        }
    }
    sums.iter().sum()
}

/// What the modes compare songs by.
#[derive(Clone, Default)]
struct SongTraits {
    artist: usize,
    album: usize,
    last_heard: Option<i64>,
    features: Option<Features>,
}

impl SongTraits {
    fn for_songs(song_ids: &[&str], tracks: &HashMap<String, repo::shuffle::Track>) -> Vec<Self> {
        // Small numbers are cheaper to group and compare than ids.
        let mut numbers: HashMap<&str, usize> = HashMap::new();
        let mut number = |id| {
            let next = numbers.len();
            *numbers.entry(id).or_insert(next)
        };
        song_ids
            .iter()
            .map(|id| match tracks.get(*id) {
                Some(track) => Self {
                    artist: number(track.artist_id.as_str()),
                    // Songs without an album count as separate albums.
                    album: number(track.album_id.as_deref().unwrap_or(&track.id)),
                    last_heard: track.last_heard,
                    features: track.bliss_features.as_deref().and_then(parse_features),
                },
                None => Self {
                    artist: number(id),
                    album: number(id),
                    ..Self::default()
                },
            })
            .collect()
    }
}

fn parse_features(blob: &[u8]) -> Option<Features> {
    let (chunks, []) = blob.as_chunks::<4>() else {
        return None;
    };
    let mut features = [0.0; FEATURE_COUNT + 1];
    if chunks.len() != FEATURE_COUNT {
        return None;
    }
    for (feature, chunk) in features.iter_mut().zip(chunks) {
        *feature = f32::from_le_bytes(*chunk);
    }
    Some(features)
}

fn order(
    settings: ShuffleSettings,
    songs: &[SongTraits],
    first: Option<usize>,
    seed: u64,
) -> Vec<usize> {
    if songs.is_empty() {
        return vec![];
    }
    let mut rng = StdRng::seed_from_u64(seed);
    match settings.mode {
        ShuffleMode::Random => {
            let first = first.unwrap_or_else(|| rng.random_range(0..songs.len()));
            random_order(songs.len(), first, seed)
        }
        ShuffleMode::Spread => spread(songs, first, &mut rng),
        ShuffleMode::Rediscover => rediscover(songs, first, settings.rediscover_strength, &mut rng),
        ShuffleMode::Drift => drift(
            songs.len(),
            first.unwrap_or(0),
            settings.drift_looseness,
            settings.drift_detours,
            &mut rng,
        ),
        ShuffleMode::Smooth => smooth(songs, first, &mut rng),
    }
}

fn sorted_by_rank(mut ranked: Vec<(f64, usize)>) -> Vec<usize> {
    ranked.sort_unstable_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    ranked.into_iter().map(|(_, song)| song).collect()
}

/// Space each artist's songs evenly over the whole queue from a random
/// offset, with some jitter so it doesn't sound mechanical. The songs of one
/// artist are spread by album the same way first, which also makes this work
/// for a list by a single artist.
fn spread(songs: &[SongTraits], first: Option<usize>, rng: &mut StdRng) -> Vec<usize> {
    let all: Vec<usize> = (0..songs.len()).collect();
    let mut order = spread_groups(
        &all,
        first,
        &|song| songs[song].artist,
        rng,
        &|group, rng| {
            spread_groups(
                group,
                first,
                &|song| songs[song].album,
                rng,
                &|group, rng| {
                    let mut songs = group.to_vec();
                    songs.shuffle(rng);
                    if let Some(at) = songs.iter().position(|&song| Some(song) == first) {
                        songs.swap(0, at);
                    }
                    songs
                },
            )
        },
    );

    // Offsets are random, so an artist's songs can still end up side by side.
    // Pull the next song by someone else forward there, or near the end of
    // the queue move the song back to where it has room.
    const REACH: usize = 64;
    for i in 1..order.len() {
        let artist = |place: usize| songs[order[place]].artist;
        let repeated = artist(i);
        if artist(i - 1) != repeated {
            continue;
        }
        let end = order.len().min(i + REACH);
        if let Some(next) = (i + 1..end).find(|&place| artist(place) != repeated) {
            order[i..=next].rotate_right(1);
        } else if let Some(gap) = (i.saturating_sub(REACH).max(1)..i)
            .rev()
            .find(|&place| artist(place - 1) != repeated && artist(place) != repeated)
        {
            order[gap..=i].rotate_right(1);
        }
    }
    order
}

type OrderGroup<'a> = &'a dyn Fn(&[usize], &mut StdRng) -> Vec<usize>;

fn spread_groups(
    songs: &[usize],
    first: Option<usize>,
    group_of: &dyn Fn(usize) -> usize,
    rng: &mut StdRng,
    order_group: OrderGroup<'_>,
) -> Vec<usize> {
    const JITTER: f64 = 0.15;
    let mut slots: HashMap<usize, usize> = HashMap::new();
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for &song in songs {
        let slot = *slots.entry(group_of(song)).or_insert_with(|| {
            groups.push(Vec::new());
            groups.len() - 1
        });
        groups[slot].push(song);
    }

    // Groups of one size share out the possible offsets, so that many artists
    // with a single song spread out as well instead of bunching up by chance.
    groups.shuffle(rng);
    let mut same_size: HashMap<usize, (usize, usize)> = HashMap::new();
    for group in &groups {
        same_size.entry(group.len()).or_default().0 += 1;
    }

    let mut ranked = Vec::with_capacity(songs.len());
    for group in groups {
        let (count, taken) = same_size.entry(group.len()).or_default();
        let share = (*taken as f64 + rng.random::<f64>()) / *count as f64;
        *taken += 1;
        let group = order_group(&group, rng);
        let step = 1.0 / group.len() as f64;
        // The first song starts the queue, and its group's spacing.
        let starts = first.is_some() && group.first().copied() == first;
        let offset = if starts { 0.0 } else { share * step };
        for (i, song) in group.into_iter().enumerate() {
            let rank = if starts && i == 0 {
                -1.0
            } else {
                offset + (i as f64 + rng.random_range(-JITTER..JITTER)) * step
            };
            ranked.push((rank, song));
        }
    }
    sorted_by_rank(ranked)
}

/// Rank songs by how long ago they were heard compared with the rest of the
/// list (never heard counts as longest), blended with chance. Ranks rather
/// than days keep the setting meaningful for both a list played last week
/// and one untouched for years.
fn rediscover(
    songs: &[SongTraits],
    first: Option<usize>,
    strength: i32,
    rng: &mut StdRng,
) -> Vec<usize> {
    let strength = f64::from(strength) / 100.0;
    let mut by_age: Vec<usize> = (0..songs.len()).collect();
    by_age.sort_by_key(|&song| songs[song].last_heard);
    let last = (songs.len() - 1).max(1) as f64;

    let mut ranked = Vec::with_capacity(songs.len());
    let mut start = 0;
    for tied in by_age.chunk_by(|&a, &b| songs[a].last_heard == songs[b].last_heard) {
        let recency = (start as f64 + (tied.len() - 1) as f64 / 2.0) / last;
        start += tied.len();
        for &song in tied {
            let rank = if Some(song) == first {
                -1.0
            } else {
                strength * recency + (1.0 - strength) * rng.random::<f64>()
            };
            ranked.push((rank, song));
        }
    }
    sorted_by_rank(ranked)
}

/// Follow the list from `first`, wrapping around at its end. Songs move up to
/// `looseness` places, and `detours` percent of them land anywhere at all.
fn drift(total: usize, first: usize, looseness: i32, detours: i32, rng: &mut StdRng) -> Vec<usize> {
    let looseness = f64::from(looseness);
    let ranked = (0..total)
        .map(|place| {
            let rank = if place == 0 {
                f64::NEG_INFINITY
            } else if rng.random_range(0..100) < detours {
                rng.random::<f64>() * total as f64
            } else {
                // Two neighbours moving towards each other cover the distance
                // together.
                place as f64 + (rng.random::<f64>() - 0.5) * looseness
            };
            (rank, (first + place) % total)
        })
        .collect();
    sorted_by_rank(ranked)
}

/// Walk from song to song, each time to one of the closest matches by another
/// artist. Songs without acoustic analysis can't be compared and come last.
fn smooth(songs: &[SongTraits], first: Option<usize>, rng: &mut StdRng) -> Vec<usize> {
    /// Songs compared at each step: exact for most lists, while a whole
    /// library doesn't take quadratic time.
    const CANDIDATES: usize = 1_000;
    /// Pick among this many matches, so the same song isn't always followed
    /// by the same one, as long as they are about as close as the best one.
    const CHOICES: usize = 3;
    const ABOUT_AS_CLOSE: f32 = 1.5 * 1.5;

    let mut rest: Vec<usize> = (0..songs.len())
        .filter(|&song| Some(song) != first)
        .collect();
    rest.shuffle(rng);
    let (analysed, unknown): (Vec<usize>, Vec<usize>) = rest
        .into_iter()
        .partition(|&song| songs[song].features.is_some());
    let mut analysed: Vec<(usize, usize, Features)> = analysed
        .into_iter()
        .filter_map(|song| Some((song, songs[song].artist, songs[song].features?)))
        .collect();

    let mut order = Vec::with_capacity(songs.len());
    order.extend(first);
    let mut current = first.and_then(|song| songs[song].features);
    if current.is_none() {
        if let Some((song, _, features)) = analysed.pop() {
            order.push(song);
            current = Some(features);
        }
    }
    while let Some(from) = current.filter(|_| !analysed.is_empty()) {
        let recent = |artist| {
            order
                .iter()
                .rev()
                .take(2)
                .any(|&song| songs[song].artist == artist)
        };
        // Closest first: whether the artist just played, distance, index.
        let mut best = [(true, f32::INFINITY, usize::MAX); CHOICES];
        for (i, (_, artist, features)) in analysed.iter().take(CANDIDATES).enumerate() {
            let distance = distance(&from, features);
            if best[CHOICES - 1].0 || distance < best[CHOICES - 1].1 {
                let candidate = (recent(*artist), distance, i);
                let closer =
                    |other: &(bool, f32, usize)| (candidate.0, candidate.1) < (other.0, other.1);
                if let Some(at) = best.iter().position(closer) {
                    best[at..].rotate_right(1);
                    best[at] = candidate;
                }
            }
        }
        // Repeat an artist only when nobody else is left.
        let choices = best
            .iter()
            .filter(|choice| {
                choice.2 != usize::MAX
                    && choice.0 == best[0].0
                    && choice.1 <= best[0].1 * ABOUT_AS_CLOSE
            })
            .count();
        let at = if choices == 0 {
            0 // Distances of broken features don't compare.
        } else {
            best[rng.random_range(0..choices)].2
        };
        let (song, _, features) = analysed.swap_remove(at);
        order.push(song);
        current = Some(features);
    }
    order.extend(unknown);
    order
}

#[cfg(test)]
mod tests {
    use super::*;

    const MODES: [ShuffleMode; 5] = [
        ShuffleMode::Random,
        ShuffleMode::Spread,
        ShuffleMode::Rediscover,
        ShuffleMode::Drift,
        ShuffleMode::Smooth,
    ];

    fn with(mode: ShuffleMode) -> ShuffleSettings {
        ShuffleSettings {
            mode,
            ..Default::default()
        }
    }

    /// Songs by the given artists, each from its own album.
    fn by_artists(artists: &[usize]) -> Vec<SongTraits> {
        artists
            .iter()
            .enumerate()
            .map(|(album, &artist)| SongTraits {
                artist,
                album,
                ..Default::default()
            })
            .collect()
    }

    fn at(value: f32) -> Option<Features> {
        Some([value; FEATURE_COUNT + 1])
    }

    #[test]
    fn every_mode_plays_each_song_once_after_the_first() {
        for mode in MODES {
            for total in [0usize, 1, 2, 3, 50] {
                let mut songs = by_artists(&(0..total).map(|i| i % 4).collect::<Vec<_>>());
                for (i, song) in songs.iter_mut().enumerate() {
                    song.last_heard = (i % 3 > 0).then_some(i as i64);
                    song.features = (i % 5 > 0).then_some([i as f32; FEATURE_COUNT + 1]);
                }
                for first in std::iter::once(None).chain((0..total).map(Some)) {
                    let mut played = order(with(mode), &songs, first, 7);
                    if first.is_some() {
                        assert_eq!(played.first().copied(), first, "{mode:?}");
                    }
                    played.sort_unstable();
                    assert_eq!(played, (0..total).collect::<Vec<_>>(), "{mode:?}");
                }
            }
        }
    }

    #[test]
    fn spread_keeps_artists_apart() {
        // One artist has a third of the list, in one block.
        let artists: Vec<usize> = (0..90).map(|i| if i < 30 { 0 } else { i }).collect();
        let songs = by_artists(&artists);
        for seed in 0..50 {
            for first in [None, Some(3), Some(60)] {
                let played = order(with(ShuffleMode::Spread), &songs, first, seed);
                let repeats = played
                    .windows(2)
                    .filter(|pair| songs[pair[0]].artist == songs[pair[1]].artist)
                    .count();
                assert_eq!(repeats, 0, "seed {seed}");
                for third in played.chunks(30) {
                    let count = third.iter().filter(|&&s| songs[s].artist == 0).count();
                    assert!((7..=13).contains(&count), "seed {seed}: {count}");
                }
            }
        }
    }

    #[test]
    fn spread_separates_the_albums_of_a_single_artist() {
        let songs: Vec<SongTraits> = (0..40)
            .map(|i| SongTraits {
                album: i / 10,
                ..Default::default()
            })
            .collect();
        for seed in 0..50 {
            let played = order(with(ShuffleMode::Spread), &songs, None, seed);
            for quarter in played.chunks(20) {
                for album in 0..4 {
                    let count = quarter.iter().filter(|&&s| songs[s].album == album).count();
                    assert!((3..=7).contains(&count), "seed {seed}: {count}");
                }
            }
        }
    }

    #[test]
    fn rediscover_favours_songs_unheard_for_longest() {
        let mut songs = by_artists(&[0; 100]);
        for (i, song) in songs.iter_mut().enumerate() {
            // The first ten were never heard, the rest ever more recently.
            song.last_heard = (i >= 10).then_some(i as i64);
        }
        let strength = |rediscover_strength| ShuffleSettings {
            rediscover_strength,
            ..with(ShuffleMode::Rediscover)
        };
        let strict = order(strength(100), &songs, None, 1);
        assert_eq!(strict[10..], (10..100).collect::<Vec<_>>());

        let early_share = |settings| {
            let old: usize = (0..50)
                .map(|seed| {
                    let played = order(settings, &songs, None, seed);
                    played[..20].iter().filter(|&&song| song < 50).count()
                })
                .sum();
            old as f64 / 1000.0
        };
        assert!((0.4..0.6).contains(&early_share(strength(0))));
        assert!(early_share(strength(60)) > 0.9);
    }

    #[test]
    fn drift_follows_the_list_and_wraps_around() {
        let songs = by_artists(&[0; 200]);
        let drift = |drift_looseness, drift_detours| ShuffleSettings {
            drift_looseness,
            drift_detours,
            ..with(ShuffleMode::Drift)
        };
        let exact = order(drift(0, 0), &songs, Some(150), 1);
        assert_eq!(exact, (150..200).chain(0..150).collect::<Vec<_>>());

        for seed in 0..50 {
            let loose = order(drift(8, 0), &songs, None, seed);
            assert_eq!(loose[0], 0);
            assert_ne!(loose, (0..200).collect::<Vec<_>>());
            for (place, &song) in loose.iter().enumerate() {
                assert!(place.abs_diff(song) <= 8, "{song} at {place}");
            }
            let far = order(drift(0, 20), &songs, None, seed)
                .iter()
                .enumerate()
                .filter(|(place, song)| place.abs_diff(**song) > 25)
                .count();
            assert!((10..=65).contains(&far), "seed {seed}: {far}");
        }
    }

    #[test]
    fn smooth_goes_to_similar_songs_by_others_and_leaves_unanalysed_last() {
        // Two clusters of similar songs, interleaved in the list.
        let mut songs = by_artists(&(0..40).collect::<Vec<_>>());
        for (i, song) in songs.iter_mut().enumerate() {
            song.features = at((i % 2) as f32 * 10.0 + i as f32 / 100.0);
        }
        songs[7].features = None;
        for seed in 0..20 {
            let played = order(with(ShuffleMode::Smooth), &songs, Some(0), seed);
            assert!(played[..20].iter().all(|song| song % 2 == 0));
            assert_eq!(played.last(), Some(&7));
        }

        // The nearest song is by the same artist: someone else goes first.
        let mut songs = by_artists(&[0, 0, 1, 2]);
        for (song, value) in songs.iter_mut().zip([0.0, 0.1, 0.5, 0.6]) {
            song.features = at(value);
        }
        for seed in 0..20 {
            let played = order(with(ShuffleMode::Smooth), &songs, Some(0), seed);
            assert_eq!(played[3], 1, "seed {seed}");
        }
    }

    #[test]
    fn excluded_songs_are_left_out_unless_picked_or_alone() {
        let excludes = ShuffleExcludes(["b", "c"].map(String::from).into());
        let apply = |ids: &[&'static str], keep: &str| {
            let mut rows = ids.to_vec();
            excludes.apply(&mut rows, |id| id, |id| *id == keep);
            rows
        };
        assert_eq!(apply(&["a", "b", "c", "d"], ""), ["a", "d"]);
        assert_eq!(apply(&["a", "b", "c", "d"], "c"), ["a", "c", "d"]);
        assert_eq!(apply(&["b", "c"], ""), ["b", "c"]);
    }

    #[test]
    fn settings_are_clamped_and_fall_back_to_random() {
        let parse = |json| ShuffleSettings::from_value(&json);
        let settings = parse(serde_json::json!({"mode": "drift", "driftLooseness": 900}));
        assert_eq!(settings.mode, ShuffleMode::Drift);
        assert_eq!(settings.drift_looseness, 100);
        assert_eq!(settings.drift_detours, 10);
        assert_eq!(
            parse(serde_json::json!({"mode": "nope"})),
            ShuffleSettings::default()
        );
    }
}

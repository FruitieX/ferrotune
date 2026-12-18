//! Personalized radio. Preview, queue starts and bulk actions share one ranking.
use super::auth::FerrotuneAuthenticatedUser;
use super::common::browse::song_to_response;
use super::common::models::SongResponse;
use super::common::starring::{get_ratings_map, get_starred_map};
use super::queue::QueueSourceRequest;
use super::AppState;
use crate::db::models::{ItemType, QueueSourceType, Song};
use crate::db::repo::{self, radio::Track};
use crate::db::Database;
use crate::error::{Error, FerrotuneApiResult, Result};
use axum::{extract::State, http::header, response::IntoResponse, Json};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use ts_rs::TS;

#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Options {
    #[serde(skip)]
    queue_seeds: HashSet<String>,
    #[serde(skip)]
    pending: Vec<String>,
    count: usize,
    familiarity: u8,
    artist_spacing: usize,
    exclude_recent_days: u16,
    exclude_song_ids: HashSet<String>,
    exclude_artist_ids: HashSet<String>,
    exclude_album_ids: HashSet<String>,
    seed: i64,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            queue_seeds: HashSet::new(),
            pending: vec![],
            count: 100,
            familiarity: 50,
            artist_spacing: 2,
            exclude_recent_days: 7,
            exclude_song_ids: HashSet::new(),
            exclude_artist_ids: HashSet::new(),
            exclude_album_ids: HashSet::new(),
            seed: 0,
        }
    }
}

impl Options {
    fn parse(filters: Option<&serde_json::Value>) -> Result<Self> {
        let options: Self = filters
            .map(Self::deserialize)
            .transpose()
            .map_err(|e| Error::InvalidRequest(format!("Invalid radio filters: {e}")))?
            .unwrap_or_default();
        if !(1..=200).contains(&options.count)
            || options.familiarity > 100
            || options.artist_spacing > 10
            || options.exclude_recent_days > 3650
        {
            return Err(Error::InvalidRequest("Radio requires count 1–200, familiarity 0–100, artistSpacing 0–10 and excludeRecentDays 0–3650".into()));
        }
        Ok(options)
    }

    fn excludes(&self, t: &Track) -> bool {
        self.exclude_song_ids.contains(&t.id)
            || self.exclude_artist_ids.contains(&t.artist_id)
            || t.album_artist_id
                .as_ref()
                .is_some_and(|id| self.exclude_artist_ids.contains(id))
            || t.album_id
                .as_ref()
                .is_some_and(|id| self.exclude_album_ids.contains(id))
    }
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RadioMatch {
    pub song: SongResponse,
    pub reasons: Vec<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RadioResponse {
    pub matches: Vec<RadioMatch>,
}

pub(super) async fn preview(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Json(request): Json<QueueSourceRequest>,
) -> FerrotuneApiResult<impl IntoResponse> {
    let kind = request.source_type.parse().map_err(Error::InvalidRequest)?;
    let db = &state.database;
    let picks = generate(
        db,
        user.user_id,
        kind,
        request.source_id.as_deref(),
        request.filters.as_ref(),
    )
    .await?;
    let ids = picks.iter().map(|p| p.id.clone()).collect::<Vec<_>>();
    let (songs, stars, ratings) = tokio::try_join!(
        repo::browse::get_songs_by_ids_for_user(db, &ids, user.user_id),
        get_starred_map(db, user.user_id, ItemType::Song, &ids),
        get_ratings_map(db, user.user_id, ItemType::Song, &ids),
    )?;
    let mut reasons: HashMap<_, _> = picks.into_iter().map(|p| (p.id, p.reasons)).collect();
    let matches = songs
        .into_iter()
        .map(|song| {
            let starred = stars.get(&song.id).cloned();
            let rating = ratings.get(&song.id).copied();
            RadioMatch {
                reasons: reasons.remove(&song.id).unwrap_or_default(),
                song: song_to_response(song, None, starred, rating),
            }
        })
        .collect();
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(RadioResponse { matches }),
    ))
}

/// Use the same queue context for suggestions and the eventual append.
pub(super) async fn autoplay_songs(
    db: &Database,
    user: i64,
    tail: &[String],
    total: usize,
    pending: Vec<String>,
) -> FerrotuneApiResult<Vec<Song>> {
    let tracks = repo::radio::tracks(db, user).await?;
    let options = Options {
        queue_seeds: tail.iter().rev().take(5).cloned().collect(),
        exclude_song_ids: tail.iter().cloned().collect(),
        pending,
        count: 10,
        seed: total as i64,
        ..Default::default()
    };
    let picks = tokio::task::spawn_blocking(move || {
        rank(
            tracks,
            QueueSourceType::SongRadio,
            "",
            &options,
            chrono::Utc::now().timestamp(),
        )
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))??;
    let ids = picks.into_iter().map(|p| p.id).collect::<Vec<_>>();
    Ok(repo::browse::get_songs_by_ids_for_user(db, &ids, user).await?)
}

pub(super) async fn songs(
    db: &Database,
    user: i64,
    kind: QueueSourceType,
    id: Option<&str>,
    filters: Option<&serde_json::Value>,
) -> FerrotuneApiResult<Vec<Song>> {
    let ids = generate(db, user, kind, id, filters)
        .await?
        .into_iter()
        .map(|p| p.id)
        .collect::<Vec<_>>();
    Ok(repo::browse::get_songs_by_ids_for_user(db, &ids, user).await?)
}

async fn generate(
    db: &Database,
    user: i64,
    kind: QueueSourceType,
    id: Option<&str>,
    filters: Option<&serde_json::Value>,
) -> Result<Vec<Pick>> {
    if !matches!(
        kind,
        QueueSourceType::SongRadio
            | QueueSourceType::ArtistRadio
            | QueueSourceType::AlbumRadio
            | QueueSourceType::DailyRadio
    ) {
        return Err(Error::InvalidRequest(
            "Expected songRadio, artistRadio, albumRadio or dailyRadio".into(),
        ));
    }
    let id = id
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| Error::InvalidRequest("Radio sourceId required".into()))?
        .to_owned();
    let mut options = Options::parse(filters)?;
    if kind == QueueSourceType::DailyRadio {
        let default = match id.as_str() {
            "discover" => 10,
            "blend" => 50,
            "familiar" => 90,
            _ => return Err(Error::InvalidRequest("Unknown daily mix".into())),
        };
        if filters.and_then(|f| f.get("familiarity")).is_none() {
            options.familiarity = default;
        }
    }
    let tracks = repo::radio::tracks(db, user).await?;
    tokio::task::spawn_blocking(move || {
        let now = chrono::Utc::now().timestamp();
        if kind == QueueSourceType::DailyRadio {
            // Rotate the anchor at midnight UTC for all devices. Prefer a liked
            // or often-played reference, even if it is too recent to recommend.
            options.seed = now.div_euclid(86400) * 100 + i64::from(id.as_bytes()[0]);
            let Some(anchor) = tracks
                .iter()
                .filter(|t| !options.excludes(t))
                .max_by_key(|t| {
                    let key = format!("{user}:{}:{}", options.seed, t.id);
                    (
                        t.likes > 0 || t.favorite || t.plays.max(t.listens) > t.skips,
                        *blake3::hash(key.as_bytes()).as_bytes(),
                    )
                })
            else {
                return Ok(Vec::new());
            };
            let anchor = anchor.id.clone();
            return rank(tracks, kind, &anchor, &options, now);
        }
        rank(tracks, kind, &id, &options, now)
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))?
}

#[cfg(feature = "bliss")]
fn features(track: &Track) -> Option<Vec<f32>> {
    crate::bliss::blob_to_features(track.bliss_features.as_deref()?)
        .ok()
        .filter(|v| v.iter().all(|x| x.is_finite()))
}

#[cfg(not(feature = "bliss"))]
fn features(_: &Track) -> Option<Vec<f32>> {
    None
}

struct Pick {
    id: String,
    reasons: Vec<String>,
}

struct Candidate<'a> {
    track: &'a Track,
    score: f32,
    reasons: Vec<&'static str>,
    seed: bool,
}

fn rank(
    tracks: Vec<Track>,
    kind: QueueSourceType,
    id: &str,
    options: &Options,
    now: i64,
) -> Result<Vec<Pick>> {
    let is_seed = |t: &Track| match kind {
        QueueSourceType::SongRadio if !options.queue_seeds.is_empty() => {
            options.queue_seeds.contains(&t.id)
        }
        QueueSourceType::SongRadio | QueueSourceType::DailyRadio => t.id == id,
        QueueSourceType::ArtistRadio => {
            t.artist_id == id || t.album_artist_id.as_deref() == Some(id)
        }
        QueueSourceType::AlbumRadio => t.album_id.as_deref() == Some(id),
        _ => false,
    };
    let mut seeds: Vec<_> = tracks.iter().filter(|t| is_seed(t)).collect();
    if seeds.is_empty() {
        return Err(Error::NotFound("Radio seed unavailable".into()));
    }
    // Sample across the collection instead of comparing every track with every
    // song in a prolific artist's catalogue. Stable IDs make previews replayable.
    seeds.sort_unstable_by_key(|t| &t.id);
    let genres: HashSet<_> = seeds
        .iter()
        .filter_map(|t| t.genre.as_deref())
        .filter(|g| !g.is_empty())
        .collect();
    let artists: HashSet<_> = seeds.iter().map(|t| &t.artist_id).collect();
    let analysed: Vec<_> = seeds.iter().filter_map(|t| features(t)).collect();
    let references: Vec<_> = analysed
        .iter()
        .step_by(analysed.len().div_ceil(8).max(1))
        .collect();
    let cutoff = now - i64::from(options.exclude_recent_days) * 86400;
    let preference = (f32::from(options.familiarity) - 50.0) / 50.0;
    let mut candidates = Vec::new();
    for t in &tracks {
        let seed = is_seed(t);
        let explicit = seed && kind == QueueSourceType::SongRadio;
        if options.excludes(t)
            || (!explicit
                && options.exclude_recent_days > 0
                && t.last_play
                    .max(t.last_listen)
                    .is_some_and(|time| time >= cutoff))
        {
            continue;
        }
        if kind == QueueSourceType::SongRadio
            && !seed
            && seeds
                .iter()
                .any(|seed| t.artist_id == seed.artist_id && t.title == seed.title)
        {
            continue;
        }
        let mut reasons = Vec::new();
        let mut score = 0.0;
        if seed {
            reasons.push(match kind {
                QueueSourceType::SongRadio => "Seed song",
                QueueSourceType::DailyRadio => "Today’s mix inspiration",
                QueueSourceType::AlbumRadio => "From the seed album",
                _ => "By the seed artist",
            });
            score += 1.5;
        } else if artists.contains(&t.artist_id) {
            score += 0.7;
            reasons.push("Same artist");
        }
        if t.genre.as_deref().is_some_and(|g| genres.contains(g)) {
            score += 0.8;
            reasons.push("Shared genre");
        }
        if !seed && !references.is_empty() {
            if let Some(v) = features(t) {
                let distance = references
                    .iter()
                    .map(|r| {
                        r.iter()
                            .zip(&v)
                            .map(|(a, b)| (a - b).powi(2))
                            .sum::<f32>()
                            .sqrt()
                    })
                    .fold(f32::INFINITY, f32::min);
                if kind == QueueSourceType::SongRadio && distance < 0.05 {
                    continue;
                }
                score += 5.0 / (1.0 + distance);
                if distance <= 2.0 {
                    reasons.push("Similar sound");
                }
            }
        }
        // Scrobbles and listening sessions can describe the same play.
        let plays = t.plays.max(t.listens).max(0) as f32;
        let familiar = plays > 0.0 || t.favorite || t.likes > 0;
        score += if familiar {
            preference * 3.0
        } else {
            -preference * 3.0
        };
        if t.likes > 0 {
            score += 1.2 + 0.3 * (t.likes as f32).ln_1p();
            reasons.push("You liked this song");
        } else if t.favorite {
            score += 0.9;
            reasons.push("In your favorites");
        }
        if plays > 0.0 {
            score += 0.3 * plays.ln_1p().min(4.0);
            reasons.push("Previously played");
        } else if !familiar && t.skips == 0 {
            reasons.push("New to you");
        }
        if t.skips > 0 {
            let skips = t.skips as f32;
            score -= 4.0 * skips / (plays + skips + 1.0);
            reasons.push("Downranked for skips");
        }
        let mut hash = blake3::Hasher::new();
        hash.update(&options.seed.to_le_bytes())
            .update(t.id.as_bytes());
        score += f32::from(hash.finalize().as_bytes()[0]) / 255.0 * 0.35;
        candidates.push(Candidate {
            track: t,
            score,
            reasons,
            seed,
        });
    }
    candidates.sort_unstable_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| a.track.id.cmp(&b.track.id))
    });
    // Keep the best version of each recording. Prioritize a seed track even
    // when an alternate release of that recording scored higher.
    if let Some(first) = candidates
        .iter()
        .position(|c| c.seed && kind != QueueSourceType::DailyRadio)
    {
        candidates[..=first].rotate_right(1);
    }
    let mut seen = HashSet::new();
    candidates.retain(|c| seen.insert((&c.track.artist_id, &c.track.title)));
    // Keep eligible, unplayed suggestions in the order already shown. New
    // picks still use the updated reference songs and artist spacing.
    let mut selected = Vec::new();
    let mut candidates = std::collections::VecDeque::from(candidates);
    let mut recent = std::collections::VecDeque::<&str>::new();
    let mut pending = options.pending.iter();
    while selected.len() < options.count && !candidates.is_empty() {
        // Relax the oldest constraint only when no other artist is available.
        let index = pending
            .find_map(|id| candidates.iter().position(|c| &c.track.id == id))
            .or_else(|| {
                candidates
                    .iter()
                    .position(|c| !recent.contains(&c.track.artist_id.as_str()))
            });
        let Some(index) = index else {
            recent.pop_front();
            continue;
        };
        let c = candidates.remove(index).expect("index from position");
        recent.push_back(&c.track.artist_id);
        if recent.len() > options.artist_spacing {
            recent.pop_front();
        }
        selected.push(Pick {
            id: c.track.id.clone(),
            reasons: c.reasons.into_iter().map(String::from).collect(),
        });
    }
    Ok(selected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use QueueSourceType::{AlbumRadio, ArtistRadio, SongRadio};

    fn track(id: &str, artist: &str) -> Track {
        Track {
            id: id.into(),
            title: id.into(),
            artist_id: artist.into(),
            ..Track::default()
        }
    }

    fn ids(picks: &[Pick]) -> Vec<&str> {
        picks.iter().map(|p| p.id.as_str()).collect()
    }

    #[test]
    fn autoplay_uses_multiple_queue_artists_without_replaying_the_tail() {
        let options = Options {
            queue_seeds: HashSet::from(["a".into(), "b".into()]),
            exclude_song_ids: HashSet::from(["a".into(), "b".into(), "old".into()]),
            ..Default::default()
        };
        let picks = rank(
            vec![
                track("old", "A"),
                track("a", "A"),
                track("b", "B"),
                track("more-a", "A"),
                track("more-b", "B"),
                track("other", "C"),
            ],
            SongRadio,
            "",
            &options,
            0,
        )
        .unwrap();
        assert_eq!(ids(&picks).last(), Some(&"other"));
        assert_eq!(picks.len(), 3);
    }

    #[test]
    fn familiarity_changes_order_and_skips_reduce_affinity() {
        let mix = |familiarity| {
            let options = Options {
                familiarity,
                ..Default::default()
            };
            rank(
                vec![
                    track("seed", "s"),
                    Track {
                        listens: 3,
                        ..track("heard", "a")
                    },
                    Track {
                        likes: 2,
                        ..track("liked", "b")
                    },
                    track("new", "c"),
                    Track {
                        skips: 4,
                        ..track("skip", "d")
                    },
                ],
                SongRadio,
                "seed",
                &options,
                0,
            )
            .unwrap()
        };
        assert_eq!(ids(&mix(100)), ["seed", "liked", "heard", "new", "skip"]);
        assert_eq!(ids(&mix(0))[1], "new");
        assert_eq!(ids(&mix(50)), ids(&mix(50)));
    }

    #[test]
    fn spacing_prefers_other_artists_then_relaxes_for_small_libraries() {
        let options = Options {
            artist_spacing: 2,
            ..Default::default()
        };
        let picks = rank(
            vec![
                track("a", "x"),
                track("b", "x"),
                track("c", "x"),
                track("d", "y"),
                track("e", "z"),
                Track {
                    title: "b".into(),
                    ..track("duplicate", "x")
                },
            ],
            ArtistRadio,
            "x",
            &options,
            0,
        )
        .unwrap();
        assert_eq!(picks.len(), 5);
        assert!(ids(&picks)[1..3].contains(&"d") && ids(&picks)[1..3].contains(&"e"));
    }

    #[test]
    fn hard_exclusions_survive_spacing_and_recent_cutoffs_use_both_histories() {
        let options = Options {
            exclude_recent_days: 1,
            exclude_song_ids: ["one".into()].into(),
            exclude_artist_ids: ["bad".into()].into(),
            exclude_album_ids: ["hide".into()].into(),
            ..Default::default()
        };
        let picks = rank(
            vec![
                Track {
                    album_id: Some("seed".into()),
                    last_play: Some(86400),
                    ..track("played", "a")
                },
                Track {
                    last_listen: Some(86401),
                    ..track("listened", "b")
                },
                Track {
                    last_play: Some(86399),
                    ..track("old", "c")
                },
                track("one", "d"),
                track("two", "bad"),
                Track {
                    album_id: Some("hide".into()),
                    ..track("three", "f")
                },
            ],
            AlbumRadio,
            "seed",
            &options,
            172800,
        )
        .unwrap();
        assert_eq!(ids(&picks), ["old"]);
    }

    #[test]
    fn explicit_song_overrides_recency_but_never_a_hard_exclusion() {
        let make = || {
            vec![Track {
                last_listen: Some(100),
                ..track("seed", "a")
            }]
        };
        assert_eq!(
            ids(&rank(make(), SongRadio, "seed", &Options::default(), 101).unwrap()),
            ["seed"]
        );
        let options = Options {
            exclude_song_ids: ["seed".into()].into(),
            ..Default::default()
        };
        assert!(rank(make(), SongRadio, "seed", &options, 101)
            .unwrap()
            .is_empty());
    }

    #[cfg(feature = "bliss")]
    #[test]
    fn multiple_seed_vectors_include_the_close_match_and_ignore_bad_data() {
        let analysed = |id, artist, value| Track {
            bliss_features: Some(crate::bliss::features_to_blob(
                &[value; bliss_audio::NUMBER_FEATURES],
            )),
            ..track(id, artist)
        };
        let picks = rank(
            vec![
                analysed("a", "artist", 0.0),
                analysed("b", "artist", 1.0),
                analysed("close", "other", 0.96),
                analysed("far", "third", -0.8),
                analysed("bad", "fourth", f32::NAN),
            ],
            ArtistRadio,
            "artist",
            &Options::default(),
            0,
        )
        .unwrap();
        assert_eq!(picks[1].id, "close");
        assert!(picks[1].reasons.iter().any(|r| r == "Similar sound"));
    }
}

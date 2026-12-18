//! Home and queue starts share bounded, deterministic rediscovery lists.
use super::auth::FerrotuneAuthenticatedUser;
use super::common::browse::song_to_response_with_stats;
use super::common::lists::album_responses;
use super::common::models::{AlbumResponse, SongPlayStats, SongResponse};
use super::common::starring::get_starred_map;
use super::common::utils::format_datetime_iso_ms;
use super::AppState;
use crate::db::models::{ItemType, Song};
use crate::db::repo::{self, rediscover::Track};
use crate::db::Database;
use crate::error::{Error, FerrotuneApiResult};
use axum::{
    extract::{Query, State},
    http::header,
    response::IntoResponse,
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use ts_rs::TS;

const KINDS: [&str; 8] = [
    "onThisDay",
    "forgottenAlbums",
    "hiddenGems",
    "deepCuts",
    "heavyRotation",
    "rediscoverGenre",
    "finishAlbum",
    "neverPlayed",
];
const DAY: i64 = 86400;

#[derive(Deserialize)]
pub struct Params {
    sections: Option<String>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RediscoverSection {
    pub kind: String,
    pub songs: Vec<SongResponse>,
    pub albums: Vec<AlbumResponse>,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RediscoverResponse {
    pub sections: Vec<RediscoverSection>,
}

fn validate(kind: &str) -> crate::error::Result<()> {
    if !KINDS.contains(&kind) {
        return Err(Error::InvalidRequest("Unknown Rediscover section".into()));
    }
    Ok(())
}

#[derive(Default)]
struct Album<'a> {
    tracks: Vec<&'a Track>,
    last: Option<i64>,
    peak: i64,
}

struct Selection {
    kind: String,
    ids: Vec<String>,
}

fn select(tracks: &[Track], kinds: &[String], now: i64) -> Vec<Selection> {
    let mut albums: HashMap<&str, Album> = HashMap::new();
    let mut genres: HashMap<&str, i64> = HashMap::new();
    for t in tracks {
        if let Some(id) = t.album_id.as_deref() {
            let album = albums.entry(id).or_default();
            album.tracks.push(t);
            album.last = album.last.max(t.last_heard);
            album.peak = album.peak.max(t.plays);
        }
        if let (Some(genre), Some(last)) = (
            t.genre.as_deref().filter(|s| !s.trim().is_empty()),
            t.last_heard,
        ) {
            genres
                .entry(genre)
                .and_modify(|v| *v = (*v).max(last))
                .or_insert(last);
        }
    }
    let genre = genres
        .into_iter()
        .filter(|(_, last)| *last < now - 30 * DAY)
        .min_by_key(|(name, last)| (*last, *name))
        .map(|(name, _)| name);
    let mut result = Vec::new();
    for kind in kinds {
        if kind == "forgottenAlbums" {
            let mut list: Vec<_> = albums
                .iter()
                .filter_map(|(&id, a)| {
                    a.last
                        .filter(|last| *last < now - 90 * DAY)
                        .map(|last| (last, id))
                })
                .collect();
            list.sort_unstable();
            result.push(Selection {
                kind: kind.clone(),
                ids: list
                    .into_iter()
                    .take(20)
                    .map(|(_, id)| id.to_owned())
                    .collect(),
            });
            continue;
        }
        if kind == "finishAlbum" {
            // Resume the most recently started incomplete album. Use disc and
            // track order and skip tracks already finished on this visit.
            let mut partial = None;
            for (&id, album) in &mut albums {
                let Some(last) = album.last.filter(|v| *v >= now - 30 * DAY) else {
                    continue;
                };
                if album.tracks.len() < 2 {
                    continue;
                }
                album
                    .tracks
                    .sort_unstable_by_key(|t| (t.disc_number, t.track_number, &t.id));
                let Some(index) = album
                    .tracks
                    .iter()
                    .rposition(|t| t.last_heard == Some(last))
                else {
                    continue;
                };
                let remaining: Vec<_> = album.tracks[index + 1..]
                    .iter()
                    .filter(|t| t.last_heard.is_none_or(|v| v < last - DAY))
                    .take(200)
                    .map(|t| t.id.clone())
                    .collect();
                if !remaining.is_empty()
                    && partial.as_ref().is_none_or(|(key, _)| *key < (last, id))
                {
                    partial = Some(((last, id), remaining));
                }
            }
            result.push(Selection {
                kind: kind.clone(),
                ids: partial.map(|(_, ids)| ids).unwrap_or_default(),
            });
            continue;
        }
        let mut candidates: Vec<_> = tracks
            .iter()
            .filter_map(|t| {
                let priority = match kind.as_str() {
                    "onThisDay" => Reverse(t.anniversary?),
                    "hiddenGems"
                        if t.plays <= 2 && (t.favorite || t.rating.unwrap_or_default() >= 4) =>
                    {
                        Reverse(-t.plays)
                    }
                    "deepCuts" if t.plays <= 1 && albums.get(t.album_id.as_deref()?)?.peak >= 3 => {
                        Reverse(-t.plays)
                    }
                    "heavyRotation" if t.recent >= 2 => Reverse(t.recent),
                    "rediscoverGenre" if genre.is_some() && t.genre.as_deref() == genre => {
                        Reverse(t.plays)
                    }
                    "neverPlayed" if t.plays == 0 => Reverse(0),
                    _ => return None,
                };
                // Rotate ties once per UTC day. Section and queue requests agree.
                let mut hash = blake3::Hasher::new();
                hash.update(&now.div_euclid(DAY).to_le_bytes())
                    .update(kind.as_bytes())
                    .update(t.id.as_bytes());
                Some((priority, *hash.finalize().as_bytes(), &t.id))
            })
            .collect();
        if candidates.len() > 40 {
            candidates.select_nth_unstable(40);
            candidates.truncate(40);
        }
        candidates.sort_unstable();
        result.push(Selection {
            kind: kind.clone(),
            ids: candidates
                .into_iter()
                .take(40)
                .map(|(_, _, id)| id.clone())
                .collect(),
        });
    }
    result
}

async fn load(
    db: &Database,
    user: i64,
    kinds: Vec<String>,
) -> FerrotuneApiResult<(Vec<Selection>, Vec<Track>)> {
    let now = Utc::now();
    let mut tracks = repo::rediscover::tracks(db, user, now).await?;
    Ok(tokio::task::spawn_blocking(move || {
        let lists = select(&tracks, &kinds, now.timestamp());
        // Release the library-sized inputs on the worker before loading full DTOs.
        let mut songs: HashSet<&String> = HashSet::new();
        let mut albums: HashSet<&String> = HashSet::new();
        for list in &lists {
            if list.kind == "forgottenAlbums" {
                albums.extend(&list.ids);
            } else {
                songs.extend(&list.ids);
            }
        }
        tracks.retain(|t| {
            songs.contains(&t.id) || t.album_id.as_ref().is_some_and(|id| albums.contains(id))
        });
        tracks.shrink_to_fit();
        (lists, tracks)
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))?)
}

pub(super) async fn queue(
    db: &Database,
    user: i64,
    kind: Option<&str>,
) -> FerrotuneApiResult<Vec<Song>> {
    let kind = kind.unwrap_or_default();
    validate(kind)?;
    let (sections, tracks) = load(db, user, vec![kind.into()]).await?;
    let ids = &sections[0].ids;
    if kind == "forgottenAlbums" {
        let eligible: HashSet<_> = tracks.iter().map(|t| &t.id).collect();
        let mut songs = repo::browse::get_songs_by_albums_for_user(db, ids, user).await?;
        songs.retain(|s| eligible.contains(&s.id));
        return Ok(songs);
    }
    Ok(repo::browse::get_songs_by_ids_for_user(db, ids, user).await?)
}

pub async fn get(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<Params>,
) -> FerrotuneApiResult<impl IntoResponse> {
    let db = &state.database;
    let user = user.user_id;
    let mut kinds = Vec::new();
    for kind in params
        .sections
        .as_deref()
        .unwrap_or(&KINDS.join(","))
        .split(',')
    {
        validate(kind)?;
        if !kinds.iter().any(|k| k == kind) {
            kinds.push(kind.to_owned());
        }
    }
    let (lists, tracks) = load(db, user, kinds).await?;
    let ids: Vec<_> = lists
        .iter()
        .filter(|l| l.kind != "forgottenAlbums")
        .flat_map(|l| l.ids.iter().cloned())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    let (songs, stars) = tokio::try_join!(
        repo::browse::get_songs_by_ids_for_user(db, &ids, user),
        get_starred_map(db, user, ItemType::Song, &ids),
    )?;
    let stats: HashMap<_, _> = tracks.iter().map(|t| (&t.id, t)).collect();
    let songs: HashMap<_, _> = songs
        .into_iter()
        .map(|song| {
            let id = song.id.clone();
            let t = stats[&id];
            let play = SongPlayStats {
                play_count: Some(t.plays),
                last_played: t
                    .last_heard
                    .and_then(|ts| DateTime::from_timestamp(ts, 0))
                    .map(format_datetime_iso_ms),
            };
            let response = song_to_response_with_stats(
                song,
                None,
                stars.get(&id).cloned(),
                t.rating,
                Some(play),
                None,
                None,
            );
            (id, response)
        })
        .collect();
    let mut sections = Vec::new();
    for Selection { kind, ids } in lists {
        let mut section = RediscoverSection {
            kind,
            songs: vec![],
            albums: vec![],
        };
        if section.kind == "forgottenAlbums" {
            let albums = repo::lists::fetch_albums_by_ids_in_order(db, &ids).await?;
            section.albums = album_responses(db, user, albums, None, HashMap::new()).await?;
        } else {
            section.songs = ids.iter().filter_map(|id| songs.get(id).cloned()).collect();
        }
        sections.push(section);
    }
    Ok((
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(RediscoverResponse { sections }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: i64 = 2_000_000_000;

    fn song(id: &str, album: &str, number: i32) -> Track {
        Track {
            id: id.into(),
            album_id: Some(album.into()),
            track_number: Some(number),
            ..Default::default()
        }
    }

    #[test]
    fn shelves_use_distinct_history_signals_and_resume_in_disc_order() {
        let tracks = vec![
            Track {
                plays: 4,
                last_heard: Some(NOW - 91 * DAY),
                anniversary: Some(NOW - 365 * DAY),
                genre: Some("Folk".into()),
                ..song("old", "past", 1)
            },
            Track {
                rating: Some(5),
                ..song("rare", "past", 2)
            },
            Track {
                plays: 5,
                recent: 3,
                last_heard: Some(NOW),
                genre: Some("Pop".into()),
                ..song("hit", "new", 1)
            },
            Track {
                disc_number: 2,
                ..song("disc2", "new", 1)
            },
            Track {
                favorite: true,
                ..song("disc1", "new", 2)
            },
        ];
        let lists = select(&tracks, &KINDS.map(String::from), NOW);
        let ids = |kind: &str| {
            lists
                .iter()
                .find(|l| l.kind == kind)
                .unwrap()
                .ids
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids("onThisDay"), ["old"]);
        assert_eq!(ids("forgottenAlbums"), ["past"]);
        assert_eq!(ids("heavyRotation"), ["hit"]);
        assert_eq!(ids("rediscoverGenre"), ["old"]);
        assert_eq!(ids("finishAlbum"), ["disc1", "disc2"]);
        for (kind, count) in [("hiddenGems", 2), ("neverPlayed", 3), ("deepCuts", 3)] {
            assert_eq!(ids(kind).len(), count);
            assert!(ids(kind).contains(&"rare"));
        }
    }

    #[test]
    fn finished_albums_and_recent_genres_stay_out() {
        let tracks = vec![
            Track {
                last_heard: Some(NOW - 100 * DAY),
                genre: Some("Rock".into()),
                ..song("a", "album", 1)
            },
            Track {
                last_heard: Some(NOW),
                genre: Some("Rock".into()),
                ..song("b", "album", 2)
            },
        ];
        let lists = select(
            &tracks,
            &[
                "finishAlbum".into(),
                "rediscoverGenre".into(),
                "forgottenAlbums".into(),
            ],
            NOW,
        );
        assert!(lists.iter().all(|l| l.ids.is_empty()));
    }

    #[test]
    fn rotating_lists_are_bounded_and_stable_across_input_orders() {
        let mut tracks: Vec<_> = (0..60).map(|i| song(&i.to_string(), "album", i)).collect();
        let picks =
            |tracks: &[Track], now| select(tracks, &["neverPlayed".into()], now).remove(0).ids;
        let original = picks(&tracks, NOW);
        assert_eq!(original.len(), 40);
        tracks.reverse();
        assert_eq!(original, picks(&tracks, NOW));
        assert_ne!(original, picks(&tracks, NOW + DAY));
    }
}

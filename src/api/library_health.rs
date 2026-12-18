//! Read-only library diagnostics. File I/O is explicitly requested and serialized.
use super::{auth::FerrotuneAuthenticatedUser, users::require_admin, AppState};
use crate::{
    db::repo::library_health::{self as repo, FileRow, Track},
    error::{Error, FerrotuneApiResult},
};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    path::Path,
    sync::Arc,
};
use ts_rs::TS;

#[derive(Default, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct LibraryIssue {
    kind: String,
    title: String,
    detail: String,
    song_id: Option<String>,
    album_id: Option<String>,
    playlist_id: Option<String>,
    #[ts(type = "number | null")]
    folder_id: Option<i64>,
    folder: Option<String>,
    path: Option<String>,
}

#[derive(Deserialize)]
pub struct Options {
    #[serde(default)]
    files: bool,
}

pub async fn get(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Query(opts): Query<Options>,
) -> FerrotuneApiResult<Json<Vec<LibraryIssue>>> {
    require_admin(&user)?;
    let db = &state.database;
    if opts.files {
        static AUDIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
        let permit = AUDIT
            .try_acquire()
            .map_err(|_| Error::InvalidRequest("File check already running".into()))?;
        let rows = repo::files(db, user.user_id).await?;
        return Ok(Json(
            tokio::task::spawn_blocking(move || {
                let _permit = permit;
                audit(rows)
            })
            .await
            .map_err(|e| Error::Internal(e.to_string()))?,
        ));
    }
    let tracks = repo::tracks(db, user.user_id).await?;
    let mut issues = tokio::task::spawn_blocking(move || inspect(&tracks))
        .await
        .map_err(|e| Error::Internal(e.to_string()))?;
    for item in repo::broken(db, user.user_id).await? {
        issues.push(LibraryIssue {
            kind: "playlists".into(),
            title: item.name,
            detail: format!("Unavailable entry at position {}", item.position),
            path: item.search,
            playlist_id: Some(item.playlist_id),
            ..Default::default()
        });
    }
    Ok(Json(issues))
}

fn key(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

fn inspect(tracks: &[Track]) -> Vec<LibraryIssue> {
    let mut issues = Vec::new();
    let mut artists: HashMap<_, BTreeSet<_>> = HashMap::new();
    let mut recordings = HashMap::new();
    let mut hashes = HashMap::new();
    let mut albums: BTreeMap<_, BTreeMap<_, BTreeMap<_, usize>>> = BTreeMap::new();
    for t in tracks {
        artists
            .entry(key(&t.artist))
            .or_default()
            .insert(t.artist.as_str());
        *recordings
            .entry((key(&t.artist), key(&t.title), t.duration))
            .or_insert(0) += 1;
        if let Some(hash) = &t.hash {
            *hashes.entry(hash).or_insert(0) += 1;
        }
        if let Some(id) = &t.album_id {
            let disc = albums
                .entry(id)
                .or_default()
                .entry(t.disc_number)
                .or_default();
            if let Some(n) = t.track_number.filter(|n| *n > 0) {
                *disc.entry(n).or_default() += 1;
            }
        }
    }
    let mut checked = BTreeSet::new();
    for t in tracks {
        let mut add = |kind: &str, detail: String| {
            issues.push(LibraryIssue {
                kind: kind.into(),
                title: format!("{} · {}", t.artist, t.title),
                detail,
                song_id: Some(t.id.clone()),
                album_id: t.album_id.clone(),
                folder_id: Some(t.folder_id),
                folder: Some(t.folder.clone()),
                path: Some(t.file_path.clone()),
                ..Default::default()
            })
        };
        let missing = |fields: &[(bool, &str)]| {
            fields
                .iter()
                .filter_map(|(absent, name)| absent.then_some(*name))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let tags = missing(&[
            (
                matches!(key(&t.title).as_str(), "" | "untitled" | "unknowntrack"),
                "title",
            ),
            (
                matches!(key(&t.artist).as_str(), "" | "unknownartist"),
                "artist",
            ),
            (
                matches!(
                    key(t.album.as_deref().unwrap_or_default()).as_str(),
                    "" | "unknownalbum"
                ),
                "album",
            ),
            (t.no_year, "year"),
            (t.no_genre, "genre"),
        ]);
        if !tags.is_empty() {
            add("metadata", format!("Missing {tags}"));
        }
        if t.no_art {
            add("artwork", "No track or album cover".into());
        }
        let analysis = missing(&[
            (t.no_wave, "waveform"),
            (t.no_gain, "ReplayGain"),
            (cfg!(feature = "bliss") && t.no_bliss, "similarity"),
        ]);
        if !analysis.is_empty() {
            add("analysis", format!("Missing {analysis}"));
        }
        let artist = key(&t.artist);
        let variants = &artists[&artist];
        if !artist.is_empty() && variants.len() > 1 {
            add(
                "spelling",
                format!(
                    "Check artist variants · {}",
                    variants.iter().copied().collect::<Vec<_>>().join(" / ")
                ),
            );
        }
        if t.hash.as_ref().is_some_and(|h| hashes[h] > 1) {
            add("duplicates", "Identical file hash".into());
        } else if t.duration > 0 && recordings[&(artist, key(&t.title), t.duration)] > 1 {
            add(
                "duplicates",
                format!("Same artist, title and duration ({} s)", t.duration),
            );
        }
        if t.track_number.unwrap_or_default() < 1 || t.disc_number < 1 {
            add(
                "numbering",
                "Missing or invalid track or disc number".into(),
            );
        }
        if let Some(id) = &t.album_id {
            let discs = &albums[id];
            if let Some(n) = t.track_number {
                if discs[&t.disc_number]
                    .get(&n)
                    .is_some_and(|count| *count > 1)
                {
                    add(
                        "numbering",
                        format!("Repeated track {n} on disc {}", t.disc_number),
                    );
                }
            }
            if checked.insert(id) {
                let gap = discs
                    .keys()
                    .filter(|d| **d > 0)
                    .zip(1..)
                    .find(|(d, i)| **d != *i)
                    .map(|(_, i)| format!("Missing disc {i}"))
                    .or_else(|| {
                        discs.iter().find_map(|(d, nums)| {
                            nums.keys()
                                .zip(1..)
                                .find(|(n, i)| **n != *i)
                                .map(|(_, i)| format!("Disc {d} is missing track {i}"))
                        })
                    });
                if let Some(gap) = gap {
                    add(
                        "albums",
                        format!("{} · {gap}", t.album.as_deref().unwrap_or_default()),
                    );
                }
            }
        }
    }
    issues
}

fn probe(path: &Path) -> bool {
    let Ok(mut source) = crate::analysis::open_audio_source(path) else {
        return false;
    };
    for _ in 0..64 {
        let Ok(Some(packet)) = source.format.next_packet() else {
            return false;
        };
        if packet.track_id == source.track_id && source.decoder.decode(&packet).is_ok() {
            return true;
        }
    }
    false
}

fn audit(rows: Vec<FileRow>) -> Vec<LibraryIssue> {
    let mut issues = vec![];
    for group in rows.chunk_by(|a, b| a.folder_id == b.folder_id) {
        let f = &group[0];
        let root = Path::new(&f.root);
        let mut indexed: BTreeMap<_, _> = group
            .iter()
            .filter_map(|r| Some((r.file_path.as_deref()?, r.deleted)))
            .collect();
        let mut add = |kind: &str, path: &str, detail: &str| {
            issues.push(LibraryIssue {
                kind: kind.into(),
                title: f.folder.clone(),
                folder_id: Some(f.folder_id),
                folder: Some(f.folder.clone()),
                path: Some(path.into()),
                detail: detail.into(),
                ..Default::default()
            })
        };
        let mut pending = vec![root.to_path_buf()];
        let mut complete = true;
        while let Some(dir) = pending.pop() {
            let Ok(entries) = std::fs::read_dir(&dir) else {
                complete = false;
                continue;
            };
            for entry in entries {
                let Ok(entry) = entry else {
                    complete = false;
                    continue;
                };
                let Ok(ft) = entry.file_type() else {
                    complete = false;
                    continue;
                };
                let path = entry.path();
                if ft.is_dir() {
                    pending.push(path);
                    continue;
                }
                if !ft.is_file() {
                    continue;
                }
                let relative = path.strip_prefix(root).unwrap().to_string_lossy();
                match indexed.remove(relative.as_ref()) {
                    Some(true) => continue,
                    None if path.extension().is_some_and(|ext| {
                        crate::scanner::AUDIO_EXTENSIONS
                            .contains(&ext.to_string_lossy().to_lowercase().as_str())
                    }) =>
                    {
                        add("orphans", &relative, "Audio file absent from index")
                    }
                    None => continue,
                    Some(false) => {}
                }
                if !probe(&path) {
                    add("decode", &relative, "Cannot open or decode initial audio");
                }
            }
        }
        if complete {
            for (path, deleted) in indexed {
                if !deleted {
                    add("orphans", path, "Indexed file absent from disk");
                }
            }
        } else {
            add(
                "orphans",
                "",
                "Folder unreadable in part or in full · missing file checks skipped",
            );
        }
    }
    issues
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_variants_and_checks_numbering_by_disc() {
        let track = |artist: &str, disc, number| Track {
            artist: artist.into(),
            album_id: Some("a".into()),
            album: Some("Record".into()),
            title: "Song".into(),
            duration: 41,
            disc_number: disc,
            track_number: Some(number),
            ..Default::default()
        };
        let issues = inspect(&[
            track("A.B.", 1, 1),
            track("AB", 1, 3),
            track("AB", 1, 3),
            track("AB", 2, 1),
        ]);
        let count = |kind: &str| issues.iter().filter(|i| i.kind == kind).count();
        assert_eq!(count("spelling"), 4);
        assert_eq!(count("albums"), 1);
        assert!(issues.iter().any(|i| i.detail.contains("missing track 2")));
        assert_eq!(count("numbering"), 2);
        assert_eq!(count("duplicates"), 4);
        assert_eq!(count("metadata"), 0);
    }
    #[test]
    fn audit_distinguishes_corruption_and_orphans_and_ignores_deleted_files() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        for file in ["bad.mp3", "extra.FLAC", "deleted.mp3", "cover.jpg"] {
            std::fs::write(root.join(file), b"bad").unwrap();
        }
        let row = |name: &str| FileRow {
            folder_id: 1,
            folder: "Music".into(),
            root: root.to_string_lossy().into(),
            file_path: Some(name.into()),
            deleted: name == "deleted.mp3",
        };
        let issues = audit(vec![row("bad.mp3"), row("gone.mp3"), row("deleted.mp3")]);
        std::fs::remove_dir_all(&root).unwrap();
        assert_eq!(issues.len(), 4);
        for (path, kind) in [
            ("bad.mp3", "decode"),
            ("gone.mp3", "orphans"),
            ("extra.FLAC", "orphans"),
            ("extra.FLAC", "decode"),
        ] {
            assert!(issues
                .iter()
                .any(|i| i.kind == kind && i.path.as_deref() == Some(path)));
        }
        let unavailable = audit(vec![row("gone.mp3")]);
        assert_eq!(unavailable.len(), 1);
        assert!(unavailable[0].detail.contains("unreadable"));
    }
}

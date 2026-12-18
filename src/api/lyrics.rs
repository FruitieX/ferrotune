//! Local reads never contact a provider. The separate lookup requires consent
//! for the exact library metadata shown to the user and never writes a file.
use super::{auth::FerrotuneAuthenticatedUser, common::tag_io, tags::get_song_file_path, AppState};
use crate::{
    db::models::SongWithFolder,
    error::{Error, FerrotuneApiResult},
};
use axum::{
    extract::{Path, State},
    http::header,
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use std::{io::Read, path::Path as FilePath, sync::Arc, time::Duration};
use ts_rs::TS;

const MAX_TEXT: usize = 256 * 1024;

#[derive(Serialize, TS, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct LyricLine {
    #[ts(type = "number")]
    pub start_ms: i64,
    pub text: String,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct LyricsSource {
    pub source: String,
    pub text: String,
    // Empty for plain text. Repeated timestamps expand to separate lines.
    pub lines: Vec<LyricLine>,
}

#[derive(Serialize, Deserialize, TS, PartialEq)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct LyricsMetadata {
    pub title: String,
    pub artist: String,
    pub album: String,
    #[ts(type = "number")]
    pub duration: i64,
}

#[derive(Serialize, TS)]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct LyricsResponse {
    pub sources: Vec<LyricsSource>,
    pub lookup: Option<LyricsMetadata>,
}

fn timestamp(value: &str) -> Option<i64> {
    let (minutes, rest) = value.split_once(':')?;
    let (seconds, fraction) = rest.split_once(['.', ':']).unwrap_or((rest, ""));
    if minutes.len() > 6
        || seconds.len() != 2
        || fraction.len() > 3
        || !value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b':'))
    {
        return None;
    }
    let seconds = seconds.parse::<i64>().ok()?;
    if seconds >= 60 {
        return None;
    }
    let ms = if fraction.is_empty() {
        0
    } else {
        fraction.parse::<i64>().ok()? * 10_i64.pow(3 - fraction.len() as u32)
    };
    Some(minutes.parse::<i64>().ok()? * 60000 + seconds * 1000 + ms)
}

fn parse_lrc(text: &str) -> Vec<LyricLine> {
    let mut lines = Vec::new();
    let mut offset = 0;
    let mut remaining = MAX_TEXT * 2;
    for line in text.lines() {
        let mut rest = line.trim_start();
        let mut times = Vec::new();
        while let Some((tag, tail)) = rest.strip_prefix('[').and_then(|v| v.split_once(']')) {
            if let Some((name, n)) = tag.split_once(':') {
                if name.eq_ignore_ascii_case("offset") {
                    if let Ok(value) = n.trim().parse::<i32>() {
                        offset = i64::from(value)
                    }
                    break;
                }
            }
            let Some(ms) = timestamp(tag) else { break };
            times.push(ms);
            rest = tail.trim_start();
        }
        // A single long line with many repeat markers must not amplify without bound.
        for start_ms in times {
            let Some(left) = remaining.checked_sub(rest.len() + 32) else {
                return vec![];
            };
            remaining = left;
            lines.push(LyricLine {
                start_ms,
                text: rest.to_owned(),
            });
        }
    }
    lines.sort_by_key(|l| l.start_ms);
    for line in &mut lines {
        line.start_ms = (line.start_ms + offset).max(0);
    }
    lines
}

fn source(name: &str, text: String) -> Option<LyricsSource> {
    if text.len() > MAX_TEXT || text.trim().is_empty() || text.contains('\0') {
        return None;
    }
    let text = text.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    Some(LyricsSource {
        source: name.into(),
        lines: parse_lrc(&text),
        text,
    })
}

fn sidecar(path: &FilePath) -> Option<String> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_TEXT as u64 {
        return None;
    }
    let mut text = String::new();
    std::fs::File::open(path)
        .ok()?
        .take(MAX_TEXT as u64 + 1)
        .read_to_string(&mut text)
        .ok()?;
    Some(text)
}

fn local(path: &FilePath) -> Vec<LyricsSource> {
    let mut sources: Vec<_> = tag_io::embedded_lyrics(path)
        .into_iter()
        .filter_map(|text| source("embedded", text))
        .take(8)
        .collect();
    for ext in ["lrc", "txt"] {
        if let Some(item) = [ext.to_owned(), ext.to_uppercase()]
            .into_iter()
            .find_map(|e| source(ext, sidecar(&path.with_extension(e))?))
        {
            sources.push(item);
        }
    }
    sources
}

fn enabled() -> bool {
    std::env::var("FERROTUNE_LRCLIB").is_ok_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

fn metadata(song: SongWithFolder) -> LyricsMetadata {
    LyricsMetadata {
        title: song.title,
        artist: song.artist_name,
        album: song.album_name.unwrap_or_default(),
        duration: song.duration,
    }
}

fn response(sources: Vec<LyricsSource>, lookup: Option<LyricsMetadata>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "private, no-store")],
        Json(LyricsResponse { sources, lookup }),
    )
}

pub async fn get(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> FerrotuneApiResult<impl IntoResponse> {
    let (song, path) = get_song_file_path(&state.database, user.user_id, &id).await?;
    let sources = tokio::task::spawn_blocking(move || local(&path))
        .await
        .map_err(|_| Error::Internal("Lyrics reader failed".into()))?;
    Ok(response(sources, enabled().then(|| metadata(song))))
}

#[derive(Deserialize)]
pub struct Lookup {
    consent: bool,
    metadata: LyricsMetadata,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Match {
    synced_lyrics: Option<String>,
    plain_lyrics: Option<String>,
}

fn provider_error<T>(_: T) -> Error {
    Error::Internal("Lyrics provider unavailable".into())
}

async fn fetch(url: &str, m: &LyricsMetadata) -> crate::error::Result<Vec<LyricsSource>> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(concat!(
            "Ferrotune/",
            env!("CARGO_PKG_VERSION"),
            " (https://github.com/FruitieX/ferrotune)"
        ))
        .build()
        .map_err(provider_error)?;
    let mut reply = client
        .get(url)
        .query(&[
            ("track_name", &m.title),
            ("artist_name", &m.artist),
            ("album_name", &m.album),
            ("duration", &m.duration.to_string()),
        ])
        .send()
        .await
        .map_err(provider_error)?;
    if reply.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(vec![]);
    }
    if !reply.status().is_success() {
        return Err(provider_error(()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(provider_error)? {
        if body.len() + chunk.len() > MAX_TEXT * 4 {
            return Err(provider_error(()));
        }
        body.extend_from_slice(&chunk);
    }
    let record: Match = serde_json::from_slice(&body).map_err(provider_error)?;
    Ok([record.synced_lyrics, record.plain_lyrics]
        .into_iter()
        .flatten()
        .filter_map(|text| source("lrclib", text))
        .collect())
}

pub async fn lookup(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(request): Json<Lookup>,
) -> FerrotuneApiResult<impl IntoResponse> {
    if !enabled() || !request.consent {
        return Err(
            Error::Forbidden("Lyrics lookup requires server opt-in and consent".into()).into(),
        );
    }
    let (song, _) = get_song_file_path(&state.database, user.user_id, &id).await?;
    let m = metadata(song);
    if request.metadata != m {
        return Err(
            Error::InvalidRequest("Track details changed. Review them again.".into()).into(),
        );
    }
    Ok(response(
        fetch("https://lrclib.net/api/get-cached", &m).await?,
        None,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lrc_expands_repeats_sorts_and_applies_global_offset() {
        let lyrics=source("lrc","\u{feff}[ar:Sam]\r\n[00:04.5][00:00.01] refrain\n[01:02:034]end\n[00:61]invalid\n[offset:-125]".into()).unwrap();
        assert_eq!(
            lyrics
                .lines
                .iter()
                .map(|l| (l.start_ms, l.text.as_str()))
                .collect::<Vec<_>>(),
            [(0, "refrain"), (4375, "refrain"), (61909, "end")]
        );
        assert_eq!(
            parse_lrc("[offset:+10]\n[00:01]").first().unwrap().start_ms,
            1010
        );
        assert!(parse_lrc("plain\n[invalid]\n[99:xx.xx]").is_empty());
        assert!(parse_lrc(&format!("{}{}", "[00:01]".repeat(1000), "a".repeat(1000))).is_empty());
    }

    #[tokio::test]
    async fn lookup_sends_only_reviewed_fields_and_returns_both_formats() {
        use axum::{extract::Query, routing::get, Router};
        use std::collections::HashMap;
        let app=Router::new().route("/api/get-cached",get(|Query(fields):Query<HashMap<String,String>>,headers:axum::http::HeaderMap|async move{
            assert_eq!(fields.len(),4);
            assert_eq!(fields["artist_name"],"Sam & Kim");
            assert_eq!(fields["album_name"],"One");
            assert_eq!(fields["track_name"],"Two?");
            assert_eq!(fields["duration"],"125");
            assert!(!headers.contains_key("authorization") && !headers.contains_key("cookie"));
            Json(serde_json::json!({"syncedLyrics":"[00:02.03]Sample","plainLyrics":"Sample"}))
        }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let metadata = LyricsMetadata {
            artist: "Sam & Kim".into(),
            album: "One".into(),
            title: "Two?".into(),
            duration: 125,
        };
        let items = fetch(&format!("{base}/api/get-cached"), &metadata)
            .await
            .unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].lines[0].start_ms, 2030);
        assert_eq!(items[1].text, "Sample");
        assert!(fetch(&format!("{base}/missing"), &metadata)
            .await
            .unwrap()
            .is_empty());
        task.abort();
    }
}

use crate::api::auth::FerrotuneAuthenticatedUser;
use crate::api::common::utils::get_content_type_for_format;
use crate::api::transcode_cache::{transcode_cache_is_complete, transcode_with_cache};
use crate::api::transcoding::{transcode_with_offset, ReplayGainInfo, TranscodeConfig};
use crate::api::users::user_has_song_access;
use crate::api::AppState;
use crate::db::{models::SongWithFolder, repo};
use crate::error::{Error, Result};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::Response,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_util::io::ReaderStream;
use ts_rs::TS;

#[derive(Deserialize)]
pub struct StreamParams {
    id: String,
    #[serde(rename = "maxBitRate")]
    max_bit_rate: Option<u32>,
    format: Option<String>,
    /// Seconds into the track to start a transcoded stream; fractional values
    /// allow millisecond-precise resumes.
    #[serde(rename = "timeOffset")]
    time_offset: Option<f64>,
    /// Seek mode: "accurate" for sample-accurate seeking (slower), "coarse" for fast seeking
    #[serde(rename = "seekMode")]
    seek_mode: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct TranscodeCacheStatusResponse {
    pub complete: bool,
}

/// The song and its resolved file. Libraries can share relative paths, so only
/// the song's own library is searched.
async fn song_file(
    state: &AppState,
    user: &FerrotuneAuthenticatedUser,
    song_id: &str,
) -> Result<(SongWithFolder, PathBuf)> {
    let database = &state.database;
    let Some(song) =
        repo::browse::accessible_song_with_folder(database, user.user_id, song_id).await?
    else {
        let exists = repo::browse::get_song_by_id(database, song_id)
            .await?
            .is_some();
        if exists && !user_has_song_access(database, user.user_id, song_id).await? {
            return Err(Error::Forbidden(format!(
                "You do not have access to song {song_id}"
            )));
        }
        return Err(Error::NotFound(format!("Song {song_id} not found")));
    };

    let missing = || Error::NotFound(format!("File not found: {}", song.file_path));
    let folder = PathBuf::from(song.folder_path.as_ref().ok_or_else(missing)?);
    let path = tokio::fs::canonicalize(folder.join(&song.file_path))
        .await
        .map_err(|_| missing())?;
    if !is_in_folder(&path, &folder).await && !is_in_any_library(state, &path).await? {
        tracing::warn!(
            "Song file outside the music folders: requested {}, resolved to {}",
            song.file_path,
            path.display()
        );
        return Err(missing());
    }
    Ok((song, path))
}

async fn is_in_folder(canonical_path: &Path, folder: &Path) -> bool {
    tokio::fs::canonicalize(folder)
        .await
        .is_ok_and(|folder| canonical_path.starts_with(folder))
}

/// Libraries may link to files in each other.
async fn is_in_any_library(state: &AppState, canonical_path: &Path) -> Result<bool> {
    for folder in repo::users::get_music_folders(&state.database).await? {
        if is_in_folder(canonical_path, Path::new(&folder.path)).await {
            return Ok(true);
        }
    }
    Ok(false)
}

pub async fn stream(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(params): Query<StreamParams>,
) -> Result<Response> {
    let started_at = Instant::now();
    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    let (song, canonical_path) = song_file(&state, &user, &params.id).await?;

    // Check if transcoding is requested (format conversion or bitrate limit or time offset)
    let needs_transcoding =
        params.format.is_some() || params.max_bit_rate.is_some() || params.time_offset.is_some();

    tracing::info!(
        song_id = %params.id,
        user_id = user.user_id,
        file_format = %song.file_format,
        requested_format = params.format.as_deref().unwrap_or("original"),
        max_bit_rate = params.max_bit_rate,
        time_offset_seconds = params.time_offset.unwrap_or(0.0),
        range = range_header.as_deref().unwrap_or(""),
        transcoding = needs_transcoding,
        "Media stream request"
    );

    if needs_transcoding {
        // Determine target format and bitrate
        let target_format = params.format.as_deref().unwrap_or("opus");
        let target_bitrate = params.max_bit_rate.unwrap_or(128) * 1000; // Convert kbps to bps
        let time_offset_seconds = params
            .time_offset
            .filter(|offset| offset.is_finite())
            .unwrap_or(0.0)
            .max(0.0);

        // For now we only support Opus transcoding
        if target_format != "opus" && target_format != "ogg" {
            tracing::debug!(
                "Requested format {} not supported for transcoding, serving original",
                target_format
            );
            // Fall through to serve original file
        } else {
            // Use transcoding with offset
            let config = TranscodeConfig {
                song_id: params.id.clone(),
                bitrate: target_bitrate,
                sample_rate: 48000,
                channels: 2, // Default stereo
            };

            // Build ReplayGain info from song data
            let replaygain_info = ReplayGainInfo {
                track_gain: song
                    .computed_replaygain_track_gain
                    .or(song.original_replaygain_track_gain),
                track_peak: song
                    .computed_replaygain_track_peak
                    .or(song.original_replaygain_track_peak),
            };

            let response = if time_offset_seconds > 0.0 {
                transcode_with_offset(
                    &canonical_path,
                    &config,
                    time_offset_seconds,
                    replaygain_info,
                    params.seek_mode.as_deref().unwrap_or("coarse") == "accurate",
                )
                .await
            } else {
                transcode_with_cache(
                    &state.config.cache,
                    &headers,
                    &canonical_path,
                    &config,
                    0.0,
                    replaygain_info,
                    false,
                )
                .await
            };
            log_media_stream_result(
                &params.id,
                user.user_id,
                "transcoded",
                range_header.as_deref(),
                started_at,
                &response,
            );
            return response;
        }
    }

    // Open file (no transcoding needed)
    let file = File::open(&canonical_path).await?;
    let file_size = file.metadata().await?.len();

    // Determine content type
    let content_type = get_content_type_for_format(&song.file_format);

    // Handle range requests (for seeking)
    if let Some(range_header) = headers.get(header::RANGE) {
        if let Ok(range_str) = range_header.to_str() {
            if let Some(range) = parse_range(range_str, file_size) {
                let response = serve_range(file, range, file_size, content_type).await;
                log_media_stream_result(
                    &params.id,
                    user.user_id,
                    "direct",
                    Some(range_str),
                    started_at,
                    &response,
                );
                return response;
            }
        }
    }

    // Serve entire file
    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);

    let response = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, file_size)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(body)
        .unwrap();
    tracing::info!(
        song_id = %params.id,
        user_id = user.user_id,
        stream_kind = "direct",
        status = response.status().as_u16(),
        bytes = file_size,
        range = "",
        elapsed_ms = started_at.elapsed().as_millis(),
        "Media stream response"
    );
    Ok(response)
}

pub async fn transcode_cache_status(
    user: FerrotuneAuthenticatedUser,
    State(state): State<Arc<AppState>>,
    Query(params): Query<StreamParams>,
) -> Result<TranscodeCacheStatusResponse> {
    let (song, canonical_path) = song_file(&state, &user, &params.id).await?;

    let config = TranscodeConfig {
        song_id: params.id,
        bitrate: params.max_bit_rate.unwrap_or(128) * 1000,
        sample_rate: 48000,
        channels: 2,
    };
    let replaygain_info = ReplayGainInfo {
        track_gain: song
            .computed_replaygain_track_gain
            .or(song.original_replaygain_track_gain),
        track_peak: song
            .computed_replaygain_track_peak
            .or(song.original_replaygain_track_peak),
    };
    let complete = transcode_cache_is_complete(
        &state.config.cache,
        &canonical_path,
        &config,
        &replaygain_info,
    )
    .await?;

    Ok(TranscodeCacheStatusResponse { complete })
}

fn log_media_stream_result(
    song_id: &str,
    user_id: i64,
    stream_kind: &str,
    range_header: Option<&str>,
    started_at: Instant,
    response: &Result<Response>,
) {
    match response {
        Ok(response) => tracing::info!(
            song_id = %song_id,
            user_id,
            stream_kind,
            status = response.status().as_u16(),
            bytes = response_content_length(response),
            range = range_header.unwrap_or(""),
            elapsed_ms = started_at.elapsed().as_millis(),
            "Media stream response"
        ),
        Err(error) => tracing::warn!(
            song_id = %song_id,
            user_id,
            stream_kind,
            range = range_header.unwrap_or(""),
            elapsed_ms = started_at.elapsed().as_millis(),
            error = %error,
            "Media stream failed"
        ),
    }
}

fn response_content_length(response: &Response) -> Option<u64> {
    response
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
}

#[derive(Debug)]
struct Range {
    start: u64,
    end: u64,
}

fn parse_range(range_header: &str, file_size: u64) -> Option<Range> {
    // Parse "bytes=start-end" format
    let range_str = range_header.strip_prefix("bytes=")?;

    let parts: Vec<&str> = range_str.split('-').collect();
    if parts.len() != 2 {
        return None;
    }

    let start = if parts[0].is_empty() {
        // Suffix range (e.g., "-500" means last 500 bytes)
        let suffix_len: u64 = parts[1].parse().ok()?;
        file_size.saturating_sub(suffix_len)
    } else {
        parts[0].parse().ok()?
    };

    let end = if parts[1].is_empty() {
        file_size - 1
    } else {
        parts[1].parse::<u64>().ok()?.min(file_size - 1)
    };

    if start > end || start >= file_size {
        return None;
    }

    Some(Range { start, end })
}

async fn serve_range(
    mut file: File,
    range: Range,
    file_size: u64,
    content_type: &str,
) -> Result<Response> {
    // Seek to start position
    file.seek(std::io::SeekFrom::Start(range.start)).await?;

    // Create a limited reader for the range
    let length = range.end - range.start + 1;
    let limited = file.take(length);
    let stream = ReaderStream::new(limited);
    let body = Body::from_stream(stream);

    let content_range = format!("bytes {}-{}/{}", range.start, range.end, file_size);

    Ok(Response::builder()
        .status(StatusCode::PARTIAL_CONTENT)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_LENGTH, length)
        .header(header::CONTENT_RANGE, content_range)
        .header(header::ACCEPT_RANGES, "bytes")
        .body(body)
        .unwrap())
}

// Download endpoint (same as stream but with attachment disposition)
pub async fn download(
    user: FerrotuneAuthenticatedUser,
    state: State<Arc<AppState>>,
    headers: HeaderMap,
    params: Query<StreamParams>,
) -> Result<Response> {
    let mut response = stream(user, state, headers, params).await?;

    // Add Content-Disposition header for download
    response
        .headers_mut()
        .insert(header::CONTENT_DISPOSITION, "attachment".parse().unwrap());

    Ok(response)
}

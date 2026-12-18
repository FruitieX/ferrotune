//! Inventory only known derived media. Never interpret sidecar values as paths.
use super::{cache_for_config, read_cache_metadata_sync, TranscodeCache};
use crate::{
    api::{auth::FerrotuneAuthenticatedUser, users::require_admin, AppState},
    error::{Error, FerrotuneApiResult, Result},
};
use axum::{
    extract::{Path as Param, State},
    Json,
};
use serde::Serialize;
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
    time::Instant,
};

#[derive(Default, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct CacheUsage {
    kind: String,
    #[ts(type = "number")]
    bytes: u64,
    #[ts(type = "number")]
    limit_bytes: u64,
    files: u32,
    protected: u32,
    removed: u32,
    failures: u32,
}

struct Candidate {
    key: String,
    path: PathBuf,
    size: u64,
    accessed: u64,
}

fn regular_size(path: &Path) -> Option<u64> {
    let meta = fs::symlink_metadata(path).ok()?;
    meta.is_file().then_some(meta.len())
}

fn inventory(root: &Path, transcodes: bool, usage: &mut CacheUsage) -> Result<Vec<Candidate>> {
    let mut files = Vec::new();
    match fs::symlink_metadata(root) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(files),
        Ok(meta) if !meta.is_dir() => {
            return Err(Error::Internal("Invalid cache directory".into()))
        }
        Err(err) => return Err(err.into()),
        _ => {}
    }
    let extension = if transcodes { "ogg" } else { "jpg" };
    for file in fs::read_dir(root)? {
        let path = file?.path();
        if path.extension().and_then(|s| s.to_str()) != Some(extension) {
            continue;
        }
        let Some(key) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let Some(size) = regular_size(&path) else {
            continue;
        };
        let accessed = if transcodes {
            let sidecar = path.with_extension("json");
            if !matches!(regular_size(&sidecar), Some(1..=4096)) {
                continue;
            }
            let Some(meta) = read_cache_metadata_sync(&sidecar) else {
                continue;
            };
            if meta.key != key {
                continue;
            }
            if !meta.complete || size != meta.size {
                usage.protected += 1;
                usage.files += 1;
                usage.bytes += size;
                continue;
            }
            meta.last_access_unix_seconds
        } else {
            0
        };
        usage.files += 1;
        usage.bytes += size;
        files.push(Candidate {
            key: key.to_owned(),
            path,
            size,
            accessed,
        });
    }
    Ok(files)
}

impl TranscodeCache {
    // At most one background scan per minute. Opening a stream never waits for a directory walk.
    pub(super) fn schedule_cleanup(self: &Arc<Self>) {
        if self.max_bytes == 0 {
            return;
        }
        let Ok(mut last) = self.last_cleanup.try_lock() else {
            return;
        };
        if last.is_some_and(|t| t.elapsed().as_secs() < 60) {
            return;
        }
        let Ok(permit) = self.maintenance.clone().try_lock_owned() else {
            return;
        };
        *last = Some(Instant::now());
        let cache = self.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            if let Err(error) = cache.manage(None, Some(cache.max_bytes)) {
                tracing::warn!(%error, "Transcode cache maintenance failed");
            }
        });
    }

    /// None inventories, zero clears eligible entries, a positive target trims oldest first.
    pub(super) fn manage(&self, artwork: Option<&Path>, target: Option<u64>) -> Result<CacheUsage> {
        let transcodes = artwork.is_none();
        let mut usage = CacheUsage {
            kind: if transcodes { "transcodes" } else { "artwork" }.into(),
            limit_bytes: if transcodes { self.max_bytes } else { 0 },
            ..Default::default()
        };
        let mut files = inventory(artwork.unwrap_or(&self.root), transcodes, &mut usage)?;
        if let Some(limit) = target {
            if limit > 0 && usage.bytes <= limit {
                return Ok(usage);
            }
            if limit > 0 {
                files.sort_by_key(|file| file.accessed);
            }
        }
        for file in files {
            if target.is_some_and(|limit| limit > 0 && usage.bytes <= limit) {
                break;
            }
            // Lock only around this entry. An Arc also protects a request between
            // lookup and opening its first reader, including an unpolled response.
            let mut entries = transcodes.then(|| self.entries.blocking_lock());
            if entries
                .as_ref()
                .and_then(|map| map.get(&file.key))
                .is_some_and(|entry| entry.is_active() || Arc::strong_count(entry) > 1)
            {
                usage.protected += 1;
                continue;
            }
            if !target.is_some_and(|limit| usage.bytes > limit || limit == 0) {
                continue;
            }
            if regular_size(&file.path) != Some(file.size) || fs::remove_file(&file.path).is_err() {
                usage.failures += 1;
                continue;
            }
            if let Some(entries) = entries.as_mut() {
                entries.remove(&file.key);
                if let Err(err) = fs::remove_file(file.path.with_extension("json")) {
                    if err.kind() != io::ErrorKind::NotFound {
                        usage.failures += 1;
                    }
                }
            }
            usage.bytes -= file.size;
            usage.files -= 1;
            usage.removed += 1;
        }
        Ok(usage)
    }
}

async fn inspect(
    state: Arc<AppState>,
    clear: Option<String>,
) -> FerrotuneApiResult<Json<Vec<CacheUsage>>> {
    let cache = cache_for_config(&state.config.cache);
    let covers = state.config.cache.path.join("cover-display");
    let permit = cache.maintenance.clone().lock_owned().await;
    let rows = tokio::task::spawn_blocking(move || -> Result<_> {
        let _permit = permit;
        Ok(vec![
            cache.manage(None, (clear.as_deref() == Some("transcodes")).then_some(0))?,
            cache.manage(
                Some(&covers),
                (clear.as_deref() == Some("artwork")).then_some(0),
            )?,
        ])
    })
    .await
    .map_err(|e| Error::Internal(e.to_string()))??;
    Ok(Json(rows))
}

pub async fn usage(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
) -> FerrotuneApiResult<Json<Vec<CacheUsage>>> {
    require_admin(&user)?;
    inspect(state, None).await
}

pub async fn clear(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Param(kind): Param<String>,
) -> FerrotuneApiResult<Json<Vec<CacheUsage>>> {
    require_admin(&user)?;
    if !matches!(kind.as_str(), "transcodes" | "artwork") {
        return Err(Error::InvalidRequest("Unknown cache".into()).into());
    }
    inspect(state, Some(kind)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::transcode_cache::TranscodeCacheKey;

    #[tokio::test]
    async fn clear_respects_active_requests_and_never_uses_sidecar_paths() {
        let root = std::env::temp_dir().join(format!("ferrotune-cache-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let cache = Arc::new(TranscodeCache::new(root.clone(), 100));
        let key = "a".repeat(64);
        let invalid = "b".repeat(64);
        let partial = "c".repeat(64);
        for (stem, stored, complete) in [
            (&key, key.as_str(), true),
            (&invalid, "../unrelated", true),
            (&partial, partial.as_str(), false),
        ] {
            fs::write(root.join(format!("{stem}.ogg")), b"file").unwrap();
            fs::write(
                root.join(format!("{stem}.json")),
                serde_json::json!({
                    "key":stored,"size":4,"complete":complete,"last_access_unix_seconds":1
                })
                .to_string(),
            )
            .unwrap();
        }
        let held = cache
            .get_or_create_entry(TranscodeCacheKey {
                cache_key: key.clone(),
                ogg_serial: 1,
            })
            .await
            .unwrap();
        let clear = || {
            let cache = cache.clone();
            tokio::task::spawn_blocking(move || cache.manage(None, Some(0)).unwrap())
        };
        let report = clear().await.unwrap();
        assert_eq!((report.protected, report.removed, report.bytes), (2, 0, 8));
        drop(held);
        let report = clear().await.unwrap();
        assert_eq!((report.protected, report.removed, report.bytes), (1, 1, 4));
        assert!(root.join(format!("{invalid}.ogg")).exists());
        assert!(root.join(format!("{partial}.ogg")).exists());
        assert!(!root.join(format!("{key}.json")).exists());
        fs::remove_dir_all(root).unwrap();
    }
}

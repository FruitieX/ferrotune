//! Visible playlists, paged song views, membership and recents.
use super::*;

pub(super) async fn visible_playlists(
    database: &Database,
    user: &FerrotuneAuthenticatedUser,
) -> crate::error::Result<Vec<PlaylistInFolder>> {
    Ok(
        playlists_repo::list_visible_playlists_for_user(database, user.user_id)
            .await?
            .into_iter()
            .map(|playlist| PlaylistInFolder {
                cover_art: (playlist.song_count > 0).then(|| playlist.id.clone()),
                id: playlist.id,
                name: playlist.name,
                comment: playlist.comment,
                folder_id: playlist.folder_id,
                owner: playlist.owner_name.unwrap_or_else(|| user.username.clone()),
                public: playlist.is_public,
                position: playlist.position,
                song_count: playlist.song_count,
                duration: playlist.duration,
                shared_with_me: playlist.shared_with_me,
                can_edit: playlist.can_edit,
                created: format_datetime_iso(playlist.created_at.with_timezone(&Utc)),
                changed: format_datetime_iso(playlist.updated_at.with_timezone(&Utc)),
            })
            .collect(),
    )
}

/// Query for `GET /api/playlists/browse`.
#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistBrowseQuery {
    /// Folder level to list; omitted lists the root level.
    pub folder_id: Option<String>,
    /// List playlists from every folder (and no folders) instead of one level.
    #[serde(default)]
    pub recursive: bool,
    /// Case-insensitive substring match on names (playlists also match their
    /// comment and owner).
    pub filter: Option<String>,
    /// A [`PlaylistsSortField`]; name by default
    pub sort: Option<String>,
    /// asc (default) or desc
    pub sort_dir: Option<String>,
}

/// A playlist or smart playlist in a browse listing; exactly one is set.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistBrowseItem {
    pub playlist: Option<PlaylistInFolder>,
    pub smart_playlist: Option<crate::api::smart_playlists::SmartPlaylistInfo>,
}

/// One folder level of the playlist browser, filtered and sorted server-side:
/// subfolders (by position, then name) and the playlists and smart playlists
/// mixed in the requested order.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistBrowseResponse {
    pub folders: Vec<PlaylistFolderResponse>,
    pub items: Vec<PlaylistBrowseItem>,
}

/// Sort key for a browse item: (name, song count, duration, created).
struct BrowseSortKey {
    name: String,
    song_count: i64,
    duration: i64,
    created: String,
}

impl PlaylistBrowseItem {
    fn playlist(playlist: PlaylistInFolder) -> Self {
        Self {
            playlist: Some(playlist),
            smart_playlist: None,
        }
    }

    fn smart(smart_playlist: crate::api::smart_playlists::SmartPlaylistInfo) -> Self {
        Self {
            playlist: None,
            smart_playlist: Some(smart_playlist),
        }
    }

    fn sort_key(&self) -> BrowseSortKey {
        if let Some(playlist) = &self.playlist {
            return BrowseSortKey {
                name: playlist.name.to_lowercase(),
                song_count: playlist.song_count,
                duration: playlist.duration,
                created: playlist.created.clone(),
            };
        }
        let smart = self
            .smart_playlist
            .as_ref()
            .expect("browse items hold a playlist or a smart playlist");
        BrowseSortKey {
            name: smart.name.to_lowercase(),
            song_count: smart.song_count.unwrap_or(0),
            duration: 0,
            created: format_datetime_iso(smart.created_at),
        }
    }
}

fn sort_browse_items(
    items: Vec<PlaylistBrowseItem>,
    sort: Option<&str>,
    descending: bool,
) -> Vec<PlaylistBrowseItem> {
    let mut keyed: Vec<(BrowseSortKey, PlaylistBrowseItem)> = items
        .into_iter()
        .map(|item| (item.sort_key(), item))
        .collect();
    keyed.sort_by(|(a, _), (b, _)| {
        let primary = match PlaylistsSortField::parse(sort) {
            Some(PlaylistsSortField::SongCount) => a.song_count.cmp(&b.song_count),
            Some(PlaylistsSortField::Duration) => a.duration.cmp(&b.duration),
            Some(PlaylistsSortField::DateAdded) => a.created.cmp(&b.created),
            Some(PlaylistsSortField::Name) | None => a.name.cmp(&b.name),
        };
        let primary = if descending {
            primary.reverse()
        } else {
            primary
        };
        primary.then_with(|| a.name.cmp(&b.name))
    });
    keyed.into_iter().map(|(_, item)| item).collect()
}

fn contains_folded(value: Option<&str>, needle: &str) -> bool {
    value.is_some_and(|value| value.to_lowercase().contains(needle))
}

/// GET /api/playlists/browse — one level of the playlist browser (or every
/// playlist with `recursive`), filtered and sorted on the server.
pub async fn browse_playlists(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    axum::extract::Query(query): axum::extract::Query<PlaylistBrowseQuery>,
) -> FerrotuneApiResult<Json<PlaylistBrowseResponse>> {
    let needle = query
        .filter
        .as_deref()
        .map(str::trim)
        .filter(|filter| !filter.is_empty())
        .map(str::to_lowercase);
    let folder_id = query.folder_id.as_deref().filter(|id| !id.is_empty());
    let in_level = |item_folder: Option<&str>| query.recursive || item_folder == folder_id;

    let mut folders: Vec<PlaylistFolderResponse> = if query.recursive {
        Vec::new()
    } else {
        playlists_repo::list_playlist_folders_for_user(&state.database, user.user_id)
            .await?
            .into_iter()
            .filter(|folder| folder.parent_id.as_deref() == folder_id)
            .filter(|folder| {
                needle
                    .as_deref()
                    .is_none_or(|needle| contains_folded(Some(&folder.name), needle))
            })
            .map(|folder| PlaylistFolderResponse {
                id: folder.id,
                name: folder.name,
                parent_id: folder.parent_id,
                position: folder.position,
                created_at: format_datetime_iso(folder.created_at.with_timezone(&Utc)),
                has_cover_art: folder.has_cover_art,
            })
            .collect()
    };
    folders.sort_by(|a, b| {
        a.position
            .cmp(&b.position)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    let playlists = visible_playlists(&state.database, &user)
        .await?
        .into_iter()
        .filter(|playlist| in_level(playlist.folder_id.as_deref()))
        .filter(|playlist| {
            needle.as_deref().is_none_or(|needle| {
                contains_folded(Some(&playlist.name), needle)
                    || contains_folded(playlist.comment.as_deref(), needle)
                    || contains_folded(Some(&playlist.owner), needle)
            })
        })
        .map(PlaylistBrowseItem::playlist);
    let smart_playlists =
        crate::api::smart_playlists::visible_smart_playlist_infos(&state.database, user.user_id)
            .await?
            .into_iter()
            .filter(|smart| in_level(smart.folder_id.as_deref()))
            .filter(|smart| {
                needle.as_deref().is_none_or(|needle| {
                    contains_folded(Some(&smart.name), needle)
                        || contains_folded(smart.comment.as_deref(), needle)
                })
            })
            .map(PlaylistBrowseItem::smart);

    let descending = query.sort_dir.as_deref() == Some("desc");
    let items = sort_browse_items(
        playlists.chain(smart_playlists).collect(),
        query.sort.as_deref(),
        descending,
    );

    Ok(Json(PlaylistBrowseResponse { folders, items }))
}

/// Missing entry data in the response
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct MissingEntryDataResponse {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration: Option<i32>,
    pub raw: String,
}

// ============================================================================
// Paginated Playlist Songs Endpoint (unified songs + missing entries)
// ============================================================================

/// Query parameters for paginated playlist songs
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GetPlaylistSongsParams {
    /// Offset for pagination (number of entries to skip)
    #[serde(default)]
    pub offset: Option<u32>,
    /// Number of entries to return (for pagination)
    #[serde(default)]
    pub count: Option<u32>,
    /// Sort field: custom, name, artist, album, year, dateAdded, addedToPlaylist, duration,
    /// genre, bitRate, format, starred, rating, listeningTime, likes, playCount,
    /// playStarts, lastPlayed, recentPlays, recentListeningTime (the last 30 days)
    #[serde(default)]
    pub sort: Option<String>,
    /// Sort direction: asc or desc
    #[serde(default)]
    pub sort_dir: Option<String>,
    /// Filter text to match against song title, artist, album
    #[serde(default)]
    pub filter: Option<String>,
    /// Filter by entry type: "song", "missing", or omit for both
    #[serde(default)]
    pub entry_type: Option<String>,
    /// Include inline cover art thumbnails (small or medium)
    #[serde(flatten)]
    pub inline_images: InlineImagesParam,
}

/// A unified playlist entry - either a song or a missing entry
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistSongEntry {
    /// Unique identifier for this playlist entry (stable across reordering)
    pub entry_id: String,
    /// Position in the playlist (0-indexed, from original playlist order)
    pub position: i32,
    /// Type of entry: "song" or "missing"
    pub entry_type: String,
    /// When the entry was added to the playlist (ISO 8601 format)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added_to_playlist: Option<String>,
    /// Index among songs only (excluding missing entries) in the current filtered/sorted view.
    /// This maps directly to the queue index when playing from this playlist.
    /// Only present for song entries, not for missing entries.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song_index: Option<i32>,
    /// Song data (only present if entry_type is "song")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub song: Option<crate::api::common::models::SongResponse>,
    /// Missing entry data (only present if entry_type is "missing")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub missing: Option<MissingEntryDataResponse>,
}

/// Response for paginated playlist songs
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistSongsResponse {
    /// Playlist metadata
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub owner: String,
    pub public: bool,
    /// Total entries in playlist (songs + missing)
    #[ts(type = "number")]
    pub total_entries: i64,
    /// Total matched songs
    #[ts(type = "number")]
    pub matched_count: i64,
    /// Total missing entries
    #[ts(type = "number")]
    pub missing_count: i64,
    /// Total duration of matched songs in seconds
    #[ts(type = "number")]
    pub duration: i64,
    /// Total count after filtering (before pagination)
    #[ts(type = "number")]
    pub filtered_count: i64,
    /// Created timestamp
    pub created: String,
    /// Last changed timestamp
    pub changed: String,
    /// Cover art ID
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover_art: Option<String>,
    /// Whether this playlist was shared with the current user
    #[serde(default)]
    pub shared_with_me: bool,
    /// Whether the current user can edit this playlist
    #[serde(default)]
    pub can_edit: bool,
    /// Entries in the requested page (interleaved songs and missing entries)
    pub entries: Vec<PlaylistSongEntry>,
}

/// Get paginated playlist songs with interleaved missing entries.
///
/// This endpoint replaces both `getPlaylist` (for songs) and `get_playlist_entries`
/// (for missing entries) with a single endpoint that returns both interleaved.
///
/// The entries are returned in their original playlist positions, which is important
/// for queue materialization to correctly map display indices to playback indices.
pub async fn get_playlist_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Path(playlist_id): Path<String>,
    axum::extract::Query(params): axum::extract::Query<GetPlaylistSongsParams>,
) -> FerrotuneApiResult<Json<PlaylistSongsResponse>> {
    use crate::api::common::browse::song_to_response_with_stats;
    use crate::api::common::playlist_access::get_playlist_access;
    use crate::db::models::MissingEntryData;

    // Get playlist metadata
    let playlist =
        crate::db::repo::playlist_entries::get_playlist_by_id(&state.database, &playlist_id)
            .await?
            .ok_or_else(|| Error::NotFound("Playlist not found".to_string()))?;

    // Check access using shared helper
    let access = get_playlist_access(
        &state.database,
        user.user_id,
        playlist.owner_id,
        &playlist_id,
        playlist.is_public,
    )
    .await?;

    if !access.can_read {
        return Err(Error::Forbidden("Not authorized to access this playlist".to_string()).into());
    }

    use crate::db::repo::playlists::{PlaylistEntryPageOptions, PlaylistEntryTypeFilter};

    let sort = playlist_entry_sort(params.sort.as_deref(), user.user_id)?;
    let descending = match params.sort_dir.as_deref().unwrap_or("asc") {
        "asc" => false,
        "desc" => true,
        value => {
            return Err(Error::InvalidRequest(format!(
                "unsupported playlist sort direction: {value}"
            ))
            .into())
        }
    };
    let entry_type = match params.entry_type.as_deref() {
        None => PlaylistEntryTypeFilter::Any,
        Some("song") => PlaylistEntryTypeFilter::Song,
        Some("missing") => PlaylistEntryTypeFilter::Missing,
        Some("notfound" | "notFound") => PlaylistEntryTypeFilter::NotFound,
        Some(value) => {
            return Err(
                Error::InvalidRequest(format!("unsupported playlist entry type: {value}")).into(),
            )
        }
    };
    const MAX_PAGE_SIZE: u32 = 500;
    let count = params.count.unwrap_or(50);
    if count == 0 || count > MAX_PAGE_SIZE {
        return Err(
            Error::InvalidRequest(format!("count must be between 1 and {MAX_PAGE_SIZE}")).into(),
        );
    }
    let page_options = PlaylistEntryPageOptions {
        offset: params.offset.unwrap_or(0) as u64,
        limit: count as u64,
        sort,
        descending,
        search_tokens: params
            .filter
            .as_deref()
            .map(crate::api::common::search::parse_search_tokens)
            .unwrap_or_default(),
        entry_type,
    };
    let (totals, page) = tokio::try_join!(
        crate::db::repo::playlists::playlist_entry_totals(&state.database, &playlist_id),
        crate::db::repo::playlists::page_playlist_entries(
            &state.database,
            &playlist_id,
            &page_options,
        ),
    )?;
    let song_ids: Vec<String> = page
        .entries
        .iter()
        .filter_map(|entry| entry.song_id.clone())
        .collect();
    let songs = crate::db::repo::browse::get_songs_by_ids_with_library_status(
        &state.database,
        &song_ids,
        user.user_id,
    )
    .await?;
    let song_map: std::collections::HashMap<String, crate::db::models::SongWithLibraryStatus> =
        songs
            .into_iter()
            .map(|song| (song.id.clone(), song))
            .collect();

    // Build unified entry list with position info
    #[derive(Clone)]
    #[allow(clippy::large_enum_variant)]
    enum EntryData {
        Song {
            position: i64,
            song: crate::db::models::Song,
            missing_data: Option<MissingEntryData>,
            added_at: Option<String>,
            entry_id: String,
        },
        Missing {
            position: i64,
            data: MissingEntryData,
            added_at: Option<String>,
            entry_id: String,
        },
        /// A song from a disabled library - we have full song data but it can't be played
        DisabledLibrary {
            position: i64,
            song: crate::db::models::Song,
            missing_data: Option<MissingEntryData>,
            added_at: Option<String>,
            entry_id: String,
        },
        /// A song that has a song_id but the song is truly not found (deleted from DB)
        NotFound {
            position: i64,
            missing_data: Option<MissingEntryData>,
            added_at: Option<String>,
            entry_id: String,
        },
    }

    let unified_entries: Vec<EntryData> = page
        .entries
        .into_iter()
        .filter_map(
            |crate::db::repo::playlists::PlaylistEntryFullRow {
                 position,
                 song_id,
                 missing_entry_data: missing_json,
                 missing_search_text: _missing_search_text,
                 added_at,
                 entry_id,
             }| {
                // Parse missing data if present
                let missing_data = missing_json
                    .as_ref()
                    .and_then(|json| serde_json::from_str::<MissingEntryData>(json).ok());
                let added_at = Some(format_datetime_iso(added_at));

                // Generate a fallback entry_id if missing (for legacy entries)
                let entry_id = entry_id.unwrap_or_else(|| format!("legacy-{}", position));

                if let Some(sid) = song_id {
                    // Try to find the song in the map
                    if let Some(song_with_status) = song_map.get(&sid) {
                        let song = song_with_status.clone().into_song();
                        if song_with_status.library_enabled {
                            // Song from enabled library - playable
                            Some(EntryData::Song {
                                position,
                                song,
                                missing_data,
                                added_at: added_at.clone(),
                                entry_id,
                            })
                        } else {
                            // Song from disabled library - show metadata but not playable
                            Some(EntryData::DisabledLibrary {
                                position,
                                song,
                                missing_data,
                                added_at: added_at.clone(),
                                entry_id,
                            })
                        }
                    } else {
                        // Song ID exists but song not found in DB at all (truly deleted)
                        Some(EntryData::NotFound {
                            position,
                            missing_data,
                            added_at,
                            entry_id,
                        })
                    }
                } else {
                    missing_data.map(|data| EntryData::Missing {
                        position,
                        data,
                        added_at,
                        entry_id,
                    })
                }
            },
        )
        .collect();
    let mut song_idx = i32::try_from(page.leading_song_count)
        .map_err(|_| Error::Internal("playlist song index exceeds supported range".to_string()))?;
    let page_entries: Vec<_> = unified_entries
        .into_iter()
        .map(|entry| {
            let idx = match &entry {
                EntryData::Song { .. } => {
                    let current = song_idx;
                    song_idx += 1;
                    Some(current)
                }
                EntryData::Missing { .. }
                | EntryData::NotFound { .. }
                | EntryData::DisabledLibrary { .. } => None,
            };
            (entry, idx)
        })
        .collect();
    let inline_size = params.inline_images.get_size();

    // Get inline thumbnails if requested
    let thumbnails = if let Some(size) = inline_size {
        // Collect (song_id, album_id) pairs for songs in this page
        let song_thumbnail_data: Vec<(String, Option<String>)> = page_entries
            .iter()
            .filter_map(|(entry, _)| match entry {
                EntryData::Song { song, .. } | EntryData::DisabledLibrary { song, .. } => {
                    Some((song.id.clone(), song.album_id.clone()))
                }
                EntryData::Missing { .. } | EntryData::NotFound { .. } => None,
            })
            .collect();
        get_song_thumbnails_base64(&state.database, &song_thumbnail_data, size).await
    } else {
        std::collections::HashMap::new()
    };

    // Get starred status and ratings for songs in this page
    let page_song_ids: Vec<String> = page_entries
        .iter()
        .filter_map(|(entry, _)| match entry {
            EntryData::Song { song, .. } | EntryData::DisabledLibrary { song, .. } => {
                Some(song.id.clone())
            }
            EntryData::Missing { .. } | EntryData::NotFound { .. } => None,
        })
        .collect();
    let starred_map = get_starred_map(
        &state.database,
        user.user_id,
        ItemType::Song,
        &page_song_ids,
    )
    .await
    .unwrap_or_default();
    let ratings_map = get_ratings_map(
        &state.database,
        user.user_id,
        ItemType::Song,
        &page_song_ids,
    )
    .await
    .unwrap_or_default();

    // Convert to response format
    let entries: Vec<PlaylistSongEntry> = page_entries
        .into_iter()
        .map(|(entry, song_index)| match entry {
            EntryData::Song {
                position,
                song,
                missing_data,
                added_at,
                entry_id,
            } => {
                let cover_art_data = thumbnails.get(&song.id).cloned();
                let starred = starred_map.get(&song.id).cloned();
                let user_rating = ratings_map.get(&song.id).copied();
                let play_stats = SongPlayStats {
                    play_count: song.play_count,
                    last_played: song.last_played.map(format_datetime_iso),
                };
                PlaylistSongEntry {
                    entry_id,
                    position: position as i32,
                    entry_type: "song".to_string(),
                    added_to_playlist: added_at,
                    song_index,
                    song: Some(song_to_response_with_stats(
                        song,
                        None,
                        starred,
                        user_rating,
                        Some(play_stats),
                        None,
                        cover_art_data,
                    )),
                    missing: missing_data.map(|data| MissingEntryDataResponse {
                        title: data.title,
                        artist: data.artist,
                        album: data.album,
                        duration: data.duration,
                        raw: data.raw,
                    }),
                }
            }
            EntryData::Missing {
                position,
                data,
                added_at,
                entry_id,
            } => PlaylistSongEntry {
                entry_id,
                position: position as i32,
                entry_type: "missing".to_string(),
                added_to_playlist: added_at,
                song_index: None,
                song: None,
                missing: Some(MissingEntryDataResponse {
                    title: data.title,
                    artist: data.artist,
                    album: data.album,
                    duration: data.duration,
                    raw: data.raw,
                }),
            },
            EntryData::NotFound {
                position,
                missing_data,
                added_at,
                entry_id,
            } => {
                // NotFound entries are songs that were deleted from the database entirely
                PlaylistSongEntry {
                    entry_id,
                    position: position as i32,
                    entry_type: "notFound".to_string(),
                    added_to_playlist: added_at,
                    song_index: None,
                    song: None,
                    missing: missing_data.map(|data| MissingEntryDataResponse {
                        title: data.title,
                        artist: data.artist,
                        album: data.album,
                        duration: data.duration,
                        raw: data.raw,
                    }),
                }
            }
            EntryData::DisabledLibrary {
                position,
                song,
                missing_data,
                added_at,
                entry_id,
            } => {
                // DisabledLibrary entries have full song data but library is disabled
                // We return the song data so the UI can show title/artist/album
                let cover_art_data = thumbnails.get(&song.id).cloned();
                let starred = starred_map.get(&song.id).cloned();
                let user_rating = ratings_map.get(&song.id).copied();
                let play_stats = SongPlayStats {
                    play_count: song.play_count,
                    last_played: song.last_played.map(format_datetime_iso),
                };
                PlaylistSongEntry {
                    entry_id,
                    position: position as i32,
                    entry_type: "notFound".to_string(), // UI treats as not found but has song data
                    added_to_playlist: added_at,
                    song_index: None,
                    song: Some(song_to_response_with_stats(
                        song,
                        None,
                        starred,
                        user_rating,
                        Some(play_stats),
                        None,
                        cover_art_data,
                    )),
                    missing: missing_data.map(|data| MissingEntryDataResponse {
                        title: data.title,
                        artist: data.artist,
                        album: data.album,
                        duration: data.duration,
                        raw: data.raw,
                    }),
                }
            }
        })
        .collect();

    // Build cover art reference
    let cover_art = if playlist.song_count > 0 {
        Some(playlist.id.clone())
    } else {
        None
    };

    // Get owner username for shared playlists
    let owner_name = if access.is_owner {
        user.username.clone()
    } else {
        username_for_user(&state.database, playlist.owner_id).await?
    };

    Ok(Json(PlaylistSongsResponse {
        id: playlist.id,
        name: playlist.name,
        comment: playlist.comment,
        owner: owner_name,
        public: playlist.is_public,
        total_entries: totals.total_entries,
        matched_count: totals.matched_count,
        missing_count: totals.missing_count,
        duration: totals.duration,
        filtered_count: page.filtered_count,
        created: format_datetime_iso_ms(playlist.created_at),
        changed: format_datetime_iso_ms(playlist.updated_at),
        cover_art,
        shared_with_me: !access.is_owner,
        can_edit: access.can_edit,
        entries,
    }))
}

// ============================================================================
// Song containment endpoint - which playlists contain these songs?
// ============================================================================

/// Query parameters for getting playlists containing songs
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SongPlaylistsQuery {
    /// Song IDs to check
    #[serde(
        rename = "songId",
        deserialize_with = "crate::api::query::string_or_seq"
    )]
    pub song_ids: Vec<String>,
}

/// Information about a playlist containing a song
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistContainingSong {
    pub playlist_id: String,
    pub playlist_name: String,
}

/// Response with playlists that contain the requested songs
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct SongPlaylistsResponse {
    /// Map of song_id to list of playlists containing that song
    pub playlists_by_song: std::collections::HashMap<String, Vec<PlaylistContainingSong>>,
}

/// Request for offline playlist membership sync.
#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistMembershipRequest {
    /// Downloaded song IDs to check against visible playlists.
    pub song_ids: Vec<String>,
}

/// A downloaded song's position in a playlist.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistMembershipEntry {
    pub song_id: String,
    #[ts(type = "number")]
    pub position: i64,
}

/// A visible playlist containing at least one requested song.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistMembershipPlaylist {
    pub id: String,
    pub name: String,
    pub owner: Option<String>,
    #[ts(type = "number")]
    pub song_count: i64,
    #[ts(type = "number")]
    pub duration: i64,
    pub changed: String,
    pub cover_art: Option<String>,
    pub shared_with_me: bool,
    pub can_edit: bool,
    pub entries: Vec<PlaylistMembershipEntry>,
}

/// Response for offline playlist membership sync.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct PlaylistMembershipResponse {
    pub playlists: Vec<PlaylistMembershipPlaylist>,
}

/// Get playlists that contain the specified songs
pub async fn get_playlists_for_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    QsQuery(params): QsQuery<SongPlaylistsQuery>,
) -> FerrotuneApiResult<Json<SongPlaylistsResponse>> {
    use std::collections::HashMap;

    if params.song_ids.is_empty() {
        return Ok(Json(SongPlaylistsResponse {
            playlists_by_song: HashMap::new(),
        }));
    }

    let rows = crate::db::repo::playlists::list_owner_playlists_containing_songs(
        &state.database,
        user.user_id,
        &params.song_ids,
    )
    .await?;

    // Group by song_id
    let mut playlists_by_song: HashMap<String, Vec<PlaylistContainingSong>> = HashMap::new();
    for crate::db::repo::playlists::SongPlaylistRow {
        song_id,
        playlist_id,
        playlist_name,
    } in rows
    {
        playlists_by_song
            .entry(song_id)
            .or_default()
            .push(PlaylistContainingSong {
                playlist_id,
                playlist_name,
            });
    }

    Ok(Json(SongPlaylistsResponse { playlists_by_song }))
}

/// Sync visible playlist membership for songs that already exist on-device.
///
/// This is intentionally keyed by downloaded song IDs instead of crawling all
/// playlists. Mobile clients persist the compact response and only consult it
/// when the app is truly offline.
pub async fn get_playlist_memberships_for_songs(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
    Json(request): Json<PlaylistMembershipRequest>,
) -> FerrotuneApiResult<Json<PlaylistMembershipResponse>> {
    use std::collections::HashMap;

    let mut song_ids = request.song_ids;
    song_ids.retain(|id| !id.is_empty());
    song_ids.sort();
    song_ids.dedup();

    if song_ids.is_empty() {
        return Ok(Json(PlaylistMembershipResponse { playlists: vec![] }));
    }

    let visible_playlists =
        playlists_repo::list_visible_playlists_for_user(&state.database, user.user_id).await?;
    let playlist_ids = visible_playlists
        .iter()
        .map(|playlist| playlist.id.clone())
        .collect::<Vec<_>>();

    if playlist_ids.is_empty() {
        return Ok(Json(PlaylistMembershipResponse { playlists: vec![] }));
    }

    let memberships =
        playlists_repo::list_playlist_song_memberships(&state.database, &playlist_ids, &song_ids)
            .await?;

    let mut entries_by_playlist: HashMap<String, Vec<PlaylistMembershipEntry>> = HashMap::new();
    for membership in memberships {
        entries_by_playlist
            .entry(membership.playlist_id)
            .or_default()
            .push(PlaylistMembershipEntry {
                song_id: membership.song_id,
                position: membership.position,
            });
    }

    let playlists = visible_playlists
        .into_iter()
        .filter_map(|playlist| {
            let mut entries = entries_by_playlist.remove(&playlist.id)?;
            entries.sort_by_key(|entry| entry.position);
            Some(PlaylistMembershipPlaylist {
                cover_art: (playlist.song_count > 0).then(|| playlist.id.clone()),
                changed: format_datetime_iso(playlist.updated_at.with_timezone(&Utc)),
                owner: playlist.owner_name,
                song_count: playlist.song_count,
                duration: playlist.duration,
                shared_with_me: playlist.shared_with_me,
                can_edit: playlist.can_edit,
                id: playlist.id,
                name: playlist.name,
                entries,
            })
        })
        .collect();

    Ok(Json(PlaylistMembershipResponse { playlists }))
}

/// A recently played playlist (regular or smart).
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RecentPlaylistEntry {
    pub id: String,
    pub name: String,
    /// "playlist" or "smartPlaylist"
    pub playlist_type: String,
    #[ts(type = "number")]
    pub song_count: i64,
    #[ts(type = "number")]
    pub duration: i64,
    pub last_played_at: String,
    pub cover_art: Option<String>,
}

/// Response for recently played playlists.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../client/src/lib/api/generated/")]
pub struct RecentPlaylistsResponse {
    pub playlists: Vec<RecentPlaylistEntry>,
}

/// GET /api/playlists/recently-played - Get recently played playlists
pub async fn get_recently_played_playlists(
    State(state): State<Arc<AppState>>,
    user: FerrotuneAuthenticatedUser,
) -> FerrotuneApiResult<Json<RecentPlaylistsResponse>> {
    use crate::api::common::utils::format_datetime_iso;

    let regular =
        crate::db::repo::playlists::list_recent_regular_playlists(&state.database, user.user_id)
            .await?;

    let smart =
        crate::db::repo::playlists::list_recent_smart_playlists(&state.database, user.user_id)
            .await?;

    let mut entries: Vec<RecentPlaylistEntry> = Vec::new();

    for row in regular {
        entries.push(RecentPlaylistEntry {
            cover_art: Some(row.id.clone()),
            id: row.id,
            name: row.name,
            playlist_type: "playlist".to_string(),
            song_count: row.song_count,
            duration: row.duration,
            last_played_at: format_datetime_iso(row.last_played_at),
        });
    }

    for row in smart {
        entries.push(RecentPlaylistEntry {
            cover_art: Some(format!("sp-{}", row.id)),
            playlist_type: "smartPlaylist".to_string(),
            id: row.id,
            name: row.name,
            song_count: 0, // Smart playlists compute this dynamically
            duration: 0,
            last_played_at: format_datetime_iso(row.last_played_at),
        });
    }

    // Sort by last_played_at descending (most recent first)
    entries.sort_by(|a, b| b.last_played_at.cmp(&a.last_played_at));
    entries.truncate(50);

    Ok(Json(RecentPlaylistsResponse { playlists: entries }))
}

/// The playlist entry order for a sort field (`None` is the custom order).
pub(crate) fn playlist_entry_sort(
    value: Option<&str>,
    user_id: i64,
) -> FerrotuneApiResult<crate::db::repo::playlists::PlaylistEntrySort> {
    use crate::db::repo::playlists::PlaylistEntrySort;

    Ok(match value.unwrap_or("custom") {
        "custom" => PlaylistEntrySort::Custom,
        "name" | "title" => PlaylistEntrySort::Title,
        "artist" => PlaylistEntrySort::Artist,
        "album" => PlaylistEntrySort::Album,
        "year" => PlaylistEntrySort::Year,
        "dateAdded" | "created" => PlaylistEntrySort::Created,
        "addedToPlaylist" => PlaylistEntrySort::AddedToPlaylist,
        "duration" => PlaylistEntrySort::Duration,
        "genre" => PlaylistEntrySort::Genre,
        "trackNumber" => PlaylistEntrySort::TrackNumber,
        "bitRate" => PlaylistEntrySort::BitRate,
        "format" => PlaylistEntrySort::Format,
        "starred" => PlaylistEntrySort::Starred { user_id },
        "rating" => PlaylistEntrySort::Rating { user_id },
        "listeningTime" => PlaylistEntrySort::ListeningTime { user_id },
        "likes" => PlaylistEntrySort::Likes { user_id },
        field @ ("recentPlays" | "recentListeningTime") => PlaylistEntrySort::Recent {
            user_id,
            stat: crate::db::repo::listening::RecentStat::from_sort_field(field)
                .expect("recent sort field"),
        },
        "playCount" => PlaylistEntrySort::PlayCount { user_id },
        "playStarts" => PlaylistEntrySort::PlayStarts { user_id },
        "lastPlayed" => PlaylistEntrySort::LastPlayed { user_id },
        value => {
            return Err(
                Error::InvalidRequest(format!("unsupported playlist sort field: {value}")).into(),
            )
        }
    })
}

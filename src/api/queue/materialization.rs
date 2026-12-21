//! Resolve collection descriptors to ordered songs and IDs.
use super::*;

/// A playlist's songs (`(position, entry_id, song)` in playlist order) in the
/// order and with the text filter of the playlist page, which the page query
/// decides: queues started from a sorted or filtered playlist view match it.
pub(super) async fn playlist_view_order(
    database: &crate::db::Database,
    playlist_id: &str,
    user_id: i64,
    songs_with_positions: Vec<(i64, String, crate::db::models::Song)>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
    text_filter: Option<&str>,
) -> FerrotuneApiResult<Vec<(String, crate::db::models::Song)>> {
    use repo::playlists::{PlaylistEntryPageOptions, PlaylistEntryTypeFilter};

    let options = PlaylistEntryPageOptions {
        offset: 0,
        limit: i64::MAX as u64,
        sort: crate::api::playlists::playlist_entry_sort(sort_field, user_id)?,
        descending: sort_dir == Some("desc"),
        search_tokens: text_filter
            .map(crate::api::common::search::parse_search_tokens)
            .unwrap_or_default(),
        entry_type: PlaylistEntryTypeFilter::Song,
    };
    let page = repo::playlists::page_playlist_entries(database, playlist_id, &options).await?;
    let mut by_position: std::collections::HashMap<i64, (String, crate::db::models::Song)> =
        songs_with_positions
            .into_iter()
            .map(|(position, entry_id, song)| (position, (entry_id, song)))
            .collect();
    Ok(page
        .entries
        .iter()
        .filter_map(|entry| by_position.remove(&entry.position))
        .collect())
}

// ============================================================================
// Helper Functions
// ============================================================================

/// Get all disabled song IDs for a user
pub(super) async fn get_disabled_song_ids(
    database: &crate::db::Database,
    user_id: i64,
) -> FerrotuneApiResult<std::collections::HashSet<String>> {
    Ok(
        repo::queue_sources::get_disabled_song_ids_for_user(database, user_id)
            .await?
            .into_iter()
            .collect(),
    )
}

async fn materialize_favorites_songs(
    database: &crate::db::Database,
    user_id: i64,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    let songs = repo::queue_sources::get_starred_songs(database, user_id).await?;
    Ok(sorting::filter_and_sort_songs_for_user(
        database,
        user_id,
        songs,
        text_filter,
        sort_field,
        sort_dir,
    )
    .await?)
}

async fn materialize_history_songs(
    database: &crate::db::Database,
    user_id: i64,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    // The whole history, like the History view lists it.
    let aggregates = repo::history::list_recent_song_aggregates(
        database.conn(),
        user_id,
        MAX_QUEUE_SIZE as i64,
        0,
    )
    .await?;
    let ids: Vec<String> = aggregates.iter().map(|a| a.song_id.clone()).collect();
    let rows = repo::browse::get_songs_by_ids_for_user(database, &ids, user_id).await?;
    let mut by_id: std::collections::HashMap<String, crate::db::models::Song> =
        rows.into_iter().map(|s| (s.id.clone(), s)).collect();
    let songs: Vec<crate::db::models::Song> = aggregates
        .into_iter()
        .filter_map(|agg| {
            let last_played = agg.last_played?;
            by_id.remove(&agg.song_id).map(|mut s| {
                s.play_count = Some(agg.play_count);
                s.last_played = Some(last_played);
                s
            })
        })
        .collect();

    Ok(sorting::filter_and_sort_songs_for_user(
        database,
        user_id,
        songs,
        text_filter,
        sort_field,
        sort_dir,
    )
    .await?)
}

async fn materialize_album_list_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    source_id: Option<&str>,
    filters: Option<&serde_json::Value>,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    // If albumIds are provided in filters, use those directly (backward compat)
    let album_ids: Option<Vec<String>> = filters
        .and_then(|f| f.get("albumIds"))
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(String::from))
                .collect()
        });

    let album_ids = if let Some(ids) = album_ids {
        ids
    } else {
        let list_type_str = source_id
            .ok_or_else(|| Error::InvalidRequest("Album list type required".to_string()))?;
        let list_type: crate::api::common::lists::AlbumListType =
            serde_json::from_value(serde_json::Value::String(list_type_str.to_string())).map_err(
                |_| Error::InvalidRequest(format!("Invalid album list type: {}", list_type_str)),
            )?;
        let since = filters
            .and_then(|f| f.get("since"))
            .and_then(|v| v.as_str())
            .map(str::to_string);
        let mut seed = filters.and_then(|f| f.get("seed")).and_then(|v| v.as_i64());
        // The list endpoint pages 500 albums at a time; read pages until the
        // list ends or its albums fill a queue.
        const ALBUM_PAGE: i64 = 500;
        let mut ids = Vec::new();
        let mut song_total = 0i64;
        loop {
            let page = crate::api::common::lists::get_album_list_logic(
                database,
                user_id,
                list_type.clone(),
                ALBUM_PAGE,
                ids.len() as i64,
                None,
                None,
                None,
                None,
                since.clone(),
                seed,
                text_filter,
                sort_field,
                sort_dir,
            )
            .await?;
            // A random list must keep the seed its first page drew.
            seed = seed.or(page.seed);
            let page_len = page.albums.len() as i64;
            for album in page.albums {
                song_total += album.song_count;
                ids.push(album.id);
            }
            if page_len < ALBUM_PAGE || song_total >= MAX_QUEUE_SIZE as i64 {
                break;
            }
        }
        ids
    };

    let mut songs =
        repo::browse::get_songs_by_albums_for_user(database, &album_ids, user_id).await?;
    songs.truncate(MAX_QUEUE_SIZE);
    Ok(songs)
}

async fn materialize_forgotten_favorites_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    filters: Option<&serde_json::Value>,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    let seed = filters
        .and_then(|f| f.get("seed"))
        .and_then(|v| v.as_i64())
        .or(Some(0));
    let settings =
        crate::api::common::lists::ForgottenFavoritesSettings::for_user(database, user_id).await?;

    let result = crate::api::common::lists::get_forgotten_favorites_song_models(
        database,
        user_id,
        MAX_QUEUE_SIZE as i64,
        0,
        settings,
        seed,
        crate::api::common::lists::ListViewOptions {
            filter: text_filter,
            sort: sort_field,
            sort_dir,
        },
    )
    .await?;

    if result.1 as usize > MAX_QUEUE_SIZE {
        return Err(FerrotuneApiError(Error::InvalidRequest(format!(
            "Queue size {} exceeds maximum of {}",
            result.1, MAX_QUEUE_SIZE
        ))));
    }

    Ok(result.0)
}

async fn materialize_most_played_recently_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    filters: Option<&serde_json::Value>,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    let since = filters
        .and_then(|f| f.get("since"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let (songs, _) = crate::api::common::lists::get_most_played_recently_song_models(
        database,
        user_id,
        MAX_QUEUE_SIZE as i64,
        0,
        since,
        crate::api::common::lists::ListViewOptions {
            filter: text_filter,
            sort: sort_field,
            sort_dir,
        },
    )
    .await?;
    Ok(songs)
}

async fn materialize_most_liked_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    text_filter: Option<&str>,
    sort_field: Option<&str>,
    sort_dir: Option<&str>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    let (songs, _) = crate::api::common::lists::get_most_liked_song_models(
        database,
        user_id,
        MAX_QUEUE_SIZE as i64,
        0,
        crate::api::common::lists::ListViewOptions {
            filter: text_filter,
            sort: sort_field,
            sort_dir,
        },
    )
    .await?;
    Ok(songs)
}

/// Materialize songs for the Similar Tracks (discovery) queue source.
async fn materialize_similar_tracks_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    filters: Option<&serde_json::Value>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    #[cfg(feature = "bliss")]
    {
        // Use the same discovery logic (and seed) that produced the client view,
        // so the playback queue matches the list the user clicked on.
        let seed = filters.and_then(|f| f.get("seed")).and_then(|v| v.as_i64());
        let count = filters
            .and_then(|f| f.get("count"))
            .and_then(|v| v.as_i64())
            .unwrap_or(50);
        let exclude_recent_days = filters
            .and_then(|f| f.get("excludeRecentDays"))
            .and_then(|v| v.as_i64())
            .unwrap_or(7);
        // Forward the seed song ID resolved when the section's list was built.
        // Without this, a remote-controlling session could have recorded new
        // scrobbles between view and play, so the server would pick a different
        // seed song and materialize a different "similar tracks" list than the
        // one the user clicked — playing the wrong song.
        let seed_song_id = filters
            .and_then(|f| f.get("seedSongId"))
            .and_then(|v| v.as_str())
            .map(str::to_string);

        let discovery = crate::api::discovery::discover_similar_songs(
            database,
            user_id,
            count,
            exclude_recent_days,
            1000,
            0,
            None,
            seed,
            seed_song_id,
        )
        .await?;

        let song_ids: Vec<String> = discovery.song.into_iter().map(|s| s.id).collect();
        return Ok(repo::browse::get_songs_by_ids_for_user(database, &song_ids, user_id).await?);
    }

    #[cfg(not(feature = "bliss"))]
    {
        let _ = (database, user_id, filters);
        Ok(Vec::new())
    }
}

/// Materialize songs from a queue source
pub(crate) async fn materialize_queue_songs(
    database: &crate::db::Database,
    user_id: i64,
    source_type: QueueSourceType,
    source_id: Option<&str>,
    filters: Option<&serde_json::Value>,
    sort: Option<&serde_json::Value>,
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    // Parse sort params from JSON for use with non-search sources
    let (sort_field, sort_dir) = sorting::parse_sort_from_json(sort);

    // Extract text filter from filters JSON (used by artist/album/genre/playlist pages)
    let text_filter = filters
        .and_then(|f| f.get("filter"))
        .and_then(|v| v.as_str());

    match source_type {
        QueueSourceType::Album => {
            let album_id =
                source_id.ok_or_else(|| Error::InvalidRequest("Album ID required".to_string()))?;
            let sort = crate::api::browse::collection_song_sort(sort_field.as_deref())?;
            let descending = crate::api::browse::collection_song_descending(sort_dir.as_deref())?;
            Ok(repo::browse::page_album_songs_for_user(
                database,
                album_id,
                user_id,
                text_filter,
                sort,
                descending,
                0,
                MAX_QUEUE_SIZE as u64,
            )
            .await?
            .songs)
        }
        QueueSourceType::Artist => {
            let artist_id =
                source_id.ok_or_else(|| Error::InvalidRequest("Artist ID required".to_string()))?;
            // Same query, filter and order as the artist page's song list, so
            // the queue matches what the user saw.
            let sort = crate::api::browse::artist_song_sort(sort_field.as_deref())?;
            let descending = crate::api::browse::collection_song_descending(sort_dir.as_deref())?;
            Ok(repo::browse::get_songs_by_artist_for_user(
                database,
                artist_id,
                user_id,
                text_filter,
                sort,
                descending,
            )
            .await?)
        }
        QueueSourceType::Playlist => {
            let playlist_id = source_id
                .ok_or_else(|| Error::InvalidRequest("Playlist ID required".to_string()))?;
            let songs_with_positions = repo::playlist_entries::get_playlist_songs_with_positions(
                database,
                playlist_id,
                user_id,
            )
            .await?;
            if sort_field.is_none() && text_filter.is_none() {
                return Ok(songs_with_positions
                    .into_iter()
                    .map(|(_, _, song)| song)
                    .collect());
            }
            Ok(playlist_view_order(
                database,
                playlist_id,
                user_id,
                songs_with_positions,
                sort_field.as_deref(),
                sort_dir.as_deref(),
                text_filter,
            )
            .await?
            .into_iter()
            .map(|(_, song)| song)
            .collect())
        }
        QueueSourceType::SmartPlaylist => {
            let playlist_id = source_id
                .ok_or_else(|| Error::InvalidRequest("Smart playlist ID required".to_string()))?;
            // Smart playlists have their own sorting/filtering built into the rules,
            // but we allow the client to override sort when playing
            get_smart_playlist_songs_by_id(
                database,
                playlist_id,
                user_id,
                sort_field.as_deref(),
                sort_dir.as_deref(),
                text_filter,
            )
            .await
        }
        QueueSourceType::Genre => {
            // Genre uses search_songs_for_queue with genre filter for consistency with search3 API
            let genre =
                source_id.ok_or_else(|| Error::InvalidRequest("Genre required".to_string()))?;

            // Build search params with genre filter
            let mut search_params = build_search_params_from_json(filters, sort);
            search_params.genre = Some(genre.to_string());

            // Use text filter as FTS query, or wildcard for all songs in genre
            let query = text_filter.unwrap_or("*");

            Ok(search_songs_for_queue(database, user_id, query, &search_params).await?)
        }
        QueueSourceType::Favorites => {
            materialize_favorites_songs(
                database,
                user_id,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::Library | QueueSourceType::Search => {
            // For library/search, use the search function with filters and sort
            // The query can come from either source_id or filters.query
            // (client uses filters.query for search results, source_id for library filtering)
            let query_from_filters = filters
                .and_then(|f| f.get("query"))
                .and_then(|v| v.as_str());
            let query = query_from_filters.or(source_id).unwrap_or("*");

            // Parse filters and sort from JSON into SearchParams
            let search_params = build_search_params_from_json(filters, sort);

            Ok(search_songs_for_queue(database, user_id, query, &search_params).await?)
        }
        QueueSourceType::Directory => {
            let dir_id = source_id
                .ok_or_else(|| Error::InvalidRequest("Directory ID required".to_string()))?;
            let songs =
                repo::queue_sources::get_songs_by_directory(database, dir_id, user_id).await?;
            // Apply text filtering and sorting if provided
            Ok(sorting::filter_and_sort_songs_for_user(
                database,
                user_id,
                songs,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await?)
        }
        QueueSourceType::DirectoryFlat => {
            // Non-recursive directory - only files in the current folder, not subfolders
            let dir_id = source_id
                .ok_or_else(|| Error::InvalidRequest("Directory ID required".to_string()))?;
            let songs =
                repo::queue_sources::get_songs_by_directory_flat(database, dir_id, user_id).await?;
            // Apply text filtering and sorting if provided
            Ok(sorting::filter_and_sort_songs_for_user(
                database,
                user_id,
                songs,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await?)
        }
        QueueSourceType::History => {
            materialize_history_songs(
                database,
                user_id,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::SongRadio
        | QueueSourceType::ArtistRadio
        | QueueSourceType::AlbumRadio
        | QueueSourceType::DailyRadio => {
            crate::api::radio::songs(database, user_id, source_type, source_id, filters).await
        }
        QueueSourceType::AlbumList => {
            materialize_album_list_queue_songs(
                database,
                user_id,
                source_id,
                filters,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::ContinueListening => {
            // Every entry the Continue Listening page can scroll to, in pages.
            const ENTRY_PAGE: i64 = 500;
            let mut entries = Vec::new();
            loop {
                let page = crate::api::common::lists::get_continue_listening_logic(
                    database,
                    user_id,
                    ENTRY_PAGE,
                    entries.len() as i64,
                    None,
                    crate::api::common::lists::ListViewOptions {
                        filter: text_filter,
                        sort: sort_field.as_deref(),
                        sort_dir: sort_dir.as_deref(),
                    },
                )
                .await?;
                let fetched = page.entries.len() as i64;
                entries.extend(page.entries);
                if fetched < ENTRY_PAGE || entries.len() as i64 >= page.total {
                    break;
                }
            }

            let mut songs = Vec::new();
            for item in entries {
                if songs.len() >= MAX_QUEUE_SIZE {
                    break;
                }

                match item.entry_type.as_str() {
                    "album" => {
                        let Some(album) = item.album else {
                            continue;
                        };
                        let album_songs =
                            repo::browse::get_songs_by_album_for_user(database, &album.id, user_id)
                                .await?;
                        songs.extend(album_songs);
                    }
                    "playlist" => {
                        let Some(playlist) = item.playlist else {
                            continue;
                        };
                        let playlist_songs = repo::playlist_entries::get_playlist_songs(
                            database,
                            &playlist.id,
                            user_id,
                        )
                        .await?;
                        songs.extend(playlist_songs);
                    }
                    "smartPlaylist" => {
                        let Some(playlist) = item.playlist else {
                            continue;
                        };
                        let smart_playlist_songs = get_smart_playlist_songs_by_id(
                            database,
                            &playlist.id,
                            user_id,
                            None,
                            None,
                            None,
                        )
                        .await?;
                        songs.extend(smart_playlist_songs);
                    }
                    "songRadio" => {
                        let Some(source) = item.source else {
                            continue;
                        };
                        let radio_songs = crate::api::radio::songs(
                            database,
                            user_id,
                            QueueSourceType::SongRadio,
                            Some(&source.id),
                            None,
                        )
                        .await?;
                        songs.extend(radio_songs);
                    }
                    "albumList" => {
                        let Some(source) = item.source else {
                            continue;
                        };
                        let album_list_songs = materialize_album_list_queue_songs(
                            database,
                            user_id,
                            Some(&source.id),
                            None,
                            None,
                            None,
                            None,
                        )
                        .await?;
                        songs.extend(album_list_songs);
                    }
                    "favorites" => {
                        let favorite_songs =
                            materialize_favorites_songs(database, user_id, None, None, None)
                                .await?;
                        songs.extend(favorite_songs);
                    }
                    "history" => {
                        let history_songs =
                            materialize_history_songs(database, user_id, None, None, None).await?;
                        songs.extend(history_songs);
                    }
                    "forgottenFavorites" => {
                        let forgotten_favorite_songs = materialize_forgotten_favorites_queue_songs(
                            database, user_id, None, None, None, None,
                        )
                        .await?;
                        songs.extend(forgotten_favorite_songs);
                    }
                    "mostPlayedRecently" => {
                        let most_played_recently_songs =
                            materialize_most_played_recently_queue_songs(
                                database, user_id, None, None, None, None,
                            )
                            .await?;
                        songs.extend(most_played_recently_songs);
                    }
                    "mostLiked" => {
                        songs.extend(
                            materialize_most_liked_queue_songs(database, user_id, None, None, None)
                                .await?,
                        );
                    }
                    "similarTracks" => {
                        let similar_songs =
                            materialize_similar_tracks_queue_songs(database, user_id, filters)
                                .await?;
                        songs.extend(similar_songs);
                    }
                    _ => {}
                }
            }
            songs.truncate(MAX_QUEUE_SIZE);
            Ok(songs)
        }
        QueueSourceType::ForgottenFavorites => {
            materialize_forgotten_favorites_queue_songs(
                database,
                user_id,
                filters,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::MostPlayedRecently => {
            materialize_most_played_recently_queue_songs(
                database,
                user_id,
                filters,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::Rediscover => {
            crate::api::rediscover::queue(database, user_id, source_id).await
        }
        QueueSourceType::MostLiked => {
            materialize_most_liked_queue_songs(
                database,
                user_id,
                text_filter,
                sort_field.as_deref(),
                sort_dir.as_deref(),
            )
            .await
        }
        QueueSourceType::SimilarTracks => {
            materialize_similar_tracks_queue_songs(database, user_id, filters).await
        }
        QueueSourceType::Other => {
            // For "other" source with no song IDs, treat as library
            let search_params = build_search_params_from_json(filters, sort);
            Ok(search_songs_for_queue(database, user_id, "*", &search_params).await?)
        }
    }
}

/// Materialize several collection sources in request order, keeping the first
/// occurrence of each song ID. This gives bulk actions deterministic ordering
/// without sending complete collection DTOs through the browser.
/// Song ids a queue source plays, in order, and their count when the
/// source is read live (`None` for stored sources). Public for the database
/// integration tests of the source queries.
pub async fn queue_source_song_ids(
    database: &crate::db::Database,
    user_id: i64,
    source: &QueueSourceRequest,
) -> FerrotuneApiResult<(Vec<String>, Option<usize>)> {
    let source_type: QueueSourceType = source.source_type.parse().map_err(|_| {
        Error::InvalidRequest(format!("Invalid source type: {}", source.source_type))
    })?;
    let live_count = match LiveSource::for_source(
        user_id,
        source_type,
        source.source_id.as_deref(),
        source.filters.as_ref(),
        source.sort.as_ref(),
    )? {
        Some(live) => Some(live.count(database, user_id).await?),
        None => None,
    };
    let ids = materialize_queue_source_ids(database, user_id, std::slice::from_ref(source)).await?;
    Ok((ids, live_count))
}

/// Song ids of one or more sources in order, each song once. Sources a
/// live queue can read come from an id-only query; the rest are
/// materialized.
pub(crate) async fn materialize_queue_source_ids(
    database: &crate::db::Database,
    user_id: i64,
    sources: &[QueueSourceRequest],
) -> FerrotuneApiResult<Vec<String>> {
    let mut seen = std::collections::HashSet::new();
    let mut song_ids = Vec::new();
    for source in sources {
        let source_type: QueueSourceType = source.source_type.parse().map_err(|_| {
            Error::InvalidRequest(format!("Invalid source type: {}", source.source_type))
        })?;
        let ids: Vec<String> = match LiveSource::for_source(
            user_id,
            source_type,
            source.source_id.as_deref(),
            source.filters.as_ref(),
            source.sort.as_ref(),
        )? {
            Some(live) if !live.is_text_search() => live
                .entries(database, user_id, 0, None)
                .await?
                .into_iter()
                .map(|entry| entry.song_id)
                .collect(),
            _ => materialize_queue_songs(
                database,
                user_id,
                source_type,
                source.source_id.as_deref(),
                source.filters.as_ref(),
                source.sort.as_ref(),
            )
            .await?
            .into_iter()
            .map(|song| song.id)
            .collect(),
        };
        for id in ids {
            if seen.insert(id.clone()) {
                song_ids.push(id);
            }
        }
    }
    Ok(song_ids)
}

pub(crate) async fn materialize_queue_sources(
    database: &crate::db::Database,
    user_id: i64,
    sources: &[QueueSourceRequest],
) -> FerrotuneApiResult<Vec<crate::db::models::Song>> {
    let mut seen = std::collections::HashSet::new();
    let mut songs = Vec::new();

    for source in sources {
        let source_type: QueueSourceType = source.source_type.parse().map_err(|_| {
            Error::InvalidRequest(format!("Invalid source type: {}", source.source_type))
        })?;
        let source_songs = materialize_queue_songs(
            database,
            user_id,
            source_type,
            source.source_id.as_deref(),
            source.filters.as_ref(),
            source.sort.as_ref(),
        )
        .await?;

        for song in source_songs {
            if seen.insert(song.id.clone()) {
                songs.push(song);
            }
        }
    }

    Ok(songs)
}

/// Build SearchParams from JSON filter and sort objects
pub(crate) fn build_search_params_from_json(
    filters: Option<&serde_json::Value>,
    sort: Option<&serde_json::Value>,
) -> SearchParams {
    let mut params = SearchParams {
        query: "*".to_string(),
        artist_count: None,
        artist_offset: None,
        album_count: None,
        album_offset: None,
        song_count: None,
        song_offset: None,
        song_sort: None,
        song_sort_dir: None,
        album_sort: None,
        album_sort_dir: None,
        artist_sort: None,
        artist_sort_dir: None,
        min_year: None,
        max_year: None,
        genre: None,
        min_duration: None,
        max_duration: None,
        min_rating: None,
        max_rating: None,
        starred_only: None,
        min_play_count: None,
        max_play_count: None,
        min_likes: None,
        max_likes: None,
        shuffle_excluded_only: None,
        disabled_only: None,
        min_bitrate: None,
        max_bitrate: None,
        added_after: None,
        added_before: None,
        inline_images: None, // Not used for queue materialization
        missing_cover_art: None,
        file_format: None,
        artist_filter: None,
        album_filter: None,
        title_filter: None,
        last_played_after: None,
        last_played_before: None,
        music_folder_id: None,
    };

    // Parse filters
    if let Some(f) = filters {
        if let Some(obj) = f.as_object() {
            if let Some(v) = obj.get("minYear").and_then(|v| v.as_i64()) {
                params.min_year = Some(v as i32);
            }
            if let Some(v) = obj.get("maxYear").and_then(|v| v.as_i64()) {
                params.max_year = Some(v as i32);
            }
            if let Some(v) = obj.get("genre").and_then(|v| v.as_str()) {
                params.genre = Some(v.to_string());
            }
            if let Some(v) = obj.get("minDuration").and_then(|v| v.as_i64()) {
                params.min_duration = Some(v as i32);
            }
            if let Some(v) = obj.get("maxDuration").and_then(|v| v.as_i64()) {
                params.max_duration = Some(v as i32);
            }
            if let Some(v) = obj.get("minRating").and_then(|v| v.as_i64()) {
                params.min_rating = Some(v as i32);
            }
            if let Some(v) = obj.get("maxRating").and_then(|v| v.as_i64()) {
                params.max_rating = Some(v as i32);
            }
            if let Some(v) = obj.get("starredOnly").and_then(|v| v.as_bool()) {
                params.starred_only = Some(v);
            }
            if let Some(v) = obj.get("minPlayCount").and_then(|v| v.as_i64()) {
                params.min_play_count = Some(v as i32);
            }
            if let Some(v) = obj.get("maxPlayCount").and_then(|v| v.as_i64()) {
                params.max_play_count = Some(v as i32);
            }
            if let Some(v) = obj.get("minLikes").and_then(|v| v.as_i64()) {
                params.min_likes = Some(v as i32);
            }
            if let Some(v) = obj.get("maxLikes").and_then(|v| v.as_i64()) {
                params.max_likes = Some(v as i32);
            }
            if let Some(v) = obj.get("shuffleExcludedOnly").and_then(|v| v.as_bool()) {
                params.shuffle_excluded_only = Some(v);
            }
            if let Some(v) = obj.get("disabledOnly").and_then(|v| v.as_bool()) {
                params.disabled_only = Some(v);
            }
            if let Some(v) = obj.get("minBitrate").and_then(|v| v.as_i64()) {
                params.min_bitrate = Some(v as i32);
            }
            if let Some(v) = obj.get("maxBitrate").and_then(|v| v.as_i64()) {
                params.max_bitrate = Some(v as i32);
            }
            if let Some(v) = obj.get("addedAfter").and_then(|v| v.as_str()) {
                params.added_after = Some(v.to_string());
            }
            if let Some(v) = obj.get("addedBefore").and_then(|v| v.as_str()) {
                params.added_before = Some(v.to_string());
            }
            if let Some(v) = obj.get("missingCoverArt").and_then(|v| v.as_bool()) {
                params.missing_cover_art = Some(v);
            }
            if let Some(v) = obj.get("fileFormat").and_then(|v| v.as_str()) {
                params.file_format = Some(v.to_string());
            }
            if let Some(v) = obj.get("artistFilter").and_then(|v| v.as_str()) {
                params.artist_filter = Some(v.to_string());
            }
            if let Some(v) = obj.get("albumFilter").and_then(|v| v.as_str()) {
                params.album_filter = Some(v.to_string());
            }
            if let Some(v) = obj.get("titleFilter").and_then(|v| v.as_str()) {
                params.title_filter = Some(v.to_string());
            }
            if let Some(v) = obj.get("lastPlayedAfter").and_then(|v| v.as_str()) {
                params.last_played_after = Some(v.to_string());
            }
            if let Some(v) = obj.get("lastPlayedBefore").and_then(|v| v.as_str()) {
                params.last_played_before = Some(v.to_string());
            }
            if let Some(v) = obj.get("musicFolderId").and_then(|v| v.as_i64()) {
                params.music_folder_id = Some(v);
            }
        }
    }

    // Parse sort
    if let Some(s) = sort {
        if let Some(obj) = s.as_object() {
            if let Some(v) = obj.get("field").and_then(|v| v.as_str()) {
                params.song_sort = Some(v.to_string());
            }
            if let Some(v) = obj.get("direction").and_then(|v| v.as_str()) {
                params.song_sort_dir = Some(v.to_string());
            }
        }
    }

    params
}

//! Inject SQLite failures after earlier writes to verify rollback boundaries.
use super::{playlist_entries as entries, playlists, queue, sessions, users};
use crate::db::{entity, Database};
use sea_orm::{ActiveModelTrait, ActiveValue, ConnectionTrait};

pub(super) async fn setup_database() -> Database {
    let database = Database::new_sqlite_in_memory()
        .await
        .expect("create sqlite memory db");
    entity::users::ActiveModel {
        id: ActiveValue::Set(1),
        username: ActiveValue::Set("history-test".to_string()),
        password_hash: ActiveValue::Set("x".to_string()),
        is_admin: ActiveValue::Set(false),
        ..Default::default()
    }
    .insert(database.conn())
    .await
    .expect("insert user");
    entity::artists::ActiveModel {
        id: ActiveValue::Set("artist-1".to_string()),
        name: ActiveValue::Set("Test Artist".to_string()),
        ..Default::default()
    }
    .insert(database.conn())
    .await
    .expect("insert artist");
    for song_id in ["song-1", "song-2"] {
        entity::songs::ActiveModel {
            id: ActiveValue::Set(song_id.to_string()),
            title: ActiveValue::Set(song_id.to_string()),
            artist_id: ActiveValue::Set("artist-1".to_string()),
            file_path: ActiveValue::Set(format!("/tmp/{song_id}.mp3")),
            file_size: ActiveValue::Set(0),
            file_format: ActiveValue::Set("mp3".to_string()),
            ..Default::default()
        }
        .insert(database.conn())
        .await
        .expect("insert song");
    }
    database
}

async fn fail(db: &Database, event: &str) {
    db.conn().execute_unprepared(&format!("CREATE TRIGGER reject_write BEFORE {event} BEGIN SELECT RAISE(ABORT,'injected failure'); END")).await.unwrap();
}

async fn stored_queue(db: &Database) -> String {
    let (session, created) = sessions::connect(db, 1, Some("first"), "First")
        .await
        .unwrap();
    assert!(created);
    let id = session.id;
    queue::create_queue_for_session(
        db,
        1,
        &id,
        queue::NewQueue {
            source_type: "other",
            source_id: None,
            source_name: None,
            current_index: 0,
            is_shuffled: false,
            shuffle_seed: None,
            shuffle_indices_json: None,
            repeat_mode: "off",
            filters_json: None,
            sort_json: None,
            changed_by: "test",
        },
        queue::NewQueueSource::Stored(&[("song-1".into(), None), ("song-2".into(), None)]),
    )
    .await
    .unwrap();
    id
}

#[tokio::test]
async fn cursor_failure_rolls_back_moved_entries() {
    let db = setup_database().await;
    let id = stored_queue(&db).await;
    fail(&db, "UPDATE OF current_index ON play_queues").await;
    assert!(queue::move_with_cursor(&db, &id, 0, 1, Some(1))
        .await
        .is_err());
    assert_eq!(
        queue::get_queue_song_ids_by_session(&db, &id)
            .await
            .unwrap(),
        ["song-1", "song-2"]
    );
}

#[tokio::test]
async fn failed_resequence_does_not_append() {
    let db = setup_database().await;
    let id = stored_queue(&db).await;
    fail(&db, "UPDATE OF sequence ON play_queue_up_next").await;
    assert!(queue::insert_and_resequence(
        &db,
        1,
        &id,
        &[("entry".into(), "song-1".into(), 0)],
        &[("entry".into(), 1)]
    )
    .await
    .is_err());
    assert_eq!(queue::count_up_next_by_session(&db, &id).await.unwrap(), 0);
}

#[tokio::test]
async fn failed_handoff_and_stale_clients_leave_owner_intact() {
    let db = setup_database().await;
    let id = stored_queue(&db).await;
    fail(&db, "UPDATE OF position_ms ON play_queues").await;
    assert!(
        sessions::transfer_owner(&db, &id, Some("second"), "Second", Some(500))
            .await
            .is_err()
    );
    assert!(!sessions::release_owner(&db, &id, Some("second"))
        .await
        .unwrap());
    assert!(
        !sessions::record_heartbeat(&db, &id, true, None, None, None, Some("second"))
            .await
            .unwrap()
    );
    assert!(queue::apply_playback_edit(
        &db,
        1,
        &id,
        queue::QueueEdit {
            position_ms: Some(500),
            ..Default::default()
        },
        Some(("second", "Second"))
    )
    .await
    .is_err());
    let (session, created) = sessions::connect(&db, 1, Some("third"), "Third")
        .await
        .unwrap();
    assert!(!created);
    assert_eq!(session.owner_client_id.as_deref(), Some("first"));
    assert!(!session.is_playing);
}

#[tokio::test]
async fn failed_totals_roll_back_playlist_creation_and_append() {
    let db = setup_database().await;
    entries::create_playlist(&db, "old", "Old", 1, None, false, None)
        .await
        .unwrap();
    fail(&db, "UPDATE OF song_count ON playlists").await;
    let entry = entries::PlaylistEntry {
        song_id: Some("song-1".into()),
        missing_entry_data: None,
        missing_search_text: None,
    };
    let model = entries::playlist_model("new", "New", 1, None, false, None);
    assert!(entries::create_playlist_with_entries(&db, model, &[entry])
        .await
        .is_err());
    assert!(entries::get_playlist_by_id(&db, "new")
        .await
        .unwrap()
        .is_none());
    assert!(
        entries::add_songs_to_playlist(&db, "old", &["song-1".into()])
            .await
            .is_err()
    );
    assert!(playlists::list_playlist_entries_full(&db, "old")
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn failed_share_removal_rolls_back_owner() {
    let db = setup_database().await;
    let other = users::create_user(&db, "other", "hash", None, false)
        .await
        .unwrap();
    entries::create_playlist(&db, "p", "Playlist", 1, None, false, None)
        .await
        .unwrap();
    playlists::replace_playlist_shares(
        &db,
        "p",
        1,
        &[playlists::PlaylistShareInput {
            user_id: other,
            can_edit: true,
        }],
    )
    .await
    .unwrap();
    fail(&db, "DELETE ON playlist_shares").await;
    assert!(playlists::transfer_playlist_ownership(&db, "p", 1, other)
        .await
        .is_err());
    assert_eq!(
        entries::get_playlist_by_id(&db, "p")
            .await
            .unwrap()
            .unwrap()
            .owner_id,
        1
    );
}

#[tokio::test]
async fn failed_second_chunk_rolls_back_recycle_selection() {
    let db = setup_database().await;
    fail(
        &db,
        "UPDATE OF marked_for_deletion_at ON songs WHEN OLD.id='song-2'",
    )
    .await;
    let mut ids = vec!["song-1".to_string(); 500];
    ids.push("song-2".into());
    assert!(
        super::recycle_bin::set_marked(&db, &ids, Some(chrono::Utc::now()))
            .await
            .is_err()
    );
    assert_eq!(
        super::recycle_bin::count_marked_for_deletion(&db)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn failed_session_delete_preserves_the_paired_scrobble() {
    use super::history_admin::{
        delete_ids, delete_matching, HistoryEntryFilter, HistoryEntryKinds,
    };
    use sea_orm::{EntityTrait, PaginatorTrait};
    let db = setup_database().await;
    let now = chrono::Utc::now();
    let session = super::listening::create_listening_session(&db, 1, "song-1", 200, false, now)
        .await
        .unwrap();
    crate::api::common::scrobbling::insert_submission_scrobble_if_not_recent_duplicate(
        &db, 1, "song-1", now, None, None,
    )
    .await
    .unwrap();
    let scrobble = entity::scrobbles::Entity::find()
        .one(db.conn())
        .await
        .unwrap()
        .unwrap()
        .id;
    fail(&db, "DELETE ON listening_sessions").await;
    assert!(delete_ids(&db, 1, &[scrobble], &[session]).await.is_err());
    assert_eq!(
        entity::scrobbles::Entity::find()
            .count(db.conn())
            .await
            .unwrap(),
        1
    );
    assert!(delete_matching(
        &db,
        1,
        &HistoryEntryFilter::default(),
        HistoryEntryKinds::all()
    )
    .await
    .is_err());
    assert_eq!(
        entity::scrobbles::Entity::find()
            .count(db.conn())
            .await
            .unwrap(),
        1
    );
}

#[tokio::test]
async fn queue_snapshot_preserves_rows_across_batch_boundary() {
    use entity::play_queue_entries::{Column, Entity};
    use sea_orm::{EntityTrait, QueryOrder};

    let db = setup_database().await;
    let id = stored_queue(&db).await;
    let mut entries = vec![("song-1".to_string(), None); queue::QUEUE_ROW_BATCH];
    entries.push(("song-2".to_string(), Some("source-\"2\"".to_string())));
    queue::materialize_live_queue_entries(&db, 1, &id, &entries, None)
        .await
        .unwrap();
    let rows = Entity::find()
        .order_by_asc(Column::QueuePosition)
        .all(db.conn())
        .await
        .unwrap();
    assert_eq!(rows.len(), entries.len());
    let mut ids = std::collections::HashSet::new();
    for (i, row) in rows.into_iter().enumerate() {
        assert_eq!(row.queue_position, i as i64);
        assert_eq!((row.song_id, row.source_entry_id), entries[i]);
        assert!(ids.insert(row.entry_id));
    }

    // A bad reference in the second batch must leave the previous queue intact.
    entries[0].0 = "song-2".to_string();
    entries.last_mut().unwrap().0 = "missing".to_string();
    assert!(
        queue::materialize_live_queue_entries(&db, 1, &id, &entries, None)
            .await
            .is_err()
    );
    let retained = queue::get_queue_song_ids_by_session(&db, &id)
        .await
        .unwrap();
    assert_eq!(retained.len(), entries.len());
    assert_eq!(retained[0], "song-1");
    assert_eq!(retained.last().unwrap(), "song-2");
}

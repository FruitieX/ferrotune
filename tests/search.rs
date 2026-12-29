//! Text search has to find the same music on SQLite and PostgreSQL.

mod common;

use ferrotune::{
    api::common::{
        search::{search_songs_for_queue, SearchParams},
        search_utils::execute_search,
    },
    config::{DatabaseBackend, DatabaseConfig},
    db::{self, Database},
};
use sea_orm::ConnectionTrait;
use serde_json::json;
use testcontainers_modules::testcontainers::runners::SyncRunner;

const LIBRARY: &str = "
INSERT INTO artists (id, name) VALUES
    ('nirvana', 'Nirvana'), ('bjork', 'Björk'), ('beatles', 'The Beatles'),
    ('acdc', 'AC/DC'), ('cover', 'Nirvana Cover Band');
INSERT INTO albums (id, name, artist_id, created_at) VALUES
    ('nevermind', 'Nevermind', 'nirvana', CURRENT_TIMESTAMP),
    ('homogenic', 'Homogenic', 'bjork', CURRENT_TIMESTAMP),
    ('help', 'Help!', 'beatles', CURRENT_TIMESTAMP),
    ('razors', 'The Razors Edge', 'acdc', CURRENT_TIMESTAMP);
";

const SONGS: [(&str, &str, &str, Option<&str>, &str); 6] = [
    (
        "teen",
        "Smells Like Teen Spirit",
        "nirvana",
        Some("nevermind"),
        "Grunge",
    ),
    (
        "come",
        "Come as You Are",
        "nirvana",
        Some("nevermind"),
        "Rock",
    ),
    ("joga", "Jóga", "bjork", Some("homogenic"), "Electronic"),
    ("help", "Help!", "beatles", Some("help"), "Rock"),
    ("thunder", "Thunderstruck", "acdc", Some("razors"), "Rock"),
    // In a library the user can't open.
    ("hidden", "Hidden Track", "cover", None, "Rock"),
];

async fn seed(database: &Database) -> i64 {
    let mut folders = Vec::new();
    for name in ["Music", "Private"] {
        let path = format!("/{name}");
        let id = db::repo::users::create_music_folder(database, name, &path).await;
        folders.push(id.unwrap());
    }
    ferrotune::create_admin_user(database, "admin", "secret")
        .await
        .unwrap();
    let user = db::repo::users::get_user_by_username(database, "admin")
        .await
        .unwrap()
        .unwrap();
    let mut sql = LIBRARY.to_string();
    for (id, title, artist, album, genre) in SONGS {
        let album = album.map_or("NULL".to_string(), |album| format!("'{album}'"));
        let folder = folders[usize::from(id == "hidden")];
        sql.push_str(&format!(
            "INSERT INTO songs (id, title, artist_id, album_id, genre, music_folder_id,
                file_path, file_size, file_format, created_at, updated_at)
             VALUES ('{id}', '{title}', '{artist}', {album}, '{genre}', {folder},
                '{id}.mp3', 1, 'mp3', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);"
        ));
    }
    sql.push_str(&format!(
        "DELETE FROM user_library_access WHERE music_folder_id = {};",
        folders[1]
    ));
    database.conn().execute_unprepared(&sql).await.unwrap();
    user.id
}

/// Found artists, albums and songs, and the ids a queue of the search holds.
async fn search(
    database: &Database,
    user_id: i64,
    query: &str,
    genre: Option<&str>,
) -> [Vec<String>; 4] {
    let params: SearchParams =
        serde_json::from_value(json!({ "query": query, "genre": genre, "songSort": "name" }))
            .unwrap();
    let found = execute_search(database, user_id, query, &params, 20, 0, 20, 0, 20, 0, None)
        .await
        .unwrap();
    assert_eq!(
        found.artist_total,
        Some(found.artist_responses.len() as i64)
    );
    assert_eq!(found.album_total, Some(found.album_responses.len() as i64));
    assert_eq!(found.song_total, Some(found.song_responses.len() as i64));
    let queue = search_songs_for_queue(database, user_id, query, &params)
        .await
        .unwrap();
    [
        found.artist_responses.into_iter().map(|a| a.id).collect(),
        found.album_responses.into_iter().map(|a| a.id).collect(),
        found.song_responses.into_iter().map(|s| s.id).collect(),
        queue.into_iter().map(|s| s.id).collect(),
    ]
}

async fn finds_music_as_people_type_it(database: &Database) {
    let user_id = seed(database).await;
    let none: &[&str] = &[];
    let cases: [(&str, &[&str], &[&str], &[&str]); 14] = [
        // Without the accents, or with them
        ("bjork", &["bjork"], &["homogenic"], &["joga"]),
        ("Björk", &["bjork"], &["homogenic"], &["joga"]),
        ("JOGA", none, none, &["joga"]),
        // Words from several fields
        ("beatles help", none, &["help"], &["help"]),
        ("nirvana nevermind spirit", none, none, &["teen"]),
        // Punctuation
        ("ac/dc thunder", none, none, &["thunder"]),
        // Typos
        ("nirvanna", &["nirvana"], &["nevermind"], &["come", "teen"]),
        ("bjrok", &["bjork"], &["homogenic"], &["joga"]),
        ("beetels help", none, &["help"], &["help"]),
        ("thunderstuck", none, none, &["thunder"]),
        // Inside a word
        ("struck", none, none, &["thunder"]),
        // Known words aren't typos of others
        ("help", none, &["help"], &["help"]),
        ("help nirvana", none, none, none),
        ("xyzzy", none, none, none),
    ];
    for (query, artists, albums, songs) in cases {
        let found = search(database, user_id, query, None).await;
        assert_eq!(found, [artists, albums, songs, songs], "{query}");
    }
    // Filters apply to similar matches too.
    let [_, _, songs, queue] = search(database, user_id, "nirvanna", Some("Rock")).await;
    assert_eq!([songs, queue], [["come"], ["come"]]);
}

#[tokio::test]
async fn sqlite_finds_music_as_people_type_it() {
    let directory = std::env::temp_dir().join(format!("ferrotune-search-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let database = db::create_pool(&DatabaseConfig {
        backend: DatabaseBackend::Sqlite,
        path: directory.join("test.db"),
        url: None,
    })
    .await
    .unwrap();
    finds_music_as_people_type_it(&database).await;
    std::fs::remove_dir_all(directory).unwrap();
}

/// Runs as the owner of the database, who isn't a superuser: migrations have
/// to be able to enable the extensions they need.
#[test]
fn postgres_finds_music_as_people_type_it() {
    let container = common::postgres().start().expect("postgres should start");
    let port = container.get_host_port_ipv4(5432).unwrap();
    let host = container.get_host().unwrap();
    let url = |login: &str| format!("postgres://{login}@{host}:{port}");
    tokio::runtime::Runtime::new().unwrap().block_on(async {
        let admin = sea_orm::Database::connect(url("postgres:postgres") + "/postgres")
            .await
            .unwrap();
        for sql in [
            "CREATE ROLE ferrotune LOGIN PASSWORD 'secret'",
            "CREATE DATABASE ferrotune OWNER ferrotune",
        ] {
            admin.execute_unprepared(sql).await.unwrap();
        }
        let database = db::create_pool(&DatabaseConfig {
            backend: DatabaseBackend::Postgres,
            path: "unused.db".into(),
            url: Some(url("ferrotune:secret") + "/ferrotune"),
        })
        .await
        .unwrap();
        finds_music_as_people_type_it(&database).await;
    });
}

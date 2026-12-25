//! Libraries may contain files with the same relative path. A song must always
//! resolve to the file in its own library, for playback as well as for the
//! tagger, and only admins may change library files.

mod common;

use common::{TestMusicFolderConfig, TestServer, TestServerConfig};
use reqwest::blocking::Client;
use reqwest::Method;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SHARED_PATH: &str = "Artist/01.mp3";
const LISTENER: (&str, &str) = ("listener", "listenerpass");

struct Libraries {
    root: PathBuf,
    server: TestServer,
    /// Songs sharing one relative path, by library.
    first_song: String,
    second_song: String,
}

impl Drop for Libraries {
    fn drop(&mut self) {
        self.server.stop();
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

impl Libraries {
    /// Two libraries with different audio at the same relative path, and a
    /// non-admin who may only use the second one.
    fn start(name: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("ferrotune_isolation_{name}_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let fixtures = common::fixtures_dir().join("music");
        for (library, fixture) in [
            ("first", "Test Artist/Test Album/01 - First Song.mp3"),
            ("second", "Test Artist/Test Album/02 - Second Song.mp3"),
        ] {
            let target = root.join(library).join(SHARED_PATH);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::copy(fixtures.join(fixture), target).unwrap();
        }
        // The copies must differ for these tests to tell them apart.
        assert!(
            read(&root.join("first").join(SHARED_PATH))
                != read(&root.join("second").join(SHARED_PATH))
        );

        let server = TestServer::with_config(TestServerConfig {
            music_path: Some(root.join("first")),
            additional_music_folders: vec![TestMusicFolderConfig {
                name: "Second".into(),
                path: root.join("second"),
            }],
            readonly_tags: Some(false),
            ..Default::default()
        })
        .expect("failed to start server");
        server.scan_library().expect("scan failed");

        let mut libraries = Self {
            root,
            server,
            first_song: String::new(),
            second_song: String::new(),
        };
        libraries.first_song = libraries.song_titled("First Song");
        libraries.second_song = libraries.song_titled("Second Song");
        libraries.add_listener();
        libraries
    }

    fn call(
        &self,
        (user, password): (&str, &str),
        method: Method,
        endpoint: &str,
        body: Option<Value>,
    ) -> (u16, Vec<u8>) {
        let mut request = Client::new()
            .request(method, self.server.api_url(endpoint))
            .basic_auth(user, Some(password));
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().unwrap();
        (
            response.status().as_u16(),
            response.bytes().unwrap().to_vec(),
        )
    }

    fn admin(&self, method: Method, endpoint: &str, body: Option<Value>) -> (u16, Value) {
        let credentials = (
            self.server.admin_user.as_str(),
            self.server.admin_password.as_str(),
        );
        let (status, body) = self.call(credentials, method, endpoint, body);
        (status, serde_json::from_slice(&body).unwrap_or(Value::Null))
    }

    fn song_titled(&self, title: &str) -> String {
        let (_, found) = self.admin(Method::GET, &format!("search?query={title}"), None);
        found["searchResult"]["song"]
            .as_array()
            .unwrap()
            .iter()
            .find(|song| song["title"] == title)
            .unwrap_or_else(|| panic!("{title} was not scanned: {found}"))["id"]
            .as_str()
            .unwrap()
            .to_string()
    }

    fn add_listener(&self) {
        let (_, folders) = self.admin(Method::GET, "music-folders", None);
        let second = folders["musicFolders"]
            .as_array()
            .unwrap()
            .iter()
            .find(|folder| folder["name"] == "Second")
            .unwrap()["id"]
            .clone();
        let (status, user) = self.admin(
            Method::POST,
            "users",
            Some(json!({"username": LISTENER.0, "password": LISTENER.1, "isAdmin": false})),
        );
        assert_eq!(status, 201, "{user}");
        let (status, _) = self.admin(
            Method::PUT,
            &format!("users/{}/library-access", user["id"]),
            Some(json!({"folderIds": [second]})),
        );
        assert_eq!(status, 200);
    }

    fn file(&self, library: &str, path: &str) -> PathBuf {
        self.root.join(library).join(path)
    }

    fn stage(&self, song: &str) {
        let (status, body) = self.admin(
            Method::POST,
            "tagger/session/tracks",
            Some(json!({"tracks": [{"id": song, "trackType": "library"}]})),
        );
        assert!((200..300).contains(&status), "{status} {body}");
    }
}

fn read(path: &Path) -> Vec<u8> {
    std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

#[test]
fn songs_stream_from_their_own_library() {
    let libraries = Libraries::start("stream");
    let admin = (
        libraries.server.admin_user.as_str(),
        libraries.server.admin_password.as_str(),
    );
    let first = read(&libraries.file("first", SHARED_PATH));
    let second = read(&libraries.file("second", SHARED_PATH));
    // The status and the library whose file was sent.
    let stream = |user, song: &str| {
        let (status, body) = libraries.call(user, Method::GET, &format!("stream?id={song}"), None);
        let library = match body {
            body if body == first => "first",
            body if body == second => "second",
            _ => "neither",
        };
        (status, library)
    };

    assert_eq!(stream(admin, &libraries.first_song), (200, "first"));
    assert_eq!(stream(admin, &libraries.second_song), (200, "second"));
    assert_eq!(stream(LISTENER, &libraries.second_song), (200, "second"));
    assert_eq!(stream(LISTENER, &libraries.first_song), (403, "neither"));

    // A missing file is an error, never the other library's file.
    std::fs::remove_file(libraries.file("second", SHARED_PATH)).unwrap();
    assert_eq!(stream(LISTENER, &libraries.second_song).0, 404);
    let (status, _) = libraries.call(
        LISTENER,
        Method::GET,
        &format!("transcode-cache/status?id={}", libraries.second_song),
        None,
    );
    assert_eq!(status, 404);
}

#[test]
fn renames_move_the_file_in_the_songs_own_library() {
    let libraries = Libraries::start("rename");
    let first = read(&libraries.file("first", SHARED_PATH));
    let second = read(&libraries.file("second", SHARED_PATH));

    // Only the first library has a file here, so this is no conflict.
    std::fs::write(libraries.file("first", "Artist/taken.mp3"), b"x").unwrap();
    let renames = |song: &str, path: &str| json!({"renames": [{"songId": song, "newPath": path}]});
    let (status, conflicts) = libraries.admin(
        Method::POST,
        "tagger/check-conflicts",
        Some(renames(&libraries.second_song, "Artist/taken.mp3")),
    );
    assert_eq!(status, 200);
    assert_eq!(conflicts["conflicts"], json!([]));

    let (status, renamed) = libraries.admin(
        Method::POST,
        "tagger/rename",
        Some(renames(&libraries.second_song, "Moved/song.mp3")),
    );
    assert_eq!((status, &renamed["renamedCount"]), (200, &json!(1)));
    assert!(read(&libraries.file("first", SHARED_PATH)) == first);
    assert!(read(&libraries.file("second", "Moved/song.mp3")) == second);
    assert!(!libraries.file("second", SHARED_PATH).exists());

    let (_, song) = libraries.admin(
        Method::GET,
        &format!("songs/{}/tags", libraries.second_song),
        None,
    );
    assert_eq!(song["filePath"], "Moved/song.mp3");
}

#[test]
fn rescans_read_the_file_in_the_songs_own_library() {
    let libraries = Libraries::start("rescan");
    let (status, tags) = libraries.admin(
        Method::PATCH,
        &format!("songs/{}/tags", libraries.second_song),
        Some(json!({"set": [{"key": "TITLE", "value": "Renamed Second"}]})),
    );
    assert_eq!(status, 200, "{tags}");

    // Rescanning only refreshes the database, so listeners may do it for songs
    // they can play. Other libraries' songs are skipped.
    let ids = json!({"songIds": [libraries.first_song, libraries.second_song]});
    let (status, body) = libraries.call(LISTENER, Method::POST, "tagger/rescan", Some(ids));
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!((status, &body["rescannedCount"]), (200, &json!(1)));
    assert_eq!(
        libraries.song_titled("Renamed Second"),
        libraries.second_song
    );
    assert_eq!(libraries.song_titled("First Song"), libraries.first_song);
}

#[test]
fn saved_paths_stay_inside_the_library() {
    let libraries = Libraries::start("escape");
    libraries.stage(&libraries.second_song);
    let track = &libraries.second_song;
    let (status, body) = libraries.admin(
        Method::PUT,
        &format!("tagger/session/edits/{track}"),
        Some(json!({"editedTags": {}, "computedPath": "../first/escaped.mp3"})),
    );
    assert!((200..300).contains(&status), "{status} {body}");
    let (_, saved) = libraries.admin(
        Method::POST,
        "tagger/session/save",
        Some(json!({"trackIds": [track], "pathOverrides": {}})),
    );
    assert_eq!(saved["savedCount"], 0, "{saved}");
    assert!(!libraries.file("first", "escaped.mp3").exists());
    assert!(libraries.file("second", SHARED_PATH).exists());

    // An ordinary new path still works.
    let (_, saved) = libraries.admin(
        Method::POST,
        "tagger/session/save",
        Some(json!({"trackIds": [track], "pathOverrides": {track: "New/Dir/song.mp3"}})),
    );
    assert_eq!(saved["savedCount"], 1, "{saved}");
    assert!(libraries.file("second", "New/Dir/song.mp3").exists());
}

#[test]
fn only_admins_change_library_files() {
    let libraries = Libraries::start("admin");
    let song = &libraries.second_song;
    let before = read(&libraries.file("second", SHARED_PATH));
    let set = json!({"set": [{"key": "TITLE", "value": "Changed"}]});
    for (method, endpoint, body) in [
        (
            Method::PATCH,
            format!("songs/{song}/tags"),
            Some(set.clone()),
        ),
        (
            Method::PATCH,
            "tagger/batch-tags".into(),
            Some(json!({"updates": [{"songId": song, "changes": set}]})),
        ),
        (
            Method::POST,
            "tagger/rename".into(),
            Some(json!({"renames": [{"songId": song, "newPath": "x.mp3"}]})),
        ),
        (
            Method::POST,
            "tagger/save".into(),
            Some(json!({"files": [], "rescan": false})),
        ),
        (
            Method::POST,
            "tagger/session/save".into(),
            Some(json!({"trackIds": [song], "pathOverrides": {}})),
        ),
        (
            Method::POST,
            "tagger/session/save-stream".into(),
            Some(json!({"trackIds": [song], "pathOverrides": {}})),
        ),
        (Method::POST, "tagger/upload".into(), None),
        // Lists every library's paths.
        (Method::GET, "tagger/song-paths".into(), None),
    ] {
        let (status, _) = libraries.call(LISTENER, method.clone(), &endpoint, body);
        assert_eq!(status, 401, "{method} {endpoint}");
    }
    assert!(read(&libraries.file("second", SHARED_PATH)) == before);

    // Reading a song's tags is part of its details and stays open.
    let (status, _) = libraries.call(LISTENER, Method::GET, &format!("songs/{song}/tags"), None);
    assert_eq!(status, 200);
}

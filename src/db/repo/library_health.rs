use crate::{db::Database, error::Result};
use sea_orm::{DbBackend, FromQueryResult, Statement};

async fn rows<T: FromQueryResult>(db: &Database, user: i64, sql: &str) -> Result<Vec<T>> {
    let backend = db.sea_backend();
    let query = sql.replace(
        ":user",
        if backend == DbBackend::Postgres {
            "$1"
        } else {
            "?1"
        },
    );
    Ok(T::find_by_statement(Statement::from_sql_and_values(
        backend,
        query,
        [user.into()],
    ))
    .all(db.conn())
    .await?)
}

#[derive(FromQueryResult, Default)]
pub(crate) struct Track {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub album: Option<String>,
    pub album_id: Option<String>,
    pub disc_number: i32,
    pub track_number: Option<i32>,
    pub duration: i64,
    pub file_path: String,
    pub folder_id: i64,
    pub folder: String,
    pub hash: Option<String>,
    pub no_year: bool,
    pub no_genre: bool,
    pub no_art: bool,
    pub no_wave: bool,
    pub no_gain: bool,
    pub no_bliss: bool,
}

// Keep the large binary columns in the database.
pub(crate) async fn tracks(db: &Database, user: i64) -> Result<Vec<Track>> {
    rows(
        db,
        user,
        r#"SELECT s.id,s.title,ar.name AS artist,al.name AS album,s.album_id,s.disc_number,
s.track_number,s.duration,s.file_path,m.id AS folder_id,m.name AS folder,s.full_file_hash AS hash,
COALESCE(s.year,0)<=0 AS no_year, TRIM(COALESCE(s.genre,''))='' AS no_genre,
(s.cover_art_hash IS NULL AND al.cover_art_hash IS NULL) AS no_art,
s.waveform_data IS NULL AS no_wave,s.computed_replaygain_track_gain IS NULL AS no_gain,
s.bliss_features IS NULL AS no_bliss
FROM songs s JOIN artists ar ON ar.id=s.artist_id LEFT JOIN albums al ON al.id=s.album_id
JOIN music_folders m ON m.id=s.music_folder_id AND m.enabled=TRUE
JOIN user_library_access a ON a.music_folder_id=m.id AND a.user_id=:user
WHERE s.marked_for_deletion_at IS NULL ORDER BY ar.name,al.name,s.disc_number,s.track_number,s.id"#,
    )
    .await
}

#[derive(FromQueryResult)]
pub(crate) struct Broken {
    pub playlist_id: String,
    pub name: String,
    pub position: i64,
    pub search: Option<String>,
}

pub(crate) async fn broken(db: &Database, user: i64) -> Result<Vec<Broken>> {
    rows(
        db,
        user,
        r#"SELECT p.id AS playlist_id,p.name,ps.position,ps.missing_search_text AS search
FROM playlists p JOIN playlist_songs ps ON ps.playlist_id=p.id LEFT JOIN songs s ON s.id=ps.song_id
WHERE p.owner_id=:user AND (s.id IS NULL OR s.marked_for_deletion_at IS NOT NULL)
ORDER BY p.name,ps.position"#,
    )
    .await
}

#[derive(FromQueryResult)]
pub(crate) struct FileRow {
    pub folder_id: i64,
    pub folder: String,
    pub root: String,
    pub file_path: Option<String>,
    pub deleted: bool,
}

// Include empty libraries and account for files still in the recycle bin.
pub(crate) async fn files(db: &Database, user: i64) -> Result<Vec<FileRow>> {
    rows(
        db,
        user,
        r#"SELECT m.id AS folder_id,m.name AS folder,m.path AS root,s.file_path,
s.marked_for_deletion_at IS NOT NULL AS deleted FROM music_folders m
JOIN user_library_access a ON a.music_folder_id=m.id AND a.user_id=:user
LEFT JOIN songs s ON s.music_folder_id=m.id WHERE m.enabled=TRUE ORDER BY m.id,s.file_path"#,
    )
    .await
}

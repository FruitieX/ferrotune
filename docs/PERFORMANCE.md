# Performance and database recovery

Run these commands from the repository root in `nix develop`. Build the current server with
`cargo build --bin ferrotune` before generating a library or running tests.

## Library queries

```sh
python3 -B scripts/benchmark_library.py --songs 100000 --runs 20 --seed 42
python3 -B scripts/benchmark_library.py --profile-sqlite snapshot.db --runs 20
```

The first command migrates a temporary SQLite database using the server, generates
metadata and FTS entries, runs ANALYZE, profiles the reads and removes the database.
Allow space for the database and journal. The second opens an existing SQLite snapshot
read-only. Use a copy so a long read transaction won't hold up WAL checkpoints.

The JSON contains SQLite query plans, row counts and first, median and 95th percentile
elapsed milliseconds for album order, a deep title page and a ranked FTS search for
“Echo”. These are isolated SQL reads including fetching results into Python. The first
read may already benefit from OS caching. Compare runs with the same seed, library
size, SQLite version and machine load. No media files, API requests or audio decoding
are involved.

For end-to-end queue timing with 5,000 and 20,000 playlist entries, run
`cargo test --test custom_tests bench_large_playlist_queue_start -- --ignored --nocapture`.
Set `FERROTUNE_TEST_BINARY` to a built release binary for release measurements.

## Web playback

After generating the normal test audio fixtures, run the following in the same shell.

```sh
(cd client && pnpm run build && pnpm exec playwright test e2e/playback-startup.spec.ts --project=chromium --workers=1 --repeat-each=5)
```

Each run logs and attaches JSON with the browser's elapsed time from double-clicking
an album track to the first playing event. This includes queue setup and buffering.
Device output latency is outside the measurement. Compare several samples under
similar conditions. The test requires playback to start but sets no performance target.

## Server cache

In Admin → Server cache, choose **Show usage** to inspect generated Opus files
and display artwork. Counts cover recognized media files and exclude sidecar bytes.
Clear each category separately. All users share these caches. A subsequent play
or artwork request can regenerate missing files. Keep each server's cache directories
private to that instance since reader tracking is local to the process.

A stream request can trigger a background eviction pass at most once per minute.
The least recently accessed complete transcodes go first. Active and incomplete
transcodes are protected, so usage may temporarily exceed
`FERROTUNE_TRANSCODE_CACHE_MAX_MB`. Zero disables automatic eviction.

## Database snapshots

Use a private directory on a filesystem that supports hard links. Snapshots contain
private account and session data. Protect them like the database, encrypt stored
copies and save the printed SHA-256 separately in a trusted location. Restore only
trusted backups. PostgreSQL dumps can execute SQL during restore. A checksum alone
cannot establish who produced the archive.

```sh
python3 -B scripts/database.py backup sqlite library.db snapshot.db
python3 -B scripts/database.py backup postgres ferrotune snapshot.dump
```

Run the command for your backend. SQLite uses the online backup API, including
committed WAL changes, then checks integrity and foreign keys. PostgreSQL uses
a custom-format pg_dump and checks its table of contents. Use standard libpq
connection settings such as PGHOST, PGPORT and PGUSER and a matching PostgreSQL
toolchain. Specify a simple lowercase database name. Use an account with access
to all application data. Back up the music, configuration, secrets and PostgreSQL
roles and grants separately.

## Restore drill and cutover

1. Set `EXPECTED_SHA256` to the recorded checksum for the chosen snapshot. Use a
   fresh path without SQLite sidecars or an unused PostgreSQL database name.
   PostgreSQL requires permission to create a database. Allow space for a private
   working copy of the archive and the restored database.
2. Run the matching command. Both leave the running server's configuration unchanged.

   ```sh
   python3 -B scripts/database.py restore sqlite snapshot.db recovered.db --sha256 "$EXPECTED_SHA256"
   python3 -B scripts/database.py restore postgres snapshot.dump recovered --sha256 "$EXPECTED_SHA256"
   ```

3. Check migration status, library counts and representative playlists in the new
   database. The tool checks the core schema and migration success. PostgreSQL
   restores in a single transaction under the restoring role. Reapply required
   permissions. A failed restore may leave the new database for inspection.
4. For cutover, stop writers first and preserve a separate snapshot of the current
   state. Writes since the selected backup will be absent. Point
   `FERROTUNE_DATABASE_URL` at the recovered copy, start Ferrotune and verify
   login and playback before reopening access. To roll back, stop the server,
   restore the previous URL and restart. Keep the original until verified.

Run `python3 -B scripts/test_database.py -v` as a non-root user for disposable
SQLite and socket-only PostgreSQL restore drills, including checksum and overwrite
failures. The rejected duplicate database creation is expected.

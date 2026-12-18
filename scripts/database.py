"""Create private snapshots and restore trusted backups to fresh destinations only."""

import argparse
from contextlib import closing
import hashlib
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
from tempfile import TemporaryDirectory

# Also reject empty databases and interrupted migrations.
SCHEMA = """SELECT s.id, s.album_id, a.artist_id, r.id, u.id
 FROM songs s, albums a, artists r, users u LIMIT 0"""
CHECK = """SELECT count(*) FROM _sqlx_migrations WHERE success
 AND NOT EXISTS (SELECT 1 FROM _sqlx_migrations WHERE NOT success)"""


def readonly(path):
    return sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro", uri=True)


def check_sqlite(path):
    with closing(readonly(path)) as db:
        db.execute(SCHEMA)
        if not db.execute(CHECK).fetchone()[0]:
            raise ValueError("Missing or incomplete migrations")
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if db.execute("PRAGMA foreign_key_check").fetchone():
            raise ValueError("Broken foreign keys")


def postgres_name(name):
    if not re.fullmatch("[a-z][a-z0-9_]{0,62}", name):
        raise ValueError("Use a simple lowercase PostgreSQL database name")


def check_postgres(name):
    result = subprocess.check_output(
        ["psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-d", name, "-c", SCHEMA, "-c", CHECK]
    )
    if int(result) < 1:
        raise ValueError("Missing or incomplete migrations")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def reject_sidecars(path):
    for suffix in ("-wal", "-shm", "-journal"):
        if os.path.lexists(str(path) + suffix):
            raise FileExistsError("SQLite sidecar present, choose a standalone path")


def publish(temp, destination):
    reject_sidecars(destination)
    temp.chmod(0o600)
    with temp.open("rb") as stream:
        os.fsync(stream.fileno())
    # Atomic, same filesystem, no replacement even for a dangling symlink.
    os.link(temp, destination)
    fd = os.open(destination.parent, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def backup(engine, source, destination):
    destination = Path(destination).absolute()
    with TemporaryDirectory(dir=destination.parent) as folder:
        temp = Path(folder) / "snapshot"
        if engine == "sqlite":
            with closing(readonly(Path(source))) as live, closing(sqlite3.connect(temp)) as out:
                live.backup(out, pages=1024)
                out.execute("PRAGMA journal_mode=delete")
            check_sqlite(temp)
        else:
            postgres_name(source)
            check_postgres(source)
            subprocess.run(["pg_dump", "-Fc", "--no-acl", "-f", temp, source], check=True)
            subprocess.run(["pg_restore", "--list", temp], stdout=subprocess.DEVNULL, check=True)
        checksum = digest(temp)
        publish(temp, destination)
        return checksum


def restore(engine, archive, destination, checksum):
    archive = Path(archive)
    if engine == "sqlite":
        reject_sidecars(archive)
        destination = Path(destination).absolute()
    else:
        postgres_name(destination)
    with TemporaryDirectory(dir=destination.parent if engine == "sqlite" else None) as folder:
        temp = Path(folder) / "snapshot"
        shutil.copyfile(archive, temp)
        if digest(temp) != checksum:
            raise ValueError("SHA-256 mismatch")
        if engine == "sqlite":
            check_sqlite(temp)
            publish(temp, destination)
        else:
            subprocess.run(["pg_restore", "--list", temp], stdout=subprocess.DEVNULL, check=True)
            subprocess.run(["createdb", "--template=template0", destination], check=True)
            subprocess.run(["pg_restore", "--single-transaction", "--no-owner",
                            "--no-acl", "-d", destination, temp], check=True)
            check_postgres(destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(required=True, dest="operation")
    for action in ("backup", "restore"):
        command = commands.add_parser(action)
        command.add_argument("engine", choices=["sqlite", "postgres"])
        command.add_argument("source")
        command.add_argument("destination")
        if action == "restore":
            command.add_argument("--sha256", required=True)
    args = parser.parse_args()
    try:
        if args.operation == "backup":
            print(backup(args.engine, args.source, args.destination))
        else:
            restore(args.engine, args.source, args.destination, args.sha256)
            print("Restored and checked. Server configuration unchanged.")
    except (ValueError, OSError, sqlite3.Error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{args.operation} failed: {error}\n")

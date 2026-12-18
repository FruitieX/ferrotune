"""Integration checks with real migrations, private files and a socket-only PG cluster."""

from contextlib import closing
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from urllib.parse import quote

from benchmark_library import profile, seed
from database import backup, digest, readonly, restore

BINARY = Path("target/debug/ferrotune").resolve()


class DatabaseTests(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.source = self.root / "source.db"
        self.archive = self.root / "snapshot"
        self.copy = self.root / "restored.db"

    def test_wal_snapshot_profile_and_no_overwrite(self):
        seed(self.source, 123, 42, BINARY)
        with closing(sqlite3.connect(self.source)) as db:
            db.execute("PRAGMA journal_mode=wal")
            db.execute("UPDATE songs SET title='Changed' WHERE id='s1'")
            db.commit()
            db.execute("UPDATE songs SET title='Uncommitted' WHERE id='s1'")
            checksum = backup("sqlite", self.source, self.archive)
            db.rollback()
        self.assertEqual(self.archive.stat().st_mode & 0o777, 0o600)
        with self.assertRaises(FileExistsError):
            backup("sqlite", self.source, self.archive)
        with self.assertRaises(ValueError):
            restore("sqlite", self.archive, self.copy, "0"*64)
        self.assertFalse(self.copy.exists())
        restore("sqlite", self.archive, self.copy, checksum)
        with closing(readonly(self.copy)) as db:
            self.assertEqual(db.execute("SELECT title FROM songs WHERE id='s1'").fetchone(), ("Changed",))
        results = profile(self.copy, 2)
        self.assertEqual(results["songs"], 123)
        for key, size in (("album", 10), ("search", 3), ("late_page", 100)):
            self.assertEqual(results["queries"][key]["rows"], size)
            self.assertTrue(results["queries"][key]["plan"])
        for suffix in ("", "-shm", "-wal", "-journal"):
            dest = self.root / "new"
            link = Path(str(dest) + suffix)
            link.symlink_to(self.root / "absent")
            with self.assertRaises(FileExistsError):
                restore("sqlite", self.archive, dest, checksum)
            self.assertTrue(link.is_symlink())
            link.unlink()
        with self.assertRaises(FileExistsError):
            restore("sqlite", self.archive, self.source, checksum)

    def test_corrupt_and_wrong_schema_rejected(self):
        self.archive.write_bytes(b"broken")
        with self.assertRaises(sqlite3.DatabaseError):
            restore("sqlite", self.archive, self.copy, digest(self.archive))
        self.assertFalse(self.copy.exists())
        with closing(sqlite3.connect(self.source)) as db:
            db.execute("CREATE TABLE unrelated(id integer)")
        with self.assertRaises(sqlite3.DatabaseError):
            backup("sqlite", self.source, self.copy)
        self.assertFalse(self.copy.exists())

    def test_postgres_round_trip(self):
        data = self.root / "pg"
        env = {k: v for k, v in os.environ.items() if not k.startswith("PG")}
        env.update(PGHOST=str(self.root), PGUSER="tester", PGDATABASE="postgres")
        self.enterContext(patch.dict(os.environ, env, clear=True))
        subprocess.run(["initdb", "-D", data, "-U", "tester", "-A", "trust",
                        "--no-locale", "-E", "UTF8"], check=True, stdout=subprocess.DEVNULL)
        ctl = ["pg_ctl", "-D", data, "-w"]
        subprocess.run([*ctl, "-o", f"-c listen_addresses= -k {self.root}",
                        "-l", self.root / "log", "start"], check=True)
        self.addCleanup(subprocess.run, [*ctl, "stop"], check=True)
        subprocess.run(["createdb", "original"], check=True)
        url = f"postgres://tester@localhost/original?host={quote(str(self.root), safe='')}"
        subprocess.run([BINARY, "scan", "--dry-run"], check=True, stdout=subprocess.DEVNULL,
                       env={**os.environ, "FERROTUNE_DATABASE_URL": url, "FERROTUNE_DATA_DIR": str(self.root)})
        subprocess.run(["psql", "-X", "-v", "ON_ERROR_STOP=1", "-d", "original", "-c",
                        "INSERT INTO artists (id,name) VALUES ('r1','Sam')"], check=True)
        checksum = backup("postgres", "original", self.archive)
        with self.assertRaises(ValueError):
            restore("postgres", self.archive, "restored", "0"*64)
        restore("postgres", self.archive, "restored", checksum)
        with self.assertRaises(subprocess.CalledProcessError):
            restore("postgres", self.archive, "restored", checksum)
        self.assertEqual(subprocess.check_output(["psql", "-XAt", "-d", "restored", "-c",
                         "SELECT name FROM artists WHERE id='r1'"]), b"Sam\n")


if __name__ == "__main__":
    unittest.main()

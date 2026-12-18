"""Profile fixed library reads against a disposable migrated SQLite library."""

import argparse
from contextlib import closing
import json
import math
import os
from pathlib import Path
import random
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
import time

from database import readonly


def seed(path, count, seed_value, binary):
    env = {**os.environ, "FERROTUNE_DATA_DIR": str(path.parent),
           "FERROTUNE_DATABASE_URL": f"sqlite://{path}"}
    subprocess.run([binary, "scan", "--dry-run"], env=env, check=True,
                   stdout=subprocess.DEVNULL)
    rng = random.Random(seed_value)
    albums = (count + 9) // 10
    artists = (count + 99) // 100
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        folder = db.execute("INSERT INTO music_folders(name,path) VALUES ('Generated','/synthetic')").lastrowid
        db.executemany("INSERT INTO artists(id,name,sort_name,album_count,song_count) VALUES (?,?,?,?,?)",
                       ((f"r{i}", f"Artist {i}", f"Artist {i}", min(10, albums-i*10),
                         min(100, count-i*100)) for i in range(artists)))
        db.executemany("INSERT INTO albums(id,name,artist_id,year,genre,song_count,duration) VALUES (?,?,?,?,?,?,?)",
                       ((f"a{i}", f"Album {i}", f"r{i//10}", 1980+i%45, f"Genre {i%20}",
                         min(10, count-i*10), 180*min(10, count-i*10)) for i in range(albums)))
        db.executemany("""INSERT INTO songs(id,title,album_id,artist_id,music_folder_id,
            track_number,disc_number,year,genre,duration,bitrate,file_path,file_size,file_format,file_mtime)
            VALUES (?,?,?,?,?,?,1,?,?,180,320,?,7200000,'mp3',1)""",
            ((f"s{i}", f"{'Echo' if i%50 == 0 else 'Song'} {rng.randrange(count)}",
              f"a{i//10}", f"r{i//100}", folder, 1+i%10, 1980+i//10%45,
              f"Genre {i//10%20}", f"/synthetic/{i}.mp3") for i in range(count)))
        db.execute("ANALYZE")


def profile(path, runs):
    with closing(readonly(path)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        count = db.execute("SELECT count(*) FROM songs").fetchone()[0]
        album = db.execute("SELECT id FROM albums ORDER BY id LIMIT 1").fetchone()
        queries = {
            "album": ("SELECT id FROM songs WHERE album_id=? ORDER BY disc_number,track_number,id",
                      album or (None,)),
            "late_page": ("SELECT id FROM songs ORDER BY title COLLATE NOCASE LIMIT 100 OFFSET ?",
                          (max(0, count-100),)),
            "search": ("SELECT song_id FROM songs_fts WHERE songs_fts MATCH ? ORDER BY rank LIMIT 100",
                       ("Echo",)),
        }
        report = {"songs": count, "runs": runs, "sqlite": sqlite3.sqlite_version, "queries": {}}
        for name, (sql, params) in queries.items():
            plan = [r[3] for r in db.execute("EXPLAIN QUERY PLAN " + sql, params)]
            times = []
            for _ in range(runs):
                start = time.perf_counter_ns()
                rows = db.execute(sql, params).fetchall()
                times.append((time.perf_counter_ns() - start) / 1e6)
            first = times[0]
            times.sort()
            report["queries"][name] = {
                "plan": plan, "rows": len(rows), "firstMs": first,
                "p50Ms": times[math.ceil(runs*.5)-1], "p95Ms": times[math.ceil(runs*.95)-1],
            }
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--songs", type=int, default=100000)
    parser.add_argument("--runs", type=int, default=10)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--binary", type=Path, default=Path("target/debug/ferrotune"))
    parser.add_argument("--profile-sqlite", type=Path, help="Read an existing snapshot instead of generating data")
    args = parser.parse_args()
    if args.runs < 1 or args.songs < 1:
        parser.error("Use positive song and run counts")
    if args.profile_sqlite:
        result = profile(args.profile_sqlite, args.runs)
    else:
        with TemporaryDirectory() as folder:
            path = Path(folder) / "library.db"
            seed(path, args.songs, args.seed, args.binary)
            result = profile(path, args.runs)
            result["seed"] = args.seed
    print(json.dumps(result, indent=2))

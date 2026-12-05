"""Build a small sermon database for scripture tests (pytest and node --test).

Creates a v3 database, fills the pre-v4 tables (sermons, scriptures,
sermon_scriptures) with synthetic sermons, then runs the remaining migrations,
so `scripture_refs` comes from the m0004 backfill.

Usage: python tests/fixtures/make_scripture_db.py <db path>
"""

import sqlite3
import sys
from pathlib import Path

INDEXER_DIR = Path(__file__).resolve().parents[2] / "src" / "Application" / "Indexer"
if str(INDEXER_DIR) not in sys.path:
    sys.path.insert(0, str(INDEXER_DIR))

from migrations import MIGRATIONS, run_migrations  # noqa: E402

# id: (title, preached_date, archived, [(reference, book, primary, context), ...])
SERMONS = {
    1: ("Called and Justified", "2024-01-07", 0, [
        ("Romans 8:28-30", "Romans", True, "Main text on the golden chain"),
        ("John 3:16-18", "John", False, "God so loved the world"),
    ]),
    2: ("Children of God", "2023-05-01", 0, [
        ("1 John 3:1", "1 John", True, "See what love the Father has given"),
        ("Romans 8", "Romans", False, "Life in the Spirit"),
    ]),
    3: ("The Gospel in Romans", "2022-03-01", 0, [
        ("Romans 1-11", "Romans", False, "The doctrinal half of Romans"),
    ]),
    4: ("Archived Duplicate", "2024-01-14", 1, [
        ("Romans 8:30", "Romans", True, "Archived copy"),
    ]),
    5: ("A Clean Heart", "2021-06-01", 0, [
        ("Psalm 51:2,7", "Psalm", True, "Wash me"),
        ("Psalms 23", "Psalms", False, "The Lord is my shepherd"),
    ]),
    6: ("Born Again", "2020-02-02", 0, [
        ("John 3:1-8", "John", True, "Nicodemus"),
        ("Judges 6:12", "Judges", False, "Mighty man of valour"),
        ("Hezekiah 4:2", "Hezekiah", False, "Not a real book"),
    ]),
    7: ("Contend for the Faith", "2019-09-09", 0, [
        ("Jude 3", "Jude", True, "Contend for the faith"),
    ]),
    8: ("Witnesses", "2018-01-01", 0, [
        ("Acts 3:1-4:16", "Acts", True, "Peter and John at the temple"),
        ("Romans", "Romans", False, "The whole letter"),
    ]),
    # Newest, but its Romans 8 citation is wider than sermon 2's
    9: ("Through Romans", "2025-06-01", 0, [
        ("Romans 5-8", "Romans", False, "Four chapters"),
        ("Romans 8:28", "Romans", False, "All things"),
        ("Psalm 23", "Psalm", False, "Cited by two sermons"),
    ]),
    # Only an unparseable citation (trailing text)
    10: ("Unparsed Only", "2026-01-01", 0, [
        ("Romans 8:28 KJV margin", "Romans", False, "Kept as raw text"),
    ]),
}


def build(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    run_migrations(conn, None, migrations=MIGRATIONS[:3])
    scripture_ids = {}
    for sermon_id, (title, date, archived, citations) in SERMONS.items():
        conn.execute(
            "INSERT INTO sermons (id, filename, filepath, file_hash, title, summary, preached_date, archived) "
            "VALUES (?, ?, ?, 'h', ?, 'Summary', ?, ?)",
            (sermon_id, f"{sermon_id}.docx", f"{sermon_id}.docx", title, date, archived),
        )
        for reference, book, primary, context in citations:
            if reference not in scripture_ids:
                cur = conn.execute("INSERT INTO scriptures (reference, book) VALUES (?, ?)", (reference, book))
                scripture_ids[reference] = cur.lastrowid
            conn.execute(
                "INSERT INTO sermon_scriptures (sermon_id, scripture_id, context, primary_scripture) "
                "VALUES (?, ?, ?, ?)",
                (sermon_id, scripture_ids[reference], context, int(primary)),
            )
    conn.commit()
    messages = []
    run_migrations(conn, None, output=lambda message, level="info": messages.append((level, message)))
    conn.close()
    return messages


if __name__ == "__main__":
    for level, message in build(sys.argv[1]):
        print(f"{level}: {message}")

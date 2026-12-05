"""Build a small sermon database for the query-layer tests (node --test).

Starts from the full-text fixture (tests/fixtures/make_search_db.py, itself
built on make_scripture_db.py through every migration) and adds what the
library views read: locations (one edited), an edited date, an undated
sermon, series order and a second and third series (one holding only the
archived sermon), a theme sharing a category's name, a theme also used by
the archived sermon, and a last-indexed time. Rebuilds `sermons_fts`.

Sermons after this (effective values; * = user edit):
  id  date          location        series            main text
   1  2024-01-07    OGBC            Romans Road #1    Romans 8:28-30
   2  2023-05-01    OGBC            -                 1 John 3:1
   3  2022-03-01    OGBC (online)*  Romans Road #2    -
   4  2024-01-14    OGBC            Old Copies        Romans 8:30     (archived)
   5  2021-06-01    WBC             -                 Psalm 51:2,7
   6  2020-02-02    OGBC            Holidays: Easter  John 3:1-8
   7  2019-09-15*   -               Holidays: Easter  Jude 3
   8  2018-01-01    Rising Star     -                 Acts 3:1-4:16   (title edited)
   9  2025-06-01    OGBC            Romans Road #3    -
  10  -             ''              -                 -               (unparsed ref only)

Usage: python tests/fixtures/make_query_db.py <db path>
"""

import importlib.util
import sqlite3
import sys
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent
INDEXER_DIR = FIXTURES.parents[1] / "src" / "Application" / "Indexer"
if str(INDEXER_DIR) not in sys.path:
    sys.path.insert(0, str(INDEXER_DIR))

import search_index  # noqa: E402
import topics  # noqa: E402

_spec = importlib.util.spec_from_file_location("make_search_db", FIXTURES / "make_search_db.py")
make_search_db = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(make_search_db)

LOCATIONS = {1: "OGBC", 2: "OGBC", 3: "WBC", 4: "OGBC", 5: "WBC", 6: "OGBC",
             7: None, 8: "Rising Star", 9: "OGBC", 10: ""}
OVERRIDES = [(3, "preached_location", "OGBC (online)"), (7, "preached_date", "2019-09-15")]
UNDATED = [10]
SERIES_ORDER = {1: 1, 3: 2, 9: 3}  # Romans Road (from make_search_db)
NEW_SERIES = {
    ("Holidays: Easter", "Holidays/Easter"): [6, 7],
    ("Old Copies", "Archive/Old Copies"): [4],
}
# (theme, sermon ids): Grace is also sermon 7's category; Hope is also on the archived 4
THEMES = [("Grace", [9]), ("Hope", [2, 4])]
LAST_UPDATED = "2026-01-02T10:00:00"


def build(path):
    messages = make_search_db.build(path)
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executemany("UPDATE sermons SET preached_location = ? WHERE id = ?",
                     [(loc, sid) for sid, loc in LOCATIONS.items()])
    conn.executemany("UPDATE sermons SET preached_date = NULL WHERE id = ?", [(sid,) for sid in UNDATED])
    conn.executemany("UPDATE sermons SET series_order = ? WHERE id = ?",
                     [(order, sid) for sid, order in SERIES_ORDER.items()])
    conn.executemany(
        "INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, ?, ?, '2026-01-01')",
        OVERRIDES,
    )
    for (name, folder), sermon_ids in NEW_SERIES.items():
        series_id = conn.execute("INSERT INTO series (name, folder_path) VALUES (?, ?)", (name, folder)).lastrowid
        conn.executemany("UPDATE sermons SET series_id = ? WHERE id = ?", [(series_id, sid) for sid in sermon_ids])
    for theme, sermon_ids in THEMES:
        conn.execute("INSERT OR IGNORE INTO themes (theme_name) VALUES (?)", (theme,))
        theme_id = conn.execute("SELECT id FROM themes WHERE theme_name = ?", (theme,)).fetchone()[0]
        conn.executemany("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (?, ?)",
                         [(sid, theme_id) for sid in sermon_ids])
    conn.execute("INSERT OR REPLACE INTO index_metadata (key, value) VALUES ('last_updated', ?)", (LAST_UPDATED,))
    # Topics changed: re-read the whole search view
    # The old tables were written: bring the topic tables (v6) in step
    topics.import_legacy_terms(conn)
    search_index.rebuild(conn)
    conn.commit()
    conn.close()
    return messages


if __name__ == "__main__":
    build(sys.argv[1])

"""Build a small sermon database for full-text search tests (pytest and node --test).

Starts from the scripture fixture (tests/fixtures/make_scripture_db.py, built
through every migration), then adds what the search index reads: series,
themes, categories, application points, a user edit and body text, and
rebuilds `sermons_fts`.

Usage: python tests/fixtures/make_search_db.py <db path>
"""

import importlib.util
import json
import sqlite3
import sys
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent
INDEXER_DIR = FIXTURES.parents[1] / "src" / "Application" / "Indexer"
if str(INDEXER_DIR) not in sys.path:
    sys.path.insert(0, str(INDEXER_DIR))

import search_index  # noqa: E402
import topics  # noqa: E402

_spec = importlib.util.spec_from_file_location("make_scripture_db", FIXTURES / "make_scripture_db.py")
make_scripture_db = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(make_scripture_db)

# sermon id -> body text (sermon 10 has none)
BODIES = {
    1: "All things work together for good. Forgiveness is offered to every sinner.",
    2: "The prodigal son came home and the father ran to meet him.",
    3: "Faith without works is dead. Show me your faith by your works.",
    4: "An archived copy about the prodigal son and forgiveness.",
    5: "Wash me & I shall be whiter than snow. <script>alert('x')</script> David's prayer.",
    6: "Ye must be born again, said Jesus to Nicodemus by night.",
    7: "Contend earnestly. Grace is not a licence; grace teaches us to say no.",
    8: "Peter and John healed the lame man at the temple gate.",
    9: "We read through Romans, chapter by chapter, from law to grace.",
}

THEMES = {1: ["Assurance", "Predestination"], 3: ["Hope"], 6: ["New Birth"]}
CATEGORIES = {1: "Salvation", 7: "Grace"}
SERIES = {"Romans Road": [1, 3, 9]}
METADATA = {
    1: {"application_points": [
        {"point": "Rest in His purpose", "description": "Trust the golden chain"},
        "Pray without ceasing",
    ], "tone": ["Encouraging"]},
    2: {"application_points": "not a list"},
    6: "not json at all",
}
# A user's edit of sermon 8's title (searched instead of the indexed one)
TITLE_OVERRIDE = (8, "Silver and Gold Have I None")


def build(path):
    messages = make_scripture_db.build(path)
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    for name, sermon_ids in SERIES.items():
        series_id = conn.execute(
            "INSERT INTO series (name, folder_path) VALUES (?, ?)", (name, f"Series/{name}")
        ).lastrowid
        conn.executemany("UPDATE sermons SET series_id = ? WHERE id = ?", [(series_id, i) for i in sermon_ids])
    for sermon_id, themes in THEMES.items():
        for theme in themes:
            theme_id = conn.execute("INSERT INTO themes (theme_name) VALUES (?)", (theme,)).lastrowid
            conn.execute("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (?, ?)", (sermon_id, theme_id))
    for sermon_id, category in CATEGORIES.items():
        category_id = conn.execute("INSERT INTO categories (category_name) VALUES (?)", (category,)).lastrowid
        conn.execute("INSERT INTO sermon_categories (sermon_id, category_id) VALUES (?, ?)", (sermon_id, category_id))
    for sermon_id, metadata in METADATA.items():
        value = metadata if isinstance(metadata, str) else json.dumps(metadata)
        conn.execute("UPDATE sermons SET additional_metadata = ? WHERE id = ?", (value, sermon_id))
    conn.execute(
        "INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, 'title', ?, '2026-01-01')",
        TITLE_OVERRIDE,
    )
    for sermon_id, body in BODIES.items():
        search_index.store_body(conn, sermon_id, body)
    # The old tables were written: bring the topic tables (v6) in step
    topics.import_legacy_terms(conn)
    search_index.rebuild(conn)
    conn.commit()
    conn.close()
    return messages


if __name__ == "__main__":
    build(sys.argv[1])

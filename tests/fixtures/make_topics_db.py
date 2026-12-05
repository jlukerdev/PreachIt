"""Build the query-layer fixture with a consolidated (curated) topic vocabulary.

Starts from tests/fixtures/make_query_db.py, adds a few raw terms, gives
sermon 3 a user-chosen topic, then applies this proposal through the
indexer's topics.apply_proposal (as the app's "Apply" does):

  Gospel:          Salvation (Salvation, Predestination, New Birth), Grace
  Christian Life:  Hope (Hope, Assurance), Prayer (no sermons)

Sermons after this (raw terms -> topics; * = user-chosen):
   1  Assurance, Predestination, Salvation   -> Hope, Salvation
   2  Hope; suggests "Lament"                 -> Hope
   3  Hope                                    -> Grace*
   4  Hope (archived)                         -> Hope
   5  Zeal (unmapped)                         -> none; "Zeal" waits for review
   6  New Birth                               -> Salvation
   7  Grace (category)                        -> Grace
   9  Grace                                   -> Grace

Usage: python tests/fixtures/make_topics_db.py <db path>
"""

import importlib.util
import sqlite3
import sys
from pathlib import Path

FIXTURES = Path(__file__).resolve().parent
INDEXER_DIR = FIXTURES.parents[1] / "src" / "Application" / "Indexer"
if str(INDEXER_DIR) not in sys.path:
    sys.path.insert(0, str(INDEXER_DIR))

import topics  # noqa: E402

_spec = importlib.util.spec_from_file_location("make_query_db", FIXTURES / "make_query_db.py")
make_query_db = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(make_query_db)

PROPOSAL = {
    "groups": [{"name": "Gospel"}, {"name": "Christian Life", "description": "Living it out"}],
    "topics": [
        {"name": "Salvation", "group": "Gospel"},
        {"name": "Grace", "group": "Gospel"},
        {"name": "Hope", "group": "Christian Life", "description": "Waiting on God"},
        {"name": "Prayer", "group": "Christian Life"},
    ],
    "mapping": {
        "Salvation": ["Salvation"],
        "Predestination": ["Salvation"],
        "New Birth": ["Salvation"],
        "Grace": ["Grace"],
        "Hope": ["Hope"],
        "Assurance": ["Hope"],
    },
}


def build(path):
    make_query_db.build(path)
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executemany(
        "INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (?, ?, ?, ?)",
        [(2, "suggestion", 0, "Lament"), (5, "theme", 0, "Zeal")],
    )
    topics.derive_sermon_topics(conn, 5)  # raw vocabulary: Zeal becomes a topic for now
    topics.set_user_topics(conn, 3, ["Grace"])
    summary = topics.apply_proposal(conn, PROPOSAL)
    conn.commit()
    conn.close()
    return summary


if __name__ == "__main__":
    print(build(Path(sys.argv[1])))

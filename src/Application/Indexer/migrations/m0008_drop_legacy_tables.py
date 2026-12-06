"""
Version 8: drop the tables only the classic interface read.

Until 2.2 the indexer still wrote the pre-2.0 tables next to their
replacements, so the classic interface kept working for one release:

- `themes`, `categories`, `sermon_themes`, `sermon_categories`: replaced by
  `sermon_raw_themes` (what Claude returned, backfilled by v6) and the topic
  tables derived from it;
- `scriptures`, `sermon_scriptures`: replaced by `scripture_refs`
  (backfilled by v4, with role, context and the raw text of each citation).

The classic interface is gone in 2.3, so nothing reads them any more. The
indexer wrote both sets of tables from the same analysis, and v4/v6
backfilled the new ones from the old, so they hold the same data. As a
check, a sermon with a (non-empty) theme, category or reference in the old
tables but no row at all in the table that replaced them is reported; the
runner backs the database up to `<db>.pre-v8.backup` before this runs.
"""

import sqlite3

VERSION = 8

# Join tables first: they reference the others
LEGACY_TABLES = (
    "sermon_themes",
    "sermon_categories",
    "sermon_scriptures",
    "themes",
    "categories",
    "scriptures",
)

# (what, tables the check reads, sermons with old data but no new rows).
# Empty names and references are left out: v4 and v6 skipped them on purpose.
_UNCOVERED = (
    (
        "themes",
        ("themes", "sermon_themes"),
        "SELECT COUNT(DISTINCT st.sermon_id) FROM sermon_themes st JOIN themes t ON t.id = st.theme_id"
        " WHERE trim(t.theme_name) != '' AND st.sermon_id IN (SELECT id FROM sermons)"
        " AND st.sermon_id NOT IN (SELECT sermon_id FROM sermon_raw_themes)",
    ),
    (
        "categories",
        ("categories", "sermon_categories"),
        "SELECT COUNT(DISTINCT sc.sermon_id) FROM sermon_categories sc JOIN categories c ON c.id = sc.category_id"
        " WHERE trim(c.category_name) != '' AND sc.sermon_id IN (SELECT id FROM sermons)"
        " AND sc.sermon_id NOT IN (SELECT sermon_id FROM sermon_raw_themes)",
    ),
    (
        "scripture references",
        ("scriptures", "sermon_scriptures"),
        "SELECT COUNT(DISTINCT ss.sermon_id) FROM sermon_scriptures ss JOIN scriptures sc ON sc.id = ss.scripture_id"
        " WHERE trim(sc.reference) != '' AND ss.sermon_id IN (SELECT id FROM sermons)"
        " AND ss.sermon_id NOT IN (SELECT sermon_id FROM scripture_refs)",
    ),
)


def _exists(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
    ).fetchone() is not None


def up(conn: sqlite3.Connection, report) -> None:
    present = [t for t in LEGACY_TABLES if _exists(conn, t)]
    for what, tables, sql in _UNCOVERED:
        if not all(t in present for t in tables):
            continue
        missing = conn.execute(sql).fetchone()[0]
        if missing:
            report(
                f"{missing} sermon(s) had {what} only in the old tables; they are in the "
                f"pre-v8 backup, and re-analysing those documents with Claude (Full re-index, "
                f"or --reanalyze) brings them back",
                "warning",
            )
    for table in present:
        conn.execute(f"DROP TABLE {table}")
    if _exists(conn, "sqlite_sequence"):
        conn.execute(
            "DELETE FROM sqlite_sequence WHERE name IN ('themes', 'categories', 'scriptures')"
        )
    report("Removed the tables only the classic interface read (themes, categories, scriptures)", "trace")

"""
Version 7: one name per place where a sermon was preached.

The same church is written several ways in footers ("OGBC", "Oak Grove
Baptist Church", "OGBC (online service)"). The user merges them in the app;
nothing here guesses.

- `locations`: the names the user settled on (unique, case-insensitive).
- `location_aliases`: other ways a location is written -> its location.
  Not tied to sermons, so re-indexing keeps them.

`v_sermons.preached_location` is now the location as merged: the effective
value (an edit, else the indexed one) looked up first as an alias, then as a
location name (both case-insensitive, trimmed), else left as written. The
value before that lookup is `preached_location_written`. Everything reading
the view (lists, filters, counts, the classic UI then) sees merged names, so a
count and its click always agree. The full-text index has no location
column, so it needs no rebuild.
"""

import sqlite3

from migrations.m0006_topics import V_SEARCH_DOCS

VERSION = 7

LOCATIONS = """
CREATE TABLE locations (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)
"""

LOCATION_ALIASES = """
CREATE TABLE location_aliases (
    alias TEXT PRIMARY KEY COLLATE NOCASE,
    location_id INTEGER NOT NULL REFERENCES locations(id) ON DELETE CASCADE
)
"""

V_SERMONS = """
CREATE VIEW v_sermons AS
WITH base AS (
    SELECT
        s.id,
        s.filename,
        s.filepath,
        s.file_hash,
        s.last_modified,
        s.indexed_at,
        CASE WHEN o_title.sermon_id IS NULL THEN s.title ELSE o_title.value END AS title,
        CASE WHEN o_summary.sermon_id IS NULL THEN s.summary ELSE o_summary.value END AS summary,
        s.series_id,
        s.series_order,
        CASE WHEN o_date.sermon_id IS NULL THEN s.preached_date ELSE o_date.value END AS preached_date,
        CASE WHEN o_location.sermon_id IS NULL THEN s.preached_location ELSE o_location.value END AS location_written,
        s.additional_metadata,
        s.archived,
        s.title AS indexed_title,
        s.summary AS indexed_summary,
        s.preached_date AS indexed_preached_date,
        s.preached_location AS indexed_preached_location,
        NULLIF(rtrim(
            CASE WHEN o_title.sermon_id IS NULL THEN '' ELSE 'title,' END
            || CASE WHEN o_summary.sermon_id IS NULL THEN '' ELSE 'summary,' END
            || CASE WHEN o_date.sermon_id IS NULL THEN '' ELSE 'preached_date,' END
            || CASE WHEN o_location.sermon_id IS NULL THEN '' ELSE 'preached_location,' END,
            ','), '') AS edited_fields
    FROM sermons s
    LEFT JOIN sermon_overrides o_title
        ON o_title.sermon_id = s.id AND o_title.field = 'title'
    LEFT JOIN sermon_overrides o_summary
        ON o_summary.sermon_id = s.id AND o_summary.field = 'summary'
    LEFT JOIN sermon_overrides o_date
        ON o_date.sermon_id = s.id AND o_date.field = 'preached_date'
    LEFT JOIN sermon_overrides o_location
        ON o_location.sermon_id = s.id AND o_location.field = 'preached_location'
)
SELECT
    b.id,
    b.filename,
    b.filepath,
    b.file_hash,
    b.last_modified,
    b.indexed_at,
    b.title,
    b.summary,
    b.series_id,
    b.series_order,
    b.preached_date,
    COALESCE(
        (SELECT l.name FROM location_aliases a JOIN locations l ON l.id = a.location_id
         WHERE a.alias = trim(b.location_written)),
        (SELECT l.name FROM locations l WHERE l.name = trim(b.location_written)),
        b.location_written
    ) AS preached_location,
    b.additional_metadata,
    b.archived,
    b.indexed_title,
    b.indexed_summary,
    b.indexed_preached_date,
    b.indexed_preached_location,
    b.edited_fields,
    b.location_written AS preached_location_written
FROM base b
"""


def up(conn: sqlite3.Connection, report) -> None:
    conn.execute(LOCATIONS)
    conn.execute(LOCATION_ALIASES)
    # v_search_docs reads v_sermons: re-create both (its text is unchanged)
    conn.execute("DROP VIEW v_search_docs")
    conn.execute("DROP VIEW v_sermons")
    conn.execute(V_SERMONS)
    conn.execute(V_SEARCH_DOCS)
    count = conn.execute(
        "SELECT COUNT(DISTINCT preached_location) FROM v_sermons WHERE IFNULL(preached_location, '') != ''"
    ).fetchone()[0]
    report(f"Locations: {count} distinct, none merged yet (merge them in Settings › Locations)", "trace")

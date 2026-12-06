"""
Version 2: user edits live in `sermon_overrides`; reads go through `v_sermons`.

The indexer writes only `sermons`; the app writes only `sermon_overrides` (plus
`sermons.archived`). So re-analysing a changed document updates the indexed
values without touching anything the user edited.

`v_sermons` has every `sermons` column, with title, summary, preached_date and
preached_location taken from an override row whenever one exists, even if its
value is NULL (that is how a user clears a date), so not a plain COALESCE.
It adds the indexed values as `indexed_<field>`, and `edited_fields`: the
overridden field names as a comma list in a fixed order, or NULL when none.
Each override is one primary-key lookup on (sermon_id, field).
"""

import sqlite3

VERSION = 2

SERMON_OVERRIDES = """
CREATE TABLE sermon_overrides (
    sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
    field TEXT NOT NULL
        CHECK (field IN ('title', 'summary', 'preached_date', 'preached_location')),
    value TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (sermon_id, field)
)
"""

V_SERMONS = """
CREATE VIEW v_sermons AS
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
    CASE WHEN o_location.sermon_id IS NULL THEN s.preached_location ELSE o_location.value END AS preached_location,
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
"""


def up(conn: sqlite3.Connection) -> None:
    conn.execute(SERMON_OVERRIDES)
    conn.execute(V_SERMONS)

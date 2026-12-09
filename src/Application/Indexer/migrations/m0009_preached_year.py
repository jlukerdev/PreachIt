"""
Version 9: a sermon can have a year without a full date.

A library organized by year folders knows the year a sermon was preached even
when neither the file name nor the document gives the day
(docs/library-layout-plan.md). No date is made up for it: the year has its
own column.

- `sermons.preached_year`: the year as indexed, backfilled here from
  `preached_date` where that starts with a year. From this version the
  indexer writes it with every sermon it writes (library_layout.merge): the
  year of the date, else of the year folder, else NULL.
- `v_sermons.preached_year`: the year of the date the user entered when the
  date is edited (an edit sets a full date, or clears it), otherwise the
  year of the indexed date, else the indexed year. `indexed_preached_year`
  is the column itself.

Everything else in the view is as in version 7. The full-text index has no
date column, so v_search_docs is only re-created (it reads v_sermons).
"""

import sqlite3

from migrations.m0006_topics import V_SEARCH_DOCS

VERSION = 9


def _year(expr: str) -> str:
    """SQL for the year a 'YYYY-…' value starts with, or NULL."""
    return (f"(CASE WHEN substr({expr}, 1, 4) GLOB '[0-9][0-9][0-9][0-9]' "
            f"THEN CAST(substr({expr}, 1, 4) AS INTEGER) END)")


V_SERMONS = f"""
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
        CASE WHEN o_date.sermon_id IS NULL
             THEN COALESCE({_year('s.preached_date')}, s.preached_year)
             ELSE {_year('o_date.value')} END AS preached_year,
        CASE WHEN o_location.sermon_id IS NULL THEN s.preached_location ELSE o_location.value END AS location_written,
        s.additional_metadata,
        s.archived,
        s.title AS indexed_title,
        s.summary AS indexed_summary,
        s.preached_date AS indexed_preached_date,
        s.preached_location AS indexed_preached_location,
        s.preached_year AS indexed_preached_year,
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
    b.preached_year,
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
    b.indexed_preached_year,
    b.edited_fields,
    b.location_written AS preached_location_written
FROM base b
"""


def up(conn: sqlite3.Connection, report) -> None:
    conn.execute("ALTER TABLE sermons ADD COLUMN preached_year INTEGER")
    filled = conn.execute(
        f"UPDATE sermons SET preached_year = {_year('preached_date')} WHERE {_year('preached_date')} IS NOT NULL"
    ).rowcount
    conn.execute("DROP VIEW v_search_docs")
    conn.execute("DROP VIEW v_sermons")
    conn.execute(V_SERMONS)
    conn.execute(V_SEARCH_DOCS)
    report(f"Preached year: recorded for {filled} sermon(s) from their dates", "trace")

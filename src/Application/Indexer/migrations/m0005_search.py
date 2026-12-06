"""
Version 5: sermon body text and a working full-text index.

`sermon_text` holds each sermon's body text as extracted from its document
(paragraphs and table cells in document order; headers and footers left out,
so the preached date/location footer is not searchable text). The indexer
fills it for every document it reads; `--rebuild-search` re-extracts it.

`v_search_docs` is one row per sermon (id = sermon id) with the text to
search, in the index's column order:
- title, summary: effective values from `v_sermons`, so user edits are found;
- topics: theme names then category names, comma-separated;
- scriptures: each `scripture_refs` row's display (raw text when unparsed),
  in citation order, "; "-separated;
- application_points: `additional_metadata.application_points` items
  ("point description" for objects, the string for strings);
- series: the series name;
- body: `sermon_text.body`.

`sermons_fts` is rebuilt as an FTS5 external-content index over that view
(the old one, over `sermons(filename, summary)`, was never populated).
Because it is external content:
- a row's index entry must be removed with the 'delete' command and the
  row's *old* values before the view's inputs change, then re-added
  (search_index.fts_remove / fts_add; the app does the same on edits);
- clearing is 'delete-all', never a plain DELETE;
- 'rebuild' re-reads the whole view (the indexer runs it at the end of
  every run).

FTS5 reads the view with virtual tables disallowed, so the view can't use
json_each/json_tree; application points are walked with a recursive CTE and
json_extract instead.

The 'delete' command must be given exactly the values that were indexed, and
the app recomputes them with its own SQLite build, so every concatenation
states its order (`group_concat(x, sep ORDER BY ...)`, SQLite 3.44+) rather
than relying on a sub-select's ORDER BY, which SQLite doesn't guarantee.
"""

import sqlite3

VERSION = 5

SERMON_TEXT = """
CREATE TABLE sermon_text (
    sermon_id INTEGER PRIMARY KEY REFERENCES sermons(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    extracted_at TEXT NOT NULL
)
"""

# '$.application_points[i]' for the CTE's i
_AP = "'$.application_points[' || n.i || ']'"

V_SEARCH_DOCS = f"""
CREATE VIEW v_search_docs AS
SELECT
    s.id AS id,
    s.title AS title,
    s.summary AS summary,
    (SELECT group_concat(name, ', ' ORDER BY kind, name, tid) FROM (
        SELECT 0 AS kind, t.theme_name AS name, t.id AS tid
        FROM sermon_themes st JOIN themes t ON t.id = st.theme_id
        WHERE st.sermon_id = s.id
        UNION ALL
        SELECT 1, c.category_name, c.id
        FROM sermon_categories sc JOIN categories c ON c.id = sc.category_id
        WHERE sc.sermon_id = s.id
    )) AS topics,
    (SELECT group_concat(COALESCE(r.display, r.raw), '; ' ORDER BY r.ordinal, r.id)
     FROM scripture_refs r
     WHERE r.sermon_id = s.id) AS scriptures,
    CASE WHEN json_valid(s.additional_metadata) THEN (
        WITH RECURSIVE n(i) AS (
            SELECT 0 WHERE json_array_length(s.additional_metadata, '$.application_points') > 0
            UNION ALL
            SELECT i + 1 FROM n
            WHERE i + 1 < json_array_length(s.additional_metadata, '$.application_points')
        )
        SELECT group_concat(point, ' ' ORDER BY i) FROM (
            SELECT n.i AS i, NULLIF(trim(CASE json_type(s.additional_metadata, {_AP})
                WHEN 'object' THEN
                    COALESCE(json_extract(s.additional_metadata, {_AP} || '.point'), '') || ' ' ||
                    COALESCE(json_extract(s.additional_metadata, {_AP} || '.description'), '')
                WHEN 'text' THEN json_extract(s.additional_metadata, {_AP})
            END), '') AS point
            FROM n
        )
    ) END AS application_points,
    ser.name AS series,
    st.body AS body
FROM v_sermons s
LEFT JOIN series ser ON ser.id = s.series_id
LEFT JOIN sermon_text st ON st.sermon_id = s.id
"""

SERMONS_FTS = """
CREATE VIRTUAL TABLE sermons_fts USING fts5(
    title, summary, topics, scriptures, application_points, series, body,
    content='v_search_docs',
    content_rowid='id',
    tokenize='porter unicode61',
    prefix='2 3'
)
"""


def up(conn: sqlite3.Connection) -> None:
    conn.execute("DROP TABLE IF EXISTS sermons_fts")
    conn.execute(SERMON_TEXT)
    conn.execute(V_SEARCH_DOCS)
    conn.execute(SERMONS_FTS)
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")

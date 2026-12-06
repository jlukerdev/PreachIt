"""
Version 6: one topic vocabulary in place of free-form themes and categories.

- `topic_groups`: the fixed taxonomy topics are grouped under (about 12-15
  parents such as "God's Character"). Kept in their own table so a sermon can
  only ever be tagged with a topic, never a group.
- `topics`: the vocabulary. `name` is unique (case-insensitive), `slug` is
  unique, `parent_id` is the group (NULL = not grouped yet).
- `topic_aliases`: other spellings of a topic (alias -> topic). One alias may
  stand for two topics ("Faith and Works" -> Faith, Works). An old term the
  consolidation merged, a renamed topic's old name, a merged topic's name.
- `sermon_raw_themes`: what Claude returned for each sermon, kept verbatim so
  terms can be re-mapped without calling Claude again. kind: 'topic' (the
  topics list of the current prompt), 'theme', 'category' (older prompts),
  'suggestion' (a proposed new topic).
- `sermon_topics`: a sermon's topics. source 'ai' rows are derived from its
  raw themes through topic names and aliases; once the user edits a sermon's
  topics, all its rows are 'user' and the indexer leaves them alone.
- `topic_suggestions`: the review queue. A name the indexer couldn't map
  (origin 'unknown') or a new topic Claude proposed ('suggested'), per sermon.
- `topic_rejections`: names the user rejected, so they aren't queued again.
  Not tied to sermons, so re-indexing everything keeps them.

Backfill: every sermon's themes and categories become raw themes, every
distinct name (case-insensitively; the first spelling met wins) becomes an
ungrouped topic, and each sermon gets its topics. That is the "raw"
vocabulary; consolidating it into a short grouped one is a separate,
reviewed step (consolidate_topics.py), which marks the vocabulary curated
in index_metadata ('topics_applied').

`v_search_docs.topics` (the full-text index's topics column) now reads the
sermon's topics by rank, so the view is re-created and the index rebuilt.
The old tables stayed, still written by the indexer, until v8 dropped them.
"""

import re
import sqlite3

VERSION = 6

TABLES = [
    """
    CREATE TABLE topic_groups (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        slug TEXT NOT NULL UNIQUE,
        description TEXT,
        position INTEGER NOT NULL DEFAULT 0
    )
    """,
    """
    CREATE TABLE topics (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        slug TEXT NOT NULL UNIQUE,
        parent_id INTEGER REFERENCES topic_groups(id) ON DELETE SET NULL,
        description TEXT
    )
    """,
    "CREATE INDEX idx_topics_parent ON topics(parent_id)",
    """
    CREATE TABLE topic_aliases (
        alias TEXT NOT NULL COLLATE NOCASE,
        topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        PRIMARY KEY (alias, topic_id)
    )
    """,
    "CREATE INDEX idx_topic_aliases_topic ON topic_aliases(topic_id)",
    """
    CREATE TABLE sermon_raw_themes (
        sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('topic', 'theme', 'category', 'suggestion')),
        ordinal INTEGER NOT NULL,
        raw TEXT NOT NULL,
        PRIMARY KEY (sermon_id, kind, ordinal)
    )
    """,
    """
    CREATE TABLE sermon_topics (
        sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
        topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
        rank INTEGER NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('ai', 'user')),
        PRIMARY KEY (sermon_id, topic_id)
    )
    """,
    "CREATE INDEX idx_sermon_topics_topic ON sermon_topics(topic_id)",
    """
    CREATE TABLE topic_suggestions (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE,
        sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
        origin TEXT NOT NULL CHECK (origin IN ('unknown', 'suggested')),
        created_at TEXT NOT NULL,
        UNIQUE (name, sermon_id)
    )
    """,
    """
    CREATE TABLE topic_rejections (
        name TEXT PRIMARY KEY COLLATE NOCASE,
        rejected_at TEXT NOT NULL
    )
    """,
]

# '$.application_points[i]' for the CTE's i
_AP = "'$.application_points[' || n.i || ']'"

V_SEARCH_DOCS = f"""
CREATE VIEW v_search_docs AS
SELECT
    s.id AS id,
    s.title AS title,
    s.summary AS summary,
    (SELECT group_concat(t.name, ', ' ORDER BY st.rank, t.name, t.id)
     FROM sermon_topics st JOIN topics t ON t.id = st.topic_id
     WHERE st.sermon_id = s.id) AS topics,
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


def _slug(name: str) -> str:
    """Frozen copy of the slug rule at version 6 (topics.slugify may change)."""
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("&", " and ").replace("'", "").replace("’", "")).strip("-")
    return slug or "topic"


def _clean(value) -> str:
    """Frozen copy of topics.clean_name at version 6: whitespace collapsed, '|' -> '/', at most 60 characters."""
    name = re.sub(r"\s+", " ", value or "").strip().replace("|", "/")
    return name[:60].strip()


def _fold(name: str) -> str:
    """ASCII-only lower case, as SQLite's NOCASE compares."""
    return re.sub(r"[A-Z]", lambda m: m.group(0).lower(), name)


def _unique_slug(name: str, taken: set) -> str:
    base = _slug(name)
    slug, n = base, 2
    while slug in taken:
        slug, n = f"{base}-{n}", n + 1
    taken.add(slug)
    return slug


def up(conn: sqlite3.Connection, report) -> None:
    for sql in TABLES:
        conn.execute(sql)

    # Raw themes: themes in the order they were linked, then the category
    for kind, sql in (
        ("theme", "SELECT st.sermon_id, t.theme_name FROM sermon_themes st JOIN themes t ON t.id = st.theme_id "
                  "ORDER BY st.sermon_id, st.rowid"),
        ("category", "SELECT sc.sermon_id, c.category_name FROM sermon_categories sc "
                     "JOIN categories c ON c.id = sc.category_id ORDER BY sc.sermon_id, sc.rowid"),
    ):
        ordinals = {}
        for sermon_id, raw in conn.execute(sql).fetchall():
            name = _clean(raw)
            if not name:
                continue
            conn.execute("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (?, ?, ?, ?)",
                         (sermon_id, kind, ordinals.get(sermon_id, 0), name))
            ordinals[sermon_id] = ordinals.get(sermon_id, 0) + 1

    # One topic per distinct name; the first spelling met (themes first) wins
    names = [row[0] for row in conn.execute("""
        SELECT raw FROM sermon_raw_themes
        ORDER BY CASE kind WHEN 'theme' THEN 0 ELSE 1 END, sermon_id, ordinal
    """)]
    seen = set()
    taken = set()
    for name in names:
        key = _fold(name)
        if key in seen:
            continue
        seen.add(key)
        conn.execute("INSERT INTO topics (name, slug) VALUES (?, ?)", (name, _unique_slug(name, taken)))

    # Each sermon's topics, ranked by first mention
    conn.execute("""
        INSERT INTO sermon_topics (sermon_id, topic_id, rank, source)
        SELECT sermon_id, topic_id, ROW_NUMBER() OVER (PARTITION BY sermon_id ORDER BY first) - 1, 'ai'
        FROM (
            SELECT r.sermon_id, t.id AS topic_id,
                   MIN(CASE r.kind WHEN 'theme' THEN 0 ELSE 1 END * 1000 + r.ordinal) AS first
            FROM sermon_raw_themes r JOIN topics t ON t.name = r.raw
            GROUP BY r.sermon_id, t.id
        )
    """)

    count = conn.execute("SELECT COUNT(*) FROM topics").fetchone()[0]
    tagged = conn.execute("SELECT COUNT(DISTINCT sermon_id) FROM sermon_topics").fetchone()[0]
    report(f"Topics: {count} from the existing themes and categories, on {tagged} sermon(s)", "trace")

    conn.execute("DROP VIEW v_search_docs")
    conn.execute(V_SEARCH_DOCS)
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")

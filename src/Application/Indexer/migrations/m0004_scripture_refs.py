"""
Version 4: `scripture_refs`, one row per parsed scripture reference.

Each row is a reference a sermon cites, as a verse range with numeric indexes
(``book_id * 1_000_000 + chapter * 1_000 + verse``; a whole chapter runs from
verse 1 to its last verse) for overlap queries, plus its role, the display
string, the raw text it came from and Claude's context sentence.

`start_ord` / `end_ord` are the same range as 1-based verse numbers across the
whole canon (Genesis 1:1 = 1, from bible_books.verse_counts). The `_idx`
values are not contiguous across chapter boundaries, so lengths and coverage
("how much of the searched passage does this ref cover") use the ordinals.

One raw citation can give several rows: "Psalm 51:2,7" gives Psalm 51:2 and
Psalm 51:7. Those rows share `raw`, `role`, `context` and `ordinal` (the
citation's position among the sermon's citations), so the citation can be
re-parsed from `scripture_refs` alone. A citation that cannot be parsed is kept
as one row with `raw` set and NULL book/indexes/display, never dropped.

Backfill: every `sermon_scriptures` row (joined to `scriptures`) in insertion
order; `primary_scripture = 1` becomes role 'main', everything else
'supporting'. The old tables stayed until v8 dropped them.

The backfill uses scripture_parser as it is when this migration runs, built
from the `bible_books` / `book_aliases` tables. Later parser changes are
applied to existing data with `sermon_indexer.py --reparse-scripture`, not by
editing this migration.
"""

import sqlite3
from typing import Callable, Optional

from scripture_parser import create_parser

VERSION = 4

SCRIPTURE_REFS = """
CREATE TABLE scripture_refs (
    id INTEGER PRIMARY KEY,
    sermon_id INTEGER NOT NULL REFERENCES sermons(id) ON DELETE CASCADE,
    book_id INTEGER REFERENCES bible_books(id),
    chapter_start INTEGER,
    verse_start INTEGER,
    chapter_end INTEGER,
    verse_end INTEGER,
    start_idx INTEGER,
    end_idx INTEGER,
    start_ord INTEGER,
    end_ord INTEGER,
    role TEXT NOT NULL CHECK (role IN ('main', 'reading', 'supporting', 'mention')),
    display TEXT,
    raw TEXT NOT NULL,
    context TEXT,
    ordinal INTEGER NOT NULL
)
"""

INDEXES = [
    "CREATE INDEX ix_ref_range ON scripture_refs(start_idx, end_idx)",
    "CREATE INDEX ix_ref_bookch ON scripture_refs(book_id, chapter_start, chapter_end)",
    "CREATE INDEX ix_ref_sermon ON scripture_refs(sermon_id, ordinal)",
]

_INSERT = """
INSERT INTO scripture_refs (
    sermon_id, book_id, chapter_start, verse_start, chapter_end, verse_end,
    start_idx, end_idx, start_ord, end_ord, role, display, raw, context, ordinal
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
"""


def _parser(conn: sqlite3.Connection):
    saved = conn.row_factory
    conn.row_factory = sqlite3.Row
    try:
        books = [dict(r) for r in conn.execute("SELECT * FROM bible_books ORDER BY id")]
        aliases = [dict(r) for r in conn.execute("SELECT alias, book_id FROM book_aliases")]
    finally:
        conn.row_factory = saved
    return create_parser(books, aliases)


def up(conn: sqlite3.Connection, report: Optional[Callable[..., None]] = None) -> None:
    report = report or (lambda message, level="info": None)

    conn.execute(SCRIPTURE_REFS)
    for statement in INDEXES:
        conn.execute(statement)

    parser = _parser(conn)
    citations = conn.execute("""
        SELECT ss.sermon_id, sc.reference, ss.primary_scripture, ss.context
        FROM sermon_scriptures ss
        JOIN scriptures sc ON sc.id = ss.scripture_id
        JOIN sermons s ON s.id = ss.sermon_id
        ORDER BY ss.sermon_id, ss.rowid
    """).fetchall()

    ordinals = {}
    refs = failed = skipped = 0
    for sermon_id, raw, primary, context in citations:
        raw = (raw or "").strip()
        if not raw:
            skipped += 1
            continue
        ordinal = ordinals.get(sermon_id, 0)
        ordinals[sermon_id] = ordinal + 1
        role = "main" if primary else "supporting"
        result = parser.parse(raw)
        if result.ok:
            for r in result.refs:
                conn.execute(_INSERT, (
                    sermon_id, r.book_id, r.chapter_start, r.verse_start, r.chapter_end, r.verse_end,
                    r.start_idx, r.end_idx, r.start_ord, r.end_ord, role, r.display, raw, context, ordinal,
                ))
                refs += 1
        else:
            conn.execute(_INSERT, (
                sermon_id, None, None, None, None, None, None, None, None, None, role, None, raw, context, ordinal,
            ))
            failed += 1
            report(f'Could not parse scripture reference "{raw}" (sermon {sermon_id}): {result.error}; '
                   f"kept unparsed", "warning")

    message = (f"Converted {len(citations) - skipped} scripture citation(s) into {refs} parsed reference(s); "
               f"{failed} could not be parsed")
    if skipped:
        message += f"; {skipped} empty citation(s) skipped"
    report(message, "warning" if failed else "info")

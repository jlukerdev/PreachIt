"""Writing and re-parsing `scripture_refs` (schema in migrations/m0004_scripture_refs.py).

A sermon's scripture citations are stored only in `scripture_refs`: each
citation (Claude's raw reference string, its role, its context sentence and its
position, `ordinal`) becomes one row per parsed reference, or one row with NULL
indexes when it can't be parsed. Rows from one citation share raw, role,
context and ordinal.

`scripture_refs.raw` is the text of record: `reparse_all` rebuilds the table
from it (grouped by sermon and ordinal), so re-parsing never needs Claude, the
documents, or the old `scriptures` / `sermon_scriptures` tables (which are kept
for one release and then dropped).
"""

import sqlite3
from typing import Any, Dict, Iterable, List, NamedTuple, Optional

from scripture_parser import ScriptureParser, create_parser

ROLES = ("main", "reading", "supporting", "mention")

_INSERT = """
INSERT INTO scripture_refs (
    sermon_id, book_id, chapter_start, verse_start, chapter_end, verse_end,
    start_idx, end_idx, start_ord, end_ord, role, display, raw, context, ordinal
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
"""


class Citation(NamedTuple):
    ordinal: int
    raw: str
    role: str
    context: Optional[str]


class Failure(NamedTuple):
    sermon_id: int
    raw: str
    error: str


def parser_from_db(conn: sqlite3.Connection) -> ScriptureParser:
    """A parser built from the `bible_books` and `book_aliases` tables."""
    saved = conn.row_factory
    conn.row_factory = sqlite3.Row
    try:
        books = [dict(r) for r in conn.execute("SELECT * FROM bible_books ORDER BY id")]
        aliases = [dict(r) for r in conn.execute("SELECT alias, book_id FROM book_aliases")]
    finally:
        conn.row_factory = saved
    return create_parser(books, aliases)


def citations_from_analysis(scriptures: Iterable[Dict[str, Any]]) -> List[Citation]:
    """Claude's `scriptures` list as citations. `primary` -> 'main', else 'supporting'.

    A `role` field, when present and valid, wins over `primary`. Empty
    references are skipped.
    """
    citations = []
    for item in scriptures or []:
        if not isinstance(item, dict):
            continue
        raw = str(item.get("reference") or "").strip()
        if not raw:
            continue
        role = item.get("role")
        if role not in ROLES:
            role = "main" if item.get("primary") else "supporting"
        context = item.get("context") or None
        citations.append(Citation(len(citations), raw, role, context))
    return citations


def write_citations(
    conn: sqlite3.Connection, parser: ScriptureParser, sermon_id: int, citations: Iterable[Citation]
) -> Dict[str, Any]:
    """Replace a sermon's `scripture_refs` rows. Returns counts and failures."""
    conn.execute("DELETE FROM scripture_refs WHERE sermon_id = ?", (sermon_id,))
    refs = 0
    failures: List[Failure] = []
    for c in citations:
        result = parser.parse(c.raw)
        if result.ok:
            for r in result.refs:
                conn.execute(_INSERT, (
                    sermon_id, r.book_id, r.chapter_start, r.verse_start, r.chapter_end, r.verse_end,
                    r.start_idx, r.end_idx, r.start_ord, r.end_ord, c.role, r.display, c.raw, c.context, c.ordinal,
                ))
                refs += 1
        else:
            conn.execute(_INSERT, (
                sermon_id, None, None, None, None, None, None, None, None, None,
                c.role, None, c.raw, c.context, c.ordinal,
            ))
            failures.append(Failure(sermon_id, c.raw, result.error or "unparseable"))
    return {"refs": refs, "failures": failures}


def reparse_all(conn: sqlite3.Connection, parser: Optional[ScriptureParser] = None) -> Dict[str, Any]:
    """Rebuild every sermon's `scripture_refs` rows from their stored raw citations.

    Runs in the caller's transaction (no commit). Returns
    ``{"sermons", "citations", "refs", "failures"}``.
    """
    parser = parser or parser_from_db(conn)
    rows = conn.execute("""
        SELECT sermon_id, ordinal, raw, role, context
        FROM scripture_refs
        GROUP BY sermon_id, ordinal
        ORDER BY sermon_id, ordinal
    """).fetchall()

    by_sermon: Dict[int, List[Citation]] = {}
    for sermon_id, ordinal, raw, role, context in rows:
        by_sermon.setdefault(sermon_id, []).append(Citation(ordinal, raw, role, context))

    refs = 0
    failures: List[Failure] = []
    for sermon_id, citations in by_sermon.items():
        result = write_citations(conn, parser, sermon_id, citations)
        refs += result["refs"]
        failures.extend(result["failures"])
    return {"sermons": len(by_sermon), "citations": len(rows), "refs": refs, "failures": failures}

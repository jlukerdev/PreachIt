"""Writing and re-parsing `scripture_refs` (schema in migrations/m0004_scripture_refs.py).

A sermon's scripture citations are stored only in `scripture_refs`: each
citation (Claude's raw reference string, its role, its context sentence and its
position, `ordinal`) becomes one row per parsed reference, or one row with NULL
indexes when it can't be parsed. Rows from one citation share raw, role,
context and ordinal.

`scripture_refs.raw` is the text of record: `reparse_all` rebuilds the table
from it (grouped by sermon and ordinal), so re-parsing never needs Claude, the
documents, or the old `scriptures` / `sermon_scriptures` tables (dropped in
schema v8).
"""

import re
import sqlite3
from typing import Any, Dict, Iterable, List, NamedTuple, Optional, Sequence, Tuple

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
    # Claude's book name, for the old `scriptures` table only (not stored in scripture_refs)
    book: Optional[str] = None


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


def normalize_role(value: Any) -> Optional[str]:
    """A role as returned by Claude ("Main", " mention ") -> one of ROLES, or None."""
    if not isinstance(value, str):
        return None
    role = value.strip().lower()
    return role if role in ROLES else None


def _truthy(value: Any) -> bool:
    """A `primary` flag as models write it: true, 1, "true", "yes"."""
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    if isinstance(value, str):
        return value.strip().lower() in ("true", "yes", "y", "1")
    return False


def citations_from_analysis(scriptures: Iterable[Dict[str, Any]]) -> List[Citation]:
    """Claude's `scriptures` list as citations.

    Each item's `role` (main|reading|supporting|mention, any case) is used
    when valid. Otherwise, for prompts that still ask for `primary` (e.g. a
    user's customised template from before roles), `primary` -> 'main', else
    'supporting'. Empty references are skipped.
    """
    citations = []
    for item in scriptures or []:
        if not isinstance(item, dict):
            continue
        raw = str(item.get("reference") or "").strip()
        if not raw:
            continue
        role = normalize_role(item.get("role"))
        if role is None:
            role = "main" if _truthy(item.get("primary")) else "supporting"
        context = item.get("context") if isinstance(item.get("context"), str) else None
        book = item.get("book") if isinstance(item.get("book"), str) else None
        citations.append(Citation(len(citations), raw, role, context or None, book))
    return citations


# How many non-empty lines at the top of the body count as the title/heading
HEADING_LINES = 3
# A letter or digit not preceded by one (dashes, quotes and other punctuation separate words)
_WORD_START = re.compile(r"(?<![^\W_])[^\W_]")


def heading_references(body: Optional[str], parser: ScriptureParser) -> List[Any]:
    """Scripture references written in the first HEADING_LINES non-empty lines
    of a sermon's body (its title and heading), in reading order.

    Every word start in those lines is tried as the start of a reference
    ("Amazing Grace – Ephesians 2:8-9" and "Grace—Ephesians 2:8-9" find
    Ephesians 2:8-9). Only references with a chapter count: a whole book
    ("Lessons from Mark") is a topic, not a text, and the parser's prefix
    rules already ignore names followed by other words ("Romans Road").
    """
    lines = [line.strip() for line in (body or "").splitlines() if line.strip()][:HEADING_LINES]
    found = []
    for line in lines:
        pos = 0
        for match in _WORD_START.finditer(line):
            if match.start() < pos:
                continue  # inside a reference already found
            result = parser.find_reference_prefix(line[match.start():])
            if result.refs and not result.error:
                found.extend(r for r in result.refs if not _is_whole_book(r, parser))
                consumed = len(line) - match.start() - len(result.rest)
                pos = match.start() + max(consumed, 1)
    return found


# Where a title line separates the title from its text: a spaced dash, a
# pipe, or a colon or comma followed by a space ("10:6" has no space)
_TITLE_SEPARATOR = re.compile(r"\s+[-–—]+\s+|\s*\|\s*|[:,]\s+")
_TITLE_PARENTHESES = re.compile(r"^(?P<title>.*?\S)\s*[(\[](?P<ref>[^()\[\]]+)[)\]]\s*$")


def title_without_reference(title: Optional[str], parser: ScriptureParser) -> Optional[str]:
    """A title with the scripture reference written beside it taken off.

    Sermon documents often head with "Title – Judges 10:6-16", and Claude
    then returns both as the title; the reference belongs with the
    scriptures. A reference after (or before) a separator, or in brackets
    at the end, is removed: "God is Faithful – Judges 10:6-16" and
    "God is Faithful (Judges 10:6-16)" give "God is Faithful". A title that
    is only a reference, or whose other part is also a reference, is kept,
    and so is a book name alone ("Mark: The Servant King").
    """
    if not isinstance(title, str) or not title.strip():
        return title
    text = title.strip()

    def is_reference(part: str) -> bool:
        # A book alone ("Mark: The Servant King") is a subject, not a text
        result = parser.parse(part.strip()) if part.strip() else None
        return bool(result and result.ok) and not any(_is_whole_book(r, parser) for r in result.refs)

    match = _TITLE_PARENTHESES.match(text)
    if match and is_reference(match.group("ref")) and not is_reference(match.group("title")):
        return match.group("title")
    separators = list(_TITLE_SEPARATOR.finditer(text))
    # The reference after the first separator it follows ("Title – Judges 10:6-16, 11:1")
    for sep in separators:
        left, right = text[:sep.start()], text[sep.end():]
        if is_reference(right) and left.strip() and not is_reference(left):
            return left.strip()
    # Or before the last one ("Judges 10:6-16 – Title")
    for sep in reversed(separators):
        left, right = text[:sep.start()], text[sep.end():]
        if is_reference(left) and right.strip() and not is_reference(right):
            return right.strip()
    return title


def _is_whole_book(ref: Any, parser: ScriptureParser) -> bool:
    whole = parser.parse(ref.book)
    return whole.ok and len(whole.refs) == 1 and \
        (whole.refs[0].start_idx, whole.refs[0].end_idx) == (ref.start_idx, ref.end_idx)


def _overlaps(a: Any, b: Any) -> bool:
    return a.start_idx <= b.end_idx and a.end_idx >= b.start_idx


def promote_heading_reference(
    citations: Sequence[Citation], body: Optional[str], parser: ScriptureParser
) -> Tuple[List[Citation], Optional[Citation]]:
    """When no citation has role 'main', make the sermon's title/heading text its main text.

    The heading references are those written in the body's first lines
    (`heading_references`). Going through them in order, the first citation
    whose parsed range overlaps one is promoted to 'main' (so a heading
    "Ephesians 2:8-9" promotes a citation "Ephesians 2:1-10"). Nothing changes
    when a main text exists, or no citation matches the heading.

    Returns (citations, the promoted citation or None).
    """
    citations = list(citations)
    if any(c.role == "main" for c in citations):
        return citations, None
    heading = heading_references(body, parser)
    if not heading:
        return citations, None
    parsed = [parser.parse(c.raw) for c in citations]
    for ref in heading:
        for i, result in enumerate(parsed):
            if result.ok and any(_overlaps(r, ref) for r in result.refs):
                promoted = citations[i]._replace(role="main")
                citations[i] = promoted
                return citations, promoted
    return citations, None


def stored_citations(conn: sqlite3.Connection, sermon_id: int) -> List[Citation]:
    """A sermon's citations as stored in `scripture_refs` (one per ordinal)."""
    rows = conn.execute("""
        SELECT ordinal, raw, role, context
        FROM scripture_refs
        WHERE sermon_id = ?
        GROUP BY ordinal
        ORDER BY ordinal
    """, (sermon_id,)).fetchall()
    return [Citation(ordinal, raw, role, context) for ordinal, raw, role, context in rows]


def _citation_key(raw: str) -> str:
    return " ".join(str(raw).split()).casefold()


def merge_roles(
    existing: Sequence[Citation], returned: Iterable[Dict[str, Any]], parser: ScriptureParser
) -> Tuple[List[Citation], int]:
    """Apply a scripture-roles answer to a sermon's stored citations.

    - Every stored citation is kept, in order, with its text and context. It
      takes the role of the returned reference with the same text
      (whitespace and case ignored) or, failing that, the same parsed
      range(s) ("Rom 8:28" answers "Romans 8:28"); with no answer, or an
      invalid role, it keeps its role. The first answer for a citation wins.
    - Other returned references are added after them (role 'mention' unless
      a valid one came back), except those whose every range lies within a
      stored citation's range, and repeats of one already added (same text
      or same ranges).
    Ordinals are renumbered. Returns (citations, number added).
    """
    def ranges(raw):
        parsed = parser.parse(raw)
        return [(r.start_idx, r.end_idx) for r in parsed.refs] if parsed.ok else None

    stored_keys = [_citation_key(c.raw) for c in existing]
    stored_ranges = [ranges(c.raw) for c in existing]
    stored_spans = [span for spans in stored_ranges if spans for span in spans]
    answers: Dict[int, Dict[str, Any]] = {}
    extras: List[Tuple[str, Optional[frozenset], Dict[str, Any]]] = []

    for item in returned or []:
        if not isinstance(item, dict) or not str(item.get("reference") or "").strip():
            continue
        raw = str(item["reference"]).strip()
        key = _citation_key(raw)
        spans = ranges(raw)
        if key in stored_keys:
            answers.setdefault(stored_keys.index(key), item)
            continue
        same_range = [i for i, r in enumerate(stored_ranges) if spans and r and frozenset(r) == frozenset(spans)]
        if same_range:
            answers.setdefault(same_range[0], item)
            continue
        if spans and all(any(s0 <= a and b <= s1 for s0, s1 in stored_spans) for a, b in spans):
            continue  # already covered by a stored citation
        span_set = frozenset(spans) if spans else None
        if any(k == key or (span_set is not None and sp == span_set) for k, sp, _ in extras):
            continue
        extras.append((key, span_set, item))

    result: List[Citation] = []
    for i, c in enumerate(existing):
        role = normalize_role((answers.get(i) or {}).get("role")) or c.role
        result.append(Citation(len(result), c.raw, role, c.context, c.book))
    for _, _, item in extras:
        context = item.get("context") if isinstance(item.get("context"), str) else None
        result.append(Citation(len(result), str(item["reference"]).strip(),
                               normalize_role(item.get("role")) or "mention", context or None))
    return result, len(extras)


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

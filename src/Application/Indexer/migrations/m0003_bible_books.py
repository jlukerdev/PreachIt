"""
Version 3: rebuild `bible_books` from data/bible_books.json; add `book_aliases`.

The baseline seed had "Psalm" and "Psalms" as two books, no Song of Solomon,
and New Testament sort_order restarting at 1. The table is dropped and rebuilt
with the 66 books in canonical order: id = sort_order = 1..66, testament
'OT'/'NT', chapter_count, verse_counts (JSON array text) and display_singular
("Psalm" for a single psalm), which is everything the scripture parsers need,
so they can be built from the database instead of the JSON file.

`book_aliases` holds every name and alias in the JSON, normalised the way
scripture_parser.normalize_alias does it ("1 Cor." -> "1cor", "Song of Songs"
-> "song of songs"). This module keeps a frozen copy of that function so the
migration never changes after shipping; a test checks the two still agree, and
if normalize_alias ever has to change, a new migration must re-seed the
aliases. Look an alias up with the same normalisation; the parsers
normalise whatever they are given, so `create_parser(books, aliases)` /
`createParser({books, aliases})` built from these rows behave exactly like
parsers built from the JSON.

Legacy `scriptures.book` values that are not a canonical book name but are a
known alias (in practice "Psalm") are renamed to the canonical name, and every
matched row's `testament` is set from `bible_books`, so the app's joins on
`bible_books.book_name` keep working and Psalm/Psalms list as one book. The
`reference` strings are left as they are.

The JSON is read when the migration runs, from the `data/` folder next to the
`migrations/` package (true in the repo and in the packaged `scripts/` folder).
"""

import json
import re
import sqlite3
from pathlib import Path
from typing import Any, Dict, List

VERSION = 3

DATA_FILE = Path(__file__).resolve().parent.parent / "data" / "bible_books.json"

BIBLE_BOOKS = """
CREATE TABLE bible_books (
    id INTEGER PRIMARY KEY,
    book_name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    testament TEXT NOT NULL CHECK (testament IN ('OT', 'NT')),
    sort_order INTEGER NOT NULL UNIQUE,
    chapter_count INTEGER NOT NULL CHECK (chapter_count > 0),
    verse_counts TEXT NOT NULL,
    display_singular TEXT
)
"""

BOOK_ALIASES = """
CREATE TABLE book_aliases (
    alias TEXT PRIMARY KEY COLLATE NOCASE,
    book_id INTEGER NOT NULL REFERENCES bible_books(id)
)
"""


# Frozen copy of scripture_parser.normalize_alias as of this migration: ASCII
# lower-case, dots to spaces, whitespace runs collapsed and trimmed, and the
# space after a leading Arabic numeral removed.
_WS_CHARS = "\t-\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_WS_RUN = re.compile("[%s]+" % _WS_CHARS)
_WS_EDGES = re.compile("^[%s]+|[%s]+$" % (_WS_CHARS, _WS_CHARS))
_NUMBER_SPACE = re.compile(r"^([0-9]) +(?=[a-z])")


def normalize_alias(text: str) -> str:
    s = "".join(chr(ord(c) + 32) if "A" <= c <= "Z" else c for c in text).replace(".", " ")
    s = _WS_EDGES.sub("", _WS_RUN.sub(" ", s))
    return _NUMBER_SPACE.sub(r"\1", s)


def load_books(path: Path = DATA_FILE) -> List[Dict[str, Any]]:
    """Read and sanity-check the book data; raises ValueError if it is malformed."""
    with open(path, encoding="utf-8") as f:
        books = json.load(f)
    if [b.get("id") for b in books] != list(range(1, 67)):
        raise ValueError("%s must list 66 books with ids 1..66 in order" % path.name)
    for book in books:
        counts = book.get("verse_counts") or []
        if book.get("testament") not in ("OT", "NT") or len(counts) != book.get("chapter_count"):
            raise ValueError("%s: bad entry for %r" % (path.name, book.get("name")))
    return books


def alias_rows(books: List[Dict[str, Any]]) -> List[tuple]:
    """(normalised alias, book_id) for every name and alias, without duplicates."""
    seen: Dict[str, int] = {}
    for book in books:
        for name in [book["name"]] + list(book.get("aliases") or []):
            key = normalize_alias(name)
            if not key:
                continue
            if seen.get(key, book["id"]) != book["id"]:
                raise ValueError("Alias %r belongs to two books (ids %s and %s)" % (name, seen[key], book["id"]))
            seen[key] = book["id"]
    return sorted(seen.items(), key=lambda item: (item[1], item[0]))


def _canonicalise_scriptures(conn: sqlite3.Connection) -> None:
    """Rename alias book names in `scriptures` (e.g. "Psalm") and refresh testaments."""
    if not conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'scriptures'"
    ).fetchone():
        return
    lookup = {
        alias: (name, testament)
        for alias, name, testament in conn.execute(
            "SELECT a.alias, b.book_name, b.testament "
            "FROM book_aliases a JOIN bible_books b ON b.id = a.book_id"
        )
    }
    stored = [r[0] for r in conn.execute("SELECT DISTINCT book FROM scriptures WHERE book IS NOT NULL")]
    for book in stored:
        match = lookup.get(normalize_alias(book))
        if match is None:
            continue
        name, testament = match
        conn.execute(
            "UPDATE scriptures SET book = ?, testament = ? WHERE book = ?",
            (name, testament, book),
        )


def up(conn: sqlite3.Connection) -> None:
    books = load_books()

    # Drops the old table's indexes and its sqlite_sequence entry with it
    conn.execute("DROP TABLE IF EXISTS bible_books")
    conn.execute(BIBLE_BOOKS)
    conn.executemany(
        "INSERT INTO bible_books "
        "(id, book_name, testament, sort_order, chapter_count, verse_counts, display_singular) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (
                b["id"], b["name"], b["testament"], b["id"], b["chapter_count"],
                json.dumps(b["verse_counts"], separators=(",", ":")), b.get("display_singular"),
            )
            for b in books
        ],
    )

    conn.execute(BOOK_ALIASES)
    conn.execute("CREATE INDEX idx_book_aliases_book ON book_aliases(book_id)")
    conn.executemany("INSERT INTO book_aliases (alias, book_id) VALUES (?, ?)", alias_rows(books))

    _canonicalise_scriptures(conn)

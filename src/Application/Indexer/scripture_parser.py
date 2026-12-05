"""Scripture reference parser.

Turns strings such as ``"Romans 8:28"``, ``"1Cor13:4-7"``, ``"Acts 3:1-4:16"``,
``"Psalm 51:2,7"`` or ``"Jude 3"`` into normalised references with numeric
range indexes (``book_id * 1_000_000 + chapter * 1_000 + verse``) suitable for
overlap queries.

The behaviour is shared with the JavaScript port at
``src/Application/App/electron/src/main/db/scripture.js``; both are tested
against ``tests/fixtures/scripture_cases.json``. Keep them in step.

Book data (names, chapter/verse counts, aliases) is injected at construction,
normally from ``data/bible_books.json`` (see :func:`load_books`) or, at
runtime, from the ``bible_books`` / ``book_aliases`` tables.

Grammar (after the book name):

* ``C`` / ``C-C`` -- whole chapter(s); ``C-C:V`` ends part-way into a chapter.
* ``C:V`` / ``C:V-V`` / ``C:V-C:V`` -- verses; ``.`` works in place of ``:``
  (``Jn 3.16``), as do ``v``, ``vv``, ``vs``, ``verse(s)`` (``Rom 8 vv. 1-4``).
* Verse suffixes ``a``/``b``/``c`` are ignored; ``f`` means the next verse and
  ``ff`` the rest of the chapter. ``V-V-V`` (seen in real data) spans first to
  last.
* Lists: after ``,`` a bare number stays at the level of the previous item
  (``51:2,7`` -> verse 7; ``Ps 1, 2`` -> chapter 2); after ``;`` it is a
  chapter (``Rom 8:1-4; 12``). A list item may start a new book.
* Single-chapter books (Obadiah, Philemon, 2-3 John, Jude): a bare number is a
  verse (``Jude 3``); ``Jude 1:3`` also works.
* A bare book name is the whole book.

Anything out of range (``Romans 17``, ``John 3:37``) or unparseable is an
error; the whole input fails rather than dropping part of it.
"""

import json
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

DATA_FILE = Path(__file__).resolve().parent / "data" / "bible_books.json"

BOOK_FACTOR = 1_000_000
CHAPTER_FACTOR = 1_000

# --- normalisation ---------------------------------------------------------

_DASHES = "‐‑‒–—―−﹘﹣－"
_DASH_TABLE = {ord(c): "-" for c in _DASHES}

# Whitespace, spelled out so Python and JS agree: Python's str.isspace() plus
# U+FEFF (BOM / zero-width no-break space), which JS's \s also covers, plus
# \x1c-\x1f and U+0085, which only Python's covers. Same list in scripture.js.
_WS_CHARS = "\t-\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
_WS = re.compile("[%s]" % _WS_CHARS)
_WS_RUN = re.compile("[%s]+" % _WS_CHARS)
_WS_EDGES = re.compile("^[%s]+|[%s]+$" % (_WS_CHARS, _WS_CHARS))
_REST_LEAD = re.compile("^[%s,;:.\\-]+" % _WS_CHARS)


def _strip(text: str) -> str:
    """Trim the whitespace in ``_WS_CHARS`` from both ends."""
    return _WS_EDGES.sub("", text)


def normalize_alias(text: str) -> str:
    """Normalise a book name or alias for lookup.

    Lower-case (ASCII), dots removed, whitespace collapsed, and the space after
    a leading Arabic numeral removed, so "1 Cor.", "1cor" and "1  COR" all give
    "1cor" while "I Cor" gives "i cor" (kept apart from "Icor"/"Isa").
    """
    s = _ascii_lower(text).replace(".", " ")
    s = _strip(_WS_RUN.sub(" ", s))
    return re.sub(r"^([0-9]) +(?=[a-z])", r"\1", s)


def _ascii_lower(text: str) -> str:
    return "".join(chr(ord(c) + 32) if "A" <= c <= "Z" else c for c in text)


def _prepare(text: str) -> str:
    """Length-preserving normalisation so positions map back to the input.

    ASCII lower-case, any dash -> "-", any whitespace -> " ", and a dot after a
    letter -> " " ("Rom.", "vv.", "ff."). Dots after digits are kept: they can
    stand for ":" ("Jn 3.16").
    """
    s = _ascii_lower(text.translate(_DASH_TABLE))
    s = _WS.sub(" ", s)
    return re.sub(r"(?<=[a-z])\.", " ", s)


# --- result types ----------------------------------------------------------


@dataclass(frozen=True)
class ScriptureRef:
    book_id: int
    book: str
    chapter_start: int
    verse_start: int
    chapter_end: int
    verse_end: int
    start_idx: int
    end_idx: int
    display: str
    # 1-based verse numbers across the whole canon (Genesis 1:1 = 1), so a
    # range's length in verses is end_ord - start_ord + 1. None when the book
    # data lacks verse counts or isn't the full canon in order.
    start_ord: Optional[int] = None
    end_ord: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ParseResult:
    refs: List[ScriptureRef] = field(default_factory=list)
    error: Optional[str] = None

    @property
    def ok(self) -> bool:
        return self.error is None


@dataclass
class PrefixResult:
    """Result of :meth:`ScriptureParser.find_reference_prefix`.

    ``refs`` is empty when the query does not start with a reference; ``rest``
    is then the whole (trimmed) query. ``error`` is set when the query starts
    with something reference-shaped that is out of range ("romans 17 hope").
    """

    refs: List[ScriptureRef] = field(default_factory=list)
    rest: str = ""
    error: Optional[str] = None


class ScriptureParseError(ValueError):
    pass


# --- token patterns (applied at a position; all allow leading spaces) -------

_NUM = re.compile(r" *(\d+)(?:[abc](?![a-z]))?", re.ASCII)
# ":" or "." when a number follows ("Jn 3.16").
_COLON = re.compile(r" *(?::|\.(?= *\d)) *(?=\d)", re.ASCII)
# Chapter/verse separator after a chapter number: ":" or a verse marker ("Rom 8 vv 1-4").
_CV_SEP = re.compile(r" *(?::|\.(?= *\d)|(?:vv|vss|vs|v|ver|verses|verse)(?![a-z])) *(?=\d)", re.ASCII)
_VERSE_MARK = re.compile(r" *(?:vv|vss|vs|v|ver|verses|verse)(?![a-z]) *(?=\d)", re.ASCII)
_CHAPTER_MARK = re.compile(r" *(?:chapters|chapter|chap|chs|ch)(?![a-z]) *(?=\d)", re.ASCII)
_DASH = re.compile(r" *-(?= *\d)", re.ASCII)
_FF = re.compile(r" *(ff|f)(?![a-z])", re.ASCII)
_LIST_SEP = re.compile(r" *([,;])", re.ASCII)
_TRAILING = re.compile(r"[ .,;:\-]+$", re.ASCII)  # applied after _prepare


class _Ctx:
    """List context: current book, chapter and level ("chapter" or "verse")."""

    __slots__ = ("book", "chapter", "level")

    def __init__(self, book: Dict[str, Any]):
        self.book = book
        if book["chapter_count"] == 1:
            self.chapter: Optional[int] = 1
            self.level = "verse"
        else:
            self.chapter = None
            self.level = "chapter"


class ScriptureParser:
    """Parser bound to one set of book data. Create with :func:`create_parser`."""

    def __init__(self, books: Iterable[Dict[str, Any]], aliases: Optional[Iterable[Any]] = None):
        self.books: Dict[int, Dict[str, Any]] = {}
        self._alias_map: Dict[str, int] = {}
        for raw in books:
            book = _coerce_book(raw)
            self.books[book["id"]] = book
            for name in [book["name"]] + list(raw.get("aliases") or []):
                self._add_alias(name, book["id"])
        for row in aliases or []:
            if isinstance(row, dict):
                self._add_alias(row["alias"], int(row["book_id"]))
            else:
                alias, book_id = row
                self._add_alias(alias, int(book_id))
        self._chapter_offsets = _chapter_offsets(self.books)

    def _add_alias(self, alias: str, book_id: int) -> None:
        key = normalize_alias(alias)
        if not key:
            return
        if book_id not in self.books:
            raise ValueError("Alias %r refers to unknown book id %s" % (alias, book_id))
        existing = self._alias_map.get(key)
        if existing is not None and existing != book_id:
            raise ValueError(
                "Alias %r maps to both %s and %s"
                % (alias, self.books[existing]["name"], self.books[book_id]["name"])
            )
        self._alias_map[key] = book_id

    # -- public API ---------------------------------------------------------

    def lookup_book(self, name: str) -> Optional[Dict[str, Any]]:
        """Return the book for an exact alias (after normalisation), or None."""
        book_id = self._alias_map.get(normalize_alias(name))
        return self.books[book_id] if book_id is not None else None

    def parse(self, text: str) -> ParseResult:
        """Parse a whole string as one or more references."""
        if text is None or not _strip(str(text)):
            return ParseResult([], "Empty reference")
        s = _prepare(str(text))
        s = _TRAILING.sub("", s.strip(" ").strip("()[]"))
        try:
            refs, pos = self._parse_list(s, 0, prefix_mode=False)
        except ScriptureParseError as exc:
            return ParseResult([], str(exc))
        if not refs:
            return ParseResult([], 'No book name recognised in "%s"' % _strip(str(text)))
        if s[pos:].strip(" "):
            return ParseResult([], 'Unexpected text "%s" in "%s"' % (s[pos:].strip(" "), _strip(str(text))))
        return ParseResult(refs, None)

    def find_reference_prefix(self, text: str) -> PrefixResult:
        """Parse the references at the start of a search query.

        "rom 8 suffering" -> Romans 8, rest "suffering". A bare book name only
        counts when nothing but the name (or a list separator) follows it, so
        "james" is James but "job loss" and "acts of kindness" are plain text.
        """
        original = "" if text is None else str(text)
        trimmed = _strip(original)
        s = _prepare(original)
        try:
            refs, pos = self._parse_list(s, 0, prefix_mode=True)
        except ScriptureParseError as exc:
            return PrefixResult([], trimmed, str(exc))
        if not refs:
            return PrefixResult([], trimmed, None)
        rest = original[pos:]
        rest = _strip(_REST_LEAD.sub("", rest))
        return PrefixResult(refs, rest, None)

    # -- internals ----------------------------------------------------------

    def _match_book(self, s: str, pos: int) -> Tuple[Optional[Dict[str, Any]], int]:
        """Longest alias match starting at ``pos`` (after spaces)."""
        n = len(s)
        start = pos
        while start < n and s[start] == " ":
            start += 1
        i = start
        while i < n and "0" <= s[i] <= "9" and i - start < 1:
            i += 1
        if i < n and s[i] == " " and i > start:
            while i < n and s[i] == " ":
                i += 1
        if i >= n or not ("a" <= s[i] <= "z"):
            return None, pos
        ends: List[int] = []
        while i < n and ("a" <= s[i] <= "z" or s[i] == " ") and i - start < 40:
            if "a" <= s[i] <= "z" and (i + 1 == n or not ("a" <= s[i + 1] <= "z")):
                ends.append(i + 1)
            i += 1
        for end in reversed(ends):
            book_id = self._alias_map.get(normalize_alias(s[start:end]))
            if book_id is not None:
                return self.books[book_id], end
        return None, pos

    def _parse_list(self, s: str, pos: int, prefix_mode: bool) -> Tuple[List[ScriptureRef], int]:
        book, pos2 = self._match_book(s, pos)
        if book is None:
            return [], pos
        refs: List[ScriptureRef] = []
        ctx = _Ctx(book)
        pos = pos2
        item = self._parse_item(s, pos, ctx)
        if item is None:
            # Bare book name.
            if prefix_mode and not _at_list_end(s, pos):
                return [], 0
            refs.append(self._whole_book(book))
        else:
            ref, pos = item
            refs.append(ref)

        while True:
            m = _LIST_SEP.match(s, pos)
            if not m:
                break
            try:
                step = self._parse_list_item(s, m.end(), m.group(1), ctx, prefix_mode)
            except ScriptureParseError:
                if prefix_mode:
                    break  # keep the refs parsed so far; the rest is query text
                raise
            if step is None:
                break
            ref, pos, ctx = step
            refs.append(ref)
        return refs, pos

    def _parse_list_item(
        self, s: str, pos: int, sep: str, ctx: _Ctx, prefix_mode: bool
    ) -> Optional[Tuple[ScriptureRef, int, _Ctx]]:
        """One item after a list separator, possibly naming a new book."""
        new_book, after_book = self._match_book(s, pos)
        if new_book is not None:
            new_ctx = _Ctx(new_book)
            item = self._parse_item(s, after_book, new_ctx)
            if item is not None:
                return item[0], item[1], new_ctx
            if prefix_mode and not _at_list_end(s, after_book):
                return None
            return self._whole_book(new_book), after_book, new_ctx
        level = "chapter" if sep == ";" and ctx.book["chapter_count"] > 1 else None
        item = self._parse_item(s, pos, ctx, level)
        if item is None:
            return None
        return item[0], item[1], ctx

    def _parse_item(
        self, s: str, pos: int, ctx: _Ctx, level: Optional[str] = None
    ) -> Optional[Tuple[ScriptureRef, int]]:
        """Parse one list item at ``pos``; None (nothing consumed) if none.

        ``level`` overrides the context level ("chapter" after ``;``). On
        success the context moves to the item's end chapter.
        """
        book = ctx.book
        level = level or ctx.level
        m = _CHAPTER_MARK.match(s, pos)
        if m:
            level, pos = "chapter", m.end()
        else:
            m = _VERSE_MARK.match(s, pos)
            if m:
                if ctx.chapter is None:
                    return None
                level, pos = "verse", m.end()

        m = _NUM.match(s, pos)
        if not m:
            return None
        n1 = int(m.group(1))
        pos = m.end()

        cv = _CV_SEP.match(s, pos)
        if cv:
            # C:V ...
            vm = _NUM.match(s, cv.end())
            chapter, v1, pos = n1, int(vm.group(1)), vm.end()
            return self._verse_tail(s, pos, ctx, chapter, v1)

        if level == "verse":
            return self._verse_tail(s, pos, ctx, ctx.chapter, n1)

        # Chapter level: C, C-C, C-C:V
        c_end, v_end = n1, None
        d = _DASH.match(s, pos)
        if d:
            m2 = _NUM.match(s, d.end())
            c_end, pos = int(m2.group(1)), m2.end()
            cv = _COLON.match(s, pos)
            if cv:
                vm = _NUM.match(s, cv.end())
                v_end, pos = int(vm.group(1)), vm.end()
        self._check_chapter(book, n1)
        self._check_chapter(book, c_end)
        if v_end is None:
            v_end = self._last_verse(book, c_end)
        else:
            self._check_verse(book, c_end, v_end)
        ref = self._make_ref(book, n1, 1, c_end, v_end)
        ctx.chapter, ctx.level = c_end, ("chapter" if v_end == self._last_verse(book, c_end) else "verse")
        return ref, pos

    def _verse_tail(self, s: str, pos: int, ctx: _Ctx, chapter: int, v1: int) -> Tuple[ScriptureRef, int]:
        """After ``chapter:v1``: optional f/ff, then -V, -C:V, -V-V..."""
        book = ctx.book
        self._check_chapter(book, chapter)
        self._check_verse(book, chapter, v1)
        c_end, v_end = chapter, v1
        ff = _FF.match(s, pos)
        if ff:
            pos = ff.end()
            last = self._last_verse(book, chapter)
            v_end = last if ff.group(1) == "ff" else min(v1 + 1, last)
        else:
            d = _DASH.match(s, pos)
            if d:
                m2 = _NUM.match(s, d.end())
                n2, pos = int(m2.group(1)), m2.end()
                cv = _COLON.match(s, pos)
                if cv:
                    vm = _NUM.match(s, cv.end())
                    c_end, v_end, pos = n2, int(vm.group(1)), vm.end()
                else:
                    v_end = n2
                    # "22-24-25": treat as 22-25.
                    while True:
                        d2 = _DASH.match(s, pos)
                        if not d2:
                            break
                        m3 = _NUM.match(s, d2.end())
                        v_end, pos = int(m3.group(1)), m3.end()
                self._check_chapter(book, c_end)
                ff = _FF.match(s, pos)
                if ff:
                    pos = ff.end()
                    if ff.group(1) == "ff":
                        v_end = self._last_verse(book, c_end)
            self._check_chapter(book, c_end)
            self._check_verse(book, c_end, v_end)
        ref = self._make_ref(book, chapter, v1, c_end, v_end)
        ctx.chapter, ctx.level = c_end, "verse"
        return ref, pos

    # -- validation and construction ---------------------------------------

    @staticmethod
    def _last_verse(book: Dict[str, Any], chapter: int) -> int:
        counts = book["verse_counts"]
        return counts[chapter - 1] if counts else 999

    def _check_chapter(self, book: Dict[str, Any], chapter: int) -> None:
        if chapter < 1 or chapter > book["chapter_count"]:
            raise ScriptureParseError(
                "%s has %d chapter%s (got %d)"
                % (book["name"], book["chapter_count"], "" if book["chapter_count"] == 1 else "s", chapter)
            )

    def _check_verse(self, book: Dict[str, Any], chapter: int, verse: int) -> None:
        last = self._last_verse(book, chapter)
        if verse < 1 or verse > last:
            raise ScriptureParseError(
                "%s %d has %d verses (got %d)" % (book["name"], chapter, last, verse)
            )

    def _whole_book(self, book: Dict[str, Any]) -> ScriptureRef:
        last_ch = book["chapter_count"]
        return self._make_ref(book, 1, 1, last_ch, self._last_verse(book, last_ch))

    def _make_ref(self, book: Dict[str, Any], c1: int, v1: int, c2: int, v2: int) -> ScriptureRef:
        start = book["id"] * BOOK_FACTOR + c1 * CHAPTER_FACTOR + v1
        end = book["id"] * BOOK_FACTOR + c2 * CHAPTER_FACTOR + v2
        if end < start:
            raise ScriptureParseError("Range ends before it starts")
        return ScriptureRef(
            book_id=book["id"],
            book=book["name"],
            chapter_start=c1,
            verse_start=v1,
            chapter_end=c2,
            verse_end=v2,
            start_idx=start,
            end_idx=end,
            display=format_reference(book, c1, v1, c2, v2),
            start_ord=self._verse_ord(book["id"], c1, v1),
            end_ord=self._verse_ord(book["id"], c2, v2),
        )

    def _verse_ord(self, book_id: int, chapter: int, verse: int) -> Optional[int]:
        if self._chapter_offsets is None:
            return None
        return self._chapter_offsets[book_id][chapter - 1] + verse


def format_reference(book: Dict[str, Any], c1: int, v1: int, c2: int, v2: int) -> str:
    """Canonical display string.

    Whole book -> "Philemon"; whole chapter(s) -> "Romans 8" / "Romans 8-9";
    otherwise "Romans 8:1-4" / "Acts 3:1-4:16". "Psalm" for a single psalm.
    """
    counts = book.get("verse_counts") or []
    last = lambda c: counts[c - 1] if counts else 999  # noqa: E731
    name = book["name"]
    if c1 == c2 and book.get("display_singular"):
        name = book["display_singular"]
    whole_chapters = v1 == 1 and v2 == last(c2)
    if whole_chapters and c1 == 1 and c2 == book["chapter_count"]:
        return book["name"]
    if whole_chapters:
        return "%s %d" % (name, c1) if c1 == c2 else "%s %d-%d" % (name, c1, c2)
    if c1 == c2:
        return "%s %d:%d" % (name, c1, v1) if v1 == v2 else "%s %d:%d-%d" % (name, c1, v1, v2)
    return "%s %d:%d-%d:%d" % (name, c1, v1, c2, v2)


def _chapter_offsets(books: Dict[int, Dict[str, Any]]) -> Optional[Dict[int, List[int]]]:
    """Verses before each chapter, counted across the canon, per book id.

    None unless the books are ids 1..N, all with verse counts.
    """
    ids = sorted(books)
    if ids != list(range(1, len(ids) + 1)) or any(not books[i]["verse_counts"] for i in ids):
        return None
    offsets: Dict[int, List[int]] = {}
    total = 0
    for book_id in ids:
        starts = []
        for count in books[book_id]["verse_counts"]:
            starts.append(total)
            total += count
        offsets[book_id] = starts
    return offsets


def _at_list_end(s: str, pos: int) -> bool:
    rest = s[pos:].lstrip(" ")
    return rest == "" or rest[0] in ",;"


def _coerce_book(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Accept JSON entries or DB rows (``book_name``, JSON-text verse_counts)."""
    counts = raw.get("verse_counts")
    if isinstance(counts, str):
        counts = json.loads(counts)
    name = raw.get("name") or raw.get("book_name")
    chapter_count = raw.get("chapter_count") or (len(counts) if counts else None)
    if not name or not chapter_count:
        raise ValueError("Book entry needs a name and chapter_count: %r" % (raw,))
    return {
        "id": int(raw["id"]),
        "name": name,
        "testament": raw.get("testament"),
        "chapter_count": int(chapter_count),
        "verse_counts": list(counts) if counts else None,
        "display_singular": raw.get("display_singular"),
    }


def load_books(path: Optional[Path] = None) -> List[Dict[str, Any]]:
    """Load ``bible_books.json`` (defaults to the copy next to this module)."""
    with open(path or DATA_FILE, encoding="utf-8") as f:
        return json.load(f)


def create_parser(books: Iterable[Dict[str, Any]], aliases: Optional[Iterable[Any]] = None) -> ScriptureParser:
    """Build a parser from book data.

    ``books``: entries shaped like ``bible_books.json`` (``id``, ``name`` or
    ``book_name``, ``chapter_count``, ``verse_counts`` list or JSON text,
    optional ``aliases``). ``aliases``: extra ``{"alias", "book_id"}`` rows or
    ``(alias, book_id)`` pairs, e.g. from the ``book_aliases`` table.
    """
    return ScriptureParser(books, aliases)


_default: Optional[ScriptureParser] = None


def default_parser() -> ScriptureParser:
    """Parser built from the bundled ``bible_books.json`` (cached)."""
    global _default
    if _default is None:
        _default = create_parser(load_books())
    return _default

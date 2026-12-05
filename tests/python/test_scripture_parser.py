"""Tests for scripture_parser and data/bible_books.json.

The shared cases in tests/fixtures/scripture_cases.json are also run by the
JavaScript port (tests/js/scripture.test.js).
"""

import json
from pathlib import Path

import pytest

from scripture_parser import (
    BOOK_FACTOR,
    CHAPTER_FACTOR,
    DATA_FILE,
    create_parser,
    default_parser,
    load_books,
    normalize_alias,
)

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "scripture_cases.json"
CASES = json.loads(FIXTURE.read_text(encoding="utf-8"))
KEYS = ("book", "chapter_start", "verse_start", "chapter_end", "verse_end")


def _summary(refs):
    return [{k: getattr(r, k) for k in KEYS} for r in refs]


@pytest.fixture(scope="module")
def parser():
    return default_parser()


# --- bible_books.json -------------------------------------------------------


def test_books_shape_and_order():
    books = load_books()
    assert [b["id"] for b in books] == list(range(1, 67))
    assert [b["testament"] for b in books] == ["OT"] * 39 + ["NT"] * 27
    names = [b["name"] for b in books]
    assert len(set(names)) == 66
    for expected in ("Genesis", "Psalms", "Song of Solomon", "1 Samuel", "Malachi", "Matthew", "Revelation"):
        assert expected in names
    assert names.index("Psalms") == 18 and names.index("Song of Solomon") == 21


def test_books_verse_counts():
    books = load_books()
    for b in books:
        assert b["chapter_count"] == len(b["verse_counts"]), b["name"]
        assert all(isinstance(v, int) and 1 < v <= 176 for v in b["verse_counts"]), b["name"]
    assert sum(b["chapter_count"] for b in books) == 1189
    # ESV versification: 23,145 OT + 7,958 NT (KJV has 3 John 1:14, i.e. 7,957).
    assert sum(sum(b["verse_counts"]) for b in books[:39]) == 23145
    assert sum(sum(b["verse_counts"]) for b in books[39:]) == 7958
    by_name = {b["name"]: b for b in books}
    assert by_name["Psalms"]["chapter_count"] == 150
    assert by_name["Psalms"]["verse_counts"][118] == 176
    assert by_name["Romans"]["verse_counts"][7] == 39
    assert by_name["John"]["verse_counts"][2] == 36
    single = sorted(b["name"] for b in books if b["chapter_count"] == 1)
    assert single == ["2 John", "3 John", "Jude", "Obadiah", "Philemon"]


def test_aliases_unique_and_unambiguous():
    books = load_books()
    seen = {}
    total = 0
    for b in books:
        assert b["name"] in b["aliases"], b["name"]
        for alias in b["aliases"]:
            total += 1
            key = normalize_alias(alias)
            assert key, alias
            assert seen.setdefault(key, b["id"]) == b["id"], "ambiguous alias %r" % alias
            assert "." not in alias, "dotted forms are handled by normalisation: %r" % alias
    assert 380 <= total <= 450
    for dropped in ("jo", "ph", "phi", "ju", "jud", "ez", "ja", "is", "am"):
        assert dropped not in seen, dropped
    create_parser(books)  # raises on any ambiguity


def test_normalize_alias():
    assert normalize_alias("1 Cor.") == "1cor"
    assert normalize_alias("1Cor") == "1cor"
    assert normalize_alias("  Song   of  Songs ") == "song of songs"
    assert normalize_alias("I Cor") == "i cor"
    assert normalize_alias("1st Corinthians") == "1st corinthians"


# --- shared fixture ---------------------------------------------------------


def test_fixture_size():
    assert len(CASES["cases"]) >= 120


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: repr(c["input"]))
def test_parse_case(parser, case):
    result = parser.parse(case["input"])
    if case["expect"] is None:
        assert result.refs == [] and result.error, case["note"]
        assert not result.ok
    else:
        assert result.error is None, (case["note"], result.error)
        assert _summary(result.refs) == case["expect"], case["note"]


@pytest.mark.parametrize("case", CASES["prefix_cases"], ids=lambda c: repr(c["input"]))
def test_prefix_case(parser, case):
    result = parser.find_reference_prefix(case["input"])
    assert result.rest == case["rest"], case["note"]
    if case["expect"] is None:
        assert result.refs == [], case["note"]
    else:
        assert _summary(result.refs) == case["expect"], case["note"]


@pytest.mark.parametrize("case", CASES["alias_cases"], ids=lambda c: repr(c["input"]))
def test_alias_case(case):
    assert normalize_alias(case["input"]) == case["expect"], case["note"]


# --- details not covered by the fixture shape -------------------------------


def test_indexes_and_display(parser):
    ref = parser.parse("Rom 8:28-30").refs[0]
    assert ref.book_id == 45
    assert ref.start_idx == 45 * BOOK_FACTOR + 8 * CHAPTER_FACTOR + 28 == 45008028
    assert ref.end_idx == 45008030
    assert ref.display == "Romans 8:28-30"

    chapter = parser.parse("romans 8").refs[0]
    assert (chapter.start_idx, chapter.end_idx) == (45008001, 45008039)
    assert chapter.display == "Romans 8"

    displays = {
        "Acts 3:1-4:16": "Acts 3:1-4:16",
        "Ps 23": "Psalm 23",
        "Pss 120-134": "Psalms 120-134",
        "Psalms": "Psalms",
        "Jude 3": "Jude 1:3",
        "Philemon": "Philemon",
        "Jude 1:1-25": "Jude",
        "Rom 8:1-39": "Romans 8",
        "Rom 8-9:5": "Romans 8:1-9:5",
        "1Cor13:4": "1 Corinthians 13:4",
    }
    for text, display in displays.items():
        assert parser.parse(text).refs[0].display == display, text
    # display round-trips
    for text in list(displays) + [c["input"] for c in CASES["cases"] if c["expect"]]:
        for ref in parser.parse(text).refs:
            again = parser.parse(ref.display).refs
            assert [r.to_dict() for r in again] == [ref.to_dict()], ref.display


def test_error_messages(parser):
    assert "16 chapters" in parser.parse("Romans 17").error
    assert "36 verses" in parser.parse("John 3:37").error
    assert parser.parse(None).error
    assert parser.find_reference_prefix("romans 17 hope").error


def test_to_dict(parser):
    d = parser.parse("Jn 3:16").refs[0].to_dict()
    assert set(d) == {
        "book_id", "book", "chapter_start", "verse_start", "chapter_end",
        "verse_end", "start_idx", "end_idx", "display", "start_ord", "end_ord",
    }


# Same values in tests/js/scripture.test.js
VERSE_ORDS = {
    "Gen 1:1": [(1, 1)],
    "Genesis 2": [(32, 56)],
    "Rev 22:21": [(31103, 31103)],
    "Romans 8": [(28118, 28156)],
    "Romans 1-11": [(27932, 28246)],
    "Acts 3:1-4:16": [(26998, 27039)],
    "Ps 51:2,7": [(14694, 14694), (14699, 14699)],
}


@pytest.mark.parametrize("text", sorted(VERSE_ORDS))
def test_canon_verse_ordinals(parser, text):
    assert [(r.start_ord, r.end_ord) for r in parser.parse(text).refs] == VERSE_ORDS[text]


def test_canon_verse_ordinals_need_the_full_canon():
    books = [{"id": 45, "name": "Romans", "chapter_count": 16, "aliases": ["Rom"]}]
    assert create_parser(books).parse("Rom 8").refs[0].start_ord is None


def test_db_shaped_input():
    """Rows as the app/indexer would read them from bible_books + book_aliases."""
    books = load_books()
    rows = [
        {"id": b["id"], "book_name": b["name"], "testament": b["testament"],
         "chapter_count": b["chapter_count"], "verse_counts": json.dumps(b["verse_counts"])}
        for b in books
    ]
    aliases = [{"alias": a, "book_id": b["id"]} for b in books for a in b["aliases"]]
    p = create_parser(rows, aliases)
    assert _summary(p.parse("1Co 13:4").refs) == _summary(default_parser().parse("1 Corinthians 13:4").refs)
    p2 = create_parser(rows, [(a["alias"], a["book_id"]) for a in aliases])
    assert p2.lookup_book("Ps")["name"] == "Psalms"


def test_conflicting_alias_rejected():
    books = load_books()
    with pytest.raises(ValueError):
        create_parser(books, [{"alias": "Jn", "book_id": 1}])
    with pytest.raises(ValueError):
        create_parser(books, [{"alias": "Foo", "book_id": 99}])


def test_without_verse_counts():
    """Falls back to verse 999 when counts are missing (no verse validation)."""
    books = [{"id": 45, "name": "Romans", "chapter_count": 16, "aliases": ["Rom"]}]
    p = create_parser(books)
    ref = p.parse("Rom 8").refs[0]
    assert (ref.verse_start, ref.verse_end) == (1, 999)
    assert p.parse("Rom 17").error


def test_lookup_book(parser):
    assert parser.lookup_book("song of songs")["name"] == "Song of Solomon"
    assert parser.lookup_book("1 Cor.")["id"] == 46
    assert parser.lookup_book("Jo") is None


def test_data_file_location():
    assert DATA_FILE.name == "bible_books.json" and DATA_FILE.exists()

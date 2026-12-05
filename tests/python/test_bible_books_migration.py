"""Migration 3: bible_books rebuilt from data/bible_books.json, book_aliases seeded."""

import json
import os
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import migrations
from migrations import CURRENT_VERSION, MIGRATIONS, get_schema_version, run_migrations
from migrations import m0003_bible_books as m0003
from scripture_parser import create_parser, load_books, normalize_alias

REPO_ROOT = Path(__file__).resolve().parents[2]
INDEXER_DIR = REPO_ROOT / "src" / "Application" / "Indexer"
FIXTURES = Path(__file__).resolve().parent / "fixtures"
LEGACY_SCHEMA = (FIXTURES / "legacy_v1_schema.sql").read_text(encoding="utf-8")
CASES = json.loads((REPO_ROOT / "tests" / "fixtures" / "scripture_cases.json").read_text(encoding="utf-8"))
JSON_BOOKS = load_books()

# databaseService.getAllScriptures' join, for checking legacy rows still sort
APP_SCRIPTURE_JOIN = """
    SELECT sc.book, sc.testament, bb.sort_order
    FROM scriptures sc
    LEFT JOIN bible_books bb ON LOWER(sc.book) = LOWER(bb.book_name)
    ORDER BY sc.id
"""


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def book_rows(conn):
    conn.row_factory = sqlite3.Row
    rows = [dict(r) for r in conn.execute("SELECT * FROM bible_books ORDER BY id")]
    conn.row_factory = None
    return rows


def alias_rows(conn):
    return conn.execute("SELECT alias, book_id FROM book_aliases ORDER BY alias").fetchall()


def sql_names(conn, kind):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = ?", (kind,))}


@pytest.fixture
def fresh(tmp_path):
    conn = connect(tmp_path / "fresh.db")
    run_migrations(conn, None)
    yield conn
    conn.close()


def build_legacy_db(path):
    """A pre-migration database: the old 66-row seed and some scripture rows."""
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    MIGRATIONS[0].up(conn)  # fills the empty bible_books with the original seed
    conn.executemany(
        "INSERT INTO scriptures (id, reference, book, chapter, verse_start, verse_end, testament) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            (1, "Psalm 23", "Psalm", 23, None, None, "OT"),
            (2, "Psalms 1:1-3", "Psalms", 1, 1, 3, "OT"),
            (3, "Romans 8:28", "Romans", 8, 28, 28, "NT"),
            (4, "Song of Songs 2:4", "Song of Songs", 2, 4, 4, None),  # unknown to the old seed
            (5, "Hezekiah 1", "Hezekiah", 1, None, None, None),  # not a book: left alone
            (6, "Genesis", None, None, None, None, None),
        ],
    )
    conn.commit()
    conn.close()


# ---------------------------------------------------------------- bible_books

def test_fresh_database_has_66_canonical_books(fresh):
    assert get_schema_version(fresh) == CURRENT_VERSION
    rows = book_rows(fresh)
    assert len(rows) == 66
    assert [r["id"] for r in rows] == list(range(1, 67))
    assert [r["sort_order"] for r in rows] == list(range(1, 67))
    assert {r["testament"] for r in rows[:39]} == {"OT"} and {r["testament"] for r in rows[39:]} == {"NT"}
    names = [r["book_name"] for r in rows]
    assert names == [b["name"] for b in JSON_BOOKS]
    assert "Psalm" not in names and names.count("Psalms") == 1 and names[18] == "Psalms"
    assert names[21] == "Song of Solomon"
    assert (rows[39]["book_name"], rows[39]["sort_order"]) == ("Matthew", 40)
    assert rows[-1]["book_name"] == "Revelation"
    for row, book in zip(rows, JSON_BOOKS):
        assert row["chapter_count"] == book["chapter_count"]
        assert json.loads(row["verse_counts"]) == book["verse_counts"]
        assert row["display_singular"] == book.get("display_singular")
    assert rows[18]["display_singular"] == "Psalm"


def test_book_name_lookup_is_case_insensitive(fresh):
    # sermon_indexer and the app look books up by name ignoring case
    assert fresh.execute("SELECT id FROM bible_books WHERE book_name = 'psalms'").fetchone() == (19,)
    with pytest.raises(sqlite3.IntegrityError):
        fresh.execute("INSERT INTO bible_books VALUES (67, 'PSALMS', 'OT', 67, 1, '[1]', NULL)")
    with pytest.raises(sqlite3.IntegrityError):
        fresh.execute("INSERT INTO bible_books VALUES (67, 'Enoch', 'Apocrypha', 67, 1, '[1]', NULL)")


# ---------------------------------------------------------------- book_aliases

def test_aliases_are_seeded_normalised(fresh):
    rows = alias_rows(fresh)
    expected = {
        normalize_alias(a): b["id"] for b in JSON_BOOKS for a in [b["name"]] + b["aliases"]
    }
    assert dict(rows) == expected
    assert len(rows) >= 400
    # Stored exactly as normalize_alias produces them, so a lookup normalises the same way
    assert all(alias == normalize_alias(alias) for alias, _ in rows)
    # Every book is reachable by its own name
    assert {book_id for _, book_id in rows} == set(range(1, 67))
    assert fresh.execute("PRAGMA foreign_key_check(book_aliases)").fetchall() == []


@pytest.mark.parametrize("text, book_id", [
    ("Psalm", 19), ("Ps", 19), ("Psalms", 19), ("Song of Songs", 22), ("SoS", 22),
    ("1 Cor.", 46), ("1co", 46), ("I Cor", 46), ("Jn", 43), ("1 John", 62), ("Rev", 66),
])
def test_alias_lookup(fresh, text, book_id):
    row = fresh.execute("SELECT book_id FROM book_aliases WHERE alias = ?", (normalize_alias(text),)).fetchone()
    assert row == (book_id,)
    # COLLATE NOCASE: upper-case input still matches
    assert fresh.execute(
        "SELECT book_id FROM book_aliases WHERE alias = ?", (normalize_alias(text).upper(),)
    ).fetchone() == (book_id,)


def test_frozen_normaliser_matches_the_parser():
    """m0003 keeps its own copy of normalize_alias. If this fails, the parser's
    normalisation changed: add a migration that re-seeds book_aliases."""
    inputs = [a for b in JSON_BOOKS for a in [b["name"]] + b["aliases"]]
    for key in ("cases", "prefix_cases", "alias_cases"):
        inputs += [c["input"] for c in CASES[key]]
    inputs += ["", "  ", "\ufeff1\u00a0Cor.", "2 JOHN", "1st Corinthians", "Song\x1cof\x85Songs"]
    assert len(inputs) > 600
    for text in inputs:
        assert m0003.normalize_alias(text) == normalize_alias(text), repr(text)


def test_conflicting_aliases_in_the_data_are_rejected():
    books = [dict(b, aliases=list(b["aliases"])) for b in JSON_BOOKS]
    books[0]["aliases"].append("Jn")
    with pytest.raises(ValueError, match="two books"):
        m0003.alias_rows(books)


def test_malformed_data_file_is_rejected(tmp_path):
    bad = tmp_path / "bible_books.json"
    bad.write_text(json.dumps(JSON_BOOKS[:65]), encoding="utf-8")
    with pytest.raises(ValueError):
        m0003.load_books(bad)


# ---------------------------------------------------------------- parsers fed from the DB

def parser_from_db(conn):
    conn.row_factory = sqlite3.Row
    books = [dict(r) for r in conn.execute("SELECT * FROM bible_books ORDER BY id")]
    aliases = [dict(r) for r in conn.execute("SELECT alias, book_id FROM book_aliases")]
    conn.row_factory = None
    return create_parser(books, aliases)


def test_parser_built_from_db_matches_parser_built_from_json(fresh):
    from_db = parser_from_db(fresh)
    from_json = create_parser(JSON_BOOKS)

    assert from_db._alias_map == from_json._alias_map
    assert from_db.books == from_json.books

    def dump(result):
        return ([r.to_dict() for r in result.refs], result.error)

    for case in CASES["cases"]:
        assert dump(from_db.parse(case["input"])) == dump(from_json.parse(case["input"])), case["input"]
    for case in CASES["prefix_cases"]:
        a = from_db.find_reference_prefix(case["input"])
        b = from_json.find_reference_prefix(case["input"])
        assert ([r.to_dict() for r in a.refs], a.rest, a.error) == ([r.to_dict() for r in b.refs], b.rest, b.error)
    assert from_db.parse("Ps 23").refs[0].display == "Psalm 23"


# ---------------------------------------------------------------- legacy databases

def test_legacy_database_rebuilds_books_and_fixes_scripture_rows(tmp_path):
    path = tmp_path / "legacy.db"
    build_legacy_db(path)
    conn = connect(path)
    old_refs = conn.execute("SELECT id, reference, chapter, verse_start, verse_end FROM scriptures").fetchall()
    assert conn.execute("SELECT 1 FROM sqlite_sequence WHERE name = 'bible_books'").fetchone()

    assert run_migrations(conn, path) == (0, CURRENT_VERSION)

    assert book_rows(conn) == book_rows_of_fresh(tmp_path)
    assert len(alias_rows(conn)) >= 400
    # The old explicit indexes and AUTOINCREMENT counter went with the old table
    assert not {"idx_bible_books_name", "idx_bible_books_testament"} & sql_names(conn, "index")
    assert not conn.execute("SELECT 1 FROM sqlite_sequence WHERE name = 'bible_books'").fetchone()

    rows = conn.execute("SELECT id, book, testament FROM scriptures ORDER BY id").fetchall()
    assert rows == [
        (1, "Psalms", "OT"),
        (2, "Psalms", "OT"),
        (3, "Romans", "NT"),
        (4, "Song of Solomon", "OT"),
        (5, "Hezekiah", None),
        (6, None, None),
    ]
    # Reference strings and parsed numbers are untouched
    assert conn.execute(
        "SELECT id, reference, chapter, verse_start, verse_end FROM scriptures"
    ).fetchall() == old_refs

    # The app's canonical-order join now finds every real book, Psalms once
    joined = conn.execute(APP_SCRIPTURE_JOIN).fetchall()
    assert joined == [
        ("Psalms", "OT", 19), ("Psalms", "OT", 19), ("Romans", "NT", 45),
        ("Song of Solomon", "OT", 22), ("Hezekiah", None, None), (None, None, None),
    ]
    conn.close()


def book_rows_of_fresh(tmp_path):
    conn = connect(tmp_path / "reference.db")
    run_migrations(conn, None)
    rows = book_rows(conn)
    conn.close()
    return rows


def test_legacy_test_seed_with_two_books_is_replaced(tmp_path):
    """test_migrations' legacy fixture has only Genesis and John in bible_books."""
    path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    conn.executemany(
        "INSERT INTO bible_books (book_name, testament, sort_order) VALUES (?, ?, ?)",
        [("Genesis", "OT", 1), ("John", "NT", 4)],
    )
    conn.commit()
    run_migrations(conn, path)
    assert conn.execute("SELECT COUNT(*) FROM bible_books").fetchone() == (66,)
    assert conn.execute("SELECT id FROM bible_books WHERE book_name = 'John'").fetchone() == (43,)
    conn.close()


def test_runner_applies_it_once(tmp_path):
    path = tmp_path / "legacy.db"
    build_legacy_db(path)
    conn = connect(path)
    run_migrations(conn, path)
    before = (book_rows(conn), alias_rows(conn), conn.execute("SELECT * FROM scriptures").fetchall())

    assert run_migrations(conn, path) == (CURRENT_VERSION, CURRENT_VERSION)

    assert (book_rows(conn), alias_rows(conn), conn.execute("SELECT * FROM scriptures").fetchall()) == before
    assert conn.execute("SELECT version, name FROM schema_version WHERE version = 3").fetchall() == [
        (3, "bible_books")
    ]
    conn.close()


def test_from_v2_to_v3(tmp_path):
    path = tmp_path / "v2.db"
    conn = connect(path)
    run_migrations(conn, path, migrations=MIGRATIONS[:2])
    assert conn.execute("SELECT COUNT(*) FROM bible_books WHERE book_name = 'Psalm'").fetchone() == (1,)

    assert run_migrations(conn, path, migrations=MIGRATIONS[:3]) == (2, 3)
    assert conn.execute("SELECT COUNT(*) FROM bible_books").fetchone() == (66,)
    assert conn.execute("SELECT COUNT(*) FROM bible_books WHERE book_name = 'Psalm'").fetchone() == (0,)
    conn.close()


# ---------------------------------------------------------------- packaged layout

def test_reads_data_relative_to_the_migrations_package():
    assert m0003.DATA_FILE == Path(migrations.__file__).resolve().parent.parent / "data" / "bible_books.json"
    assert m0003.DATA_FILE.exists()


def test_works_in_the_packaged_scripts_layout(tmp_path):
    """setup-python(-mac) copies *.py, migrations/ and data/ into one scripts/ folder."""
    scripts = tmp_path / "resources" / "python" / "scripts"
    scripts.mkdir(parents=True)
    for py in INDEXER_DIR.glob("*.py"):
        shutil.copy(py, scripts)
    ignore = shutil.ignore_patterns("__pycache__", "*.pyc")
    shutil.copytree(INDEXER_DIR / "migrations", scripts / "migrations", ignore=ignore)
    shutil.copytree(INDEXER_DIR / "data", scripts / "data", ignore=ignore)
    db = tmp_path / "packaged.db"
    connect(db).close()

    code = (
        "import sqlite3, sys; from migrations import run_migrations; "
        "c = sqlite3.connect(sys.argv[1]); print(run_migrations(c, None)); "
        "print(c.execute('SELECT COUNT(*) FROM book_aliases').fetchone()[0])"
    )
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        [sys.executable, "-c", code, str(db)], cwd=str(scripts),
        capture_output=True, text=True, env=env, timeout=60,
    )
    assert result.returncode == 0, result.stderr
    lines = result.stdout.split()
    assert "".join(lines[:2]) == "(0,%d)" % CURRENT_VERSION and int(lines[2]) >= 400


# ---------------------------------------------------------------- the indexer

def test_indexer_stores_canonical_book_and_testament(tmp_path):
    import sermon_indexer

    path = tmp_path / "sermon_index.db"
    settings = sermon_indexer.IndexerSettings(documents_dir="", db_path=str(path), migrate_only=True)
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    try:
        for reference, book in [
            ("Psalm 23", "Psalm"), ("Psalms 1:1-3", "psalms"), ("1 Cor 13:4", "1 Cor"),
            ("Song of Songs 2:4", "Song of Songs"), ("Hezekiah 1", "Hezekiah"), ("John 3:16", ""),
        ]:
            indexer._get_or_create_scripture(reference, book)
        rows = indexer.conn.execute(
            "SELECT reference, book, testament FROM scriptures ORDER BY id"
        ).fetchall()
    finally:
        indexer.close()

    assert [tuple(r) for r in rows] == [
        ("Psalm 23", "Psalms", "OT"),
        ("Psalms 1:1-3", "Psalms", "OT"),
        ("1 Cor 13:4", "1 Corinthians", "NT"),
        ("Song of Songs 2:4", "Song of Solomon", "OT"),
        ("Hezekiah 1", "Hezekiah", None),
        ("John 3:16", "", None),
    ]


"""scripture_refs: the m0004 backfill, the indexer write path and --reparse-scripture."""

import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import migrations
from migrations import CURRENT_VERSION, MIGRATIONS, get_schema_version, run_migrations
from scripture_refs import Citation, citations_from_analysis, reparse_all, write_citations, parser_from_db

REPO_ROOT = Path(__file__).resolve().parents[2]
INDEXER_SCRIPT = Path(migrations.__file__).resolve().parent.parent / "sermon_indexer.py"
FIXTURES = REPO_ROOT / "tests" / "fixtures"
LEGACY_SCHEMA = (Path(__file__).resolve().parent / "fixtures" / "legacy_v1_schema.sql").read_text(encoding="utf-8")


def _load_fixture_builder():
    spec = importlib.util.spec_from_file_location("make_scripture_db", FIXTURES / "make_scripture_db.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


make_scripture_db = _load_fixture_builder()

COLUMNS = ("sermon_id", "ordinal", "raw", "role", "context", "display",
           "book_id", "chapter_start", "verse_start", "chapter_end", "verse_end", "start_idx", "end_idx",
           "start_ord", "end_ord")


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def refs(conn, sermon_id=None):
    sql = f"SELECT {', '.join(COLUMNS)} FROM scripture_refs"
    params = ()
    if sermon_id is not None:
        sql += " WHERE sermon_id = ?"
        params = (sermon_id,)
    rows = conn.execute(sql + " ORDER BY sermon_id, ordinal, id", params).fetchall()
    return [dict(zip(COLUMNS, r)) for r in rows]


@pytest.fixture
def fixture_db(tmp_path):
    path = tmp_path / "scripture.db"
    messages = make_scripture_db.build(path)
    conn = connect(path)
    yield conn, messages
    conn.close()


# ---------------------------------------------------------------- the migration

def test_backfill_converts_every_citation(fixture_db):
    conn, messages = fixture_db
    assert get_schema_version(conn) == CURRENT_VERSION
    rows = refs(conn)

    citations = sum(len(c) for _, _, _, c in make_scripture_db.SERMONS.values())
    assert len({(r["sermon_id"], r["ordinal"]) for r in rows}) == citations
    assert len(rows) == citations + 1  # "Psalm 51:2,7" gives two rows
    assert any(level == "warning" and "Hezekiah 4:2" in m and "kept unparsed" in m for level, m in messages)
    # 16 parseable citations give 17 refs; the 2 unparseable ones are kept as rows
    assert citations == 18
    assert ("warning", "Converted 18 scripture citation(s) into 17 parsed reference(s); "
            "2 could not be parsed") in messages


def test_backfill_roles_ordinals_and_ranges(fixture_db):
    conn, _ = fixture_db

    first = refs(conn, 1)
    assert [(r["ordinal"], r["raw"], r["role"], r["display"]) for r in first] == [
        (0, "Romans 8:28-30", "main", "Romans 8:28-30"),
        (1, "John 3:16-18", "supporting", "John 3:16-18"),
    ]
    assert (first[0]["book_id"], first[0]["start_idx"], first[0]["end_idx"]) == (45, 45008028, 45008030)
    # Canon verse ordinals: three verses, contiguous
    assert first[0]["end_ord"] - first[0]["start_ord"] == 2
    assert first[0]["context"] == "Main text on the golden chain"

    # A list: two rows sharing raw, role, context and ordinal
    psalm = refs(conn, 5)
    assert [(r["ordinal"], r["display"], r["raw"], r["role"], r["context"]) for r in psalm] == [
        (0, "Psalm 51:2", "Psalm 51:2,7", "main", "Wash me"),
        (0, "Psalm 51:7", "Psalm 51:2,7", "main", "Wash me"),
        (1, "Psalm 23", "Psalms 23", "supporting", "The Lord is my shepherd"),
    ]
    assert psalm[2]["book_id"] == 19 and (psalm[2]["verse_start"], psalm[2]["verse_end"]) == (1, 6)

    # Cross-chapter range and a bare book name
    acts, romans = refs(conn, 8)
    assert (acts["chapter_start"], acts["verse_start"], acts["chapter_end"], acts["verse_end"]) == (3, 1, 4, 16)
    # Acts 3 has 26 verses: 26 + 16 verses in all, though the _idx span is ~1000
    assert acts["end_ord"] - acts["start_ord"] + 1 == 42
    assert (romans["display"], romans["start_idx"], romans["end_idx"]) == ("Romans", 45001001, 45016027)
    assert refs(conn, 3)[0]["display"] == "Romans 1-11"

    # Single-chapter book: "Jude 3" is verse 3
    assert refs(conn, 7)[0]["start_idx"] == 65001003

    # Unparseable: kept, with NULL book and indexes
    bad = [r for r in refs(conn, 6) if r["raw"] == "Hezekiah 4:2"]
    assert len(bad) == 1
    assert bad[0]["role"] == "supporting" and bad[0]["context"] == "Not a real book" and bad[0]["ordinal"] == 2
    assert all(bad[0][k] is None for k in ("display", "book_id", "chapter_start", "start_idx", "end_idx",
                                           "start_ord", "end_ord"))

    # Archived sermons are converted too (the app filters them)
    assert refs(conn, 4)[0]["role"] == "main"


def test_schema_constraints(fixture_db):
    conn, _ = fixture_db
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO scripture_refs (sermon_id, role, raw, ordinal) VALUES (1, 'primary', 'x', 9)")
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO scripture_refs (sermon_id, role, raw, ordinal) VALUES (999, 'main', 'x', 9)")
    indexes = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
    assert {"ix_ref_range", "ix_ref_bookch"} <= indexes

    conn.execute("DELETE FROM sermons WHERE id = 5")
    assert refs(conn, 5) == []


def test_backfill_of_a_legacy_database_and_idempotency(tmp_path):
    """A pre-migration database with citations goes 0 -> current; running again is a no-op."""
    path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    MIGRATIONS[0].up(conn)
    conn.execute("INSERT INTO sermons (id, filename, filepath, file_hash) VALUES (1, 'a', 'a', 'h')")
    conn.execute("INSERT INTO scriptures (id, reference, book) VALUES (1, 'Psalm 23:1', 'Psalm')")
    conn.execute("INSERT INTO scriptures (id, reference, book) VALUES (2, '', NULL)")
    conn.execute("INSERT INTO sermon_scriptures VALUES (1, 1, 'ctx', 1)")
    conn.execute("INSERT INTO sermon_scriptures VALUES (1, 2, NULL, 0)")
    # Orphan join row (its sermon is gone): nothing to attach it to
    conn.execute("INSERT INTO sermon_scriptures VALUES (99, 1, NULL, 0)")
    conn.commit()
    conn.close()

    conn = connect(path)
    messages = []
    assert run_migrations(conn, path, output=lambda m, level="info": messages.append(m)) == (0, CURRENT_VERSION)
    rows = refs(conn)
    assert [(r["sermon_id"], r["display"], r["role"], r["context"]) for r in rows] == [
        (1, "Psalm 23:1", "main", "ctx")
    ]
    assert any("1 empty citation(s) skipped" in m for m in messages)

    before = refs(conn)
    assert run_migrations(conn, path) == (CURRENT_VERSION, CURRENT_VERSION)
    assert refs(conn) == before
    conn.close()


def test_migration_without_citations(tmp_path):
    conn = connect(tmp_path / "fresh.db")
    run_migrations(conn, None)
    assert refs(conn) == []
    conn.close()


# ---------------------------------------------------------------- scripture_refs module

def test_citations_from_analysis():
    citations = citations_from_analysis([
        {"reference": "Romans 8:28", "primary": True, "context": "c"},
        {"reference": "  ", "primary": True},
        {"reference": "John 3:16", "book": "John"},
        {"reference": "Ps 23", "role": "reading", "primary": True},
        {"reference": "Ps 1", "role": "bogus"},
        "not a dict",
    ])
    assert citations == [
        Citation(0, "Romans 8:28", "main", "c"),
        Citation(1, "John 3:16", "supporting", None, "John"),
        Citation(2, "Ps 23", "reading", None),
        Citation(3, "Ps 1", "supporting", None),
    ]


def test_write_citations_replaces_a_sermons_rows(fixture_db):
    conn, _ = fixture_db
    parser = parser_from_db(conn)
    result = write_citations(conn, parser, 1, [
        Citation(0, "Rom 8:1; 12:1-2", "main", "two refs"),
        Citation(1, "Nowhere 1:1", "mention", None),
    ])
    assert result["refs"] == 2 and [f.raw for f in result["failures"]] == ["Nowhere 1:1"]
    assert [(r["ordinal"], r["display"], r["role"]) for r in refs(conn, 1)] == [
        (0, "Romans 8:1", "main"), (0, "Romans 12:1-2", "main"), (1, None, "mention"),
    ]


def test_reparse_all_rebuilds_from_raw(fixture_db):
    conn, _ = fixture_db
    before = refs(conn)
    # Damage the parsed columns; raw/role/context/ordinal are the record
    conn.execute("UPDATE scripture_refs SET display = 'junk', start_idx = NULL, end_idx = NULL, book_id = NULL")
    conn.execute("DELETE FROM scripture_refs WHERE display = 'junk' AND id IN "
                 "(SELECT MAX(id) FROM scripture_refs WHERE sermon_id = 5 AND ordinal = 0)")

    result = reparse_all(conn)

    assert refs(conn) == before
    assert result["citations"] == len({(r["sermon_id"], r["ordinal"]) for r in before})
    assert result["refs"] == len([r for r in before if r["start_idx"] is not None])
    assert [(f.sermon_id, f.raw) for f in result["failures"]] == [(6, "Hezekiah 4:2"), (10, "Romans 8:28 KJV margin")]


# ---------------------------------------------------------------- the indexer CLI

def run_indexer(*args):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run(
        [sys.executable, str(INDEXER_SCRIPT), *args],
        capture_output=True, text=True, env=env, timeout=60,
    )


def test_cli_reparse_scripture(tmp_path):
    path = tmp_path / "scripture.db"
    make_scripture_db.build(path)
    conn = connect(path)
    before = refs(conn)
    conn.execute("UPDATE scripture_refs SET display = 'stale'")
    conn.commit()
    conn.close()

    result = run_indexer("-d", str(path), "--reparse-scripture")

    assert result.returncode == 0, result.stdout + result.stderr
    assert "Re-parsed 18 scripture citation(s) in 10 sermon(s): 17 reference(s), 2 could not be parsed" \
        in result.stdout
    assert 'Could not parse scripture reference "Hezekiah 4:2" (sermon 6)' in result.stdout
    conn = connect(path)
    assert refs(conn) == before
    conn.close()
    assert (tmp_path / "scripture.db.backup").exists()


def test_cli_reparse_scripture_json_mode(tmp_path):
    path = tmp_path / "scripture.db"
    make_scripture_db.build(path)
    result = run_indexer(json.dumps({"databaseLocation": str(path), "reparseScripture": True}))
    assert result.returncode == 0, result.stdout + result.stderr
    events = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    done = [e for e in events if e["type"] == "reparse"]
    assert done and done[-1]["data"] == {"sermons": 10, "citations": 18, "refs": 17, "failed": 2}


def test_cli_reparse_scripture_needs_an_existing_database(tmp_path):
    missing = tmp_path / "nope.db"
    result = run_indexer("-d", str(missing), "--reparse-scripture")
    assert result.returncode == 1
    assert "Database not found" in result.stdout
    assert not missing.exists()


# ---------------------------------------------------------------- the indexer write path

def make_doc(path, text):
    docx = pytest.importorskip("docx")
    document = docx.Document()
    document.add_paragraph(text)
    document.save(str(path))


def index(docs, db_path, analysis, reindex=False):
    import sermon_indexer

    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path),
        enable_claude_integration=False, force_reindex=reindex, prompt_template="x {text}",
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = True
    indexer._analyze_sermon_with_claude = lambda text, filename: analysis
    try:
        indexer.index_documents()
    finally:
        indexer.close()


ANALYSIS = {
    "title": "T", "summary": "S", "category": "Grace", "themes": [],
    "scriptures": [
        {"reference": "Psalm 51:2,7", "book": "Psalm", "primary": True, "context": "Wash me"},
        {"reference": "John 3:16", "book": "John", "context": "Loved"},
        {"reference": "Hezekiah 1:1", "book": "Hezekiah", "context": "Nope"},
    ],
    "preached": {"date": "2024-01-07", "location": "OGBC"},
}


def test_indexer_writes_scripture_refs(tmp_path, capsys):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "v1")
    db_path = tmp_path / "sermon_index.db"

    index(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    rows = refs(conn)
    assert [(r["ordinal"], r["display"], r["role"], r["context"]) for r in rows] == [
        (0, "Psalm 51:2", "main", "Wash me"),
        (0, "Psalm 51:7", "main", "Wash me"),
        (1, "John 3:16", "supporting", "Loved"),
        (2, None, "supporting", "Nope"),
    ]
    # The old tables are still written for one release
    assert conn.execute("SELECT COUNT(*) FROM sermon_scriptures").fetchone() == (3,)
    conn.close()
    out = capsys.readouterr().out
    assert 'Could not parse scripture reference "Hezekiah 1:1" in A.docx' in out
    assert "Scripture references: 4 (1 unparsed)" in out

    # Re-analysis of a changed document replaces its refs
    make_doc(docs / "A.docx", "v2")
    index(docs, db_path, dict(ANALYSIS, scriptures=[{"reference": "Rom 8:28", "primary": True}]))
    conn = connect(db_path)
    assert [(r["display"], r["role"]) for r in refs(conn)] == [("Romans 8:28", "main")]
    conn.close()

    # --reindex clears and re-derives them
    index(docs, db_path, ANALYSIS, reindex=True)
    conn = connect(db_path)
    assert len(refs(conn)) == 4
    assert {r["sermon_id"] for r in refs(conn)} == {conn.execute("SELECT id FROM sermons").fetchone()[0]}
    conn.close()

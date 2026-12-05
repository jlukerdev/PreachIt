"""Body text and the full-text index: m0005, extraction, the indexer and --rebuild-search."""

import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import migrations
import search_index
import topics
from migrations import CURRENT_VERSION, MIGRATIONS, get_schema_version, run_migrations

docx = pytest.importorskip("docx")
import sermon_indexer  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
INDEXER_SCRIPT = Path(migrations.__file__).resolve().parent.parent / "sermon_indexer.py"
LEGACY_SCHEMA = (Path(__file__).resolve().parent / "fixtures" / "legacy_v1_schema.sql").read_text(encoding="utf-8")

_spec = importlib.util.spec_from_file_location("make_search_db", REPO_ROOT / "tests" / "fixtures" / "make_search_db.py")
make_search_db = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(make_search_db)


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def search(conn, query):
    return [r[0] for r in conn.execute(
        "SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH ? ORDER BY rowid", (query,))]


def integrity_check(conn):
    """Raises if the index differs from what v_search_docs says it should hold."""
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")


def doc_row(conn, sermon_id):
    conn.row_factory = sqlite3.Row
    try:
        return dict(conn.execute("SELECT * FROM v_search_docs WHERE id = ?", (sermon_id,)).fetchone())
    finally:
        conn.row_factory = None


# ---------------------------------------------------------------- the migration

def test_migration_replaces_the_old_index(tmp_path):
    conn = connect(tmp_path / "a.db")
    run_migrations(conn, None, migrations=MIGRATIONS[:4])
    old = conn.execute("SELECT sql FROM sqlite_master WHERE name = 'sermons_fts'").fetchone()[0]
    assert "filename" in old

    run_migrations(conn, None)

    assert get_schema_version(conn) == CURRENT_VERSION >= 5
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE name = 'sermons_fts'").fetchone()[0]
    assert "content='v_search_docs'" in sql and "porter unicode61" in sql and "prefix='2 3'" in sql
    columns = [r[1] for r in conn.execute("PRAGMA table_info(sermons_fts)")]
    assert columns == list(search_index.FTS_COLUMNS)
    view_columns = [r[1] for r in conn.execute("PRAGMA table_info(v_search_docs)")]
    assert view_columns == ["id"] + list(search_index.FTS_COLUMNS)
    assert [r[1] for r in conn.execute("PRAGMA table_info(sermon_text)")] == ["sermon_id", "body", "extracted_at"]
    integrity_check(conn)
    conn.close()


def test_legacy_database_is_searchable_after_migrating(tmp_path):
    path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    conn.execute("INSERT INTO sermons (id, filename, filepath, file_hash, title, summary, additional_metadata) "
                 "VALUES (7, 'a.docx', 'a.docx', 'h', 'Amazing Grace', 'About mercy', "
                 "'{\"application_points\": [{\"point\": \"Forgive\", \"description\": \"as forgiven\"}]}')")
    conn.commit()
    conn.close()

    conn = connect(path)
    run_migrations(conn, path)
    assert search(conn, "grace") == [7]
    assert search(conn, "mercy") == [7]
    assert search(conn, "application_points : forgiveness") == [7]   # porter: forgive ~ forgiveness
    integrity_check(conn)
    conn.close()


@pytest.fixture
def search_db(tmp_path):
    path = tmp_path / "search.db"
    make_search_db.build(path)
    conn = connect(path)
    yield conn
    conn.close()


def test_view_columns(search_db):
    row = doc_row(search_db, 1)
    assert row["title"] == "Called and Justified"
    assert row["summary"] == "Summary"
    assert row["topics"] == "Assurance, Predestination, Salvation"     # topics by rank: themes, then category
    assert row["scriptures"] == "Romans 8:28-30; John 3:16-18"
    assert row["application_points"] == "Rest in His purpose Trust the golden chain Pray without ceasing"
    assert row["series"] == "Romans Road"
    assert row["body"] == make_search_db.BODIES[1]

    assert doc_row(search_db, 5)["scriptures"] == "Psalm 51:2; Psalm 51:7; Psalm 23"
    assert doc_row(search_db, 6)["scriptures"].endswith("Hezekiah 4:2")  # unparsed: raw text
    # Not a list / not JSON / none: no application points, and no error
    assert doc_row(search_db, 2)["application_points"] is None
    assert doc_row(search_db, 6)["application_points"] is None
    assert doc_row(search_db, 3)["application_points"] is None
    # The user's edit, not the indexed title
    assert doc_row(search_db, 8)["title"] == make_search_db.TITLE_OVERRIDE[1]
    assert doc_row(search_db, 10)["body"] is None
    assert search_db.execute("SELECT COUNT(*) FROM v_search_docs").fetchone() == (10,)


def test_index_reads_the_view(search_db):
    integrity_check(search_db)
    assert search(search_db, "prodigal") == [2, 4]
    assert search(search_db, "forgivness") == [1, 4]                    # misspelt, same porter stem
    assert search(search_db, "silver") == [8]                           # edited title
    assert search(search_db, "witnesses") == []                         # indexed title, overridden
    assert search(search_db, "series : romans") == [1, 3, 9]
    assert search(search_db, "topics : predestination") == [1]
    assert search(search_db, '"golden chain"') == [1]
    assert search(search_db, "scriptures : nicodemus") == []
    assert search(search_db, 'scriptures : "psalm 51"') == [5]
    assert search(search_db, "gr*") == [7, 9]


def test_row_sync_and_delete_all(search_db):
    conn = search_db
    search_index.fts_remove(conn, 2)
    conn.execute("UPDATE sermons SET title = 'Lost and Found' WHERE id = 2")
    search_index.fts_add(conn, 2)
    integrity_check(conn)
    assert search(conn, "found") == [2]

    search_index.delete_all(conn)
    assert search(conn, "prodigal") == []
    search_index.rebuild(conn)
    integrity_check(conn)
    assert search(conn, "prodigal") == [2, 4]


def test_view_values_are_stable_however_rows_were_inserted(tmp_path):
    """The 'delete' command recomputes a row's values (in the app, with another
    SQLite build): concatenation order must come from the data, not the plan."""
    path = tmp_path / "search.db"
    make_search_db.build(path)
    conn = connect(path)
    # Themes and refs inserted out of order, after other sermons' rows
    for name in ("Zeal", "Assurance 2", "Mercy"):
        theme_id = conn.execute("INSERT INTO themes (theme_name) VALUES (?)", (name,)).lastrowid
        conn.execute("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (3, ?)", (theme_id,))
    topics.import_legacy_terms(conn)
    search_index.rebuild(conn)
    conn.commit()

    columns = ", ".join(search_index.FTS_COLUMNS)
    full_scan = {r[0]: r[1:] for r in conn.execute(f"SELECT id, {columns} FROM v_search_docs")}
    for sermon_id, values in full_scan.items():
        one = conn.execute(f"SELECT {columns} FROM v_search_docs WHERE id = ?", (sermon_id,)).fetchone()
        assert one == values
        # Rows read in the opposite order give the same values
    reverse = {r[0]: r[1:] for r in conn.execute(f"SELECT id, {columns} FROM v_search_docs ORDER BY id DESC")}
    assert reverse == full_scan
    assert full_scan[3][2] == "Hope, Zeal, Assurance 2, Mercy"  # by rank (order cited)
    # Removing and re-adding every row leaves the index exactly right
    for sermon_id in full_scan:
        search_index.fts_remove(conn, sermon_id)
        search_index.fts_add(conn, sermon_id)
    integrity_check(conn)
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE name = 'v_search_docs'").fetchone()[0]
    assert sql.count("group_concat(") == sql.count(" ORDER BY ", sql.index("group_concat(")) == 3
    conn.close()


def test_unsynced_change_is_detected_by_the_integrity_check(search_db):
    """Guards the test helper: integrity-check must catch an index out of step."""
    search_db.execute("UPDATE sermons SET summary = 'changed behind the index' WHERE id = 2")
    with pytest.raises(sqlite3.DatabaseError):
        integrity_check(search_db)


# ---------------------------------------------------------------- reading documents

def make_doc(path, paragraphs, footer=None, header=None, table=None):
    document = docx.Document()
    for text in paragraphs:
        document.add_paragraph(text)
    if table:
        t = document.add_table(rows=2, cols=2)
        t.cell(0, 0).text = table[0]
        t.cell(0, 1).text = table[1]
        merged = t.cell(1, 0).merge(t.cell(1, 1))
        merged.text = table[2]
        document.add_paragraph("After the table")
    if footer:
        document.sections[0].footer.paragraphs[0].text = footer
    if header:
        document.sections[0].header.paragraphs[0].text = header
    document.save(str(path))


def test_read_docx_strips_footer_and_keeps_tables(tmp_path):
    path = tmp_path / "a.docx"
    make_doc(path, ["Grace upon grace", "", "Second point"],
             footer="Preached 2024-01-07 at OGBC", header="Draft header",
             table=("Cell one", "Cell two", "Merged cell"))

    text = search_index.read_docx(path)

    assert text.body == "Grace upon grace\nSecond point\nCell one\nCell two\nMerged cell\nAfter the table"
    assert "OGBC" not in text.body and "Draft header" not in text.body
    # Claude gets the body (tables included), then the footer
    assert text.prompt_text() == text.body + "\n\n--- FOOTER ---\nPreached 2024-01-07 at OGBC"


def test_read_docx_without_footer(tmp_path):
    path = tmp_path / "a.docx"
    make_doc(path, ["Only body"])
    text = search_index.read_docx(path)
    assert text.body == "Only body"
    assert text.prompt_text() == "Only body"


# ---------------------------------------------------------------- the indexer

ANALYSIS = {
    "title": "Indexed title", "summary": "Indexed summary", "category": "Grace", "themes": ["Hope"],
    "scriptures": [{"reference": "John 3:16", "book": "John", "primary": True}],
    "preached": {"date": "2024-01-07", "location": "OGBC"},
    "additional_metadata": {"application_points": [{"point": "Pray", "description": "daily"}]},
}


def run_indexer(docs, db_path, analysis=ANALYSIS, claude=True, reindex=False):
    """Index with Claude mocked: `analysis` is the result, or None to fail the
    test if Claude is called."""
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path),
        enable_claude_integration=False, force_reindex=reindex, prompt_template="x {text}",
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = claude
    prompts = []

    def analyse(text, filename):
        prompts.append(text)
        if analysis is None:
            raise AssertionError(f"Claude called for {filename}")
        return analysis

    indexer._analyze_sermon_with_claude = analyse
    try:
        indexer.index_documents()
    finally:
        indexer.close()
    return prompts


@pytest.fixture
def library(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", ["The prodigal son returns"], footer="Preached at Riverside")
    make_doc(docs / "B.docx", ["Faith without works"], footer="Preached at Hillcrest")
    return docs, tmp_path / "sermon_index.db"


def bodies(conn):
    return dict(conn.execute(
        "SELECT s.filename, t.body FROM sermon_text t JOIN sermons s ON s.id = t.sermon_id"))


def test_indexer_stores_body_without_footer(library, capsys):
    docs, db_path = library
    prompts = run_indexer(docs, db_path)

    assert all("--- FOOTER ---" in p for p in prompts)            # Claude still sees the footer
    conn = connect(db_path)
    assert bodies(conn) == {"A.docx": "The prodigal son returns", "B.docx": "Faith without works"}
    assert search(conn, "prodigal") == [conn.execute("SELECT id FROM sermons WHERE filename = 'A.docx'").fetchone()[0]]
    assert search(conn, "riverside") == []
    assert len(search(conn, "pray")) == 2                          # application points
    assert len(search(conn, "hope")) == 2                          # themes
    integrity_check(conn)
    conn.close()
    out = capsys.readouterr().out
    assert "Rebuilt the search index in" in out
    assert "Sermons with body text: 2" in out


def test_changed_document_updates_body_and_index(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    make_doc(docs / "A.docx", ["The lost sheep is found"])

    run_indexer(docs, db_path, dict(ANALYSIS, title="Lost sheep"))

    conn = connect(db_path)
    assert bodies(conn)["A.docx"] == "The lost sheep is found"
    assert search(conn, "prodigal") == []
    assert len(search(conn, "sheep")) == 1
    integrity_check(conn)
    conn.close()


def test_claude_off_run_stores_body(library):
    docs, db_path = library
    run_indexer(docs, db_path, analysis=None, claude=False)
    conn = connect(db_path)
    assert bodies(conn) == {"A.docx": "The prodigal son returns", "B.docx": "Faith without works"}
    assert len(search(conn, "faith")) == 1
    integrity_check(conn)
    conn.close()


def test_failed_analysis_still_refreshes_body_of_existing_row(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    make_doc(docs / "A.docx", ["Rewritten text"])

    settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path),
                                              prompt_template="x {text}")
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = True
    indexer._analyze_sermon_with_claude = lambda text, filename: None
    indexer.index_documents()
    indexer.close()

    conn = connect(db_path)
    assert bodies(conn)["A.docx"] == "Rewritten text"
    assert conn.execute("SELECT title FROM sermons WHERE filename = 'A.docx'").fetchone() == ("Indexed title",)
    integrity_check(conn)
    conn.close()


def test_unchanged_and_archived_sermons_get_missing_body_without_claude(library, capsys):
    docs, db_path = library
    run_indexer(docs, db_path)
    conn = connect(db_path)
    # As after upgrading: rows exist, no body text. B is archived.
    conn.execute("DELETE FROM sermon_text")
    conn.execute("UPDATE sermons SET archived = 1 WHERE filename = 'B.docx'")
    search_index.rebuild(conn)
    conn.commit()
    conn.close()
    capsys.readouterr()

    run_indexer(docs, db_path, analysis=None)                     # Claude must not be called

    conn = connect(db_path)
    assert bodies(conn) == {"A.docx": "The prodigal son returns", "B.docx": "Faith without works"}
    assert len(search(conn, "faith")) == 1
    integrity_check(conn)
    conn.close()
    out = capsys.readouterr().out
    assert "Processed: 0  Skipped: 2  Errors: 0" in out
    assert "Stored body text for 2 already-indexed sermon(s)" in out

    # Next run: nothing left to fill
    run_indexer(docs, db_path, analysis=None)
    assert "already-indexed" not in capsys.readouterr().out


def make_table_only_doc(path, cells):
    document = docx.Document()
    table = document.add_table(rows=1, cols=len(cells))
    for i, text in enumerate(cells):
        table.cell(0, i).text = text
    document.save(str(path))


def test_table_only_document_is_indexed(library):
    docs, db_path = library
    make_table_only_doc(docs / "T.docx", ["Outline point", "Covenant faithfulness"])
    prompts = run_indexer(docs, db_path)
    assert any("Covenant faithfulness" in p for p in prompts)
    conn = connect(db_path)
    assert bodies(conn)["T.docx"] == "Outline point\nCovenant faithfulness"
    assert len(search(conn, "covenant")) == 1
    conn.close()


def test_archived_sermon_body_follows_its_document(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET archived = 1 WHERE filename = 'A.docx'")
    # Body stored a while ago
    conn.execute("UPDATE sermon_text SET extracted_at = '2000-01-01T00:00:00'")
    conn.commit()
    conn.close()
    make_doc(docs / "A.docx", ["Archived but edited: the good shepherd"])

    run_indexer(docs, db_path, analysis=None)                     # archived: not re-analysed

    conn = connect(db_path)
    assert bodies(conn)["A.docx"] == "Archived but edited: the good shepherd"
    assert bodies(conn)["B.docx"] == "Faith without works"           # not archived, unchanged: left alone
    assert conn.execute("SELECT extracted_at FROM sermon_text t JOIN sermons s ON s.id = t.sermon_id "
                        "WHERE s.filename = 'B.docx'").fetchone() == ("2000-01-01T00:00:00",)
    assert len(search(conn, "shepherd")) == 1
    integrity_check(conn)
    conn.close()


def test_unreadable_skipped_document_is_a_counted_warning(library, capsys):
    docs, db_path = library
    run_indexer(docs, db_path)
    conn = connect(db_path)
    conn.execute("DELETE FROM sermon_text")
    search_index.rebuild(conn)
    conn.commit()
    conn.close()
    capsys.readouterr()

    original = search_index.read_docx

    def broken(path):
        if Path(path).name == "B.docx":
            raise ValueError("locked")
        return original(path)

    sermon_indexer.search_index.read_docx = broken
    try:
        run_indexer(docs, db_path, analysis=None)
    finally:
        sermon_indexer.search_index.read_docx = original

    out = capsys.readouterr().out
    assert "Error extracting text from" in out and "locked" in out
    assert "Stored body text for 1 already-indexed sermon(s)" in out
    assert "Could not read 1 already-indexed document(s) for their body text" in out
    assert "Errors: 0" in out


def test_every_run_ends_with_a_rebuild(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    conn = connect(db_path)
    search_index.delete_all(conn)                                 # index lost/out of step
    conn.commit()
    assert search(conn, "faith") == []
    conn.close()

    run_indexer(docs, db_path, analysis=None)                     # nothing changed

    conn = connect(db_path)
    assert len(search(conn, "faith")) == 1
    integrity_check(conn)
    conn.close()


def test_reindex_clears_and_refills_the_index(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    conn = connect(db_path)
    a_id = conn.execute("SELECT id FROM sermons WHERE filename = 'A.docx'").fetchone()[0]
    conn.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) "
                 "VALUES (?, 'title', 'My Own Title', 'now')", (a_id,))
    search_index.rebuild(conn)
    conn.commit()
    conn.close()

    run_indexer(docs, db_path, reindex=True)

    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM sermons_fts_docsize").fetchone() == (2,)
    assert len(search(conn, "prodigal")) == 1                     # no duplicate entries
    assert len(search(conn, "own")) == 1                          # restored edit is indexed
    assert len(bodies(conn)) == 2
    integrity_check(conn)
    conn.close()


def test_reindex_clear_alone_leaves_a_consistent_empty_index(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path), force_reindex=True)
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)        # clears in __init__
    conn = indexer.conn
    assert conn.execute("SELECT COUNT(*) FROM sermon_text").fetchone()[0] == 0
    assert search(conn, "faith") == []
    integrity_check(conn)
    indexer.close()


# ---------------------------------------------------------------- the CLI

def cli(*args):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    env.pop("ANTHROPIC_API_KEY", None)
    return subprocess.run([sys.executable, str(INDEXER_SCRIPT), *args],
                          capture_output=True, text=True, env=env, timeout=60)


def test_cli_rebuild_search(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    make_doc(docs / "A.docx", ["Edited since: the good shepherd"])      # changed, but no Claude
    conn = connect(db_path)
    conn.execute("INSERT INTO sermons (filename, filepath, file_hash) VALUES ('Gone.docx', 'Gone.docx', 'h')")
    conn.commit()
    conn.close()

    result = cli(str(docs), "-d", str(db_path), "--rebuild-search", "--claude")

    assert result.returncode == 0, result.stdout + result.stderr
    assert ("Rebuilt the search index: body text from 2 of 3 document(s) (1 not found, 0 unreadable)"
            in result.stdout)
    conn = connect(db_path)
    assert bodies(conn)["A.docx"] == "Edited since: the good shepherd"
    assert len(search(conn, "shepherd")) == 1
    assert search(conn, "prodigal") == []
    # No re-analysis: the indexed title is unchanged
    assert conn.execute("SELECT title FROM sermons WHERE filename = 'A.docx'").fetchone() == ("Indexed title",)
    integrity_check(conn)
    conn.close()
    assert (db_path.parent / "sermon_index.db.backup").exists()


def test_cli_rebuild_search_json_mode(library):
    docs, db_path = library
    run_indexer(docs, db_path)
    options = {"sermonFolder": str(docs), "databaseLocation": str(db_path), "rebuildSearch": True,
               "enableClaudeIntegration": True}
    result = cli(json.dumps(options))
    assert result.returncode == 0, result.stdout + result.stderr
    events = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    done = [e for e in events if e["type"] == "rebuild-search"]
    assert len(done) == 1
    data = dict(done[0]["data"])
    assert data.pop("rebuildMs") >= 0
    assert data == {"sermons": 2, "extracted": 2, "missing": 0, "failed": 0}


def test_cli_rebuild_search_needs_the_sermon_folder(tmp_path):
    result = cli("-d", str(tmp_path / "x.db"), "--rebuild-search")
    assert result.returncode != 0
    assert "documents_dir is required" in result.stderr
    result = cli(str(tmp_path), "-d", str(tmp_path / "x.db"), "--rebuild-search", "--reindex")
    assert result.returncode != 0
    assert "can't be combined" in result.stderr


def test_cli_reparse_scripture_rebuilds_the_index(tmp_path):
    path = tmp_path / "search.db"
    make_search_db.build(path)
    conn = connect(path)
    # Stale displays, indexed (as if written by an older parser)
    conn.execute("UPDATE scripture_refs SET display = 'Stale 1:1' WHERE sermon_id = 1")
    search_index.rebuild(conn)
    conn.commit()
    assert search(conn, "stale") == [1]
    conn.close()

    result = cli("-d", str(path), "--reparse-scripture")

    assert result.returncode == 0, result.stdout + result.stderr
    conn = connect(path)
    assert search(conn, "stale") == []
    assert 1 in search(conn, "scriptures : romans")
    integrity_check(conn)
    conn.close()

"""sermon_overrides + v_sermons (migration 2) and how the indexer treats them."""

import sqlite3
from pathlib import Path

import pytest

from migrations import MIGRATIONS, get_schema_version, run_migrations

docx = pytest.importorskip("docx")
import sermon_indexer  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
LEGACY_SCHEMA = (FIXTURES / "legacy_v1_schema.sql").read_text(encoding="utf-8")


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def override(conn, sermon_id, field, value):
    """What the app does on an edit."""
    conn.execute(
        "INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, ?, ?, 'now') "
        "ON CONFLICT(sermon_id, field) DO UPDATE SET value = excluded.value",
        (sermon_id, field, value),
    )
    conn.commit()


def view_row(conn, sermon_id):
    conn.row_factory = sqlite3.Row
    row = conn.execute("SELECT * FROM v_sermons WHERE id = ?", (sermon_id,)).fetchone()
    conn.row_factory = None
    return dict(row)


@pytest.fixture
def db(tmp_path):
    """A v2 database with two sermons."""
    path = tmp_path / "sermon_index.db"
    conn = connect(path)
    run_migrations(conn, None, migrations=MIGRATIONS[:2])
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, title, summary, preached_date, "
        "preached_location, archived) VALUES (?, ?, ?, 'h', ?, ?, ?, ?, 0)",
        [
            (1, "a.docx", "a.docx", "Grace", "About grace", "2024-01-07", "OGBC"),
            (2, "b.docx", "b.docx", "Faith", "About faith", None, None),
        ],
    )
    conn.commit()
    yield conn
    conn.close()


# ---------------------------------------------------------------- the migration

def test_migration_2_adds_table_and_view(db):
    assert get_schema_version(db) >= 2
    names = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")}
    assert {"sermon_overrides", "v_sermons"} <= names


def test_view_has_every_sermons_column_plus_extras(db):
    sermon_columns = [r[1] for r in db.execute("PRAGMA table_info(sermons)")]
    view_columns = [r[1] for r in db.execute("PRAGMA table_info(v_sermons)")]
    assert view_columns[:len(sermon_columns)] == sermon_columns
    assert view_columns[len(sermon_columns):] == [
        "indexed_title", "indexed_summary", "indexed_preached_date",
        "indexed_preached_location", "edited_fields",
    ]


def test_view_without_overrides_shows_indexed_values(db):
    row = view_row(db, 1)
    assert (row["title"], row["summary"], row["preached_date"], row["preached_location"]) == \
        ("Grace", "About grace", "2024-01-07", "OGBC")
    assert row["edited_fields"] is None
    assert db.execute("SELECT COUNT(*) FROM v_sermons").fetchone()[0] == 2


def test_override_wins_even_when_null(db):
    override(db, 1, "summary", "My summary")
    override(db, 1, "preached_date", None)  # the user cleared the date

    row = view_row(db, 1)
    assert row["summary"] == "My summary"
    assert row["preached_date"] is None
    assert row["indexed_summary"] == "About grace"
    assert row["indexed_preached_date"] == "2024-01-07"
    assert row["title"] == "Grace" and row["preached_location"] == "OGBC"
    assert row["edited_fields"] == "summary,preached_date"
    assert view_row(db, 2)["edited_fields"] is None


def test_edited_fields_in_fixed_order(db):
    for field in ("preached_location", "title", "preached_date", "summary"):
        override(db, 2, field, "x" if field != "preached_date" else "2020-01-01")
    assert view_row(db, 2)["edited_fields"] == "title,summary,preached_date,preached_location"


def test_override_field_is_checked(db):
    with pytest.raises(sqlite3.IntegrityError):
        override(db, 1, "archived", "1")


def test_override_needs_an_existing_sermon(db):
    with pytest.raises(sqlite3.IntegrityError):
        override(db, 99, "summary", "x")


def test_overrides_go_with_their_sermon(db):
    override(db, 1, "summary", "x")
    db.execute("DELETE FROM sermons WHERE id = 1")
    db.commit()
    assert db.execute("SELECT COUNT(*) FROM sermon_overrides").fetchone()[0] == 0


def test_view_uses_primary_key_lookups(db):
    plan = [r[3] for r in db.execute("EXPLAIN QUERY PLAN SELECT * FROM v_sermons WHERE archived = 0")]
    lookups = [p for p in plan if p.startswith("SEARCH o_")]
    assert len(lookups) == 4
    assert all("sqlite_autoindex_sermon_overrides_1 (sermon_id=? AND field=?)" in p for p in lookups)
    detail = [r[3] for r in db.execute("EXPLAIN QUERY PLAN SELECT * FROM v_sermons WHERE id = 1")]
    assert detail[0].startswith("SEARCH s USING INTEGER PRIMARY KEY")


def test_legacy_database_migrates_to_v2_with_data(tmp_path):
    path = tmp_path / "legacy.db"
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    conn.execute("INSERT INTO sermons (id, filename, filepath, file_hash, title) VALUES (7, 'a', 'a', 'h', 'T')")
    conn.commit()

    run_migrations(conn, path, migrations=MIGRATIONS[:2])

    assert get_schema_version(conn) == 2
    assert conn.execute("SELECT id, title, edited_fields FROM v_sermons").fetchall() == [(7, "T", None)]
    conn.close()


# ---------------------------------------------------------------- the indexer leaves overrides alone

def make_doc(path, text):
    document = docx.Document()
    document.add_paragraph(text)
    document.save(str(path))


def run_indexer(docs, db_path, analysis, claude=True, reindex=False):
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path),
        enable_claude_integration=False, force_reindex=reindex, prompt_template="x {text}",
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = claude
    # analysis: the result for every document, or a function of the filename
    indexer._analyze_sermon_with_claude = (
        (lambda text, filename: analysis(filename)) if callable(analysis)
        else (lambda text, filename: analysis)
    )
    try:
        indexer.index_documents()
    finally:
        indexer.close()


ANALYSIS = {
    "title": "Indexed title",
    "summary": "Indexed summary",
    "category": "Grace",
    "themes": ["Hope"],
    "scriptures": [{"reference": "John 3:16", "book": "John", "primary": True}],
    "preached": {"date": "2024-01-07", "location": "OGBC"},
}


@pytest.fixture
def library(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "first version")
    return docs, tmp_path / "sermon_index.db"


def test_reanalysis_updates_sermons_but_view_keeps_the_edit(library):
    docs, db_path = library
    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    (sermon_id,) = conn.execute("SELECT id FROM sermons").fetchone()
    override(conn, sermon_id, "summary", "My summary")
    override(conn, sermon_id, "preached_date", None)
    conn.close()

    # The document changes and Claude re-analyses it
    make_doc(docs / "A.docx", "second version")
    run_indexer(docs, db_path, dict(ANALYSIS, summary="New indexed summary", title="New title",
                                    preached={"date": "2025-02-02", "location": "Elsewhere"}))

    conn = connect(db_path)
    assert conn.execute("SELECT summary, title, preached_date FROM sermons").fetchone() == \
        ("New indexed summary", "New title", "2025-02-02")
    row = view_row(conn, sermon_id)
    assert row["id"] == sermon_id
    assert row["summary"] == "My summary"
    assert row["preached_date"] is None
    assert row["title"] == "New title"               # not overridden: follows the document
    assert row["preached_location"] == "Elsewhere"
    assert row["indexed_summary"] == "New indexed summary"
    assert row["edited_fields"] == "summary,preached_date"
    assert conn.execute("SELECT COUNT(*) FROM sermon_overrides").fetchone()[0] == 2
    conn.close()


def test_claude_off_run_leaves_overrides(library):
    docs, db_path = library
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    (sermon_id,) = conn.execute("SELECT id FROM sermons").fetchone()
    override(conn, sermon_id, "title", "My title")
    conn.close()

    make_doc(docs / "A.docx", "changed while Claude is off")
    run_indexer(docs, db_path, None, claude=False)

    conn = connect(db_path)
    assert view_row(conn, sermon_id)["title"] == "My title"
    assert conn.execute("SELECT field, value FROM sermon_overrides").fetchall() == [("title", "My title")]
    conn.close()


# ---------------------------------------------------------------- --reindex keeps user data

def ids_by_file(conn):
    return dict(conn.execute("SELECT filename, id FROM sermons").fetchall())


def test_reindex_keeps_edits_and_archived_flags(tmp_path, capsys):
    docs = tmp_path / "docs"
    (docs / "Series").mkdir(parents=True)
    (docs / "Series" / ".library").touch()
    for name in ("A.docx", "B.docx", "Gone.docx"):
        make_doc(docs / name, name)
    make_doc(docs / "Series" / "Part 1 C.docx", "c")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    ids = ids_by_file(conn)
    override(conn, ids["A.docx"], "summary", "My A summary")
    override(conn, ids["A.docx"], "preached_date", None)
    override(conn, ids["Part 1 C.docx"], "title", "My C title")
    override(conn, ids["Gone.docx"], "title", "Edit of a removed file")
    conn.execute("UPDATE sermons SET archived = 1 WHERE id IN (?, ?)", (ids["B.docx"], ids["Gone.docx"]))
    conn.commit()
    conn.close()

    (docs / "Gone.docx").unlink()
    capsys.readouterr()
    run_indexer(docs, db_path, dict(ANALYSIS, summary="Re-analysed"), reindex=True)
    output = capsys.readouterr().out

    conn = connect(db_path)
    new_ids = ids_by_file(conn)
    assert set(new_ids) == {"A.docx", "B.docx", "Part 1 C.docx"}
    a = view_row(conn, new_ids["A.docx"])
    assert (a["summary"], a["preached_date"], a["indexed_summary"]) == ("My A summary", None, "Re-analysed")
    assert view_row(conn, new_ids["Part 1 C.docx"])["title"] == "My C title"
    assert dict(conn.execute("SELECT filename, archived FROM sermons").fetchall()) == \
        {"A.docx": 0, "B.docx": 1, "Part 1 C.docx": 0}
    assert conn.execute("SELECT COUNT(*) FROM sermon_overrides").fetchone()[0] == 3
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    conn.close()
    assert "Restored 3 edit(s) and 1 archived flag(s)" in output
    assert "Dropped 2 saved edit(s)/archived flag(s) for documents that no longer exist" in output


def test_reindex_keeps_data_for_documents_not_indexed_this_run(tmp_path, capsys):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "a")
    make_doc(docs / "B.docx", "b")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    ids = ids_by_file(conn)
    override(conn, ids["B.docx"], "summary", "My B summary")
    conn.execute("UPDATE sermons SET archived = 1 WHERE id = ?", (ids["B.docx"],))
    conn.commit()
    conn.close()

    # Claude fails on B during the re-index, so B has no row afterwards
    run_indexer(docs, db_path, lambda name: None if name == "B.docx" else ANALYSIS, reindex=True)
    conn = connect(db_path)
    assert set(ids_by_file(conn)) == {"A.docx"}
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 1
    conn.close()
    assert "waiting for documents that weren't indexed" in capsys.readouterr().out

    # The next ordinary run indexes B and restores its data
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    b = view_row(conn, ids_by_file(conn)["B.docx"])
    assert (b["summary"], b["archived"]) == ("My B summary", 1)
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    conn.close()


def test_interrupted_reindex_then_another_reindex_keeps_data(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "a")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    override(conn, ids_by_file(conn)["A.docx"], "summary", "Mine")
    conn.close()

    run_indexer(docs, db_path, None, reindex=True)   # analysis fails: A not re-created
    run_indexer(docs, db_path, None, reindex=True)   # again, with the data still saved
    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    assert view_row(conn, ids_by_file(conn)["A.docx"])["summary"] == "Mine"
    conn.close()


def test_reindex_of_a_database_with_absolute_paths_keeps_edits(tmp_path):
    """Paths are made relative before --reindex saves the user's data."""
    docs = tmp_path / "Sermon_Library"
    (docs / "Series").mkdir(parents=True)
    (docs / "Series" / ".library").touch()
    make_doc(docs / "A.docx", "a")
    make_doc(docs / "Series" / "Part 1 C.docx", "c")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    ids = ids_by_file(conn)
    override(conn, ids["A.docx"], "summary", "My A summary")
    override(conn, ids["Part 1 C.docx"], "title", "My C title")
    # As an older indexer stored them: absolute, one of them from Windows
    conn.execute("UPDATE sermons SET filepath = ? WHERE id = ?", (str(docs / "A.docx"), ids["A.docx"]))
    conn.execute(
        "UPDATE sermons SET filepath = ?, archived = 1 WHERE id = ?",
        (r"C:\Users\me\OneDrive\Sermon_Library\Series\Part 1 C.docx", ids["Part 1 C.docx"]),
    )
    conn.execute("UPDATE series SET folder_path = ?", (r"C:\Users\me\OneDrive\Sermon_Library\Series",))
    conn.commit()
    conn.close()

    run_indexer(docs, db_path, ANALYSIS, reindex=True)

    conn = connect(db_path)
    new_ids = ids_by_file(conn)
    assert view_row(conn, new_ids["A.docx"])["summary"] == "My A summary"
    c = view_row(conn, new_ids["Part 1 C.docx"])
    assert (c["title"], c["archived"]) == ("My C title", 1)
    assert sorted(r[0] for r in conn.execute("SELECT filepath FROM sermons")) == ["A.docx", "Series/Part 1 C.docx"]
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    conn.close()


def test_reindex_relativises_data_saved_by_an_older_run(tmp_path):
    """Saved --reindex data keyed by absolute paths (older indexer) still restores."""
    import json

    docs = tmp_path / "Sermon_Library"
    docs.mkdir()
    make_doc(docs / "A.docx", "a")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    saved = {
        "overrides": [{"filepath": str(docs / "A.docx"), "field": "title", "value": "Mine", "updated_at": "x"}],
        "archived": [r"D:\Old\Sermon_Library\A.docx"],
    }
    conn.execute(
        "INSERT INTO index_metadata (key, value) VALUES ('reindex_preserved', ?)", (json.dumps(saved),)
    )
    conn.commit()
    conn.close()

    run_indexer(docs, db_path, ANALYSIS, reindex=True)

    conn = connect(db_path)
    a = view_row(conn, ids_by_file(conn)["A.docx"])
    assert (a["title"], a["archived"]) == ("Mine", 1)
    conn.close()


def test_interrupted_reindex_restores_each_row_as_it_is_recreated(tmp_path):
    """Rows re-created before an interruption already have their data; a later run never overwrites
    what the user changed on them in between."""
    import json

    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "a")
    make_doc(docs / "B.docx", "b")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    ids = ids_by_file(conn)
    override(conn, ids["A.docx"], "summary", "Old A summary")
    override(conn, ids["B.docx"], "title", "My B title")
    conn.execute("UPDATE sermons SET archived = 1", ())
    conn.commit()
    conn.close()

    def interrupted(name):
        if name == "B.docx":
            raise KeyboardInterrupt   # the run stops after A was written
        return ANALYSIS

    with pytest.raises(KeyboardInterrupt):
        run_indexer(docs, db_path, interrupted, reindex=True)

    conn = connect(db_path)
    ids = ids_by_file(conn)
    assert set(ids) == {"A.docx"}
    a = view_row(conn, ids["A.docx"])
    assert (a["summary"], a["archived"]) == ("Old A summary", 1)
    saved = json.loads(conn.execute(
        "SELECT value FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0])
    assert saved == {"overrides": [{"filepath": "B.docx", "field": "title", "value": "My B title",
                                    "updated_at": saved["overrides"][0]["updated_at"]}],
                     "archived": ["B.docx"], "topics": []}

    # The user edits and unarchives A before the next run
    override(conn, ids["A.docx"], "summary", "Newer A summary")
    conn.execute("UPDATE sermons SET archived = 0 WHERE id = ?", (ids["A.docx"],))
    conn.commit()
    conn.close()

    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    ids = ids_by_file(conn)
    a = view_row(conn, ids["A.docx"])
    assert (a["summary"], a["archived"]) == ("Newer A summary", 0)
    b = view_row(conn, ids["B.docx"])
    assert (b["title"], b["archived"]) == ("My B title", 1)
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    conn.close()


def test_saved_data_for_an_existing_row_never_overwrites_the_user(tmp_path, capsys):
    """Data left saved for a row that already exists (an older indexer interrupted mid --reindex)
    only fills fields with no edit and doesn't re-archive."""
    import json

    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "a")
    db_path = tmp_path / "sermon_index.db"
    run_indexer(docs, db_path, ANALYSIS)
    conn = connect(db_path)
    sermon_id = ids_by_file(conn)["A.docx"]
    override(conn, sermon_id, "summary", "Newer summary")
    saved = {
        "overrides": [{"filepath": "A.docx", "field": "summary", "value": "Old summary", "updated_at": "x"},
                      {"filepath": "A.docx", "field": "title", "value": "Old title", "updated_at": "x"}],
        "archived": ["A.docx"],
    }
    conn.execute("INSERT INTO index_metadata (key, value) VALUES ('reindex_preserved', ?)", (json.dumps(saved),))
    conn.commit()
    conn.close()

    capsys.readouterr()
    run_indexer(docs, db_path, ANALYSIS)
    output = capsys.readouterr().out

    conn = connect(db_path)
    a = view_row(conn, sermon_id)
    assert (a["summary"], a["title"], a["archived"]) == ("Newer summary", "Old title", 0)
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    # The added title edit is searchable
    assert conn.execute("SELECT COUNT(*) FROM sermons_fts WHERE sermons_fts MATCH 'title:old'").fetchone()[0] == 1
    conn.close()
    assert "Restored 1 edit(s) and 0 archived flag(s)" in output
    assert "Not re-archived" in output and "A.docx" in output


def test_ordinary_run_restores_data_saved_with_absolute_paths(tmp_path):
    import json

    docs = tmp_path / "Sermon_Library"
    docs.mkdir()
    db_path = tmp_path / "sermon_index.db"
    make_doc(docs / "A.docx", "a")
    run_indexer(docs, db_path, ANALYSIS)
    make_doc(docs / "B.docx", "b")       # B's row was lost by an older, interrupted --reindex
    conn = connect(db_path)
    saved = {
        "overrides": [{"filepath": str(docs / "B.docx"), "field": "title", "value": "Mine", "updated_at": "x"}],
        "archived": [r"D:\Old\Sermon_Library\B.docx"],
    }
    conn.execute("INSERT INTO index_metadata (key, value) VALUES ('reindex_preserved', ?)", (json.dumps(saved),))
    conn.commit()
    conn.close()

    run_indexer(docs, db_path, ANALYSIS)

    conn = connect(db_path)
    b = view_row(conn, ids_by_file(conn)["B.docx"])
    assert (b["title"], b["archived"]) == ("Mine", 1)
    assert conn.execute("SELECT COUNT(*) FROM index_metadata WHERE key = 'reindex_preserved'").fetchone()[0] == 0
    conn.close()

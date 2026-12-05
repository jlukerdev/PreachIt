"""locations + location_aliases and v_sermons' merged location (migration 7)."""

import sqlite3

import pytest

from migrations import MIGRATIONS, run_migrations


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@pytest.fixture
def db(tmp_path):
    """A current database with sermons written several ways, migrated from v6."""
    conn = connect(tmp_path / "sermon_index.db")
    run_migrations(conn, None, migrations=MIGRATIONS[:6])
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, title, preached_location, archived) "
        "VALUES (?, ?, ?, 'h', ?, ?, 0)",
        [
            (1, "a.docx", "a.docx", "A", "OGBC"),
            (2, "b.docx", "b.docx", "B", "Oak Grove Baptist Church"),
            (3, "c.docx", "c.docx", "C", " ogbc (online service) "),
            (4, "d.docx", "d.docx", "D", None),
            (5, "e.docx", "e.docx", "E", "WBC"),
        ],
    )
    conn.commit()
    run_migrations(conn, None)
    yield conn
    conn.close()


def locations(conn):
    return dict(conn.execute("SELECT id, preached_location FROM v_sermons").fetchall())


def test_nothing_changes_until_locations_are_merged(db):
    assert locations(db) == {1: "OGBC", 2: "Oak Grove Baptist Church", 3: " ogbc (online service) ", 4: None, 5: "WBC"}
    written = dict(db.execute("SELECT id, preached_location_written FROM v_sermons").fetchall())
    assert written[3] == " ogbc (online service) "


def test_aliases_and_names_match_case_insensitively_and_trimmed(db):
    db.execute("INSERT INTO locations (id, name) VALUES (1, 'OGBC')")
    db.executemany("INSERT INTO location_aliases (alias, location_id) VALUES (?, 1)",
                   [("Oak Grove Baptist Church",), ("OGBC (Online Service)",)])
    assert locations(db) == {1: "OGBC", 2: "OGBC", 3: "OGBC", 4: None, 5: "WBC"}
    # The location's own name matches whatever its case
    db.execute("UPDATE sermons SET preached_location = 'ogbc' WHERE id = 5")
    assert locations(db)[5] == "OGBC"


def test_an_edit_is_merged_too_and_the_written_value_kept(db):
    db.execute("INSERT INTO locations (id, name) VALUES (1, 'Oak Grove Baptist Church')")
    db.execute("INSERT INTO location_aliases (alias, location_id) VALUES ('OGBC', 1)")
    db.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) "
               "VALUES (5, 'preached_location', 'OGBC', 'now')")
    row = db.execute("SELECT preached_location, preached_location_written, indexed_preached_location, edited_fields "
                     "FROM v_sermons WHERE id = 5").fetchone()
    assert row == ("Oak Grove Baptist Church", "OGBC", "WBC", "preached_location")


def test_deleting_a_location_drops_its_aliases(db):
    db.execute("INSERT INTO locations (id, name) VALUES (1, 'OGBC')")
    db.execute("INSERT INTO location_aliases (alias, location_id) VALUES ('Oak Grove Baptist Church', 1)")
    db.execute("DELETE FROM locations WHERE id = 1")
    assert db.execute("SELECT COUNT(*) FROM location_aliases").fetchone()[0] == 0
    assert locations(db)[2] == "Oak Grove Baptist Church"


def test_search_view_still_works(db):
    assert db.execute("SELECT COUNT(*) FROM v_search_docs").fetchone()[0] == 5


def test_full_reindex_keeps_merges_and_dismissed_suggestions(tmp_path):
    docx = pytest.importorskip("docx")
    import sermon_indexer

    docs = tmp_path / "docs"
    docs.mkdir()
    document = docx.Document()
    document.add_paragraph("A sermon")
    document.save(str(docs / "a.docx"))
    db_path = tmp_path / "sermon_index.db"

    def index(reindex):
        settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path),
                                                  force_reindex=reindex)
        indexer = sermon_indexer.EnhancedSermonIndexer(settings)
        try:
            indexer.index_documents()
        finally:
            indexer.close()

    index(False)
    conn = connect(db_path)
    conn.execute("INSERT INTO locations (id, name) VALUES (1, 'OGBC')")
    conn.execute("INSERT INTO location_aliases (alias, location_id) VALUES ('Oak Grove Baptist Church', 1)")
    conn.execute("INSERT INTO index_metadata (key, value) VALUES (?, '[\"a|b\"]')",
                 (sermon_indexer.LOCATION_MERGES_DISMISSED_KEY,))
    conn.commit()
    conn.close()

    index(True)
    conn = connect(db_path)
    assert conn.execute("SELECT alias FROM location_aliases").fetchall() == [("Oak Grove Baptist Church",)]
    assert conn.execute("SELECT value FROM index_metadata WHERE key = ?",
                        (sermon_indexer.LOCATION_MERGES_DISMISSED_KEY,)).fetchone() == ('["a|b"]',)
    conn.close()

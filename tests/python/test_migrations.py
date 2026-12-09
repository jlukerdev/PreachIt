"""Tests for the schema migration framework (src/Application/Indexer/migrations)."""

import json
import os
import re
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import migrations
from migrations import (
    CURRENT_VERSION,
    MIGRATIONS,
    Migration,
    MigrationError,
    backup_path_for,
    get_schema_version,
    run_migrations,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
LEGACY_SCHEMA = (FIXTURES / "legacy_v1_schema.sql").read_text(encoding="utf-8")
INDEXER_SCRIPT = Path(migrations.__file__).resolve().parent.parent / "sermon_indexer.py"

V1_TABLES = {
    "series", "sermons", "themes", "categories", "scriptures",
    "sermon_themes", "sermon_categories", "sermon_scriptures",
    "index_metadata", "bible_books", "sermons_fts",
}
# Dropped by v8 (only the classic interface read them)
DROPPED_TABLES = {
    "themes", "categories", "scriptures",
    "sermon_themes", "sermon_categories", "sermon_scriptures",
}


# ---------------------------------------------------------------- helpers

def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def version_rows(conn):
    return conn.execute("SELECT version, name FROM schema_version ORDER BY version").fetchall()


def schema_signature(conn, exclude=("schema_version",)):
    """Normalised CREATE statements of every table, index and view."""
    rows = conn.execute(
        "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name"
    ).fetchall()
    return {
        (kind, name): re.sub(r"\s+", " ", sql).replace("( ", "(").replace(" )", ")").strip()
        for kind, name, sql in rows
        if name not in exclude
    }


def build_legacy_db(path, with_bible_books=True):
    """A database as the pre-migration indexer left it, with some data."""
    conn = sqlite3.connect(str(path))
    conn.executescript(LEGACY_SCHEMA)
    if not with_bible_books:
        conn.execute("DROP INDEX idx_bible_books_name")
        conn.execute("DROP INDEX idx_bible_books_testament")
        conn.execute("DROP TABLE bible_books")
    else:
        conn.executemany(
            "INSERT INTO bible_books (book_name, testament, sort_order) VALUES (?, ?, ?)",
            [("Genesis", "OT", 1), ("John", "NT", 4)],
        )
    conn.execute("INSERT INTO series (id, name, folder_path) VALUES (3, 'Romans', 'Series/Romans')")
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, title, summary, series_id, archived) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
            (7, "a.docx", "Series/Romans/a.docx", "h1", "Grace", "About grace", 3, 0),
            (12, "b.docx", "b.docx", "h2", "Faith", "About faith", None, 1),
        ],
    )
    conn.execute("INSERT INTO themes (id, theme_name) VALUES (5, 'Grace')")
    conn.execute("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (7, 5)")
    conn.execute("INSERT INTO index_metadata (key, value) VALUES ('last_updated', '2026-01-01')")
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")
    conn.commit()
    conn.close()


def data_snapshot(conn):
    return {
        "sermons": conn.execute("SELECT * FROM sermons ORDER BY id").fetchall(),
        "series": conn.execute("SELECT * FROM series ORDER BY id").fetchall(),
        "themes": conn.execute("SELECT * FROM themes ORDER BY id").fetchall(),
        "sermon_themes": conn.execute("SELECT * FROM sermon_themes").fetchall(),
        "index_metadata": conn.execute("SELECT * FROM index_metadata").fetchall(),
    }


@pytest.fixture
def db_path(tmp_path):
    return tmp_path / "sermon_index.db"


# ---------------------------------------------------------------- fresh databases

def test_fresh_database_reaches_current_version(db_path):
    conn = connect(db_path)
    assert get_schema_version(conn) == 0

    result = run_migrations(conn, db_path)

    assert result == (0, CURRENT_VERSION)
    assert get_schema_version(conn) == CURRENT_VERSION
    assert V1_TABLES - DROPPED_TABLES <= tables(conn)
    assert not DROPPED_TABLES & tables(conn)
    assert [v for v, _ in version_rows(conn)] == list(range(1, CURRENT_VERSION + 1))
    assert not conn.in_transaction
    conn.close()


def test_baseline_matches_legacy_schema_and_seed(tmp_path):
    """m0001 must build exactly what the pre-migration indexer built."""
    fresh = connect(tmp_path / "fresh.db")
    run_migrations(fresh, None, migrations=MIGRATIONS[:1])

    legacy = sqlite3.connect(":memory:")
    legacy.executescript(LEGACY_SCHEMA)

    assert schema_signature(fresh) == schema_signature(legacy)

    books = fresh.execute("SELECT book_name, testament, sort_order FROM bible_books ORDER BY id").fetchall()
    # The original seed, flaws included: "Psalm" and "Psalms" both present,
    # Song of Solomon missing, NT sort_order restarting at 1 (fixed in a later migration)
    assert len(books) == 66
    assert books[0] == ("Genesis", "OT", 1)
    assert ("Psalm", "OT", 19) in books and ("Psalms", "OT", 20) in books
    assert not any(name.startswith("Song") for name, _, _ in books)
    assert books[39] == ("Matthew", "NT", 1)
    assert books[-1] == ("Revelation", "NT", 27)
    assert version_rows(fresh) == [(1, "baseline")]


# ---------------------------------------------------------------- legacy databases

def test_legacy_database_is_stamped_not_rebuilt(db_path):
    build_legacy_db(db_path)
    conn = connect(db_path)
    before_schema = schema_signature(conn)
    before_data = data_snapshot(conn)

    def must_not_run(_conn):
        raise AssertionError("baseline DDL ran against a complete legacy database")

    result = run_migrations(conn, db_path, migrations=[Migration(1, "baseline", must_not_run)])

    assert result == (0, 1)
    assert version_rows(conn) == [(1, "baseline (existing database)")]
    assert schema_signature(conn) == before_schema
    assert data_snapshot(conn) == before_data
    conn.close()


def test_legacy_database_upgrades_to_current_with_data_intact(db_path):
    build_legacy_db(db_path)
    conn = connect(db_path)
    before = data_snapshot(conn)

    assert run_migrations(conn, db_path) == (0, CURRENT_VERSION)

    assert get_schema_version(conn) == CURRENT_VERSION
    # (v9 adds preached_year: no date here, so none)
    assert [row[:-1] for row in conn.execute("SELECT * FROM sermons ORDER BY id")] == before["sermons"]
    assert conn.execute("SELECT preached_year FROM sermons").fetchall() == [(None,)] * len(before["sermons"])
    # The theme lives on as a raw term and a topic; the old tables are gone
    assert conn.execute("SELECT sermon_id, kind, raw FROM sermon_raw_themes").fetchall() == [(7, "theme", "Grace")]
    assert conn.execute(
        "SELECT st.sermon_id, t.name FROM sermon_topics st JOIN topics t ON t.id = st.topic_id"
    ).fetchall() == [(7, "Grace")]
    assert not DROPPED_TABLES & tables(conn)
    # The legacy bible_books rows were not reseeded by the baseline
    assert conn.execute("SELECT COUNT(*) FROM bible_books").fetchone()[0] >= 2
    conn.close()


def test_legacy_database_missing_a_table_gets_it(db_path):
    build_legacy_db(db_path, with_bible_books=False)
    conn = connect(db_path)
    before = data_snapshot(conn)

    run_migrations(conn, db_path, migrations=MIGRATIONS[:1])

    assert "bible_books" in tables(conn)
    assert conn.execute("SELECT COUNT(*) FROM bible_books").fetchone()[0] == 66
    assert data_snapshot(conn) == before
    assert get_schema_version(conn) == 1
    conn.close()


# ---------------------------------------------------------------- idempotency and backups

def test_running_twice_is_a_no_op(db_path):
    build_legacy_db(db_path)
    conn = connect(db_path)
    run_migrations(conn, db_path)
    rows = version_rows(conn)
    signature = schema_signature(conn, exclude=())
    backup_path_for(db_path, CURRENT_VERSION).unlink()

    assert run_migrations(conn, db_path) == (CURRENT_VERSION, CURRENT_VERSION)

    assert version_rows(conn) == rows
    assert schema_signature(conn, exclude=()) == signature
    assert not backup_path_for(db_path, CURRENT_VERSION).exists()
    conn.close()


def test_backup_is_made_before_migrating_an_existing_database(db_path):
    build_legacy_db(db_path)
    conn = connect(db_path)

    run_migrations(conn, db_path)
    conn.close()

    backup = backup_path_for(db_path, CURRENT_VERSION)
    assert backup.name == f"sermon_index.db.pre-v{CURRENT_VERSION}.backup"
    assert backup.parent == db_path.parent
    copy = sqlite3.connect(str(backup))
    # The backup is the database as it was: no schema_version, same rows
    assert "schema_version" not in tables(copy)
    assert copy.execute("SELECT COUNT(*) FROM sermons").fetchone()[0] == 2
    copy.close()
    assert not list(db_path.parent.glob("*.partial"))


def test_no_backup_for_a_new_database(db_path):
    conn = connect(db_path)
    run_migrations(conn, db_path)
    conn.close()
    assert not list(db_path.parent.glob("*.backup"))


def test_no_backup_without_a_path(tmp_path):
    conn = sqlite3.connect(":memory:")
    conn.executescript(LEGACY_SCHEMA)
    run_migrations(conn, None)
    assert get_schema_version(conn) == CURRENT_VERSION
    assert not list(tmp_path.iterdir())


# ---------------------------------------------------------------- failures

def _broken(conn):
    conn.execute("CREATE TABLE half_done (x)")
    conn.execute("INSERT INTO sermons (filename, filepath, file_hash) VALUES ('x', 'x', 'x')")
    raise RuntimeError("boom")


def test_failed_migration_rolls_back_and_stops(db_path, monkeypatch):
    never_reached = []
    fake = [
        MIGRATIONS[0],
        Migration(2, "broken", _broken),
        Migration(3, "after", lambda conn: never_reached.append(True)),
    ]
    monkeypatch.setattr(migrations, "MIGRATIONS", fake)

    conn = connect(db_path)
    with pytest.raises(MigrationError) as raised:
        run_migrations(conn, db_path)

    message = str(raised.value)
    assert "Migration 2 (broken) failed" in message and "version 1" in message and "boom" in message
    assert get_schema_version(conn) == 1  # migration 1 stays applied
    assert version_rows(conn) == [(1, "baseline")]
    assert "half_done" not in tables(conn)
    assert conn.execute("SELECT COUNT(*) FROM sermons").fetchone()[0] == 0
    assert never_reached == []
    # The connection is left usable, in the caller's transaction mode
    assert not conn.in_transaction
    assert conn.isolation_level == ""
    conn.close()


def test_failed_first_migration_leaves_no_version_table(db_path):
    def broken_baseline(conn):
        MIGRATIONS[0].up(conn)
        raise RuntimeError("boom")

    conn = connect(db_path)
    with pytest.raises(MigrationError):
        run_migrations(conn, db_path, migrations=[Migration(1, "baseline", broken_baseline)])

    assert get_schema_version(conn) == 0
    assert tables(conn) == set()
    conn.close()


def test_failed_migration_keeps_backup_and_retry_succeeds(db_path):
    build_legacy_db(db_path)
    conn = connect(db_path)
    fake = [MIGRATIONS[0], Migration(2, "broken", _broken)]
    with pytest.raises(MigrationError):
        run_migrations(conn, db_path, migrations=fake)
    assert backup_path_for(db_path, 2).exists()

    fixed = [MIGRATIONS[0], Migration(2, "fixed", lambda c: c.execute("CREATE TABLE added (x)"))]
    assert run_migrations(conn, db_path, migrations=fixed) == (1, 2)
    assert "added" in tables(conn)
    conn.close()


def test_database_newer_than_code_is_refused(db_path):
    conn = connect(db_path)
    run_migrations(conn, db_path)
    conn.execute("INSERT INTO schema_version VALUES (999, 'future', '2030-01-01')")
    conn.commit()

    with pytest.raises(MigrationError, match="newer than this indexer supports"):
        run_migrations(conn, db_path)
    conn.close()


def test_open_transaction_is_refused(db_path):
    conn = connect(db_path)
    conn.execute("CREATE TABLE t (x)")
    conn.execute("INSERT INTO t VALUES (1)")
    assert conn.in_transaction
    with pytest.raises(MigrationError, match="transaction"):
        run_migrations(conn, db_path)
    conn.close()


def test_migration_modules_are_well_formed():
    assert [m.version for m in MIGRATIONS] == list(range(1, len(MIGRATIONS) + 1))
    assert CURRENT_VERSION == MIGRATIONS[-1].version
    assert MIGRATIONS[0].name == "baseline"


# ---------------------------------------------------------------- v8: the old tables go

def test_v8_drops_the_old_tables_and_reports_data_only_they_held(db_path):
    conn = connect(db_path)
    run_migrations(conn, None, migrations=MIGRATIONS[:7])
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, title) VALUES (?, ?, ?, 'h', ?)",
        [(1, "a.docx", "a.docx", "A"), (2, "b.docx", "b.docx", "B")],
    )
    # Sermon 1 has its theme and reference in the new tables too; sermon 2
    # only in the old ones
    conn.execute("INSERT INTO themes (id, theme_name) VALUES (1, 'Hope')")
    conn.executemany("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (?, 1)", [(1,), (2,)])
    conn.execute("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (1, 'theme', 0, 'Hope')")
    conn.execute("INSERT INTO scriptures (id, reference, book) VALUES (1, 'John 3:16', 'John')")
    conn.executemany(
        "INSERT INTO sermon_scriptures (sermon_id, scripture_id, context, primary_scripture) VALUES (?, 1, '', 1)",
        [(1,), (2,)],
    )
    conn.execute("INSERT INTO scripture_refs (sermon_id, role, raw, ordinal) VALUES (1, 'main', 'John 3:16', 0)")
    conn.commit()
    messages = []

    assert run_migrations(conn, db_path, output=lambda m, level="info": messages.append((level, m)),
                          migrations=MIGRATIONS[:8]) == (7, 8)

    assert not DROPPED_TABLES & tables(conn)
    assert not conn.execute(
        "SELECT 1 FROM sqlite_sequence WHERE name IN ('themes', 'categories', 'scriptures')"
    ).fetchone()
    warnings = [m for level, m in messages if level == "warning"]
    assert any(m.startswith("1 sermon(s) had themes only in the old tables") for m in warnings), warnings
    assert any(m.startswith("1 sermon(s) had scripture references only in the old tables") for m in warnings)
    assert len(warnings) == 2
    # The backup still has them
    backup = sqlite3.connect(str(backup_path_for(db_path, 8)))
    assert backup.execute("SELECT COUNT(*) FROM sermon_themes").fetchone() == (2,)
    backup.close()
    conn.close()


def test_v8_checks_what_it_can_when_some_old_tables_are_gone(db_path):
    conn = connect(db_path)
    run_migrations(conn, None, migrations=MIGRATIONS[:7])
    conn.execute("INSERT INTO sermons (id, filename, filepath, file_hash) VALUES (1, 'a.docx', 'a.docx', 'h')")
    conn.execute("DROP TABLE sermon_themes")
    conn.execute("DROP TABLE themes")
    conn.executemany("INSERT INTO scriptures (id, reference) VALUES (?, ?)", [(1, "John 3:16"), (2, "  ")])
    conn.executemany("INSERT INTO sermon_scriptures (sermon_id, scripture_id) VALUES (1, ?)", [(1,), (2,)])
    conn.commit()
    messages = []
    run_migrations(conn, None, output=lambda m, level="info": messages.append((level, m)))
    warnings = [m for level, m in messages if level == "warning"]
    assert len(warnings) == 1 and warnings[0].startswith("1 sermon(s) had scripture references"), warnings
    assert not DROPPED_TABLES & tables(conn)
    conn.close()


def test_v8_ignores_empty_references_the_backfill_skipped(db_path):
    conn = connect(db_path)
    run_migrations(conn, None, migrations=MIGRATIONS[:7])
    conn.execute("INSERT INTO sermons (id, filename, filepath, file_hash) VALUES (1, 'a.docx', 'a.docx', 'h')")
    conn.execute("INSERT INTO scriptures (id, reference) VALUES (1, '')")
    conn.execute("INSERT INTO sermon_scriptures (sermon_id, scripture_id) VALUES (1, 1)")
    conn.commit()
    messages = []
    run_migrations(conn, None, output=lambda m, level="info": messages.append((level, m)))
    assert not [m for level, m in messages if level == "warning"]
    conn.close()


def test_v8_without_orphans_is_quiet(db_path):
    conn = connect(db_path)
    messages = []
    run_migrations(conn, None, output=lambda m, level="info": messages.append((level, m)))
    assert not [m for level, m in messages if level == "warning"]
    conn.close()


# ---------------------------------------------------------------- v9: a year without a date

def test_v9_backfills_preached_year_from_the_date(db_path):
    conn = connect(db_path)
    run_migrations(conn, None, migrations=MIGRATIONS[:8])
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, preached_date) VALUES (?, ?, ?, 'h', ?)",
        [(1, "a.docx", "a.docx", "2019-03-04"), (2, "b.docx", "b.docx", None),
         (3, "c.docx", "c.docx", "March 2019"), (4, "d.docx", "d.docx", "2020")],
    )
    conn.commit()
    assert run_migrations(conn, None) == (8, 9)
    assert conn.execute("SELECT id, preached_year FROM sermons ORDER BY id").fetchall() == [
        (1, 2019), (2, None), (3, None), (4, 2020)]
    conn.close()


def test_v9_view_year_follows_the_date_its_edit_and_the_indexed_year(db_path):
    conn = connect(db_path)
    run_migrations(conn, None)
    conn.executemany(
        "INSERT INTO sermons (id, filename, filepath, file_hash, preached_date, preached_year) "
        "VALUES (?, ?, ?, 'h', ?, ?)",
        [(1, "a.docx", "a.docx", "2019-03-04", 2019),   # dated
         (2, "b.docx", "b.docx", None, 2018),           # year only
         (3, "c.docx", "c.docx", None, None),           # undated
         (4, "d.docx", "d.docx", None, 2017),           # year only, date entered by the user
         (5, "e.docx", "e.docx", "2016-01-01", 2016)],  # date cleared by the user
    )
    conn.executemany(
        "INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, 'preached_date', ?, 'x')",
        [(4, "2021-05-06"), (5, None)])
    conn.commit()
    rows = conn.execute(
        "SELECT id, preached_date, preached_year, indexed_preached_year FROM v_sermons ORDER BY id").fetchall()
    assert rows == [(1, "2019-03-04", 2019, 2019), (2, None, 2018, 2018), (3, None, None, None),
                    (4, "2021-05-06", 2021, 2017), (5, None, None, 2016)]
    # The search view still reads it
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")
    conn.close()


# ---------------------------------------------------------------- the indexer CLI

def run_indexer(*args):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run(
        [sys.executable, str(INDEXER_SCRIPT), *args],
        capture_output=True, text=True, env=env, timeout=60,
    )


def test_cli_migrate_only_stamps_legacy_database(db_path, tmp_path):
    build_legacy_db(db_path)
    docs = tmp_path / "docs"
    docs.mkdir()

    result = run_indexer(str(docs), "-d", str(db_path), "--migrate-only")

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"upgraded from version 0 to {CURRENT_VERSION}" in result.stdout
    conn = connect(db_path)
    assert get_schema_version(conn) == CURRENT_VERSION
    assert conn.execute("SELECT COUNT(*) FROM sermons").fetchone()[0] == 2
    conn.close()
    # No indexing happened, and no general-purpose .backup either
    assert not (db_path.parent / "sermon_index.db.backup").exists()


def test_cli_migrate_only_json_mode_reports_versions(db_path):
    build_legacy_db(db_path)
    options = {"databaseLocation": str(db_path), "migrateOnly": True}

    first = run_indexer(json.dumps(options))
    second = run_indexer(json.dumps(options))

    for result in (first, second):
        assert result.returncode == 0, result.stdout + result.stderr
    events = [json.loads(line) for line in second.stdout.splitlines() if line.strip()]
    schema_events = [e for e in events if e["type"] == "schema"]
    assert schema_events[-1]["data"] == {"from": CURRENT_VERSION, "to": CURRENT_VERSION}
    first_events = [json.loads(line) for line in first.stdout.splitlines() if line.strip()]
    assert [e["data"] for e in first_events if e["type"] == "schema"] == [{"from": 0, "to": CURRENT_VERSION}]


def test_cli_migrate_only_requires_an_existing_database(tmp_path):
    missing = tmp_path / "nope.db"
    result = run_indexer("-d", str(missing), "--migrate-only")
    assert result.returncode == 1
    assert "Database not found" in result.stdout
    assert not missing.exists()


def test_cli_exits_non_zero_when_migration_fails(db_path):
    conn = connect(db_path)
    run_migrations(conn, db_path)
    conn.execute("INSERT INTO schema_version VALUES (999, 'future', '2030-01-01')")
    conn.commit()
    conn.close()

    result = run_indexer("-d", str(db_path), "--migrate-only")

    assert result.returncode == 1
    assert "Database upgrade failed" in result.stdout


def test_cli_index_run_creates_current_schema(db_path, tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()

    result = run_indexer(str(docs), "-d", str(db_path))

    assert result.returncode == 0, result.stdout + result.stderr
    conn = connect(db_path)
    assert get_schema_version(conn) == CURRENT_VERSION
    assert V1_TABLES - DROPPED_TABLES <= tables(conn)
    conn.close()


def test_cli_reindex_migrates_before_clearing(db_path, tmp_path):
    build_legacy_db(db_path)
    docs = tmp_path / "docs"
    docs.mkdir()

    result = run_indexer(str(docs), "-d", str(db_path), "--reindex")

    assert result.returncode == 0, result.stdout + result.stderr
    conn = connect(db_path)
    assert get_schema_version(conn) == CURRENT_VERSION
    assert conn.execute("SELECT COUNT(*) FROM sermons").fetchone()[0] == 0
    conn.close()
    backup = sqlite3.connect(str(backup_path_for(db_path, CURRENT_VERSION)))
    assert backup.execute("SELECT COUNT(*) FROM sermons").fetchone()[0] == 2
    backup.close()

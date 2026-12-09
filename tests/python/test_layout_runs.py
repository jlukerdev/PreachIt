"""The indexer and the library layout (docs/library-layout-plan.md, Phase 3).

Libraries are built on disk in a temporary folder; Claude is never called
(analysis is stubbed, as in test_indexer_runs.py).
"""

import json
import sqlite3

import pytest

import library_layout

docx = pytest.importorskip("docx")
from test_indexer_runs import cli, connect, make_doc  # noqa: E402
import sermon_indexer  # noqa: E402

LYS = {"version": 1, "mode": "levels", "levels": ["location", "year", "series"],
       "notSeries": ["Grace Church/2019/Misc"], "filename": {"date": "YMD", "title": True}}


def run(docs, db_path, analysis=None, layout=None, reindex=False, app=False):
    """An index run; analysis: None (Claude off), a dict, or filename -> dict."""
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), is_running_as_app=app,
        enable_claude_integration=False, force_reindex=reindex, prompt_template="x {text}",
        library_layout=layout,
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = analysis is not None
    indexer._analyze_sermon_with_claude = (
        (lambda text, filename: analysis(filename)) if callable(analysis) else (lambda text, filename: analysis))
    try:
        return indexer.index_documents()
    finally:
        indexer.close()


def write(docs, relative, text="Sermon text"):
    path = docs / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    make_doc(path, [text])
    return path


# ---------------------------------------------------------------- 3.1 the layout input

def test_a_given_layout_is_stored_when_the_run_succeeds(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.DEFAULT_LAYOUT
    conn.close()

    # A database with no sermons yet takes a new layout
    conn = connect(db_path)
    conn.execute("DELETE FROM sermons")
    conn.commit()
    conn.close()
    run(docs, db_path, layout=LYS)
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(LYS)
    conn.close()
    # The same one again is fine
    run(docs, db_path, layout=LYS)


def test_a_new_layout_for_a_library_with_sermons_needs_reapply(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    # Unchanged documents would be skipped and keep the old layout's values
    with pytest.raises(sermon_indexer.LayoutConflict, match="reapplyLayout"):
        run(docs, db_path, layout=LYS)
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.DEFAULT_LAYOUT
    conn.close()
    result = cli(json.dumps({"sermonFolder": str(docs), "databaseLocation": str(db_path), "libraryLayout": LYS}))
    assert result.returncode == 1 and "already has sermons" in result.stdout
    # --reindex rebuilds every row under it, and --reapply-layout applies it
    run(docs, db_path, layout=LYS, reindex=True)
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(LYS)
    conn.close()


@pytest.mark.parametrize("extra", [{"reparseScripture": True}, {"rebuildSearch": True},
                                   {"reanalyze": True, "enableClaudeIntegration": True}])
def test_a_layout_only_goes_with_a_run_an_upgrade_or_reapply(tmp_path, extra):
    options = dict({"sermonFolder": str(tmp_path), "databaseLocation": str(tmp_path / "x.db"),
                    "libraryLayout": LYS}, **extra)
    result = cli(json.dumps(options))
    assert result.returncode == 1 and "libraryLayout is for an indexing run, migrateOnly or reapplyLayout" in result.stdout
    layout_file = tmp_path / "layout.json"
    layout_file.write_text(json.dumps(LYS))
    result = cli(str(tmp_path), "-d", str(tmp_path / "x.db"), "--layout", str(layout_file), "--rebuild-search")
    assert result.returncode == 2 and "--layout is for an indexing run" in result.stderr


def test_first_run_setup_creates_the_database_and_stores_the_layout(tmp_path):
    db_path = tmp_path / "new" / "sermon_index.db"
    db_path.parent.mkdir()
    # Without createDatabase an upgrade never makes a database
    result = cli(json.dumps({"databaseLocation": str(db_path), "migrateOnly": True, "libraryLayout": LYS}))
    assert result.returncode == 1 and "Database not found" in result.stdout and not db_path.exists()
    result = cli(json.dumps({"databaseLocation": str(db_path), "migrateOnly": True, "createDatabase": True,
                             "libraryLayout": LYS}))
    assert result.returncode == 0, result.stdout + result.stderr
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(LYS)
    assert conn.execute("SELECT COUNT(*) FROM sermons").fetchone() == (0,)
    conn.close()
    # Another layout before anything is indexed is fine; the first run then uses it
    other = dict(LYS, seriesName="folderWithYear")
    result = cli(json.dumps({"databaseLocation": str(db_path), "migrateOnly": True, "createDatabase": True,
                             "libraryLayout": other}))
    assert result.returncode == 0, result.stdout + result.stderr
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(other)
    conn.close()
    result = cli(json.dumps({"sermonFolder": str(tmp_path), "databaseLocation": str(db_path), "createDatabase": True}))
    assert result.returncode == 1 and "createDatabase needs migrateOnly" in result.stdout


def test_an_upgrade_with_another_layout_is_refused_for_a_library_with_sermons(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    result = cli(json.dumps({"databaseLocation": str(db_path), "migrateOnly": True, "libraryLayout": LYS}))
    assert result.returncode == 1 and "already has sermons" in result.stdout
    result = cli(json.dumps({"databaseLocation": str(db_path), "migrateOnly": True,
                             "libraryLayout": library_layout.DEFAULT_LAYOUT}))
    assert result.returncode == 0


def test_an_invalid_layout_stops_the_run_before_anything_is_written(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "x.db"

    options = {"sermonFolder": str(docs), "databaseLocation": str(db_path),
               "libraryLayout": {"version": 1, "mode": "levels", "levels": ["decade"]}}
    result = cli(json.dumps(options))
    assert result.returncode == 1
    [event] = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    assert event["level"] == "error" and "Invalid library layout" in event["payload"] and "decade" in event["payload"]
    assert not db_path.exists()

    bad = tmp_path / "layout.json"
    bad.write_text("{not json")
    result = cli(str(docs), "-d", str(db_path), "--layout", str(bad))
    assert result.returncode == 2 and "--layout" in result.stderr
    assert not db_path.exists()


def test_an_invalid_stored_layout_stops_the_run(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "x.db"
    assert cli(str(docs), "-d", str(db_path)).returncode == 0
    conn = sqlite3.connect(str(db_path))
    conn.execute("INSERT OR REPLACE INTO index_metadata (key, value) VALUES (?, ?)",
                 (library_layout.METADATA_KEY, json.dumps({"version": 7})))
    conn.commit()
    conn.close()
    result = cli(str(docs), "-d", str(db_path), "--reindex")
    assert result.returncode == 1
    assert "stored library layout can't be used" in result.stdout
    conn = sqlite3.connect(str(db_path))
    assert conn.execute("SELECT COUNT(*) FROM sermons").fetchone() == (1,)   # not cleared
    conn.close()


def test_a_layout_file_on_the_command_line(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "Grace Church/2019/Romans/2019-03-04 Romans 1.docx")
    db_path = tmp_path / "x.db"
    layout_file = tmp_path / "layout.json"
    layout_file.write_text(json.dumps(LYS))
    result = cli(str(docs), "-d", str(db_path), "--layout", str(layout_file))
    assert result.returncode == 0, result.stdout + result.stderr
    conn = sqlite3.connect(str(db_path))
    assert json.loads(conn.execute("SELECT value FROM index_metadata WHERE key = 'library_layout'").fetchone()[0]) \
        == library_layout.validate(LYS)
    conn.close()


# ---------------------------------------------------------------- 3.2 collecting documents by the layout

@pytest.fixture
def lys_library(tmp_path):
    docs = tmp_path / "docs"
    for relative in [
        "Welcome.docx",
        "Grace Church/2019/Romans/2019-03-04 Romans 1.docx",
        "Grace Church/2019/Romans/2019-03-11 Romans 2.docx",
        "Grace Church/2019/Romans/Handouts/2019-03-04 Notes.docx",
        "Grace Church/2019/Easter.docx",
        "Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx",
        "Hope Chapel/2020/Romans/Part 1 - Called.docx",
        "Hope Chapel/2020/Romans/Part 2 - Justified.docx",
        "Hope Chapel/.trash/Old.docx",
    ]:
        write(docs, relative, f"Text of {relative}")
    return docs, tmp_path / "sermon_index.db"


def sermons(db_path):
    conn = connect(db_path)
    conn.row_factory = sqlite3.Row
    rows = {r["filepath"]: dict(r) for r in conn.execute("""
        SELECT s.*, ser.name AS series_name, ser.folder_path AS series_folder
        FROM v_sermons s LEFT JOIN series ser ON ser.id = s.series_id""")}
    conn.close()
    return rows


def test_levels_mode_indexes_every_folder_and_keys_series_by_folder(lys_library):
    docs, db_path = lys_library
    summary = run(docs, db_path, layout=LYS)
    assert summary["new"] == 8 and summary["total"] == 8      # not the hidden folder's
    rows = sermons(db_path)
    assert set(rows) == {
        "Welcome.docx", "Grace Church/2019/Romans/2019-03-04 Romans 1.docx",
        "Grace Church/2019/Romans/2019-03-11 Romans 2.docx", "Grace Church/2019/Romans/Handouts/2019-03-04 Notes.docx",
        "Grace Church/2019/Easter.docx", "Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx",
        "Hope Chapel/2020/Romans/Part 1 - Called.docx", "Hope Chapel/2020/Romans/Part 2 - Justified.docx"}
    series = {(r["series_folder"], r["series_name"]) for r in rows.values() if r["series_folder"]}
    assert series == {("Grace Church/2019/Romans", "Romans"), ("Hope Chapel/2020/Romans", "Romans")}
    assert rows["Grace Church/2019/Romans/Handouts/2019-03-04 Notes.docx"]["series_folder"] == "Grace Church/2019/Romans"
    for standalone in ("Welcome.docx", "Grace Church/2019/Easter.docx", "Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx"):
        assert rows[standalone]["series_id"] is None and rows[standalone]["series_order"] is None
    assert rows["Hope Chapel/2020/Romans/Part 2 - Justified.docx"]["series_order"] == 2


# ---------------------------------------------------------------- 3.3 order

SERIES_ONLY = {"version": 1, "mode": "levels", "levels": ["series"], "filename": {"date": None, "title": True}}
DATES = {"Grace.docx": "2019-05-01", "Faith.docx": "2019-03-01", "Hope.docx": None, "Love.docx": "2018-12-30"}


def dated_analysis(filename):
    return {"title": filename[:-5], "summary": "S", "scriptures": [], "themes": [],
            "preached": {"date": DATES.get(filename), "location": None}}


def test_a_series_without_numbers_is_in_date_order(tmp_path):
    docs = tmp_path / "docs"
    for name in DATES:
        write(docs, f"Virtues/{name}")
    write(docs, "Numbered/Part 2 - B.docx")
    write(docs, "Numbered/A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path, dated_analysis, layout=SERIES_ONLY)
    rows = sermons(db_path)
    order = {path.split("/")[-1]: r["series_order"] for path, r in rows.items() if path.startswith("Virtues/")}
    assert order == {"Love.docx": 1, "Faith.docx": 2, "Grace.docx": 3, "Hope.docx": 4}    # undated last
    # A series with any number keeps the numbers (and no number for the rest), as today
    assert rows["Numbered/Part 2 - B.docx"]["series_order"] == 2 and rows["Numbered/A.docx"]["series_order"] is None

    # Markers mode never orders by date
    run(docs, tmp_path / "markers.db", dated_analysis)


# ---------------------------------------------------------------- 3.4-3.5 the file system and Claude together

def metadata(row):
    return json.loads(row["additional_metadata"]) if row["additional_metadata"] else {}


def test_claude_off_takes_date_location_year_and_title_from_the_path(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, layout=LYS)
    rows = sermons(db_path)
    r = rows["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]
    assert (r["title"], r["preached_date"], r["preached_location"], r["preached_year"]) == \
        ("Romans 1", "2019-03-04", "Grace Church", 2019)
    assert metadata(r)["preached_source"] == {"date": "filename", "location": "folder", "year": "filename",
                                              "title": "filename"}
    assert metadata(r)["preached_document"] == {"date": None, "location": None}
    easter = rows["Grace Church/2019/Easter.docx"]
    assert (easter["title"], easter["preached_date"], easter["preached_year"]) == ("Easter", None, 2019)
    assert metadata(easter)["preached_source"]["year"] == "folder"
    welcome = rows["Welcome.docx"]
    assert (welcome["title"], welcome["preached_date"], welcome["preached_location"], welcome["preached_year"]) == \
        ("Welcome", None, None, None)
    # Unanalysed: no hash, so Claude analyses it later
    assert r["file_hash"] == ""


CLAUDE = {
    "2019-03-04 Romans 1.docx": {"date": "2018-01-01", "location": "Elsewhere", "title": "Called to Belong"},
    "Easter.docx": {"date": "2019-04-21", "location": "Grace Church Annex", "title": ""},
    "Welcome.docx": {"date": "2017-09-10", "location": "Hope Chapel", "title": "Welcome Home"},
}


def claude(filename):
    said = CLAUDE.get(filename, {"date": None, "location": None, "title": None})
    return {"title": said["title"], "summary": "S", "scriptures": [], "themes": [],
            "additional_metadata": {"application_points": ["Pray"]},
            "preached": {"date": said["date"], "location": said["location"]}}


def test_the_file_system_wins_and_claude_fills_the_gaps(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, claude, layout=LYS)
    rows = sermons(db_path)
    r = rows["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]
    # Date and location from the path; the analysed title beats the file name
    assert (r["title"], r["preached_date"], r["preached_location"], r["preached_year"]) == \
        ("Called to Belong", "2019-03-04", "Grace Church", 2019)
    meta = metadata(r)
    assert meta["preached_document"] == {"date": "2018-01-01", "location": "Elsewhere"}
    assert meta["preached_source"] == {"date": "filename", "location": "folder", "year": "filename", "title": "document"}
    assert meta["application_points"] == ["Pray"]
    # No date in the name: Claude's date (and its year); the folder's location; no title from Claude
    easter = rows["Grace Church/2019/Easter.docx"]
    assert (easter["title"], easter["preached_date"], easter["preached_location"], easter["preached_year"]) == \
        ("Easter", "2019-04-21", "Grace Church", 2019)
    assert metadata(easter)["preached_source"] == {"date": "document", "location": "folder", "year": "document",
                                                   "title": "filename"}
    # Nothing in the path: all Claude's
    welcome = rows["Welcome.docx"]
    assert (welcome["title"], welcome["preached_date"], welcome["preached_location"], welcome["preached_year"]) == \
        ("Welcome Home", "2017-09-10", "Hope Chapel", 2017)


def test_claude_off_keeps_what_an_analysis_said(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, claude, layout=LYS)
    # The documents change; Claude is off now
    write(docs, "Welcome.docx", "Changed")
    write(docs, "Grace Church/2019/Romans/2019-03-04 Romans 1.docx", "Changed")
    run(docs, db_path)
    rows = sermons(db_path)
    welcome = rows["Welcome.docx"]
    assert (welcome["title"], welcome["preached_date"], welcome["preached_location"], welcome["summary"]) == \
        ("Welcome Home", "2017-09-10", "Hope Chapel", "S")
    r = rows["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]
    assert (r["title"], r["preached_date"]) == ("Called to Belong", "2019-03-04")
    assert metadata(r)["application_points"] == ["Pray"]


def test_markers_mode_without_claude_is_as_before(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "2019-03-04 Root.docx")
    write(docs, "Series/Romans/Part 1 - Grace.docx")
    (docs / "Series" / "Romans" / ".library").write_text("")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    rows = sermons(db_path)
    for r in rows.values():
        assert (r["title"], r["preached_date"], r["preached_location"], r["preached_year"]) == ("", None, None, None)
    assert rows["Series/Romans/Part 1 - Grace.docx"]["series_name"] == "Series: Romans"


# ---------------------------------------------------------------- 3.6 moved documents

def test_a_document_moved_to_another_location_takes_the_new_path_values(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, claude, layout=LYS)
    conn = connect(db_path)
    sermon_id = conn.execute("SELECT id FROM sermons WHERE filename = 'Easter.docx'").fetchone()[0]
    conn.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, 'summary', 'Mine', 'x')",
                 (sermon_id,))
    conn.commit()
    conn.close()
    target = docs / "Hope Chapel" / "2021" / "Resurrection"
    target.mkdir(parents=True)
    (docs / "Grace Church/2019/Easter.docx").rename(target / "2021-04-04 Easter Morning.docx")
    calls = []
    summary = run(docs, db_path, lambda f: calls.append(f) or claude(f), layout=LYS)
    assert calls == [] and summary["moved"] == 1
    rows = sermons(db_path)
    r = rows["Hope Chapel/2021/Resurrection/2021-04-04 Easter Morning.docx"]
    assert r["id"] == sermon_id and r["summary"] == "Mine"
    assert (r["series_name"], r["preached_location"], r["preached_date"], r["preached_year"], r["title"]) == \
        ("Resurrection", "Hope Chapel", "2021-04-04", 2021, "Easter Morning")
    # Claude's own values are still there for another move
    assert metadata(r)["preached_document"] == {"date": "2019-04-21", "location": "Grace Church Annex"}


def test_the_year_follows_the_date_when_claude_drops_it(tmp_path):
    """preached_year is written with every sermon, so it never outlives its date."""
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    said = {"date": "2024-01-07"}
    analysis = lambda f: {"title": "A", "summary": "S", "scriptures": [], "themes": [],  # noqa: E731
                          "preached": {"date": said["date"], "location": None}}
    run(docs, db_path, analysis)
    assert sermons(db_path)["A.docx"]["preached_year"] == 2024
    said["date"] = None
    write(docs, "A.docx", "Changed")
    run(docs, db_path, analysis)
    r = sermons(db_path)["A.docx"]
    assert (r["preached_date"], r["preached_year"], r["indexed_preached_year"]) == (None, None, None)


# ---------------------------------------------------------------- 3.7 --reapply-layout

def reapply(docs, db_path, layout=None, app=False):
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), is_running_as_app=app, reapply_layout=True,
        library_layout=layout)
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    try:
        return indexer.reapply_layout()
    finally:
        indexer.close()


def test_reapply_layout_after_a_layout_change(lys_library, capsys):
    docs, db_path = lys_library
    # Indexed as today (markers): no series, Claude's values only
    for folder in ("Grace Church/2019/Romans", "Hope Chapel/2020/Romans"):
        (docs / folder / ".library").write_text("")
    run(docs, db_path, claude)
    before = sermons(db_path)
    assert before["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]["series_name"] == "2019: Romans"
    assert before["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]["preached_date"] == "2018-01-01"
    conn = connect(db_path)
    sermon_id = before["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]["id"]
    conn.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, 'title', 'Mine', 'x')",
                 (sermon_id,))
    conn.commit()
    conn.close()
    capsys.readouterr()

    summary = reapply(docs, db_path, layout=LYS, app=True)
    rows = sermons(db_path)
    r = rows["Grace Church/2019/Romans/2019-03-04 Romans 1.docx"]
    assert r["id"] == sermon_id and r["title"] == "Mine"             # the edit still wins
    assert (r["indexed_title"], r["preached_date"], r["preached_location"], r["series_name"]) == \
        ("Called to Belong", "2019-03-04", "Grace Church", "Romans")
    # Documents the markers layout never read are not in the index, so nothing to apply to them
    assert summary["sermons"] == 5 and summary["notInLayout"] == 0
    assert summary["seriesRenamed"] == 2 and summary["seriesCreated"] == 0 and summary["seriesRemoved"] == 0
    assert summary["fields"]["date"] >= 1 and summary["fields"]["location"] >= 1
    assert summary["mode"] == "reapply-layout"
    [event] = [json.loads(line) for line in capsys.readouterr().out.splitlines()
               if line.startswith("{") and json.loads(line)["type"] == "reapply-layout"]
    assert event["data"] == summary
    assert list(db_path.parent.glob("sermon_index.db.pre-layout-*.backup"))
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(LYS)
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()

    # Again: nothing changes
    again = reapply(docs, db_path)
    assert again["changed"] == 0 and again["seriesRenamed"] == 0


def test_reapply_layout_creates_and_removes_series(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, layout=LYS)
    series_only = {"version": 1, "mode": "levels", "levels": ["group", "group", "series"],
                   "filename": {"date": "YMD", "title": True}}
    summary = reapply(docs, db_path, layout=series_only)
    # The Misc folder is a series now; nothing was removed (same folders)
    assert summary["seriesCreated"] == 1 and summary["seriesRemoved"] == 0
    no_series = {"version": 1, "mode": "levels", "levels": ["location", "year"], "filename": {"date": "YMD", "title": True}}
    summary = reapply(docs, db_path, layout=no_series)
    assert summary["seriesRemoved"] == 3 and summary["fields"]["series"] == 6
    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM series").fetchone() == (0,)
    conn.close()


@pytest.mark.parametrize("extra, message", [
    ({"reapplyLayout": True, "reindex": True}, "reapplyLayout can't be combined with reindex"),
    ({"reapplyLayout": True, "applyTopics": True}, "applyTopics can't be combined with reapplyLayout"),
    ({"reapplyLayout": True, "proposeTopics": True}, "proposeTopics can't be combined with reapplyLayout"),
    ({"reapplyLayout": True, "reanalyze": True, "enableClaudeIntegration": True}, "can't be combined with reanalyze"),
])
def test_reapply_layout_flag_validation(tmp_path, extra, message):
    options = dict({"sermonFolder": str(tmp_path), "databaseLocation": str(tmp_path / "x.db")}, **extra)
    result = cli(json.dumps(options))
    assert result.returncode == 1
    assert message in result.stdout
    result = cli(str(tmp_path), "-d", str(tmp_path / "x.db"), "--reapply-layout", "--reindex")
    assert result.returncode == 2 and "can't be combined" in result.stderr


def test_reapply_layout_from_the_command_line(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, layout=LYS)
    result = cli(str(docs), "-d", str(db_path), "--reapply-layout")
    assert result.returncode == 0, result.stdout + result.stderr
    assert "Applied the library layout to 8 sermon(s): 0 changed" in result.stdout


def test_reapply_layout_is_one_transaction(lys_library, monkeypatch):
    docs, db_path = lys_library
    plain = dict(LYS, seriesName="folder")
    run(docs, db_path, layout=plain)
    before = sermons(db_path)

    def fail(conn):
        raise RuntimeError("stopped")
    monkeypatch.setattr(sermon_indexer.search_index, "rebuild", fail)
    with pytest.raises(RuntimeError):
        reapply(docs, db_path, layout=dict(LYS, seriesName="folderWithYear"))
    # Nothing changed: no renamed series, no rows, and the stored layout is the old one
    assert sermons(db_path) == before
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == library_layout.validate(plain)
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()
    monkeypatch.undo()
    summary = reapply(docs, db_path, layout=dict(LYS, seriesName="folderWithYear"))
    assert summary["seriesRenamed"] == 2
    conn = connect(db_path)
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()


def test_reapply_layout_leaves_absolute_paths_and_counts_only_what_it_emptied(lys_library):
    docs, db_path = lys_library
    run(docs, db_path, layout=LYS)
    conn = connect(db_path)
    # A path path_migration couldn't convert, and an empty series from before
    conn.execute("UPDATE sermons SET filepath = '/Users/x/Elsewhere/2019/Old/Old.docx' WHERE filename = 'Easter.docx'")
    conn.execute("INSERT INTO series (name, folder_path, created_at) VALUES ('Empty', 'Nowhere', 'x')")
    conn.commit()
    conn.close()
    summary = reapply(docs, db_path)
    assert summary["notInLayout"] == 1 and summary["seriesRemoved"] == 0 and summary["changed"] == 0
    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM series WHERE name = 'Empty'").fetchone() == (0,)
    conn.close()


def test_reapply_layout_counts_null_and_empty_as_the_same(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET title = NULL, preached_location = ''")
    conn.commit()
    conn.close()
    assert reapply(docs, db_path)["changed"] == 0


def test_a_failed_first_document_does_not_lose_its_series(lys_library, monkeypatch):
    docs, db_path = lys_library
    original = sermon_indexer.EnhancedSermonIndexer._write_document
    failed = []

    def flaky(self, filepath, *args, **kwargs):
        if filepath.name == "2019-03-04 Romans 1.docx" and not failed:
            failed.append(filepath.name)
            raise PermissionError("locked")
        return original(self, filepath, *args, **kwargs)
    monkeypatch.setattr(sermon_indexer.EnhancedSermonIndexer, "_write_document", flaky)
    summary = run(docs, db_path, layout=LYS)
    assert summary["errors"] == 1
    rows = sermons(db_path)
    assert rows["Grace Church/2019/Romans/2019-03-11 Romans 2.docx"]["series_name"] == "Romans"


def test_metadata_that_is_not_an_object_is_kept(tmp_path):
    docs = tmp_path / "docs"
    write(docs, "A.docx")
    db_path = tmp_path / "sermon_index.db"
    run(docs, db_path)
    conn = connect(db_path)
    conn.execute("""UPDATE sermons SET additional_metadata = '["legacy", "list"]', file_hash = 'x'""")
    conn.commit()
    conn.close()
    write(docs, "A.docx", "Changed text")
    run(docs, db_path)
    conn = connect(db_path)
    [(metadata,)] = conn.execute("SELECT additional_metadata FROM sermons").fetchall()
    conn.close()
    assert json.loads(metadata)["legacy_metadata"] == ["legacy", "list"]


def test_a_year_alone_from_claude_is_only_the_year(tmp_path):
    # In the DATE column "2019" would become the number 2019, which can't be ordered with dates
    docs = tmp_path / "docs"
    write(docs, "Virtues/Alpha.docx")
    write(docs, "Virtues/Beta.docx")
    db_path = tmp_path / "sermon_index.db"
    dates = {"Alpha.docx": "2019", "Beta.docx": "2019-05-05"}
    analysis = lambda f: {"title": f[:-5], "summary": "S", "scriptures": [], "themes": [],  # noqa: E731
                          "preached": {"date": dates[f], "location": None}}
    run(docs, db_path, analysis, layout=SERIES_ONLY)
    rows = sermons(db_path)
    alpha, beta = rows["Virtues/Alpha.docx"], rows["Virtues/Beta.docx"]
    assert (alpha["preached_date"], alpha["preached_year"], alpha["series_order"]) == (None, 2019, 2)
    assert beta["series_order"] == 1
    # An older row holding the number re-applies without failing
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET preached_date = 2019, additional_metadata = NULL WHERE filename = 'Alpha.docx'")
    conn.commit()
    conn.close()
    summary = reapply(docs, db_path)
    assert summary["changed"] == 1
    assert sermons(db_path)["Virtues/Alpha.docx"]["preached_date"] is None


def test_reapply_layout_does_not_convert_absolute_paths(lys_library):
    # layout:diff shows what reapply changes: converting paths would change more (the next run does it)
    docs, db_path = lys_library
    run(docs, db_path, layout=LYS)
    old = f"/old/machine/{docs.name}/Grace Church/2019/Easter.docx"
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET filepath = ? WHERE filename = 'Easter.docx'", (old,))
    conn.commit()
    conn.close()
    assert reapply(docs, db_path)["notInLayout"] == 1
    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM sermons WHERE filepath = ?", (old,)).fetchone() == (1,)
    conn.close()

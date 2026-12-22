"""The indexer on a managed library (the structure the app itself keeps).

Libraries are built on disk in a temporary folder; Claude is never called.
"""

import json
import os
import sqlite3
from pathlib import Path

import pytest

docx = pytest.importorskip("docx")
from test_indexer_runs import connect  # noqa: E402
from test_layout_runs import reapply, run, write  # noqa: E402
import sermon_indexer  # noqa: E402

MANAGED = {"version": 1, "mode": "managed"}


def analysis(filename):
    dates = {"Part 1 - Chosen.docx": "2025-01-05", "Part 3 - Alive.docx": "2025-01-12", "Later.docx": "2025-06-01",
             "Sooner.docx": "2025-05-01"}
    return {"title": filename[:-5], "summary": f"About {filename}", "preached": {"date": dates.get(filename)},
            "themes": ["Grace"], "scriptures": []}


@pytest.fixture
def library(tmp_path):
    docs = tmp_path / "library"
    for relative in ("2025/A Holy Temple.docx", "2025/Pardon Me/Pardon Me.docx", "2025/Pardon Me/Handout.docx",
                     "2025/Series/Ephesians/Part 1 - Chosen.docx",
                     "2025/Series/Ephesians/Part 3 - Alive/Part 3 - Alive.docx",
                     "2025/Series/Easter/Part 1 Later.docx", "2025/Series/Easter/Later.docx",
                     "2025/Series/Easter/Sooner.docx", "Inbox/New.docx"):
        write(docs, relative, relative)
    return docs, tmp_path / "sermon_index.db"


def rows(db_path):
    conn = connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return {r["filepath"]: dict(r) for r in conn.execute("""
            SELECT s.*, series.name AS series_name FROM sermons s LEFT JOIN series ON series.id = s.series_id""")}
    finally:
        conn.close()


def test_indexes_with_claude_off(library, capsys):
    docs, db_path = library
    summary = run(docs, db_path, layout=MANAGED)
    found = rows(db_path)
    assert "Inbox/New.docx" not in found and "2025/Pardon Me/Handout.docx" not in found
    assert len(found) == 7 and summary["new"] == 7
    assert (summary["needsChoice"], summary["outside"]) == (0, 0)
    alive = found["2025/Series/Ephesians/Part 3 - Alive/Part 3 - Alive.docx"]
    assert (alive["series_name"], alive["title"], alive["preached_year"], alive["preached_date"], alive["series_order"]) \
        == ("Ephesians", "Part 3 - Alive", 2025, None, 3)
    assert found["2025/Pardon Me/Pardon Me.docx"]["series_id"] is None


def test_series_are_in_date_order(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    found = rows(db_path)
    easter = {k.rsplit("/", 1)[1]: v["series_order"] for k, v in found.items() if "Easter" in k}
    assert easter == {"Sooner.docx": 1, "Later.docx": 2, "Part 1 Later.docx": 3}
    # Numbers that rise with the dates are kept
    assert found["2025/Series/Ephesians/Part 3 - Alive/Part 3 - Alive.docx"]["series_order"] == 3


def test_what_is_not_indexed_is_reported(library, capsys):
    docs, db_path = library
    write(docs, "Root.docx")
    write(docs, "2025/Two/a.docx")
    write(docs, "2025/Two/b.docx")
    summary = run(docs, db_path, layout=MANAGED)
    assert (summary["needsChoice"], summary["outside"]) == (1, 1)
    out = capsys.readouterr().out
    assert "2025/Two" in out and "which one is the sermon isn't clear" in out
    assert "outside the library's folders" in out and "Root.docx" in out


@pytest.fixture
def waiting(library):
    """A library with an analysed, edited sermon back in the inbox, as migration leaves one with no year."""
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    (docs / "2025/A Holy Temple.docx").rename(docs / "Inbox/A Holy Temple.docx")
    conn = connect(db_path)
    sermon_id = conn.execute("SELECT id FROM sermons WHERE filename = 'A Holy Temple.docx'").fetchone()[0]
    conn.execute("UPDATE sermons SET filepath = 'Inbox/A Holy Temple.docx', archived = 1 WHERE id = ?", (sermon_id,))
    conn.execute("INSERT INTO sermon_overrides VALUES (?, 'preached_location', 'OGBC', '2025-01-01')", (sermon_id,))
    conn.commit()
    conn.close()
    return docs, db_path, sermon_id


def dump(db_path, sermon_id):
    conn = connect(db_path)
    try:
        return {
            "sermon": tuple(conn.execute("SELECT * FROM v_sermons WHERE id = ?", (sermon_id,)).fetchone()),
            **{t: [tuple(r) for r in conn.execute(f"SELECT * FROM {t} WHERE sermon_id = ?", (sermon_id,))]
               for t in ("sermon_text", "sermon_topics", "sermon_raw_themes", "sermon_overrides")},
        }
    finally:
        conn.close()


@pytest.mark.parametrize("reindex", [False, True])
def test_a_sermon_waiting_in_the_inbox_is_left_alone(waiting, reindex, capsys):
    docs, db_path, sermon_id = waiting
    before = dump(db_path, sermon_id)
    assert before["sermon_topics"] and before["sermon_text"]
    asked = []
    summary = run(docs, db_path, analysis=lambda name: asked.append(name) or analysis(name), reindex=reindex)
    assert dump(db_path, sermon_id) == before
    assert "A Holy Temple.docx" not in asked and len(asked) == (6 if reindex else 0)
    assert summary["missing"] == 0
    assert "Not re-archived" not in capsys.readouterr().out
    conn = connect(db_path)
    # Still searchable, once, and nothing left waiting to be restored
    assert conn.execute("SELECT COUNT(*) FROM sermons_fts WHERE sermons_fts MATCH 'temple'").fetchone()[0] == 1
    assert conn.execute("SELECT 1 FROM index_metadata WHERE key = ?",
                        (sermon_indexer.EnhancedSermonIndexer.PRESERVED_KEY,)).fetchone() is None
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()


def test_reanalysis_skips_the_inbox(waiting):
    docs, db_path, sermon_id = waiting
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET archived = 0")
    conn.commit()
    conn.close()
    before = dump(db_path, sermon_id)
    settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path),
                                              enable_claude_integration=False, reanalyze=True, prompt_template="x {text}")
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer._analyze_sermon_with_claude = lambda text, filename: analysis(filename)
    try:
        summary = indexer.reanalyze()
    finally:
        indexer.close()
    assert summary["updated"] == 6
    assert dump(db_path, sermon_id) == before


def test_filing_it_keeps_the_sermon(waiting):
    docs, db_path, sermon_id = waiting
    (docs / "2026").mkdir()
    (docs / "Inbox/A Holy Temple.docx").rename(docs / "2026/A Holy Temple.docx")
    run(docs, db_path)
    filed = rows(db_path)["2026/A Holy Temple.docx"]
    assert (filed["id"], filed["preached_year"], filed["summary"]) == (sermon_id, 2026, "About A Holy Temple.docx")


def test_the_inbox_is_ordinary_in_other_layouts(tmp_path):
    docs, db_path = tmp_path / "docs", tmp_path / "sermon_index.db"
    write(docs, "Inbox/A.docx")
    layout = {"version": 1, "mode": "levels", "levels": ["series"]}
    run(docs, db_path, analysis=analysis, layout=layout)
    asked = []
    run(docs, db_path, analysis=lambda name: asked.append(name) or analysis(name), reindex=True)
    assert asked == ["A.docx"]


def test_a_sermon_moved_back_to_the_inbox_is_found_there(library, capsys):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    before = rows(db_path)["2025/A Holy Temple.docx"]
    (docs / "Inbox/again").mkdir()
    (docs / "2025/A Holy Temple.docx").rename(docs / "Inbox/again/Temple.docx")
    summary = run(docs, db_path)
    after = rows(db_path)["Inbox/again/Temple.docx"]
    assert after == dict(before, filepath="Inbox/again/Temple.docx", filename="Temple.docx")
    assert summary["missing"] == 0


def test_a_reindex_finds_it_there_too(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    sermon_id = rows(db_path)["2025/A Holy Temple.docx"]["id"]
    conn = connect(db_path)
    conn.execute("INSERT INTO sermon_overrides VALUES (?, 'title', 'Mine', '2025-01-01')", (sermon_id,))
    conn.commit()
    conn.close()
    (docs / "2025/A Holy Temple.docx").rename(docs / "Inbox/A Holy Temple.docx")
    run(docs, db_path, analysis=analysis, reindex=True)
    assert rows(db_path)["Inbox/A Holy Temple.docx"]["id"] == sermon_id
    assert dump(db_path, sermon_id)["sermon_overrides"]


def test_two_copies_in_the_inbox_are_not_guessed_between(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    content = (docs / "2025/A Holy Temple.docx").read_bytes()
    (docs / "2025/A Holy Temple.docx").unlink()
    for name in ("a", "b"):
        (docs / f"Inbox/{name}.docx").write_bytes(content)
    assert run(docs, db_path)["missing"] == 1


def test_a_replaced_sermon_is_reported(library, capsys):
    docs, db_path = library
    write(docs, "2025/Grace/final.docx")
    run(docs, db_path, layout=MANAGED)
    write(docs, "2025/Grace/Grace.docx", "Another")
    capsys.readouterr()
    summary = run(docs, db_path)
    assert (summary["replaced"], summary["needsChoice"]) == (1, 0)
    assert "2025/Grace/final.docx" in capsys.readouterr().out


def test_a_missing_sermon_does_not_change_the_other_numbers(library):
    docs, db_path = library
    write(docs, "2025/Series/Acts/Part 20.docx", "Twenty")
    write(docs, "2025/Series/Acts/Part 22.docx", "Twenty-two")
    run(docs, db_path, layout=MANAGED)
    (docs / "2025/Series/Acts/Part 22.docx").unlink()
    write(docs, "2025/Series/Acts/Part 22 - Armor.docx", "Changed")
    run(docs, db_path)
    found = rows(db_path)
    assert [found[f"2025/Series/Acts/{n}.docx"]["series_order"] for n in ("Part 20", "Part 22 - Armor")] == [20, 22]


def test_reanalysis_puts_series_in_order_again(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path),
                                              enable_claude_integration=False, reanalyze=True, prompt_template="x {text}")
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer._analyze_sermon_with_claude = lambda text, filename: dict(
        analysis(filename), preached={"date": "2025-12-01" if filename == "Sooner.docx" else "2025-06-01"})
    try:
        indexer.reanalyze()
    finally:
        indexer.close()
    found = rows(db_path)
    assert [found[f"2025/Series/Easter/{n}.docx"]["series_order"] for n in ("Part 1 Later", "Later", "Sooner")] == [1, 2, 3]


def test_a_reindex_keeps_a_sermon_whose_folder_needs_a_choice(library):
    docs, db_path = library
    write(docs, "2025/Grace/final.docx")
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    sermon_id = rows(db_path)["2025/Grace/final.docx"]["id"]
    conn = connect(db_path)
    conn.execute("INSERT INTO sermon_overrides VALUES (?, 'title', 'Mine', '2025-01-01')", (sermon_id,))
    conn.commit()
    conn.close()
    write(docs, "2025/Grace/notes.docx", "Notes")
    before = dump(db_path, sermon_id)
    run(docs, db_path, analysis=analysis, reindex=True)
    assert dump(db_path, sermon_id) == before
    # Done as told, it is the same sermon
    (docs / "2025/Grace/final.docx").rename(docs / "2025/Grace/Grace.docx")
    run(docs, db_path, analysis=analysis)
    assert rows(db_path)["2025/Grace/Grace.docx"]["id"] == sermon_id


def test_reapplying_the_layout_orders_as_a_run_does(library):
    docs, db_path = library
    write(docs, "2025/Series/Acts/Part 20.docx", "Twenty")
    write(docs, "2025/Series/Acts/Part 22.docx", "Twenty-two")
    run(docs, db_path, layout=MANAGED)
    (docs / "2025/Series/Acts/Part 22.docx").unlink()
    write(docs, "2025/Series/Acts/Part 22 - Armor.docx", "Changed")
    run(docs, db_path)
    before = {k: v["series_order"] for k, v in rows(db_path).items()}
    reapply(docs, db_path)
    assert {k: v["series_order"] for k, v in rows(db_path).items()} == before


@pytest.mark.parametrize("reindex", [False, True])
def test_a_rename_in_letter_case_only_keeps_the_sermon(library, reindex):
    docs, db_path = library
    write(docs, "2025/Series/Acts/hope.docx")
    if not (docs / "2025/Series/Acts/HOPE.docx").exists():
        pytest.skip("needs a disk that ignores case")
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    conn = connect(db_path)
    conn.execute("INSERT INTO sermon_overrides SELECT id, 'title', 'Mine', '2025-01-01' FROM sermons "
                 "WHERE filename = 'hope.docx'")
    conn.commit()
    conn.close()
    (docs / "2025/Series/Acts/hope.docx").rename(docs / "2025/Series/Acts/Hope.docx")
    summary = run(docs, db_path, analysis=analysis, reindex=reindex)
    found = rows(db_path)
    assert [k for k in found if k.lower().endswith("hope.docx")] == ["2025/Series/Acts/Hope.docx"]
    assert dump(db_path, found["2025/Series/Acts/Hope.docx"]["id"])["sermon_overrides"]
    assert (summary["replaced"], summary["missing"]) == (0, 0)


def test_reapplying_the_layout_keeps_the_place_of_a_missing_sermon(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    path = "2025/Series/Easter/Later.docx"
    assert rows(db_path)[path]["series_order"] == 2
    (docs / path).unlink()
    reapply(docs, db_path)
    assert rows(db_path)[path]["series_order"] == 2


def test_a_reindex_into_the_managed_layout_names_series_its_way(library):
    docs, db_path = library
    (docs / "2025/Series/Easter/.library").write_text("")
    run(docs, db_path, analysis=analysis)
    conn = connect(db_path)
    sermon_id, series_id = conn.execute("SELECT id, series_id FROM sermons WHERE filename = 'Later.docx'").fetchone()
    assert conn.execute("SELECT name FROM series").fetchone()[0] == "Series: Easter"
    # One of its sermons stays through the re-index: its folder needs a choice
    write(docs, "2025/Series/Easter/Two/a.docx", "A")
    write(docs, "2025/Series/Easter/Two/b.docx", "B")
    conn.execute("UPDATE sermons SET filepath = '2025/Series/Easter/Two/a.docx', filename = 'a.docx' WHERE id = ?", (sermon_id,))
    conn.commit()
    conn.close()
    run(docs, db_path, analysis=analysis, layout=MANAGED, reindex=True)
    found = rows(db_path)
    assert found["2025/Series/Easter/Two/a.docx"]["series_name"] == found["2025/Series/Easter/Sooner.docx"]["series_name"] == "Easter"


def test_a_document_renamed_in_case_and_edited_is_indexed_in_the_same_run(library):
    docs, db_path = library
    write(docs, "2025/hope.docx")
    if not (docs / "2025/HOPE.docx").exists():
        pytest.skip("needs a disk that ignores case")
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    sermon_id = rows(db_path)["2025/hope.docx"]["id"]
    (docs / "2025/hope.docx").rename(docs / "2025/Hope.docx")
    write(docs, "2025/Hope.docx", "Entirely new words")
    summary = run(docs, db_path, analysis=analysis)
    assert (summary["moved"], summary["updated"], summary["new"]) == (1, 1, 0)
    assert rows(db_path)["2025/Hope.docx"]["id"] == sermon_id
    assert dump(db_path, sermon_id)["sermon_text"][0][1] == "Entirely new words"


def test_a_series_folder_renamed_in_case_is_the_same_series(library):
    docs, db_path = library
    if not (docs / "2025/series/easter").exists():
        pytest.skip("needs a disk that ignores case")
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    before = rows(db_path)["2025/Series/Easter/Later.docx"]["series_id"]
    # One of its sermons is waiting in the inbox, still in the series
    (docs / "2025/Series/Easter/Sooner.docx").rename(docs / "Inbox/Sooner.docx")
    (docs / "2025/Series/Easter").rename(docs / "2025/Series/EASTER")
    summary = run(docs, db_path, analysis=analysis)
    found = rows(db_path)
    assert {found[k]["series_id"] for k in ("2025/Series/EASTER/Later.docx", "Inbox/Sooner.docx")} == {before}
    assert found["Inbox/Sooner.docx"]["series_name"] == "EASTER" and summary["missing"] == 0
    conn = connect(db_path)
    assert [r[0] for r in conn.execute("SELECT folder_path FROM series WHERE id = ?", (before,))] == ["2025/Series/EASTER"]
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()


def test_a_reindex_keeps_which_file_moves_were_finished(library):
    docs, db_path = library
    run(docs, db_path, layout=MANAGED)
    conn = connect(db_path)
    conn.execute("INSERT INTO index_metadata (key, value) VALUES ('file_operation:abc', 'an id'), ('fileXoperation:abc', 'x')")
    conn.commit()
    conn.close()
    run(docs, db_path, reindex=True)
    conn = connect(db_path)
    try:
        assert conn.execute("SELECT key FROM index_metadata WHERE key LIKE 'file%'").fetchall() == [("file_operation:abc",)]
    finally:
        conn.close()


# ---------------------------------------------------------------- only the documents just filed

def run_only(docs, db_path, only, claude=None):
    indexer = sermon_indexer.EnhancedSermonIndexer(sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), prompt_template="x {text}", only_documents=only))
    indexer.settings.enable_claude_integration = claude is not None
    indexer._analyze_sermon_with_claude = lambda text, filename: claude(filename)
    try:
        return indexer.index_documents()
    finally:
        indexer.close()


def test_only_the_filed_documents_are_read(library, capsys):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    conn = connect(db_path)
    conn.execute("UPDATE index_metadata SET value = 'before' WHERE key = 'last_updated'")
    conn.commit()
    conn.close()
    write(docs, "2025/Other.docx")
    (docs / "2025/A Holy Temple.docx").unlink()
    filed = write(docs, "2025/Series/Easter/Filed.docx", "words of the filed one")
    capsys.readouterr()

    asked = []

    def claude(name):
        asked.append(name)
        return {**analysis(name), "preached": {"date": "2025-05-15"}}

    summary = run_only(docs, db_path, ["2025/Series/Easter/Filed.docx", "2025/Gone.docx"], claude)
    assert asked == ["Filed.docx"]
    assert (summary["total"], summary["new"], summary["mode"]) == (1, 1, "only")
    # Nothing is claimed about the rest of the library
    assert "missing" not in summary and "outside" not in summary
    out = capsys.readouterr().out
    assert "2025/Gone.docx" in out and "no document at their recorded path" not in out
    found = rows(db_path)
    assert "2025/Other.docx" not in found and "2025/A Holy Temple.docx" in found
    # The whole series is put in order, not just what was read
    easter = {k.rsplit("/", 1)[1]: v["series_order"] for k, v in found.items() if "Easter" in k}
    assert easter == {"Sooner.docx": 1, "Filed.docx": 2, "Later.docx": 3, "Part 1 Later.docx": 4}
    conn = connect(db_path)
    assert conn.execute("SELECT value FROM index_metadata WHERE key = 'last_updated'").fetchone()[0] == "before"
    assert conn.execute("SELECT COUNT(*) FROM sermons_fts WHERE sermons_fts MATCH 'filed'").fetchone()[0] == 1
    conn.close()
    assert filed.is_file()


def test_a_failed_analysis_leaves_the_filed_sermon_unanalysed(library):
    docs, db_path = library
    run(docs, db_path, layout=MANAGED)
    summary = run_only(docs, db_path, ["2025/A Holy Temple.docx"], lambda name: None)
    assert summary["errors"] == 1
    assert rows(db_path)["2025/A Holy Temple.docx"]["file_hash"] == ""


@pytest.mark.parametrize("options, problem", [
    ({}, None),
    ({"onlyDocuments": ["2025/A.docx"]}, None),
    ({"onlyDocuments": []}, "must be a list"),
    ({"onlyDocuments": "2025/A.docx"}, "must be a list"),
    ({"onlyDocuments": ["2025/A.docx"], "reindex": True}, "combined with reindex"),
    ({"onlyDocuments": ["2025/A.docx"], "libraryLayout": MANAGED}, "combined with libraryLayout"),
])
def test_only_documents_is_for_a_normal_run(options, problem):
    error = sermon_indexer.only_documents_error(options)
    assert (error is None) if problem is None else problem in error


LONG = json.loads((Path(__file__).parents[1] / "fixtures/moved_document_cases.json").read_text(encoding="utf-8"))["cases"][0]["stored"]


def edit(db_path, relative):
    """Give a sermon a title of the user's; returns its id."""
    sermon_id = rows(db_path)[relative]["id"]
    conn = connect(db_path)
    conn.execute("INSERT INTO sermon_overrides VALUES (?, 'title', 'Mine', '2025-01-01')", (sermon_id,))
    conn.commit()
    conn.close()
    return sermon_id


def titles(db_path):
    """The user's titles, by document."""
    conn = connect(db_path)
    try:
        return dict(conn.execute("SELECT s.filepath, o.value FROM sermon_overrides o JOIN sermons s ON s.id = o.sermon_id"))
    finally:
        conn.close()


@pytest.mark.parametrize("claude", [None, analysis], ids=["claude off", "claude on"])
@pytest.mark.parametrize("reindex", [False, True])
@pytest.mark.parametrize("to", ["Inbox/Temple.docx", "Inbox/x/Temple.docx", "2025/Two/Temple.docx", "Loose/Temple.docx",
                                "2025/Pardon Me/Temple.docx", "2025/Pardon Me/old/Temple.docx",
                                "2024/Temple.docx"])
def test_a_sermon_moved_by_hand_keeps_its_edits(library, claude, reindex, to):
    docs, db_path = library
    write(docs, "2025/Two/other.docx", "Other")
    run(docs, db_path, analysis=claude, layout=MANAGED)
    edit(db_path, "2025/A Holy Temple.docx")
    (docs / to).parent.mkdir(parents=True, exist_ok=True)
    (docs / "2025/A Holy Temple.docx").rename(docs / to)
    summary = run(docs, db_path, analysis=claude, reindex=reindex)
    assert (titles(db_path), summary["missing"]) == ({to: "Mine"}, 0)


def test_a_sermon_isnt_followed_to_what_was_set_aside(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    edit(db_path, "2025/A Holy Temple.docx")
    (docs / "Set Aside").mkdir()
    (docs / "2025/A Holy Temple.docx").rename(docs / "Set Aside/A Holy Temple.docx")
    summary = run(docs, db_path, analysis=analysis)
    assert (summary["missing"], summary["outside"], summary["new"]) == (1, 0, 0)
    assert titles(db_path) == {"2025/A Holy Temple.docx": "Mine"}
    # Back in its place, nothing was lost
    (docs / "Set Aside/A Holy Temple.docx").rename(docs / "2025/A Holy Temple.docx")
    assert run(docs, db_path, analysis=analysis)["missing"] == 0
    assert titles(db_path) == {"2025/A Holy Temple.docx": "Mine"}


@pytest.mark.parametrize("reindex", [False, True])
def test_one_edited_in_the_inbox_is_known_by_its_text(library, reindex):
    docs, db_path = library
    write(docs, "2025/Long.docx", LONG)
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    sermon_id = edit(db_path, "2025/Long.docx")
    (docs / "2025/Long.docx").unlink()
    write(docs, "Inbox/Longer.docx", LONG + " amen and amen")
    run(docs, db_path, analysis=analysis, reindex=reindex)
    assert titles(db_path) == {"Inbox/Longer.docx": "Mine"}
    assert rows(db_path)["Inbox/Longer.docx"]["id"] == sermon_id


def test_one_edited_with_claude_off_and_then_moved(library):
    docs, db_path = library
    run(docs, db_path, analysis=analysis, layout=MANAGED)
    edit(db_path, "2025/A Holy Temple.docx")
    write(docs, "2025/A Holy Temple.docx", "Changed")
    os.utime(docs / "2025/A Holy Temple.docx", (1, 1))
    run(docs, db_path)
    (docs / "2025/A Holy Temple.docx").rename(docs / "2025/Temple.docx")
    run(docs, db_path)
    assert titles(db_path) == {"2025/Temple.docx": "Mine"}


@pytest.mark.parametrize("reindex", [False, True])
def test_two_with_the_same_contents_go_by_name(library, reindex):
    docs, db_path = library
    for name in ("One", "Two"):
        write(docs, f"2025/{name}.docx", "Same")
    content = (docs / "2025/One.docx").read_bytes()
    (docs / "2025/Two.docx").write_bytes(content)
    run(docs, db_path, layout=MANAGED)
    edit(db_path, "2025/Two.docx")
    (docs / "2024").mkdir()
    for name in ("One", "Two"):
        (docs / f"2025/{name}.docx").rename(docs / f"2024/{name}.docx")
    run(docs, db_path, reindex=reindex)
    assert titles(db_path) == {"2024/Two.docx": "Mine"}


def test_a_sermon_indexed_before_contents_were_kept_gets_them(library):
    docs, db_path = library
    run(docs, db_path, layout=MANAGED)
    edit(db_path, "2025/A Holy Temple.docx")
    conn = connect(db_path)
    conn.execute("UPDATE sermons SET additional_metadata = json_remove(additional_metadata, '$.document_hash')")
    conn.commit()
    conn.close()
    run(docs, db_path)
    (docs / "2025/A Holy Temple.docx").rename(docs / "Inbox/Temple.docx")
    run(docs, db_path)
    assert titles(db_path) == {"Inbox/Temple.docx": "Mine"}

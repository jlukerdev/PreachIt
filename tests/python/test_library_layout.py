"""library_layout.py: the folder-layout rules.

The cases in tests/fixtures/layout_cases.json are also run against the app's
library-layout.js (tests/js/library_layout.test.js), so the two agree.
"""

import json
import os
import sqlite3
from pathlib import Path

import pytest

import library_layout as L
import search_index
import sermon_files

FIXTURE = Path(__file__).resolve().parent.parent / "fixtures" / "layout_cases.json"
DATA = json.loads(FIXTURE.read_text(encoding="utf-8"))
LAYOUTS = {name: L.validate(layout) for name, layout in DATA["layouts"].items()}
DEFAULTS = {"indexed": True, "series": None, "location": None, "year": None, "seriesYear": False,
            "date": None, "title": None, "order": None, "warnings": []}


def expected(case):
    if case["expect"].get("indexed") is False:
        return dict(DEFAULTS, indexed=False)
    return dict(DEFAULTS, **case["expect"])


@pytest.mark.parametrize("case", DATA["cases"], ids=lambda c: f"{c['layout']}:{c['path']}")
def test_resolve(case):
    assert L.resolve(case["path"], LAYOUTS[case["layout"]], set(case.get("marked", []))) == expected(case)


@pytest.mark.parametrize("case", DATA["invalid"], ids=lambda c: c["note"])
def test_invalid_layouts_are_refused(case):
    with pytest.raises(L.LayoutError):
        L.validate(case["layout"])


def test_document_types_and_names():
    assert list(sermon_files.EXTENSIONS) == DATA["documentTypes"]
    # Every type can be read
    assert set(search_index.READERS) == set(sermon_files.EXTENSIONS)
    for name, stem in DATA["documentNames"]:
        assert sermon_files.is_document_name(name) == (stem is not None), name
        assert sermon_files.document_stem(name) == (name if stem is None else stem)


def test_a_document_of_no_known_type_is_an_error(tmp_path):
    with pytest.raises(ValueError, match="No reader for .pages"):
        search_index.read_document(tmp_path / "a.pages")


def test_defaults_are_filled_in():
    assert L.validate(DATA["defaults"]["input"]) == DATA["defaults"]["expect"]
    assert L.validate(L.DEFAULT_LAYOUT) == L.DEFAULT_LAYOUT
    # notSeries paths are stored with "/" and no outer slashes
    assert L.validate({"version": 1, "notSeries": ["\\A\\B\\"]})["notSeries"] == ["A/B"]


def test_find_date_takes_the_earliest_match():
    m = L.find_date("2019-03-04 to 2019-03-11", "YMD")
    assert (m.start, m.year, m.month, m.day) == (0, 2019, 3, 4)
    assert L.find_date("Romans 1", "YMD") is None
    assert L.find_date("2019-03-04", None) is None


@pytest.mark.parametrize("case", DATA["merge"], ids=lambda c: c["note"])
def test_merge(case):
    assert L.merge(dict(DEFAULTS, **case["resolution"]), case["document"]) == case["expect"]


@pytest.mark.parametrize("case", DATA["storedValues"], ids=lambda c: c["note"])
def test_stored_document_values(case):
    assert list(L.stored_document_values(*case["row"])) == case["expect"]


@pytest.mark.parametrize("case", DATA["resolveStored"], ids=lambda c: c["note"])
def test_resolve_stored(case):
    assert L.resolve_stored(case["path"], LAYOUTS[case["layout"]]) == case["expect"]


@pytest.mark.parametrize("case", DATA["dateOrdered"], ids=lambda c: c["note"])
def test_date_ordered(case):
    members = [tuple(m) for m in case["members"]]
    assert {str(k): v for k, v in L.date_ordered(members).items()} == case["expect"]


@pytest.mark.parametrize("case", DATA["managedOrder"], ids=lambda c: c["note"])
def test_managed_order(case):
    members = [tuple(m) for m in case["members"]]
    assert {str(k): v for k, v in L.managed_order(members).items()} == case["expect"]


@pytest.mark.parametrize("case", DATA["managedScan"], ids=lambda c: c["note"])
def test_managed_scan(tmp_path, case):
    tree(tmp_path, case["files"])
    documents, not_indexed = L.scan(tmp_path, LAYOUTS["managed"])
    assert sorted(d.relative for d in documents) == sorted(case["indexed"])
    by_path = lambda e: e["path"]  # noqa: E731
    assert sorted(not_indexed, key=by_path) == sorted(case["notIndexed"], key=by_path)


def test_the_preferred_type_is_the_sermon(monkeypatch):
    monkeypatch.setattr(sermon_files, "EXTENSIONS", (".docx", ".pdf"))
    monkeypatch.setattr(L, "EXTENSIONS", (".docx", ".pdf"))
    assert L.sermon_in_folder("Pardon Me", ["Pardon Me.pdf", "Pardon Me.docx", "x.docx"]) == "Pardon Me.docx"
    assert L.sermon_in_folder("Pardon Me", ["Pardon Me.pdf", "x.docx"]) == "Pardon Me.pdf"
    assert L.sermon_in_folder("Pardon Me", ["a.pdf", "x.docx"]) is None


def tree(root, files):
    for rel in files:
        path = root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"")


def test_collect_markers_reads_the_root_and_marked_folders(tmp_path):
    tree(tmp_path, ["A.docx", "Series/Romans/.library", "Series/Romans/Part 1.docx",
                    "Series/Romans/~$Part 1.docx", "Series/Romans/Sub/x.docx", "Other/y.docx", "notes.txt"])
    found = L.collect(tmp_path, L.validate(L.DEFAULT_LAYOUT))
    assert [d.relative for d in found] == ["A.docx", "Series/Romans/Part 1.docx"]
    assert found[1].resolution["series"] == {"folder": "Series/Romans", "name": "Series: Romans"}
    assert found[1].path == tmp_path / "Series" / "Romans" / "Part 1.docx"
    assert found[1].folder == tmp_path / "Series" / "Romans"


def test_collect_levels_reads_every_folder_but_hidden_ones(tmp_path):
    tree(tmp_path, ["Root.docx", "Grace/2019/Romans/b.docx", "Grace/2019/Romans/A.docx",
                    "Grace/2019/Romans/Deep/c.docx", "Grace/.trash/d.docx", "Grace/2019/._e.docx"])
    layout = LAYOUTS["LYS"]
    found = L.collect(tmp_path, layout)
    assert [d.relative for d in found] == [
        "Root.docx", "Grace/2019/Romans/A.docx", "Grace/2019/Romans/b.docx", "Grace/2019/Romans/Deep/c.docx"]
    assert {d.resolution["series"]["folder"] for d in found[1:]} == {"Grace/2019/Romans"}


def test_stored_layout():
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE index_metadata (key TEXT PRIMARY KEY, value TEXT)")
    assert L.get_layout(conn) == L.DEFAULT_LAYOUT
    saved = L.set_layout(conn, {"version": 1, "mode": "levels", "levels": ["year", "series"]})
    assert saved["filename"] == {"date": None, "title": False}
    assert L.get_layout(conn) == saved
    with pytest.raises(L.LayoutError):
        L.set_layout(conn, {"version": 1, "mode": "levels", "levels": ["decade"]})
    assert L.get_layout(conn) == saved
    conn.execute("UPDATE index_metadata SET value = '{' WHERE key = ?", (L.METADATA_KEY,))
    with pytest.raises(L.LayoutError):
        L.get_layout(conn)


@pytest.mark.skipif(os.name == "nt", reason="a backslash can't be in a Windows file name")
@pytest.mark.skipif(os.name == "nt", reason="symbolic links and pipes")
def test_collect_skips_broken_links_and_pipes(tmp_path):
    # As the app's scan: and reading a pipe would never end
    tree(tmp_path, ["Real/c.docx", "Broken/b.docx"])
    (tmp_path / "Real" / "broken.docx").symlink_to(tmp_path / "gone.docx")
    (tmp_path / "Broken" / ".library").symlink_to(tmp_path / "gone.library")
    os.mkfifo(tmp_path / "Real" / "fifo.docx")
    assert sorted(d.relative for d in L.collect(tmp_path, LAYOUTS["S"])) == ["Broken/b.docx", "Real/c.docx"]
    assert L.collect(tmp_path, L.validate(L.DEFAULT_LAYOUT)) == []
    assert L.marked_folders(tmp_path) == set()


def test_collect_backslash_names_and_symbolic_links(tmp_path):
    tree(tmp_path, ["Root 8\\28.docx", "Back\\slash/.library", "Back\\slash/b.docx", "Real/c.docx", "target.docx"])
    (tmp_path / "link.docx").symlink_to(tmp_path / "target.docx")
    (tmp_path / "Linked").symlink_to(tmp_path / "Real")
    markers = L.collect(tmp_path, L.validate(L.DEFAULT_LAYOUT))
    assert sorted(d.relative for d in markers) == ["Back\\slash/b.docx", "Root 8\\28.docx", "link.docx", "target.docx"]
    levels = L.collect(tmp_path, LAYOUTS["S"])
    assert sorted(d.relative for d in levels) == [
        "Back\\slash/b.docx", "Real/c.docx", "Root 8\\28.docx", "link.docx", "target.docx"]

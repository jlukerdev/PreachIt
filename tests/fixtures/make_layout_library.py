"""Build a small sermon library on disk and index it, for the layout tests in
tests/js (layout:diff against --reapply-layout).

Writes Word documents to a `docs` folder beside the database, marks two
series folders with .library files, and indexes the folder in markers mode
(today's layout) with a stubbed Claude analysis, so the rows hold what a
real run stores. Then adds user edits: a title, and a date in the Hope
Chapel series (whose names carry no part numbers in the Grace one).

Usage: python tests/fixtures/make_layout_library.py <db path>
Needs python-docx (src/Application/requirements.txt).
"""

import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "src" / "Application" / "Indexer"))

import docx  # noqa: E402
import sermon_indexer  # noqa: E402

FILES = [
    "Welcome.docx",
    "Grace Church/2019/Romans/2019-03-04 Romans 1.docx",
    "Grace Church/2019/Romans/2019-03-11 Romans 2.docx",
    "Grace Church/2019/Romans/2019-02-25 Romans Intro.docx",
    "Grace Church/2019/Easter.docx",
    "Grace Church/2019/Misc/2019-06-02 Guest Sunday.docx",
    "Hope Chapel/2020/Romans/Part 1 - Called.docx",
    "Hope Chapel/2020/Romans/Part 2 - Justified.docx",
    "Hope Chapel/2020/Advent/2020-12-06 Peace.docx",
    "Hope Chapel/2020/Advent/2020-11-29 Hope.docx",
]
MARKED = ["Grace Church/2019/Romans", "Hope Chapel/2020/Romans", "Hope Chapel/2020/Advent"]
CLAUDE = {
    "2019-03-04 Romans 1.docx": {"date": "2018-01-01", "location": "Elsewhere", "title": "Called to Belong"},
    "Easter.docx": {"date": "2019-04-21", "location": "Grace Church Annex", "title": ""},
    "Welcome.docx": {"date": "2017-09-10", "location": "Hope Chapel", "title": "Welcome Home"},
    "2020-12-06 Peace.docx": {"date": "2020-12-06", "location": "Hope Chapel", "title": "Peace"},
}


def analysis(text, filename):
    said = CLAUDE.get(filename, {"date": None, "location": None, "title": None})
    return {"title": said["title"], "summary": "S", "scriptures": [], "themes": [],
            "additional_metadata": {"application_points": ["Pray"]},
            "preached": {"date": said["date"], "location": said["location"]}}


def main(db_path):
    db_path = Path(db_path)
    docs = db_path.parent / "docs"
    for relative in FILES:
        path = docs / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        document = docx.Document()
        document.add_paragraph(f"Text of {relative}")
        document.save(str(path))
    for folder in MARKED:
        (docs / folder / ".library").write_text("")

    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), is_running_as_app=False,
        enable_claude_integration=False, prompt_template="x {text}")
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = True
    indexer._analyze_sermon_with_claude = analysis
    try:
        indexer.index_documents()
    finally:
        indexer.close()

    conn = sqlite3.connect(db_path)
    sermon = dict(conn.execute("SELECT filename, id FROM sermons").fetchall())
    conn.executemany(
        "INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, ?, ?, 'x')",
        [(sermon["2019-03-11 Romans 2.docx"], "title", "Mine"),
         (sermon["2020-11-29 Hope.docx"], "preached_date", "2020-12-20")])
    conn.commit()
    conn.close()


if __name__ == "__main__":
    main(sys.argv[1])

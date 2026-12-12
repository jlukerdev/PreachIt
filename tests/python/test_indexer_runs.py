"""Scripture roles (prompt, fallback, heading promotion), progress/summary events and --reanalyze.

Claude is never called: analysis is mocked, or the client is a fake.
"""

import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

import migrations
from scripture_parser import default_parser
from scripture_refs import Citation, citations_from_analysis, heading_references, merge_roles, \
    promote_heading_reference, title_without_reference

docx = pytest.importorskip("docx")
import sermon_indexer  # noqa: E402
import search_index  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[2]
INDEXER_SCRIPT = Path(migrations.__file__).resolve().parent.parent / "sermon_indexer.py"
PROMPT = REPO_ROOT / "src" / "Application" / "App" / "electron" / "resources" / "default_prompt_template.txt"
PARSER = default_parser()


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def make_doc(path, paragraphs):
    document = docx.Document()
    for text in paragraphs:
        document.add_paragraph(text)
    document.save(str(path))


def refs(conn, sermon_id):
    return conn.execute(
        "SELECT ordinal, raw, role, display, context FROM scripture_refs WHERE sermon_id = ? ORDER BY ordinal, id",
        (sermon_id,)).fetchall()


# ---------------------------------------------------------------- roles from the analysis

def test_prompt_asks_for_roles_not_primary():
    text = PROMPT.read_text(encoding="utf-8")
    assert '"role": "main" or "reading" or "supporting" or "mention"' in text
    assert '"primary"' not in text
    assert "do not split" in text
    assert "mention" in text and "parentheses" in text
    assert "{text}" in text


def test_role_wins_and_primary_is_the_fallback():
    citations = citations_from_analysis([
        {"reference": "Romans 8:28", "role": "Main"},
        {"reference": "Romans 5:8", "role": " mention "},
        {"reference": "Ps 23", "role": "reading", "primary": False},
        {"reference": "John 3:16", "primary": True},          # older template: primary only
        {"reference": "John 3:17", "primary": False},
        {"reference": "John 3:18", "role": "bogus", "primary": True},
        {"reference": "John 3:19", "role": 7},
        {"reference": "John 3:20", "primary": "yes"},
        {"reference": "John 3:21", "primary": "True"},
        {"reference": "John 3:22", "primary": 1},
        {"reference": "John 3:23", "primary": "false"},
        {"reference": "John 3:24", "primary": 0},
        {"reference": "John 3:25", "primary": "no"},
    ])
    assert [(c.raw, c.role) for c in citations] == [
        ("Romans 8:28", "main"), ("Romans 5:8", "mention"), ("Ps 23", "reading"), ("John 3:16", "main"),
        ("John 3:17", "supporting"), ("John 3:18", "main"), ("John 3:19", "supporting"),
        ("John 3:20", "main"), ("John 3:21", "main"), ("John 3:22", "main"),
        ("John 3:23", "supporting"), ("John 3:24", "supporting"), ("John 3:25", "supporting"),
    ]


# ---------------------------------------------------------------- heading promotion

def test_heading_references():
    assert [r.display for r in heading_references("Amazing Grace – Ephesians 2:8-9\nBody", PARSER)] == \
        ["Ephesians 2:8-9"]
    assert [r.display for r in heading_references("Life In Grace\nRom 5:1-2\nBy faith", PARSER)] == \
        ["Romans 5:1-2"]
    # Bare book names in ordinary words don't count; only the first 3 lines are read
    assert heading_references("Romans Road\nActs of Kindness\nJob Well Done\nJohn 3:16", PARSER) == []
    # Dashes and quotes without spaces still separate words
    assert [r.display for r in heading_references("Grace—Ephesians 2:8-9", PARSER)] == ["Ephesians 2:8-9"]
    assert [r.display for r in heading_references("\u201cJohn 3:16\u201d", PARSER)] == ["John 3:16"]
    assert [r.display for r in heading_references("Café–Rom 8:28", PARSER)] == ["Romans 8:28"]
    # A whole book is a topic, not a text
    assert heading_references("Lessons from Mark", PARSER) == []
    assert heading_references("Mark", PARSER) == []
    assert [r.display for r in heading_references("Mark; John 3", PARSER)] == ["John 3"]
    assert heading_references("", PARSER) == []
    assert heading_references(None, PARSER) == []


def cites(*pairs):
    return [Citation(i, raw, role, None) for i, (raw, role) in enumerate(pairs)]


def test_promotion_picks_the_first_citation_overlapping_the_heading():
    body = "By Grace – Ephesians 2:8-9\nRead Eph 2:1-10\nJohn 3:16 says"
    citations = cites(("John 3:16", "supporting"), ("Ephesians 2:1-10", "reading"), ("Eph 2:8", "supporting"))
    promoted_list, promoted = promote_heading_reference(citations, body, PARSER)
    assert promoted.raw == "Ephesians 2:1-10"
    assert [c.role for c in promoted_list] == ["supporting", "main", "supporting"]


def test_no_promotion_with_a_main_text_or_no_heading_match():
    body = "Hope – Romans 8:28\n"
    with_main = cites(("Romans 8:28", "supporting"), ("John 1:1", "main"))
    assert promote_heading_reference(with_main, body, PARSER) == (with_main, None)
    unrelated = cites(("John 1:1", "supporting"))
    assert promote_heading_reference(unrelated, body, PARSER) == (unrelated, None)
    assert promote_heading_reference(unrelated, "No reference here", PARSER) == (unrelated, None)
    # An unparseable citation is never promoted
    raw_only = cites(("Romans 8:28 KJV margin", "supporting"))
    assert promote_heading_reference(raw_only, body, PARSER)[1] is None


# ---------------------------------------------------------------- the indexer writes roles

def index(docs, db_path, analysis, app=False, reindex=False):
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), is_running_as_app=app,
        enable_claude_integration=False, force_reindex=reindex, prompt_template="x {text}",
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = analysis is not None
    indexer._analyze_sermon_with_claude = (
        (lambda text, filename: analysis(filename)) if callable(analysis) else (lambda text, filename: analysis))
    try:
        return indexer.index_documents()
    finally:
        indexer.close()


ROLE_ANALYSIS = {
    "title": "Saved by Grace", "summary": "S", "category": "Grace", "themes": ["Grace"],
    "scriptures": [
        {"reference": "Ephesians 2:8-9", "book": "Ephesians", "role": "main", "context": "Main text"},
        {"reference": "Romans 5:8", "book": "Romans", "role": "mention", "context": "In parentheses"},
        {"reference": "John 3:23-4:3", "book": "John", "role": "supporting", "context": "Cross-chapter"},
    ],
    "preached": {},
}


def test_indexer_stores_roles(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", ["Saved by Grace – Ephesians 2:8-9", "(see Rom 5:8)"])
    db_path = tmp_path / "sermon_index.db"
    index(docs, db_path, ROLE_ANALYSIS)

    conn = connect(db_path)
    rows = refs(conn, 1)
    assert [(r[1], r[2], r[3]) for r in rows] == [
        ("Ephesians 2:8-9", "main", "Ephesians 2:8-9"),
        ("Romans 5:8", "mention", "Romans 5:8"),
        ("John 3:23-4:3", "supporting", "John 3:23-4:3"),         # one ref, not split
    ]
    conn.close()


def test_indexer_promotes_the_heading_reference_when_no_main(tmp_path, capsys):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", ["Saved by Grace", "Eph 2:8-9", "Then John 3:16"])
    db_path = tmp_path / "sermon_index.db"
    # An older template: primary everywhere false
    analysis = dict(ROLE_ANALYSIS, scriptures=[
        {"reference": "John 3:16", "book": "John", "primary": False},
        {"reference": "Ephesians 2:8-10", "book": "Ephesians", "primary": False},
    ])
    index(docs, db_path, analysis)

    conn = connect(db_path)
    assert [(r[1], r[2]) for r in refs(conn, 1)] == [("John 3:16", "supporting"), ("Ephesians 2:8-10", "main")]
    assert conn.execute("SELECT COUNT(*) FROM scripture_refs WHERE role = 'main'").fetchone() == (1,)
    conn.close()
    assert 'using "Ephesians 2:8-10" from its heading' in capsys.readouterr().out


# ---------------------------------------------------------------- progress and summary events

def events(out):
    parsed = []
    for line in out.splitlines():
        if line.startswith("{"):
            parsed.append(json.loads(line))
    return parsed


@pytest.fixture
def library(tmp_path):
    docs = tmp_path / "docs"
    series = docs / "Series" / "Romans"
    series.mkdir(parents=True)
    (series / ".library").write_text("")
    make_doc(docs / "A.docx", ["Hope – Romans 8:28"])
    make_doc(docs / "B.docx", ["Faith"])
    make_doc(series / "Part 1 - C.docx", ["Grace"])
    make_doc(series / "Part 2 - D.docx", ["Love"])
    (series / "~$temp.docx").write_bytes(b"lock file")      # Word's lock file: not a document
    return docs, tmp_path / "sermon_index.db"


def analysis_for(filename):
    return dict(ROLE_ANALYSIS, title=f"Title {filename}", scriptures=[
        {"reference": "Romans 8:28", "book": "Romans", "role": "supporting", "context": "c"}])


def test_progress_and_summary_events(library, capsys):
    docs, db_path = library
    summary = index(docs, db_path, analysis_for, app=True)

    evs = events(capsys.readouterr().out)
    progress = [e for e in evs if e["type"] == "progress"]
    assert [(e["done"], e["total"]) for e in progress] == [(0, 4), (1, 4), (2, 4), (3, 4), (4, 4)]
    assert progress[0]["file"] is None
    assert {e["file"] for e in progress[1:]} == {"A.docx", "B.docx", "Part 1 - C.docx", "Part 2 - D.docx"}
    [done] = [e for e in evs if e["type"] == "summary"]
    assert done["data"] == summary
    assert summary == {"new": 4, "updated": 0, "skipped": 0, "errors": 0, "empty": 0,
                       "bodies_filled": 0, "body_errors": 0, "moved": 0, "missing": 0, "total": 4, "mode": "index"}
    assert done["payload"] == "Summary: 4 new, 0 updated, 0 skipped, 0 error(s)"
    # The existing log lines are still there
    logs = [e["payload"] for e in evs if e["type"] == "log"]
    assert "Processing A.docx (1 of 2)..." in logs
    assert "Processed: 4  Skipped: 0  Errors: 0" in logs

    # Second run: one changed, one failing analysis, the rest skipped
    make_doc(docs / "A.docx", ["Changed"])
    make_doc(docs / "B.docx", ["Changed too"])
    summary = index(docs, db_path, lambda f: None if f == "B.docx" else analysis_for(f), app=True)
    assert summary == {"new": 0, "updated": 1, "skipped": 2, "errors": 1, "empty": 0,
                       "bodies_filled": 0, "body_errors": 0, "moved": 0, "missing": 0, "total": 4, "mode": "index"}
    progress = [e for e in events(capsys.readouterr().out) if e["type"] == "progress"]
    assert progress[-1]["done"] == progress[-1]["total"] == 4


def test_cli_prints_no_json_events(library, capsys):
    docs, db_path = library
    index(docs, db_path, analysis_for, app=False)
    out = capsys.readouterr().out
    assert '"progress"' not in out
    assert "Summary: 4 new, 0 updated, 0 skipped, 0 error(s)" in out


def test_reindex_summary_mode(library, capsys):
    docs, db_path = library
    index(docs, db_path, analysis_for)
    summary = index(docs, db_path, analysis_for, reindex=True)
    assert summary["mode"] == "reindex"
    assert summary["new"] == 4


# ---------------------------------------------------------------- renamed, moved and missing documents

def rows(conn):
    return {r[1]: r for r in conn.execute("SELECT id, filepath, filename, series_id, series_order, archived FROM sermons")}


def test_a_renamed_or_moved_document_keeps_its_sermon(library, capsys):
    docs, db_path = library
    index(docs, db_path, analysis_for)
    conn = connect(db_path)
    before = rows(conn)
    c_id = before["Series/Romans/Part 1 - C.docx"][0]
    a_id = before["A.docx"][0]
    conn.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) VALUES (?, 'title', 'Mine', 'x')", (c_id,))
    conn.execute("UPDATE sermons SET archived = 1 WHERE id = ?", (a_id,))
    conn.commit()
    conn.close()

    # Renamed within the series (the part number too), and moved from the root into it
    (docs / "Series/Romans/Part 1 - C.docx").rename(docs / "Series/Romans/Part 3 - C renamed.docx")
    (docs / "A.docx").rename(docs / "Series/Romans/Part 4 - A.docx")
    calls = []
    summary = index(docs, db_path, lambda f: calls.append(f) or analysis_for(f))
    assert calls == []                      # no Claude call for a document it already knows
    assert summary["moved"] == 2 and summary["new"] == 0 and summary["missing"] == 0

    conn = connect(db_path)
    after = rows(conn)
    c = after["Series/Romans/Part 3 - C renamed.docx"]
    assert c[0] == c_id and c[2] == "Part 3 - C renamed.docx" and c[4] == 3
    assert conn.execute("SELECT title FROM v_sermons WHERE id = ?", (c_id,)).fetchone()[0] == "Mine"
    a = after["Series/Romans/Part 4 - A.docx"]
    assert a[0] == a_id and a[3] == c[3] and a[5] == 1       # into the series, still archived
    assert len(after) == 4
    # The full-text entry follows (the series name is indexed)
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    assert a_id in [r[0] for r in conn.execute("SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH 'series:romans'")]
    conn.close()


def test_missing_documents_are_reported_and_ambiguous_copies_not_adopted(library, capsys):
    docs, db_path = library
    make_doc(docs / "B copy.docx", ["Faith"])
    (docs / "B copy.docx").write_bytes((docs / "B.docx").read_bytes())    # same content as B
    index(docs, db_path, analysis_for)
    # B and its copy both disappear; a third copy appears: two candidates, so it's a new sermon
    third = (docs / "B.docx").read_bytes()
    (docs / "B.docx").unlink()
    (docs / "B copy.docx").unlink()
    (docs / "B again.docx").write_bytes(third)
    # And D is renamed *and* changed: it can't be matched
    (docs / "Series/Romans/Part 2 - D.docx").unlink()
    make_doc(docs / "Series/Romans/Part 2 - D edited.docx", ["Love, edited"])
    capsys.readouterr()
    summary = index(docs, db_path, analysis_for, app=True)
    assert summary["moved"] == 0 and summary["new"] == 2 and summary["missing"] == 3
    warning = [e["payload"] for e in events(capsys.readouterr().out)
               if e["type"] == "log" and "no document at their recorded path" in e.get("payload", "")]
    assert warning and "B.docx" in warning[0] and "Series/Romans/Part 2 - D.docx" in warning[0]


# ---------------------------------------------------------------- --reanalyze

class FakeClient:
    """Stands in for anthropic.Anthropic(): answer(prompt) -> dict."""

    def __init__(self, answer):
        self.answer = answer
        self.prompts = []
        self.messages = self

    def create(self, model, max_tokens, messages):
        prompt = messages[0]["content"]
        self.prompts.append(prompt)
        text = json.dumps(self.answer(prompt))
        return SimpleNamespace(stop_reason="end_turn", content=[SimpleNamespace(type="text", text=text)])


def reanalyze(docs, db_path, answer, only=None, app=False, monkeypatch=None):
    client = FakeClient(answer)
    monkeypatch.setattr(sermon_indexer.EnhancedSermonIndexer, "_create_claude_client", lambda self: client)
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path), is_running_as_app=app,
        enable_claude_integration=True, reanalyze=True, reanalyze_only=only, prompt_template="FULL {text}",
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    try:
        return indexer.reanalyze(), client
    finally:
        indexer.close()


@pytest.fixture
def analysed(tmp_path):
    """Three sermons indexed with only supporting roles; C is archived; A has a user edit."""
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", ["Hope – Romans 8:28", "Read Psalm 23", "(see John 3:16)"])
    make_doc(docs / "B.docx", ["Faith and works", "James 2:17"])
    make_doc(docs / "C.docx", ["Archived – Jude 3"])
    db_path = tmp_path / "sermon_index.db"

    def analysis(filename):
        refs_by_file = {
            "A.docx": ["Romans 8:28", "Psalm 23"],
            "B.docx": ["James 2:17"],
            "C.docx": ["Jude 3"],
        }
        return dict(ROLE_ANALYSIS, title=f"Indexed {filename}", summary="Indexed summary", themes=["Hope"],
                    scriptures=[{"reference": r, "primary": False, "context": f"ctx {r}"}
                                for r in refs_by_file[filename]])

    index(docs, db_path, analysis)
    conn = connect(db_path)
    ids = dict(conn.execute("SELECT filename, id FROM sermons"))
    # As old data was migrated: no main text recorded at all
    conn.execute("UPDATE scripture_refs SET role = 'supporting'")
    conn.execute("UPDATE sermons SET archived = 1 WHERE filename = 'C.docx'")
    conn.execute("INSERT INTO sermon_overrides (sermon_id, field, value, updated_at) "
                 "VALUES (?, 'title', 'My title', 'now')", (ids["A.docx"],))
    search_index.rebuild(conn)
    conn.commit()
    conn.close()
    return docs, db_path, ids


def snapshot(conn):
    return {
        "sermons": conn.execute("SELECT id, title, summary, file_hash, archived FROM sermons ORDER BY id").fetchall(),
        "overrides": conn.execute("SELECT * FROM sermon_overrides").fetchall(),
        "raw_themes": conn.execute("SELECT * FROM sermon_raw_themes ORDER BY 1, 2, 3").fetchall(),
        "topics": conn.execute("SELECT * FROM sermon_topics ORDER BY 1, 2").fetchall(),
    }


def roles_answer(prompt):
    if "Romans 8:28" in prompt:
        return {"scriptures": [
            {"reference": "romans  8:28", "role": "Main"},            # case/space differences match
            {"reference": "Psalm 23", "role": "reading"},
            {"reference": "John 3:16", "role": "mention", "context": "In parentheses"},   # added
            {"reference": "Rom 8:28", "role": "mention"},              # same range as a stored one: not added
        ]}
    return {"scriptures": []}                                         # B: nothing back


def test_reanalyze_scripture_roles(analysed, monkeypatch, capsys):
    docs, db_path, ids = analysed
    conn = connect(db_path)
    before = snapshot(conn)
    conn.close()

    summary, client = reanalyze(docs, db_path, roles_answer, only="scripture-roles", app=True,
                                monkeypatch=monkeypatch)

    # One call per non-archived sermon, each with the stored references and the body
    assert len(client.prompts) == 2
    a_prompt = next(p for p in client.prompts if "Romans 8:28" in p)
    assert "RECORDED REFERENCES:\n1. Romans 8:28\n2. Psalm 23\n" in a_prompt
    assert "Hope – Romans 8:28\nRead Psalm 23\n(see John 3:16)" in a_prompt
    assert "FULL" not in a_prompt                                        # not the analysis prompt

    conn = connect(db_path)
    assert snapshot(conn) == before                                      # nothing but scripture changed
    assert refs(conn, ids["A.docx"]) == [
        (0, "Romans 8:28", "main", "Romans 8:28", "ctx Romans 8:28"),
        (1, "Psalm 23", "reading", "Psalm 23", "ctx Psalm 23"),
        (2, "John 3:16", "mention", "John 3:16", "In parentheses"),
    ]
    # B: nothing came back, so roles are kept, then its heading reference is promoted
    assert [(r[1], r[2]) for r in refs(conn, ids["B.docx"])] == [("James 2:17", "main")]
    # Archived C is untouched
    assert [(r[1], r[2]) for r in refs(conn, ids["C.docx"])] == [("Jude 3", "supporting")]
    # The added reference is searchable, and the index is consistent
    assert conn.execute("SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH 'scriptures : john'").fetchall() == \
        [(ids["A.docx"],)]
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    conn.close()

    assert summary == {"updated": 2, "skipped": 0, "errors": 0, "calls": 2, "roles_changed": 3, "refs_added": 1,
                       "new": 0, "total": 2, "mode": "reanalyze-scripture-roles"}
    evs = events(capsys.readouterr().out)
    assert [(e["done"], e["total"]) for e in evs if e["type"] == "progress"] == [(0, 2), (1, 2), (2, 2)]
    assert any(e["type"] == "log" and "up to 2 API call(s)" in e["payload"] for e in evs)
    assert [e["data"] for e in evs if e["type"] == "summary"] == [summary]


def test_reanalyze_counts_final_role_changes_and_records_the_run(analysed, monkeypatch, capsys):
    docs, db_path, ids = analysed
    conn = connect(db_path)
    conn.execute("DELETE FROM index_metadata WHERE key = 'last_updated'")
    # An edit an interrupted --reindex left waiting to be restored
    conn.execute("INSERT INTO index_metadata (key, value) VALUES ('reindex_preserved', ?)",
                 (json.dumps({"overrides": [{"filepath": "B.docx", "field": "summary", "value": "Mine",
                                             "updated_at": "now"}], "archived": []}),))
    conn.commit()
    conn.close()

    # A's answer names no main: promotion makes Romans 8:28 main; B's answer
    # says "main" for its only reference
    def answer(prompt):
        if "Romans 8:28" in prompt:
            return {"scriptures": [{"reference": "Romans 8:28", "role": "supporting"},
                                   {"reference": "Psalm 23", "role": "supporting"}]}
        return {"scriptures": [{"reference": "James 2:17", "role": "main"}]}

    summary, _ = reanalyze(docs, db_path, answer, only="scripture-roles", monkeypatch=monkeypatch)

    assert summary["roles_changed"] == 2          # A: promoted Romans 8:28; B: James 2:17
    conn = connect(db_path)
    assert conn.execute("SELECT value FROM index_metadata WHERE key = 'last_updated'").fetchone() is not None
    assert conn.execute("SELECT summary FROM v_sermons WHERE id = ?", (ids["B.docx"],)).fetchone() == ("Mine",)
    assert conn.execute("SELECT 1 FROM index_metadata WHERE key = 'reindex_preserved'").fetchone() is None
    conn.close()


def test_reanalyze_roles_failure_leaves_the_sermon_alone(analysed, monkeypatch):
    docs, db_path, ids = analysed

    def answer(prompt):
        if "Romans 8:28" in prompt:
            raise RuntimeError("API down")
        return {"scriptures": [{"reference": "James 2:17", "role": "supporting"}]}

    summary, _ = reanalyze(docs, db_path, answer, only="scripture-roles", monkeypatch=monkeypatch)
    assert summary["errors"] == 1 and summary["updated"] == 1
    conn = connect(db_path)
    assert [r[2] for r in refs(conn, ids["A.docx"])] == ["supporting", "supporting"]
    conn.close()


def test_full_reanalyze_ignores_hashes_and_keeps_user_data(analysed, monkeypatch):
    docs, db_path, ids = analysed

    def answer(prompt):
        assert prompt.startswith("FULL ")
        return dict(ROLE_ANALYSIS, title="Fresh title", summary="Fresh summary",
                    scriptures=[{"reference": "Romans 8:28", "role": "main"}])

    summary, client = reanalyze(docs, db_path, answer, monkeypatch=monkeypatch)

    assert len(client.prompts) == 2                                      # unchanged files, still analysed
    assert summary["updated"] == 2 and summary["mode"] == "reanalyze"
    conn = connect(db_path)
    rows = dict(conn.execute("SELECT filename, title FROM sermons"))
    assert rows == {"A.docx": "Fresh title", "B.docx": "Fresh title", "C.docx": "Indexed C.docx"}
    assert conn.execute("SELECT title FROM v_sermons WHERE id = ?", (ids["A.docx"],)).fetchone() == ("My title",)
    assert conn.execute("SELECT archived FROM sermons WHERE filename = 'C.docx'").fetchone() == (1,)
    assert dict(conn.execute("SELECT filename, id FROM sermons")) == ids                  # ids kept
    conn.close()


def test_the_reference_beside_the_title_is_taken_off_claudes_title(analysed, monkeypatch):
    docs, db_path, ids = analysed

    def answer(prompt):
        title = "Hope – Romans 8:28" if "Romans 8:28" in prompt else "Mark: The Servant King"
        return dict(ROLE_ANALYSIS, title=title, scriptures=[{"reference": "Romans 8:28", "role": "main"}])

    reanalyze(docs, db_path, answer, monkeypatch=monkeypatch)
    conn = connect(db_path)
    rows = dict(conn.execute("SELECT filename, title FROM sermons WHERE archived = 0"))
    assert rows == {"A.docx": "Hope", "B.docx": "Mark: The Servant King"}
    conn.close()


def test_title_without_reference():
    cases = {
        "God is Faithful When We Aren't – Judges 10:6-16": "God is Faithful When We Aren't",
        "God is Faithful (Judges 10:6-16)": "God is Faithful",
        "Judges 10:6-16 - God is Faithful": "God is Faithful",
        "Grace | Ephesians 2:8-9": "Grace",
        "Faith: Hebrews 11:1-6, 12:1": "Faith",
        "Hope — Psalm 23": "Hope",
        # Kept as written
        "Mark: The Servant King": "Mark: The Servant King",      # a book alone is a subject
        "Lessons from 1 John": "Lessons from 1 John",
        "Romans 8:28": "Romans 8:28",                            # only a reference
        "Romans 8 - Romans 9": "Romans 8 - Romans 9",
        "Love, Joy, Peace": "Love, Joy, Peace",
        "Twenty-One Days": "Twenty-One Days",
        "": "",
    }
    assert {title: title_without_reference(title, PARSER) for title in cases} == cases
    assert title_without_reference(None, PARSER) is None


def test_merge_roles_keeps_every_stored_citation():
    existing = cites(("Romans 8:28", "supporting"), ("Psalm 23", "supporting"), ("Bogus 1:1", "supporting"))
    merged, added = merge_roles(existing, [
        {"reference": "Psalm 23", "role": "reading"},
        {"reference": "Psalm 23", "role": "main"},                   # a repeat is ignored
        {"reference": "Romans 8:28", "role": "nonsense"},            # invalid: role kept
        {"reference": "Acts 2:38", "context": "added"},              # no role: mention
        "junk", {"reference": ""},
    ], PARSER)
    assert [(c.ordinal, c.raw, c.role) for c in merged] == [
        (0, "Romans 8:28", "supporting"), (1, "Psalm 23", "reading"), (2, "Bogus 1:1", "supporting"),
        (3, "Acts 2:38", "mention"),
    ]
    assert added == 1


def test_merge_roles_matches_by_range_and_filters_extras():
    existing = cites(("Romans 8:28", "supporting"), ("Ephesians 2:1-10", "supporting"), ("Psalm 51:2,7", "supporting"))
    merged, added = merge_roles(existing, [
        {"reference": "Rom 8:28", "role": "main"},               # same range, other spelling: applies
        {"reference": "Romans 8:28", "role": "mention"},         # a later answer for the same citation: ignored
        {"reference": "Ps 51:7, 2", "role": "reading"},          # same ranges, other order: applies
        {"reference": "Eph 2:8-9", "role": "mention"},           # inside a stored range: not added
        {"reference": "John 3:16", "role": "supporting"},        # new
        {"reference": "Jn 3:16", "role": "mention"},             # same range as a new one: not added twice
        {"reference": "John 3:16-17"},                           # overlaps but isn't inside: added
        {"reference": "Not a ref"}, {"reference": "not  A ref"},  # unparseable: added once
    ], PARSER)
    assert [(c.raw, c.role) for c in merged] == [
        ("Romans 8:28", "main"), ("Ephesians 2:1-10", "supporting"), ("Psalm 51:2,7", "reading"),
        ("John 3:16", "supporting"), ("John 3:16-17", "mention"), ("Not a ref", "mention"),
    ]
    assert added == 3


# ---------------------------------------------------------------- flag validation (no client is ever created)

def cli(*args):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    env.pop("ANTHROPIC_API_KEY", None)
    return subprocess.run([sys.executable, str(INDEXER_SCRIPT), *args],
                          capture_output=True, text=True, env=env, timeout=60)


@pytest.mark.parametrize("args, message", [
    (["--only", "scripture-roles"], "--only needs --reanalyze"),
    (["--reanalyze", "--only", "topics"], "re-mapped from the stored themes without Claude"),
    (["--reanalyze", "--only", "themes"], "Unknown re-analysis part 'themes'"),
    (["--reanalyze", "--rebuild-search"], "can't be combined"),
    (["--reanalyze", "--reparse-scripture"], "can't be combined"),
    (["--reanalyze", "--reindex"], "--reanalyze and --reindex can't be combined"),
])
def test_cli_flag_validation(tmp_path, args, message):
    result = cli(str(tmp_path), "-d", str(tmp_path / "x.db"), *args)
    assert result.returncode == 2
    assert message in result.stderr
    assert not (tmp_path / "x.db").exists()


@pytest.mark.parametrize("extra, message", [
    ({"reanalyze": True}, "turn on Claude integration first"),
    ({"reanalyze": True, "enableClaudeIntegration": True, "reanalyzeOnly": "topics"}, "re-mapped from the stored themes"),
    ({"reanalyzeOnly": "scripture-roles"}, "reanalyzeOnly needs reanalyze"),
    ({"reanalyze": True, "enableClaudeIntegration": True, "reindex": True}, "can't be combined with reindex"),
])
def test_json_flag_validation(tmp_path, extra, message):
    options = dict({"sermonFolder": str(tmp_path), "databaseLocation": str(tmp_path / "x.db")}, **extra)
    result = cli(json.dumps(options))
    assert result.returncode == 1
    [event] = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
    assert event["level"] == "error" and message in event["payload"]
    assert not (tmp_path / "x.db").exists()


def test_old_sqlite_is_refused_at_startup(tmp_path):
    code = (
        "import runpy, sqlite3, sys\n"
        "sqlite3.sqlite_version_info = (3, 40, 1)\n"
        "sqlite3.sqlite_version = '3.40.1'\n"
        f"sys.argv = [{str(INDEXER_SCRIPT)!r}, {str(tmp_path)!r}, '-d', {str(tmp_path / 'x.db')!r}]\n"
        f"runpy.run_path({str(INDEXER_SCRIPT)!r}, run_name='__main__')\n"
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    assert result.returncode == 1
    message = result.stdout + result.stderr
    assert "SQLite 3.44.0 or newer" in message and "3.40.1" in message
    assert not (tmp_path / "x.db").exists()


def test_sqlite_version_problem():
    assert sermon_indexer.sqlite_version_problem((3, 44, 0), "3.44.0") is None
    assert sermon_indexer.sqlite_version_problem((3, 54, 0), "3.54.0") is None
    assert "3.43.2" in sermon_indexer.sqlite_version_problem((3, 43, 2), "3.43.2")


# ---------------------------------------------------------------- the library layout survives --reindex

def test_reindex_keeps_the_library_layout(library):
    import library_layout
    docs, db_path = library
    index(docs, db_path, analysis_for)
    conn = connect(db_path)
    saved = library_layout.set_layout(conn, {"version": 1, "mode": "levels", "levels": ["group", "series"]})
    conn.commit()
    conn.close()
    index(docs, db_path, analysis_for, reindex=True)
    conn = connect(db_path)
    assert library_layout.get_layout(conn) == saved
    conn.close()

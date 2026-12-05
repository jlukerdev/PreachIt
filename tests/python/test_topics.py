"""Topics (schema v6): the m0006 backfill, deriving and queueing, the prompt,
consolidation proposals (normalise, apply, re-apply), the indexer's topic
modes, and user-chosen topics surviving a re-index.

Claude is never called: proposals are written by hand, the client is a fake.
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
import topics
from migrations import get_schema_version, run_migrations

docx = pytest.importorskip("docx")
import sermon_indexer  # noqa: E402

INDEXER_DIR = Path(migrations.__file__).resolve().parent.parent
INDEXER_SCRIPT = INDEXER_DIR / "sermon_indexer.py"
CONSOLIDATE_SCRIPT = INDEXER_DIR / "consolidate_topics.py"
LEGACY_SCHEMA = (Path(__file__).resolve().parent / "fixtures" / "legacy_v1_schema.sql").read_text(encoding="utf-8")


def connect(path):
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def tags(conn, sermon_id):
    return [r[0] for r in conn.execute("""
        SELECT t.name FROM sermon_topics st JOIN topics t ON t.id = st.topic_id
        WHERE st.sermon_id = ? ORDER BY st.rank""", (sermon_id,))]


def pending(conn):
    return sorted(conn.execute("SELECT name, sermon_id, origin FROM topic_suggestions").fetchall())


# ---------------------------------------------------------------- m0006

def legacy_db(path):
    """A v1 database with themes and categories, as 1.x left them."""
    conn = connect(path)
    conn.executescript(LEGACY_SCHEMA)
    conn.executemany("INSERT INTO sermons (id, filename, filepath, file_hash, title) VALUES (?, ?, ?, 'h', ?)",
                     [(1, "a.docx", "a.docx", "A"), (2, "b.docx", "b.docx", "B"), (3, "c.docx", "c.docx", "C")])
    conn.executemany("INSERT INTO themes (id, theme_name) VALUES (?, ?)", [(1, "Hope"), (2, "Grace")])
    conn.executemany("INSERT INTO categories (id, category_name) VALUES (?, ?)", [(1, "Salvation"), (2, "grace")])
    conn.executemany("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (?, ?)", [(1, 2), (1, 1), (2, 1)])
    conn.executemany("INSERT INTO sermon_categories (sermon_id, category_id) VALUES (?, ?)", [(1, 1), (3, 2)])
    conn.commit()
    return conn


def test_m0006_backfills_topics_from_themes_and_categories(tmp_path):
    db_path = tmp_path / "old.db"
    conn = legacy_db(db_path)
    run_migrations(conn, db_path, output=lambda *a, **k: None)
    assert get_schema_version(conn) >= 6
    # One topic per distinct name, case-insensitively, first spelling wins
    assert sorted(r[0] for r in conn.execute("SELECT name FROM topics")) == ["Grace", "Hope", "Salvation"]
    # Ranked by first mention: themes in their order, then the category
    assert tags(conn, 1) == ["Grace", "Hope", "Salvation"]
    assert tags(conn, 2) == ["Hope"]
    assert tags(conn, 3) == ["Grace"]
    raw = conn.execute("SELECT sermon_id, kind, raw FROM sermon_raw_themes ORDER BY sermon_id, kind, ordinal").fetchall()
    assert (3, "category", "grace") in raw and (1, "category", "Salvation") in raw
    assert conn.execute("SELECT COUNT(*) FROM topic_groups").fetchone()[0] == 0
    assert not topics.is_curated(conn)
    # The search view's topics column reads the new tables
    assert conn.execute("SELECT topics FROM v_search_docs WHERE id = 1").fetchone()[0] == "Grace, Hope, Salvation"


def test_m0006_cleans_names_and_folds_case_as_sqlite_does(tmp_path):
    db_path = tmp_path / "old.db"
    conn = legacy_db(db_path)
    conn.executemany("INSERT INTO themes (id, theme_name) VALUES (?, ?)",
                     [(3, "  Faith |  Works "), (4, "Église"), (5, "église"), (6, "x" * 80)])
    conn.executemany("INSERT INTO sermon_themes (sermon_id, theme_id) VALUES (?, ?)", [(2, 3), (2, 4), (3, 5), (3, 6)])
    conn.commit()
    run_migrations(conn, db_path, output=lambda *a, **k: None)
    names = {r[0] for r in conn.execute("SELECT name FROM topics")}
    assert "Faith / Works" in names and "x" * 60 in names
    # NOCASE only folds ASCII, so these are two topics (one would have been lost to .lower())
    assert {"Église", "église"} <= names
    assert tags(conn, 2) == ["Hope", "Faith / Works", "Église"]
    assert tags(conn, 3) == ["église", "x" * 60, "Grace"]


# ---------------------------------------------------------------- a small v6 library

@pytest.fixture
def conn(tmp_path):
    db_path = tmp_path / "lib.db"
    conn = legacy_db(db_path)
    run_migrations(conn, db_path, output=lambda *a, **k: None)
    conn.commit()
    yield conn
    conn.close()


PROPOSAL = {
    "groups": [{"name": "Gospel"}, {"name": "Life"}],
    "topics": [{"name": "Grace", "group": "Gospel"}, {"name": "Salvation", "group": "Gospel"},
               {"name": "Christian Hope", "group": "Life"}, {"name": "Prayer", "group": "Nowhere"}],
    "mapping": {"Hope": ["Christian Hope"], "Grace": ["Grace"], "Salvation": ["Salvation", "Grace", "Missing"]},
}


def test_normalise_fixes_what_it_can(conn):
    proposal, warnings = topics.normalise_proposal(
        {"groups": ["Gospel", "gospel"], "topics": [{"name": "Grace", "group": "gospel"}, {"name": "Grace"},
                                                     {"name": "Lone", "group": "None"}],
         "mapping": [{"term": "Mercy", "topics": ["Grace", "Unknown"]}]},
        topics.collect_terms(conn))
    assert [g["name"] for g in proposal["groups"]] == ["Gospel"]
    assert [(t["name"], t["group"]) for t in proposal["topics"]] == [("Grace", "Gospel"), ("Lone", None)]
    assert proposal["mapping"]["Mercy"] == ["Grace"]
    # A library term with a same-named topic maps to it
    assert {k.lower(): v for k, v in proposal["mapping"].items()}["grace"] == ["Grace"]
    assert any("twice" in w for w in warnings)
    with pytest.raises(topics.ProposalError):
        topics.normalise_proposal(["not", "an", "object"])


def test_normalise_and_parse_refuse_what_they_cannot_use():
    with pytest.raises(topics.ProposalError, match="topics must be a list"):
        topics.normalise_proposal({"topics": {"name": "Grace"}})
    with pytest.raises(topics.ProposalError, match="groups must be a list"):
        topics.normalise_proposal({"groups": 5, "topics": [{"name": "Grace"}]})
    with pytest.raises(topics.ProposalError, match="not valid JSON"):
        topics._parse_json_text('Here it is: {"topics": [,]}')


def test_reapplying_keeps_aliases_made_since_and_a_backup_of_each_apply(conn, tmp_path):
    db_path = tmp_path / "lib.db"
    topics.write_proposal(tmp_path / "p.json", PROPOSAL)
    topics.run_apply(conn, db_path, tmp_path / "p.json")
    # In the app: a reviewed name mapped onto a topic, and a rename
    conn.execute("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (2, 'theme', 5, 'Mercy')")
    conn.execute("INSERT INTO topic_aliases (alias, topic_id) SELECT 'Mercy', id FROM topics WHERE name = 'Grace'")
    conn.execute("INSERT INTO topic_aliases (alias, topic_id) SELECT 'Old', id FROM topics WHERE name = 'Prayer'")
    conn.commit()
    summary = topics.run_apply(conn, db_path, tmp_path / "p.json")
    assert summary["aliasesCarried"] == 2
    assert conn.execute("SELECT t.name FROM topic_aliases a JOIN topics t ON t.id = a.topic_id WHERE a.alias = 'Mercy'").fetchone()[0] == "Grace"
    assert "Grace" in tags(conn, 2)
    assert topics.projected_counts(conn, topics.normalise_proposal(PROPOSAL)[0])["Grace"] == 3
    assert len(list(tmp_path.glob("lib.db.pre-topics-*.backup"))) == 2


def test_a_topics_list_replaces_themes_and_category(conn):
    topics.apply_proposal(conn, PROPOSAL)
    # A custom template that still asks for themes as well: only the topics count
    topics.write_raw_terms(conn, 3, {"topics": ["Salvation"], "themes": ["Lament", "Hope"], "category": "Grace"})
    topics.derive_sermon_topics(conn, 3)
    assert tags(conn, 3) == ["Salvation"]
    assert topics.queue_unmapped(conn, 3) == []
    assert "Lament" not in {t["term"] for t in topics.collect_terms(conn)}


def test_apply_replaces_the_vocabulary_and_keeps_user_topics(conn):
    topics.set_user_topics(conn, 2, ["Grace"])
    summary = topics.apply_proposal(conn, PROPOSAL)
    assert topics.is_curated(conn)
    assert summary["topics"] == 4 and summary["groups"] == 2
    assert summary["userKept"] == 1 and summary["userDropped"] == []
    assert summary["unusedTopics"] == ["Prayer"]
    assert tags(conn, 1) == ["Grace", "Christian Hope", "Salvation"]
    assert tags(conn, 2) == ["Grace"]          # the user's choice
    assert tags(conn, 3) == ["Grace"]
    # The alias carries the old name; Prayer (unknown group) is ungrouped
    assert conn.execute("SELECT t.name FROM topic_aliases a JOIN topics t ON t.id = a.topic_id WHERE a.alias = 'Hope'").fetchone()[0] == "Christian Hope"
    assert conn.execute("SELECT parent_id FROM topics WHERE name = 'Prayer'").fetchone()[0] is None
    # Search sees the new names
    conn.execute("INSERT INTO sermons_fts (sermons_fts, rank) VALUES ('integrity-check', 1)")
    assert [r[0] for r in conn.execute("SELECT rowid FROM sermons_fts WHERE sermons_fts MATCH 'topics:christian'")] == [1]
    # Applying again gives the same result (raw themes are kept)
    topics.apply_proposal(conn, PROPOSAL)
    assert tags(conn, 1) == ["Grace", "Christian Hope", "Salvation"] and tags(conn, 2) == ["Grace"]


def test_user_topics_that_no_longer_exist_are_dropped_and_reported(conn):
    topics.set_user_topics(conn, 2, ["Hope"])   # resolves through the alias after applying
    topics.set_user_topics(conn, 3, ["Salvation", "Grace"])
    conn.execute("UPDATE topics SET name = 'Gone' WHERE name = 'Salvation'")
    summary = topics.apply_proposal(conn, {"topics": [{"name": "Christian Hope"}], "mapping": {"Hope": ["Christian Hope"]}})
    assert tags(conn, 2) == ["Christian Hope"]
    assert summary["userDropped"] == ["Gone"] or "Gone" in str(summary["userDropped"])


def test_curated_derive_queues_unknown_names_instead_of_creating_them(conn):
    topics.apply_proposal(conn, PROPOSAL)
    topics.write_raw_terms(conn, 3, {"topics": ["Grace", "Lament"], "new_topic_suggestions": ["Exile"]})
    topics.derive_sermon_topics(conn, 3)
    assert tags(conn, 3) == ["Grace"]
    assert topics.queue_unmapped(conn, 3) == ["Lament", "Exile"]
    assert ("Exile", 3, "suggested") in pending(conn) and ("Lament", 3, "unknown") in pending(conn)
    assert conn.execute("SELECT COUNT(*) FROM topics WHERE name IN ('Lament', 'Exile')").fetchone()[0] == 0
    # A rejected name is not queued again
    conn.execute("DELETE FROM topic_suggestions")
    conn.execute("INSERT INTO topic_rejections (name, rejected_at) VALUES ('lament', '2026-01-01')")
    assert topics.queue_unmapped(conn, 3) == ["Exile"]


def test_raw_derive_creates_topics_but_not_from_suggestions(conn):
    topics.write_raw_terms(conn, 3, {"themes": ["Lament"], "category": "Grace", "new_topic_suggestions": ["Exile"]})
    topics.derive_sermon_topics(conn, 3)
    assert tags(conn, 3) == ["Lament", "Grace"]
    assert conn.execute("SELECT COUNT(*) FROM topics WHERE name = 'Exile'").fetchone()[0] == 0
    assert topics.queue_unmapped(conn, 3) == []   # nothing is queued before consolidation


def test_derive_leaves_user_topics_alone(conn):
    topics.set_user_topics(conn, 1, ["Hope"])
    assert topics.derive_sermon_topics(conn, 1) is False
    assert tags(conn, 1) == ["Hope"]


def test_raw_terms_from_analysis():
    terms = topics.raw_terms_from_analysis({"topics": ["A", " a "], "themes": ["B", ""], "category": "C",
                                             "new_topic_suggestions": ["D"]})
    assert [(kind, raw) for kind, _, raw in terms] == [("topic", "A"), ("theme", "B"), ("category", "C"), ("suggestion", "D")]


def test_render_prompt(conn):
    template = "Topics:\n{topics}\n\nSermon:\n{text}"
    assert topics.RAW_TOPICS_NOTE in topics.render_prompt(template, "BODY", conn)
    topics.apply_proposal(conn, PROPOSAL)
    prompt = topics.render_prompt(template, "BODY {topics}", conn)
    assert "- Gospel: Grace; Salvation" in prompt and "- Life: Christian Hope" in prompt and "- Other: Prayer" in prompt
    assert prompt.endswith("BODY {topics}")   # the sermon's own text is left alone
    # A custom template without the placeholder gets the instructions appended once curated
    legacy = topics.render_prompt("Analyze:\n{text}", "BODY", conn)
    assert legacy.startswith("Analyze:\nBODY") and "TOPIC LIST:" in legacy and "Christian Hope" in legacy


def test_default_template_has_the_topics_placeholder():
    template = (INDEXER_DIR.parent / "App" / "electron" / "resources" / "default_prompt_template.txt").read_text(encoding="utf-8")
    assert "{topics}" in template and "{text}" in template
    assert '"new_topic_suggestions"' in template


# ---------------------------------------------------------------- propose (fake client)

class FakeStream:
    def __init__(self, message):
        self.message = message

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get_final_message(self):
        return self.message


class FakeClient:
    def __init__(self, text, stop_reason="end_turn"):
        self.text, self.stop_reason, self.prompts = text, stop_reason, []
        self.messages = self

    def stream(self, model, max_tokens, messages):
        self.prompts.append(messages[0]["content"])
        return FakeStream(SimpleNamespace(
            stop_reason=self.stop_reason, usage=SimpleNamespace(input_tokens=1, output_tokens=1),
            content=[SimpleNamespace(type="text", text=self.text)]))


def test_run_propose_writes_the_file_beside_the_database(conn, tmp_path):
    db_path = tmp_path / "lib.db"
    client = FakeClient("Here you go:\n```json\n" + json.dumps(PROPOSAL) + "\n```")
    summary = topics.run_propose(conn, db_path, client, "claude-opus-5-5")
    path = tmp_path / "lib.topic_proposal.json"
    assert summary["path"] == str(path) and path.is_file()
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["model"] == "claude-opus-5-5" and len(saved["topics"]) == 4
    assert summary["terms"] == 3 and summary["termsMapped"] == 3
    # Every term is in the prompt with its sermon count
    assert "Hope" in client.prompts[0] and "Salvation" in client.prompts[0]
    # Nothing changed in the library
    assert not topics.is_curated(conn)


@pytest.mark.parametrize("text, stop, message", [
    ("not json", "end_turn", "JSON"),
    ("{}", "max_tokens", "cut off"),
    ("{}", "refusal", "declined"),
])
def test_propose_failures(conn, tmp_path, text, stop, message):
    with pytest.raises(topics.ProposalError, match=message):
        topics.run_propose(conn, tmp_path / "lib.db", FakeClient(text, stop), "m")
    assert not (tmp_path / "lib.topic_proposal.json").exists()


# ---------------------------------------------------------------- the indexer's topic modes and re-indexing

def make_doc(path, text):
    document = docx.Document()
    document.add_paragraph(text)
    document.save(str(path))


def run_index(docs, db_path, analysis, reindex=False, template="x {topics} {text}"):
    settings = sermon_indexer.IndexerSettings(
        documents_dir=str(docs), db_path=str(db_path),
        enable_claude_integration=False, force_reindex=reindex, prompt_template=template,
    )
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = True
    indexer._analyze_sermon_with_claude = lambda text, filename: analysis(filename)
    try:
        indexer.index_documents()
    finally:
        indexer.close()


def analysis_for(filename):
    return {
        "title": filename, "summary": "S", "scriptures": [], "preached": {},
        "topics": {"A.docx": ["Hope", "Grace"], "B.docx": ["Lament"]}.get(filename, ["Grace"]),
        "new_topic_suggestions": ["Exile"] if filename == "B.docx" else [],
    }


@pytest.fixture
def library(tmp_path):
    docs = tmp_path / "docs"
    docs.mkdir()
    make_doc(docs / "A.docx", "first")
    make_doc(docs / "B.docx", "second")
    db_path = tmp_path / "sermon_index.db"
    run_index(docs, db_path, analysis_for)
    return docs, db_path


def ids(conn):
    return {name: sid for sid, name in conn.execute("SELECT id, filename FROM sermons")}


def app_run(options):
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    env.pop("ANTHROPIC_API_KEY", None)
    result = subprocess.run([sys.executable, str(INDEXER_SCRIPT), json.dumps(options)],
                            capture_output=True, text=True, env=env, timeout=60)
    events = [json.loads(line) for line in result.stdout.splitlines() if line.strip().startswith("{")]
    return result, events


def test_indexing_tags_sermons_raw_then_curated(library):
    docs, db_path = library
    conn = connect(db_path)
    by_file = ids(conn)
    # Raw vocabulary: every name Claude gives becomes a topic (suggestions don't)
    assert tags(conn, by_file["A.docx"]) == ["Hope", "Grace"]
    assert tags(conn, by_file["B.docx"]) == ["Lament"]
    assert conn.execute("SELECT COUNT(*) FROM topics WHERE name = 'Exile'").fetchone()[0] == 0
    conn.close()

    # Apply a proposal through the indexer, as the app does (JSON applyTopics)
    topics.write_proposal(topics.proposal_path(db_path), {
        "groups": [{"name": "Life"}], "topics": [{"name": "Hope", "group": "Life"}, {"name": "Grace", "group": "Life"}],
        "mapping": {"Hope": ["Hope"], "Grace": ["Grace"]},
    })
    result, events = app_run({"databaseLocation": str(db_path), "applyTopics": True})
    assert result.returncode == 0, result.stdout + result.stderr
    [done] = [e for e in events if e["type"] == "topics-apply"]
    assert done["data"]["topics"] == 2 and done["data"]["queued"] >= 1
    assert len(list(db_path.parent.glob("sermon_index.db.pre-topics-*.backup"))) == 1

    conn = connect(db_path)
    assert tags(conn, by_file["B.docx"]) == []
    assert ("Exile", by_file["B.docx"], "suggested") in pending(conn)
    assert ("Lament", by_file["B.docx"], "unknown") in pending(conn)
    conn.close()

    # A new document under the curated vocabulary: the prompt lists it, unknown names wait
    make_doc(docs / "C.docx", "third")
    prompts = []

    def analysis(filename):
        return {"title": filename, "summary": "S", "scriptures": [], "preached": {},
                "topics": ["Grace", "Stewardship"], "new_topic_suggestions": []}

    settings = sermon_indexer.IndexerSettings(documents_dir=str(docs), db_path=str(db_path),
                                              enable_claude_integration=False, prompt_template="T {topics} {text}")
    indexer = sermon_indexer.EnhancedSermonIndexer(settings)
    indexer.settings.enable_claude_integration = True
    real = topics.render_prompt
    indexer._analyze_sermon_with_claude = lambda text, filename: (prompts.append(real("T {topics} {text}", text, indexer.conn)), analysis(filename))[1]
    try:
        indexer.index_documents()
    finally:
        indexer.close()
    assert "- Life: Grace; Hope" in prompts[0]
    conn = connect(db_path)
    c = ids(conn)["C.docx"]
    assert tags(conn, c) == ["Grace"]
    assert ("Stewardship", c, "unknown") in pending(conn)
    assert conn.execute("SELECT COUNT(*) FROM topics WHERE name = 'Stewardship'").fetchone()[0] == 0
    conn.close()


def test_reindex_keeps_user_topics_and_the_vocabulary(library):
    docs, db_path = library
    conn = connect(db_path)
    a = ids(conn)["A.docx"]
    topics.set_user_topics(conn, a, ["Lament"])
    topics.apply_proposal(conn, {"topics": [{"name": "Hope"}, {"name": "Grace"}, {"name": "Lament"}],
                                 "mapping": {"Hope": ["Hope"], "Grace": ["Grace"], "Lament": ["Lament"]}})
    conn.commit()
    conn.close()

    run_index(docs, db_path, analysis_for, reindex=True)
    conn = connect(db_path)
    new_a = ids(conn)["A.docx"]
    assert tags(conn, new_a) == ["Lament"]
    assert conn.execute("SELECT source FROM sermon_topics WHERE sermon_id = ?", (new_a,)).fetchone()[0] == "user"
    assert topics.is_curated(conn)
    assert sorted(r[0] for r in conn.execute("SELECT name FROM topics")) == ["Grace", "Hope", "Lament"]
    assert tags(conn, ids(conn)["B.docx"]) == ["Lament"]
    conn.close()


def test_reindex_keeps_rejected_names(library):
    docs, db_path = library
    conn = connect(db_path)
    topics.apply_proposal(conn, {"topics": [{"name": "Hope"}], "mapping": {"Hope": ["Hope"]}})
    conn.execute("DELETE FROM topic_suggestions WHERE name = 'Lament'")
    conn.execute("INSERT INTO topic_rejections (name, rejected_at) VALUES ('Lament', '2026-01-01')")
    conn.commit()
    conn.close()

    run_index(docs, db_path, analysis_for, reindex=True)
    conn = connect(db_path)
    assert conn.execute("SELECT COUNT(*) FROM topic_rejections WHERE name = 'lament'").fetchone()[0] == 1
    assert not any(name == "Lament" for name, _, _ in pending(conn))
    conn.close()


def test_propose_needs_claude_and_topic_modes_combine_with_nothing(tmp_path, library):
    _, db_path = library
    result, events = app_run({"databaseLocation": str(db_path), "proposeTopics": True})
    assert result.returncode == 1
    assert any(e.get("level") == "error" and "Claude" in e.get("payload", "") for e in events)
    result, events = app_run({"databaseLocation": str(db_path), "applyTopics": True, "reindex": True})
    assert result.returncode == 1
    # Applying with no proposal file says so
    result, events = app_run({"databaseLocation": str(db_path), "applyTopics": True})
    assert result.returncode == 1
    assert any(e.get("level") == "error" for e in events)


def test_consolidate_cli_check_and_apply(library):
    _, db_path = library
    path = topics.proposal_path(db_path)
    topics.write_proposal(path, {"topics": [{"name": "Hope"}, {"name": "Grace"}], "mapping": {"Lament": ["Hope"]}})
    env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
    check = subprocess.run([sys.executable, str(CONSOLIDATE_SCRIPT), "check", "-d", str(db_path)],
                           capture_output=True, text=True, env=env, timeout=60)
    assert check.returncode == 0, check.stderr
    assert "2 topics in 0 groups" in check.stdout
    apply = subprocess.run([sys.executable, str(CONSOLIDATE_SCRIPT), "apply", "-d", str(db_path)],
                           capture_output=True, text=True, env=env, timeout=60)
    assert apply.returncode == 0, apply.stderr
    conn = connect(db_path)
    assert topics.is_curated(conn)
    assert tags(conn, ids(conn)["B.docx"]) == ["Hope"]
    conn.close()


def test_a_changed_document_keeps_its_user_topics(library):
    docs, db_path = library
    conn = connect(db_path)
    a = ids(conn)["A.docx"]
    topics.set_user_topics(conn, a, ["Lament", "Hope"])
    conn.commit()
    conn.close()
    make_doc(docs / "A.docx", "first, revised")   # new hash: analysed again
    seen = []
    run_index(docs, db_path, lambda filename: (seen.append(filename), analysis_for(filename))[1])
    assert seen == ["A.docx"]
    conn = connect(db_path)
    assert ids(conn)["A.docx"] == a
    assert tags(conn, a) == ["Lament", "Hope"]
    # Its raw terms were refreshed all the same (a revert would use them)
    assert [r[0] for r in conn.execute("SELECT raw FROM sermon_raw_themes WHERE sermon_id = ? ORDER BY ordinal", (a,))] == ["Hope", "Grace"]
    conn.close()

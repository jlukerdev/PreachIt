"""
Topics: the vocabulary sermons are tagged with (schema in migrations/m0006_topics.py).

How a sermon gets its topics:
- What Claude returned is stored verbatim in `sermon_raw_themes`
  (write_raw_terms): the current prompt's `topics` and
  `new_topic_suggestions`, or an older prompt's `themes` and `category`.
- `derive_sermon_topics` maps each raw term to topics: a topic with that
  name, otherwise the topics it is an alias of. Rows are ranked by first
  mention (topics, then themes, then the category, then suggestions).
  A sermon whose topics the user has edited (any 'user' row) is left alone.
- While the vocabulary is still "raw" (the migration's one topic per old
  theme/category, before a consolidation is applied), a term that maps to
  nothing becomes a new ungrouped topic, as themes always did. Once it is
  curated (`topics_applied` in index_metadata), such a term is queued in
  `topic_suggestions` for review instead (queue_unmapped).

Consolidation (consolidate_topics.py): `propose` asks Claude once, with every
term and its sermon count, for a short grouped vocabulary and a mapping of
each term to 1-2 topics, and writes a proposal file for review;
`apply_proposal` replaces the vocabulary with it and re-derives every
sermon's topics from its raw themes (no Claude). The user's own topic edits
are kept, mapped onto the new vocabulary by name.

Anything that changes `sermon_topics` or a topic's name changes what
`v_search_docs.topics` returns: keep the full-text index in step
(search_index.fts_remove / fts_add around a sermon's change, or rebuild).
"""

import json
import re
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Sequence, Tuple, Union

APPLIED_KEY = "topics_applied"

# Raw term kinds in ranking order
KIND_ORDER = {"topic": 0, "theme": 1, "category": 2, "suggestion": 3}
_KIND_POSITION = "(CASE r.kind WHEN 'topic' THEN 0 WHEN 'theme' THEN 1 WHEN 'category' THEN 2 ELSE 3 END) * 1000 + r.ordinal"

MAX_NAME_LENGTH = 60
# Topic names travel in links as a '|'-separated list (#/topics?t=Trust|Hope)
FORBIDDEN_NAME_CHARS = "|"

# Which of a sermon's raw terms count: once an analysis returned a "topics"
# list (the current prompt), only those and the suggestions; older analyses
# (themes and a category) count whole. So a custom template that still asks
# for themes as well tags a sermon with the topics Claude chose, not with
# every theme an alias happens to match, and doesn't flood the review queue.
EFFECTIVE_KIND = ("(r.kind IN ('topic', 'suggestion') OR NOT EXISTS ("
                  "SELECT 1 FROM sermon_raw_themes r2 WHERE r2.sermon_id = r.sermon_id AND r2.kind = 'topic'))")

# A sermon's raw terms mapped to topic ids: by name, else by alias. Both
# comparisons use NOCASE (the left column's collation).
DERIVE_SQL = f"""
INSERT INTO sermon_topics (sermon_id, topic_id, rank, source)
SELECT :id, topic_id, ROW_NUMBER() OVER (ORDER BY first, topic_id) - 1, 'ai'
FROM (
    SELECT topic_id, MIN(pos) AS first FROM (
        SELECT t.id AS topic_id, {_KIND_POSITION} AS pos
        FROM sermon_raw_themes r JOIN topics t ON t.name = r.raw
        WHERE r.sermon_id = :id AND {EFFECTIVE_KIND}
        UNION ALL
        SELECT a.topic_id, {_KIND_POSITION}
        FROM sermon_raw_themes r JOIN topic_aliases a ON a.alias = r.raw
        WHERE r.sermon_id = :id AND {EFFECTIVE_KIND} AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.name = r.raw)
    )
    GROUP BY topic_id
)
"""

UNMAPPED_SQL = f"""
SELECT r.raw, r.kind FROM sermon_raw_themes r
WHERE r.sermon_id = :id AND {EFFECTIVE_KIND}
  AND NOT EXISTS (SELECT 1 FROM topics t WHERE t.name = r.raw)
  AND NOT EXISTS (SELECT 1 FROM topic_aliases a WHERE a.alias = r.raw)
ORDER BY CASE r.kind WHEN 'topic' THEN 0 WHEN 'theme' THEN 1 WHEN 'category' THEN 2 ELSE 3 END, r.ordinal
"""


class ProposalError(ValueError):
    """A proposal file that can't be applied."""


# ------------------------------------------------------------------ names

def clean_name(value) -> Optional[str]:
    """A usable topic/term name: trimmed, inner whitespace collapsed; None if empty or not text."""
    if not isinstance(value, str):
        return None
    name = re.sub(r"\s+", " ", value).strip()
    for ch in FORBIDDEN_NAME_CHARS:
        name = name.replace(ch, "/")
    return name[:MAX_NAME_LENGTH].strip() or None


def slugify(name: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower().replace("&", " and ").replace("'", "").replace("’", ""))
    return slug.strip("-") or "topic"


def unique_slug(conn: sqlite3.Connection, name: str, table: str = "topics", exclude_id: Optional[int] = None) -> str:
    """A slug for `name` not used by another row of `table` (topics or topic_groups)."""
    assert table in ("topics", "topic_groups")
    base = slugify(name)
    slug, n = base, 2
    while conn.execute(f"SELECT 1 FROM {table} WHERE slug = ? AND id IS NOT ?", (slug, exclude_id)).fetchone():
        slug, n = f"{base}-{n}", n + 1
    return slug


def fold(name: str) -> str:
    """Case-folding that matches SQLite's NOCASE (ASCII only)."""
    return re.sub(r"[A-Z]", lambda m: m.group(0).lower(), name)


# ------------------------------------------------------------------ state

def is_curated(conn: sqlite3.Connection) -> bool:
    """Whether a consolidated vocabulary has been applied (else the vocabulary is raw)."""
    return conn.execute("SELECT 1 FROM index_metadata WHERE key = ?", (APPLIED_KEY,)).fetchone() is not None


def has_user_topics(conn: sqlite3.Connection, sermon_id: int) -> bool:
    return conn.execute(
        "SELECT 1 FROM sermon_topics WHERE sermon_id = ? AND source = 'user' LIMIT 1", (sermon_id,)
    ).fetchone() is not None


def topic_ids_for(conn: sqlite3.Connection, name: str) -> List[int]:
    """Topics a name stands for: the topic of that name, else its alias targets."""
    row = conn.execute("SELECT id FROM topics WHERE name = ?", (name,)).fetchone()
    if row:
        return [row[0]]
    return [r[0] for r in conn.execute(
        "SELECT topic_id FROM topic_aliases WHERE alias = ? ORDER BY topic_id", (name,))]


def get_or_create_topic(conn: sqlite3.Connection, name: str) -> int:
    row = conn.execute("SELECT id FROM topics WHERE name = ?", (name,)).fetchone()
    if row:
        return row[0]
    return conn.execute(
        "INSERT INTO topics (name, slug) VALUES (?, ?)", (name, unique_slug(conn, name))
    ).lastrowid


# ------------------------------------------------------------------ per sermon

def _names(value) -> List[str]:
    items = value if isinstance(value, list) else [value] if isinstance(value, str) else []
    out, seen = [], set()
    for item in items:
        name = clean_name(item)
        if name and fold(name) not in seen:
            seen.add(fold(name))
            out.append(name)
    return out


def raw_terms_from_analysis(analysis: Dict) -> List[Tuple[str, int, str]]:
    """(kind, ordinal, raw) for what an analysis returned about topics."""
    terms = []
    for kind, key in (("topic", "topics"), ("theme", "themes"), ("category", "category"),
                      ("suggestion", "new_topic_suggestions")):
        for i, name in enumerate(_names(analysis.get(key))):
            terms.append((kind, i, name))
    return terms


def write_raw_terms(conn: sqlite3.Connection, sermon_id: int, analysis: Dict) -> None:
    """Replace a sermon's raw themes with what this analysis returned (no commit)."""
    conn.execute("DELETE FROM sermon_raw_themes WHERE sermon_id = ?", (sermon_id,))
    conn.executemany(
        "INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (?, ?, ?, ?)",
        [(sermon_id, kind, i, raw) for kind, i, raw in raw_terms_from_analysis(analysis)],
    )


def unmapped_terms(conn: sqlite3.Connection, sermon_id: int) -> List[Tuple[str, str]]:
    """(raw, kind) of a sermon's raw terms that no topic name or alias covers."""
    return [(r[0], r[1]) for r in conn.execute(UNMAPPED_SQL, {"id": sermon_id})]


def derive_sermon_topics(conn: sqlite3.Connection, sermon_id: int, create_unknown: Optional[bool] = None) -> bool:
    """
    Re-derive a sermon's 'ai' topics from its raw themes (no commit).
    create_unknown (default: while the vocabulary is raw) makes a new topic
    for each topic/theme/category term nothing covers. Returns False, doing
    nothing, when the user has edited the sermon's topics.
    """
    if has_user_topics(conn, sermon_id):
        return False
    if create_unknown is None:
        create_unknown = not is_curated(conn)
    conn.execute("DELETE FROM sermon_topics WHERE sermon_id = ?", (sermon_id,))
    if create_unknown:
        for raw, kind in unmapped_terms(conn, sermon_id):
            if kind != "suggestion":
                get_or_create_topic(conn, raw)
    conn.execute(DERIVE_SQL, {"id": sermon_id})
    return True


def queue_unmapped(conn: sqlite3.Connection, sermon_id: int) -> List[str]:
    """
    Queue a sermon's unmapped terms for review (curated vocabulary only):
    unknown topic/theme/category names as 'unknown', proposed new topics as
    'suggested'. A name rejected before is not queued again. Returns the
    names newly queued.
    """
    if not is_curated(conn):
        return []
    queued = []
    now = datetime.now().isoformat(timespec="seconds")
    for raw, kind in unmapped_terms(conn, sermon_id):
        if conn.execute("SELECT 1 FROM topic_rejections WHERE name = ?", (raw,)).fetchone():
            continue
        added = conn.execute("""
            INSERT INTO topic_suggestions (name, sermon_id, origin, created_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(name, sermon_id) DO NOTHING
        """, (raw, sermon_id, "suggested" if kind == "suggestion" else "unknown", now)).rowcount
        if added > 0:
            queued.append(raw)
    return queued


def user_topic_names(conn: sqlite3.Connection, sermon_id: int) -> List[str]:
    return [r[0] for r in conn.execute("""
        SELECT t.name FROM sermon_topics st JOIN topics t ON t.id = st.topic_id
        WHERE st.sermon_id = ? AND st.source = 'user' ORDER BY st.rank, t.id
    """, (sermon_id,))]


def set_user_topics(conn: sqlite3.Connection, sermon_id: int, names: Sequence[str]) -> Tuple[List[str], List[str]]:
    """
    Make a sermon's topics these names, as user topics (no commit). Each name
    is resolved through topic names and aliases; unknown names are skipped.
    Returns (names kept, names dropped). When none resolve, the sermon's 'ai'
    topics are derived instead.
    """
    ids, kept, dropped = [], [], []
    for name in names:
        found = topic_ids_for(conn, name)
        if not found:
            dropped.append(name)
            continue
        kept.append(name)
        ids.extend(i for i in found if i not in ids)
    conn.execute("DELETE FROM sermon_topics WHERE sermon_id = ?", (sermon_id,))
    if ids:
        conn.executemany(
            "INSERT INTO sermon_topics (sermon_id, topic_id, rank, source) VALUES (?, ?, ?, 'user')",
            [(sermon_id, topic_id, rank) for rank, topic_id in enumerate(ids)],
        )
    else:
        derive_sermon_topics(conn, sermon_id)
    return kept, dropped


# ------------------------------------------------------------------ prompt

RAW_TOPICS_NOTE = ("There is no fixed topic list yet: give 2-4 concise topics (1-3 words each), "
                   "and leave \"new_topic_suggestions\" empty.")

TOPICS_APPENDIX = """

ADDITIONAL INSTRUCTION ABOUT TOPICS:
Also include in the JSON object a "topics" list: 2-4 topics for this sermon chosen from the topic list below, spelled exactly as listed. Give each topic separately (never combine two into one, such as "Faith and Works"). If the sermon has an important topic the list lacks, you may add at most one proposed new topic (1-3 words) in a "new_topic_suggestions" list; otherwise give an empty list.

TOPIC LIST:
{topics}
"""


def vocabulary_text(conn: sqlite3.Connection) -> str:
    """The curated vocabulary for the prompt: one line per group, then any ungrouped topics."""
    lines = []
    groups = conn.execute("SELECT id, name FROM topic_groups ORDER BY position, name").fetchall()
    for group_id, group_name in groups:
        names = [r[0] for r in conn.execute(
            "SELECT name FROM topics WHERE parent_id = ? ORDER BY name", (group_id,))]
        if names:
            lines.append(f"- {group_name}: {'; '.join(names)}")
    loose = [r[0] for r in conn.execute("SELECT name FROM topics WHERE parent_id IS NULL ORDER BY name")]
    if loose:
        lines.append(f"- Other: {'; '.join(loose)}")
    return "\n".join(lines)


def render_prompt(template: str, text: str, conn: sqlite3.Connection) -> str:
    """
    The analysis prompt for one sermon. `{topics}` becomes the vocabulary
    (curated) or a note to choose freely (raw). A template without the
    placeholder (customised before topics existed) gets the topic
    instructions appended when the vocabulary is curated, so new sermons are
    still tagged from it.
    """
    curated = is_curated(conn)
    vocabulary = vocabulary_text(conn) if curated else ""
    prompt = template
    if "{topics}" in prompt:
        prompt = prompt.replace("{topics}", "TOPIC LIST:\n" + vocabulary if curated else RAW_TOPICS_NOTE)
        return prompt.replace("{text}", text)
    prompt = prompt.replace("{text}", text)
    if curated:
        prompt += TOPICS_APPENDIX.replace("{topics}", vocabulary)
    return prompt


# ------------------------------------------------------------------ re-index preservation

def snapshot_user_topics(conn: sqlite3.Connection, key: Callable[[str], str] = lambda p: p) -> List[Dict]:
    """[{filepath, names}] for every sermon with user-edited topics."""
    out = []
    for sermon_id, filepath in conn.execute("""
        SELECT DISTINCT s.id, s.filepath FROM sermons s JOIN sermon_topics st ON st.sermon_id = s.id
        WHERE st.source = 'user' ORDER BY s.id
    """).fetchall():
        out.append({"filepath": key(filepath), "names": user_topic_names(conn, sermon_id)})
    return out


# ------------------------------------------------------------------ consolidation

def proposal_path(db_path: Union[str, Path]) -> Path:
    """The proposal file for a database: <db stem>.topic_proposal.json beside it."""
    db_path = Path(db_path)
    return db_path.with_name(f"{db_path.stem}.topic_proposal.json")


def collect_terms(conn: sqlite3.Connection) -> List[Dict]:
    """
    Every raw topic/theme/category term (case-insensitively merged; the most
    used spelling wins) with the number of sermons using it and its kinds,
    most used first.
    """
    rows = conn.execute(f"""
        SELECT r.raw, r.kind, COUNT(DISTINCT r.sermon_id) AS n
        FROM sermon_raw_themes r
        WHERE r.kind != 'suggestion' AND {EFFECTIVE_KIND}
        GROUP BY r.raw, r.kind
    """).fetchall()
    merged: Dict[str, Dict] = {}
    spellings: Dict[str, Dict[str, int]] = {}
    for raw, kind, n in rows:
        key = fold(raw)
        entry = merged.setdefault(key, {"term": raw, "kinds": set()})
        entry["kinds"].add(kind)
        spellings.setdefault(key, {})
        spellings[key][raw] = spellings[key].get(raw, 0) + n
    for key, entry in merged.items():
        entry["term"] = max(spellings[key].items(), key=lambda kv: (kv[1], kv[0]))[0]
        entry["sermons"] = conn.execute(f"""
            SELECT COUNT(DISTINCT r.sermon_id) FROM sermon_raw_themes r
            WHERE r.kind != 'suggestion' AND {EFFECTIVE_KIND} AND r.raw = ? COLLATE NOCASE
        """, (entry["term"],)).fetchone()[0]
        entry["kinds"] = sorted(entry["kinds"], key=KIND_ORDER.get)
    return sorted(merged.values(), key=lambda e: (-e["sermons"], e["term"].lower()))


SUGGESTED_GROUPS = [
    "Gospel & Salvation", "God's Character", "Christ", "Holy Spirit", "Discipleship & Obedience",
    "Prayer & Worship", "Suffering & Trust", "Church & Community", "Family & Relationships",
    "Spiritual Warfare", "Kingdom", "Last Things", "Identity in Christ",
]

PROPOSAL_PROMPT = """You are helping a pastor organise the topics of their sermon library ({sermons} sermons).

When each sermon was indexed, an AI assigned it a few free-form themes and one category. The result is {count} different terms, most used by a single sermon, with many near-duplicates ("God's Faithfulness", "Faithfulness of God") and compound terms ("Surrender and Trust"). Consolidate them into one short topic vocabulary that the pastor can browse and filter by.

Produce:
1. "groups": 12-15 broad groups to organise topics under. Start from these and adapt only where the library clearly needs it: {groups}.
2. "topics": the vocabulary, about 80-130 topics and never more than 150. Each topic has a "name", the "group" it belongs to (one of your group names, exactly), and a one-sentence "description" of what sermons it covers.
3. "mapping": one entry for EVERY term listed below: the "term" exactly as written and the 1-2 topic names it should become (2 only for a compound term or one that genuinely spans two topics).

Rules for topics:
- 1-3 words, title case, the plain wording a pastor would look for. Prefer the library's own most-used wording.
- One idea per topic: no compound names joined by "and" or "&" (the groups may be broader).
- Every topic should end up with at least 2 sermons (add up the sermon counts of the terms mapped to it). Fold rare, narrow terms into the closest broader topic rather than keeping them as their own topic.
- Distinct doctrines stay distinct (e.g. Justification and Sanctification), but do not split hairs (one "God's Faithfulness", not three variants).
- A topic may share a group's wording only when it is a clear subject of its own (e.g. a topic "Holy Spirit" in the group "Holy Spirit").

Return ONLY a JSON object, no other text, in this form:
{{"groups": [{{"name": "...", "description": "..."}}],
 "topics": [{{"name": "...", "group": "...", "description": "..."}}],
 "mapping": [{{"term": "...", "topics": ["..."]}}]}}

TERMS (term — sermons using it — where it came from):
{terms}
"""


def build_proposal_prompt(terms: List[Dict], sermon_count: int) -> str:
    lines = [f"{t['term']} — {t['sermons']} — {', '.join(t['kinds'])}" for t in terms]
    return PROPOSAL_PROMPT.format(
        sermons=sermon_count, count=len(terms), groups="; ".join(SUGGESTED_GROUPS), terms="\n".join(lines))


def _parse_json_text(text: str) -> Dict:
    text = text.strip()
    if text.startswith("```"):
        text = text.split("\n", 1)[1] if "\n" in text else ""
        if text.rstrip().endswith("```"):
            text = text.rstrip()[:-3]
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < start:
        raise ProposalError("The answer held no JSON object; try again")
    try:
        data = json.loads(text[start:end + 1])
    except json.JSONDecodeError as e:
        raise ProposalError(f"The answer was not valid JSON ({e}); try again")
    if not isinstance(data, dict):
        raise ProposalError("The answer was not a JSON object; try again")
    return data


def normalise_proposal(data: Dict, terms: Optional[List[Dict]] = None) -> Tuple[Dict, List[str]]:
    """
    Check and tidy a proposal (Claude's answer, or a file the user edited).
    Returns (proposal, warnings). Raises ProposalError when it can't be used
    at all. The mapping may be an object {term: [topics]} or a list of
    {term, topics}. Fixes what it safely can: unknown groups become
    ungrouped, unknown mapping targets are dropped, and (given the library's
    terms) a term missing from the mapping maps to the topic of the same
    name when there is one.
    """
    if not isinstance(data, dict):
        raise ProposalError("The proposal must be a JSON object")
    warnings: List[str] = []

    for key in ("groups", "topics"):
        if data.get(key) is not None and not isinstance(data.get(key), list):
            raise ProposalError(f"The proposal's {key} must be a list")
    groups, group_keys = [], set()
    for g in data.get("groups") or []:
        name = clean_name(g.get("name") if isinstance(g, dict) else g)
        if not name or fold(name) in group_keys:
            continue
        group_keys.add(fold(name))
        description = g.get("description") if isinstance(g, dict) else None
        groups.append({"name": name, "description": description.strip() if isinstance(description, str) and description.strip() else None})
    group_names = {fold(g["name"]): g["name"] for g in groups}

    topics, topic_keys = [], {}
    for t in data.get("topics") or []:
        if not isinstance(t, dict):
            continue
        name = clean_name(t.get("name"))
        if not name:
            continue
        if fold(name) in topic_keys:
            warnings.append(f'Topic "{name}" is listed twice; kept once')
            continue
        group = clean_name(t.get("group"))
        if group and fold(group) not in group_names:
            warnings.append(f'Topic "{name}" names an unknown group "{group}"; left ungrouped')
            group = None
        description = t.get("description")
        topic_keys[fold(name)] = name
        topics.append({
            "name": name,
            "group": group_names[fold(group)] if group else None,
            "description": description.strip() if isinstance(description, str) and description.strip() else None,
        })
    if not topics:
        raise ProposalError("The proposal has no topics")

    raw_mapping = data.get("mapping") or {}
    if isinstance(raw_mapping, list):
        pairs = [(m.get("term"), m.get("topics")) for m in raw_mapping if isinstance(m, dict)]
    elif isinstance(raw_mapping, dict):
        pairs = list(raw_mapping.items())
    else:
        raise ProposalError("The proposal's mapping must be an object or a list")
    mapping: Dict[str, List[str]] = {}
    mapped_keys = {}
    for term, targets in pairs:
        term = clean_name(term)
        if not term:
            continue
        if isinstance(targets, str):
            targets = [targets]
        resolved = []
        for target in targets if isinstance(targets, list) else []:
            target = clean_name(target)
            if not target:
                continue
            if fold(target) not in topic_keys:
                warnings.append(f'"{term}" maps to "{target}", which is not a topic; dropped')
                continue
            canonical = topic_keys[fold(target)]
            if canonical not in resolved:
                resolved.append(canonical)
        if fold(term) in mapped_keys:
            existing = mapping[mapped_keys[fold(term)]]
            existing.extend(r for r in resolved if r not in existing)
            continue
        mapped_keys[fold(term)] = term
        mapping[term] = resolved

    if terms is not None:
        missing = []
        for t in terms:
            if fold(t["term"]) in mapped_keys:
                continue
            if fold(t["term"]) in topic_keys:
                mapping[t["term"]] = [topic_keys[fold(t["term"])]]
                mapped_keys[fold(t["term"])] = t["term"]
            else:
                missing.append(t["term"])
        if missing:
            warnings.append(f"{len(missing)} term(s) are not mapped to any topic: " + ", ".join(missing[:20])
                            + (" …" if len(missing) > 20 else ""))

    proposal = {
        "version": 1,
        "createdAt": data.get("createdAt") or datetime.now().isoformat(timespec="seconds"),
        "model": data.get("model"),
        "groups": groups,
        "topics": topics,
        "mapping": dict(sorted(mapping.items(), key=lambda kv: kv[0].lower())),
    }
    return proposal, warnings


def carried_aliases(conn: sqlite3.Connection, proposal: Dict) -> List[Tuple[str, str]]:
    """
    (alias, topic name) of the current aliases applying `proposal` keeps:
    those whose name the proposal neither maps nor makes a topic, and whose
    topic it keeps by name (made in the app since the last apply: a reviewed
    name mapped to a topic, a renamed topic's old name).
    """
    topic_keys = {fold(t["name"]): t["name"] for t in proposal["topics"]}
    mapped = {fold(term) for term in proposal["mapping"]}
    carried = []
    for alias, topic_name in conn.execute("""
        SELECT a.alias, t.name FROM topic_aliases a JOIN topics t ON t.id = a.topic_id ORDER BY a.alias, t.name
    """).fetchall():
        if fold(alias) in mapped or fold(alias) in topic_keys or fold(topic_name) not in topic_keys:
            continue
        carried.append((alias, topic_keys[fold(topic_name)]))
    return carried


def projected_counts(conn: sqlite3.Connection, proposal: Dict) -> Dict[str, int]:
    """Topic name -> non-archived sermons it would have, from their raw terms and the mapping."""
    topic_keys = {fold(t["name"]): t["name"] for t in proposal["topics"]}
    targets = {fold(term): names for term, names in proposal["mapping"].items()}
    for alias, name in carried_aliases(conn, proposal):
        targets.setdefault(fold(alias), []).append(name)
    sermons: Dict[str, set] = {t["name"]: set() for t in proposal["topics"]}
    for sermon_id, raw in conn.execute(f"""
        SELECT r.sermon_id, r.raw FROM sermon_raw_themes r JOIN sermons s ON s.id = r.sermon_id
        WHERE IFNULL(s.archived, 0) = 0 AND {EFFECTIVE_KIND}
    """):
        key = fold(raw)
        names = [topic_keys[key]] if key in topic_keys else targets.get(key, [])
        for name in names:
            sermons[name].add(sermon_id)
    return {name: len(ids) for name, ids in sermons.items()}


def propose(conn: sqlite3.Connection, client, model: str, output: Callable[..., None] = lambda *a, **k: None) -> Tuple[Dict, List[str]]:
    """
    Ask Claude (one streamed call) for a consolidated vocabulary. Returns
    (proposal, warnings); raises on an API failure or an unusable answer.
    """
    terms = collect_terms(conn)
    if not terms:
        raise ProposalError("There are no themes or categories to consolidate yet")
    sermon_count = conn.execute("SELECT COUNT(*) FROM sermons").fetchone()[0]
    prompt = build_proposal_prompt(terms, sermon_count)
    output(f"Asking {model} to consolidate {len(terms)} terms from {sermon_count} sermons (one call)...")
    with client.messages.stream(
        model=model,
        max_tokens=64000,
        messages=[{"role": "user", "content": prompt}],
    ) as stream:
        message = stream.get_final_message()
    if message.stop_reason == "refusal":
        raise ProposalError("The model declined the request")
    if message.stop_reason == "max_tokens":
        raise ProposalError("The answer was cut off (too long); try again")
    text = "".join(block.text for block in message.content if block.type == "text")
    data = _parse_json_text(text)
    data["model"] = model
    data["createdAt"] = datetime.now().isoformat(timespec="seconds")
    proposal, warnings = normalise_proposal(data, terms)
    usage = getattr(message, "usage", None)
    if usage is not None:
        output(f"Used {usage.input_tokens} input and {usage.output_tokens} output tokens", "trace")
    return proposal, warnings


def write_proposal(path: Union[str, Path], proposal: Dict) -> None:
    path = Path(path)
    partial = path.with_name(path.name + ".partial")
    partial.write_text(json.dumps(proposal, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    partial.replace(path)


def read_proposal(path: Union[str, Path]) -> Dict:
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ProposalError(f"No proposal file at {path}")
    except json.JSONDecodeError as e:
        raise ProposalError(f"The proposal file is not valid JSON: {e}")


def backup_before_apply(conn: sqlite3.Connection, db_path: Union[str, Path]) -> Optional[Path]:
    """
    Copy the database to <db>.pre-topics-<YYYYMMDD-HHMMSS>.backup (SQLite
    backup API). A new file each time, so applying twice keeps the copy from
    before the first apply.
    """
    if db_path is None or str(db_path) == ":memory:":
        return None
    db_path = Path(db_path)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    destination = db_path.with_name(f"{db_path.name}.pre-topics-{stamp}.backup")
    n = 2
    while destination.exists():
        destination = db_path.with_name(f"{db_path.name}.pre-topics-{stamp}-{n}.backup")
        n += 1
    target = sqlite3.connect(str(destination))
    try:
        conn.backup(target)
    finally:
        target.close()
    return destination


def apply_proposal(conn: sqlite3.Connection, proposal: Dict, output: Callable[..., None] = lambda *a, **k: None) -> Dict:
    """
    Replace the vocabulary with an approved proposal and re-tag every sermon
    from its raw themes, in the caller's transaction (no commit). Rebuilds
    the full-text index. Returns a summary.

    - Groups, topics and aliases (each mapped term that isn't itself a
      topic's name) replace the old ones.
    - A sermon with user-edited topics keeps them, each name resolved
      through the new vocabulary; names that no longer resolve are dropped
      and reported. Every other sermon's topics are derived again.
    - Aliases made since (in the app: a reviewed name mapped to a topic, a
      renamed topic's old name) carry over when the proposal doesn't map
      that name itself and its topic still exists by name. Topics, groups
      and renames made in the app are otherwise replaced by the proposal.
    - Pending suggestions are cleared and the library's unmapped terms
      queued afresh; rejected names stay rejected.
    """
    proposal, warnings = normalise_proposal(proposal, collect_terms(conn))
    for w in warnings:
        output(w, "warning")

    old_aliases = carried_aliases(conn, proposal)

    user = {}
    for (sermon_id,) in conn.execute("SELECT DISTINCT sermon_id FROM sermon_topics WHERE source = 'user'").fetchall():
        user[sermon_id] = user_topic_names(conn, sermon_id)

    conn.execute("DELETE FROM sermon_topics")
    conn.execute("DELETE FROM topic_aliases")
    conn.execute("DELETE FROM topics")
    conn.execute("DELETE FROM topic_groups")
    conn.execute("DELETE FROM topic_suggestions")

    group_ids = {}
    for position, g in enumerate(proposal["groups"]):
        group_ids[g["name"]] = conn.execute(
            "INSERT INTO topic_groups (name, slug, description, position) VALUES (?, ?, ?, ?)",
            (g["name"], unique_slug(conn, g["name"], "topic_groups"), g["description"], position),
        ).lastrowid
    topic_ids = {}
    for t in proposal["topics"]:
        topic_ids[fold(t["name"])] = conn.execute(
            "INSERT INTO topics (name, slug, parent_id, description) VALUES (?, ?, ?, ?)",
            (t["name"], unique_slug(conn, t["name"]), group_ids.get(t["group"]), t["description"]),
        ).lastrowid
    aliases = 0
    for term, targets in proposal["mapping"].items():
        if fold(term) in topic_ids:
            continue
        for target in targets:
            aliases += conn.execute(
                "INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)",
                (term, topic_ids[fold(target)]),
            ).rowcount
    carried = 0
    for alias, topic_name in old_aliases:
        carried += conn.execute(
            "INSERT OR IGNORE INTO topic_aliases (alias, topic_id) VALUES (?, ?)",
            (alias, topic_ids[fold(topic_name)]),
        ).rowcount
    aliases += carried

    # Mark curated first, so unmapped terms are queued, not created
    stamp = {
        "appliedAt": datetime.now().isoformat(timespec="seconds"),
        "proposalCreatedAt": proposal.get("createdAt"),
        "model": proposal.get("model"),
        "groups": len(group_ids),
        "topics": len(topic_ids),
    }
    conn.execute("INSERT OR REPLACE INTO index_metadata (key, value) VALUES (?, ?)", (APPLIED_KEY, json.dumps(stamp)))

    user_kept, user_dropped = 0, []
    for sermon_id, names in user.items():
        kept, dropped = set_user_topics(conn, sermon_id, names)
        if kept:
            user_kept += 1
        for name in dropped:
            user_dropped.append(name)

    queued = set()
    for (sermon_id,) in conn.execute("SELECT id FROM sermons ORDER BY id").fetchall():
        derive_sermon_topics(conn, sermon_id, create_unknown=False)
        queued.update(queue_unmapped(conn, sermon_id))

    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")

    counts = dict(conn.execute("""
        SELECT t.name, COUNT(s.id) FROM topics t
        LEFT JOIN sermon_topics st ON st.topic_id = t.id
        LEFT JOIN sermons s ON s.id = st.sermon_id AND IFNULL(s.archived, 0) = 0
        GROUP BY t.id
    """).fetchall())
    untagged = conn.execute("""
        SELECT COUNT(*) FROM sermons s WHERE IFNULL(s.archived, 0) = 0
          AND NOT EXISTS (SELECT 1 FROM sermon_topics st WHERE st.sermon_id = s.id)
    """).fetchone()[0]
    summary = {
        "groups": len(group_ids),
        "topics": len(topic_ids),
        "aliases": aliases,
        "aliasesCarried": carried,
        "sermonsTagged": conn.execute("SELECT COUNT(DISTINCT sermon_id) FROM sermon_topics").fetchone()[0],
        "sermonsUntagged": untagged,
        "unusedTopics": sorted(n for n, c in counts.items() if c == 0),
        "singleUseTopics": sorted(n for n, c in counts.items() if c == 1),
        "userKept": user_kept,
        "userDropped": sorted(set(user_dropped)),
        "queued": len(queued),
        "warnings": len(warnings),
    }
    return summary


def describe_apply(summary: Dict) -> str:
    text = (f"Applied the topic vocabulary: {summary['topics']} topics in {summary['groups']} groups, "
            f"{summary['aliases']} old terms kept as aliases; {summary['sermonsTagged']} sermons tagged")
    if summary["sermonsUntagged"]:
        text += f", {summary['sermonsUntagged']} without a topic"
    if summary["queued"]:
        text += f"; {summary['queued']} unmapped term(s) queued for review"
    return text


# ------------------------------------------------------------------ runs (indexer modes and the CLI)

def run_propose(conn: sqlite3.Connection, db_path: Union[str, Path], client, model: str,
                output: Callable[..., None] = lambda *a, **k: None) -> Dict:
    """Ask Claude for a proposal and write it beside the database. Returns a summary."""
    proposal, warnings = propose(conn, client, model, output)
    path = proposal_path(db_path)
    write_proposal(path, proposal)
    for w in warnings:
        output(w, "warning")
    counts = projected_counts(conn, proposal)
    terms = collect_terms(conn)
    covered = {fold(k) for k, v in proposal["mapping"].items() if v} | {fold(t["name"]) for t in proposal["topics"]}
    mapped = sum(1 for t in terms if fold(t["term"]) in covered)
    return {
        "path": str(path),
        "groups": len(proposal["groups"]),
        "topics": len(proposal["topics"]),
        "terms": len(terms),
        "termsMapped": mapped,
        "singleUseTopics": sorted(n for n, c in counts.items() if c == 1),
        "unusedTopics": sorted(n for n, c in counts.items() if c == 0),
        "warnings": len(warnings),
    }


def run_apply(conn: sqlite3.Connection, db_path: Union[str, Path], path: Optional[Union[str, Path]] = None,
              output: Callable[..., None] = lambda *a, **k: None) -> Dict:
    """Back up the database, apply the proposal file and commit. Returns apply_proposal's summary."""
    proposal = read_proposal(path or proposal_path(db_path))
    backup = backup_before_apply(conn, db_path)
    if backup:
        output(f"Backed up the database to {backup.name}", "trace")
    try:
        summary = apply_proposal(conn, proposal, output)
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return summary


def import_legacy_terms(conn: sqlite3.Connection) -> None:
    """
    Rebuild every sermon's raw themes from the old themes/categories tables
    and derive its topics again (no commit; the caller rebuilds the
    full-text index). The v6 migration did this once; test fixtures that
    write the old tables use it to bring the topic tables in step.
    """
    conn.execute("DELETE FROM sermon_raw_themes")
    for kind, sql in (
        ("theme", "SELECT st.sermon_id, t.theme_name FROM sermon_themes st JOIN themes t ON t.id = st.theme_id "
                  "ORDER BY st.sermon_id, st.rowid"),
        ("category", "SELECT sc.sermon_id, c.category_name FROM sermon_categories sc "
                     "JOIN categories c ON c.id = sc.category_id ORDER BY sc.sermon_id, sc.rowid"),
    ):
        ordinals: Dict[int, int] = {}
        for sermon_id, raw in conn.execute(sql).fetchall():
            name = clean_name(raw)
            if not name:
                continue
            conn.execute("INSERT INTO sermon_raw_themes (sermon_id, kind, ordinal, raw) VALUES (?, ?, ?, ?)",
                         (sermon_id, kind, ordinals.get(sermon_id, 0), name))
            ordinals[sermon_id] = ordinals.get(sermon_id, 0) + 1
    for (sermon_id,) in conn.execute("SELECT id FROM sermons ORDER BY id").fetchall():
        derive_sermon_topics(conn, sermon_id)

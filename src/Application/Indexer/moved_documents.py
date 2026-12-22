"""
Which sermon a document is that was moved by hand: pairing sermons whose
document is gone with documents the index doesn't know.

A move isn't seen, only its result, so a pair has to be the only one possible.
The app does the same for one document at a time
(src/Application/App/electron/src/main/library/moved.js);
tests/fixtures/moved_document_cases.json keeps the two in step.
"""

import json
import re
from collections import Counter
from typing import Dict, Hashable, List, Set, Tuple

import library_layout

# Runs of this many words are compared, so common words alone don't match
RUN = 4
# Fewer runs than this say too little
MIN_RUNS = 20
# How much of two texts must be the same for one to be the other, edited
SAME_TEXT = 0.6


def stored_hashes(file_hash, additional_metadata) -> Set[str]:
    """
    The contents a sermon row is known by: file_hash (what was analysed, if it
    was) and additional_metadata.document_hash (what its document last held).
    """
    try:
        meta = json.loads(additional_metadata) if additional_metadata else {}
    except ValueError:
        meta = {}
    document_hash = meta.get("document_hash") if isinstance(meta, dict) else None
    return {h for h in (file_hash, document_hash) if isinstance(h, str) and h}


def _only_pairs(possible: List[Tuple]) -> Dict:
    """The pairs whose two sides are in no other pair."""
    firsts, seconds = Counter(a for a, _ in possible), Counter(b for _, b in possible)
    return {a: b for a, b in possible if firsts[a] == 1 and seconds[b] == 1}


def pair_same(sermons: List[Tuple[Hashable, str, Set[str]]],
              documents: List[Tuple[Hashable, str, str]]) -> Dict:
    """
    {sermon: document} for the same contents. sermons: (key, file name,
    hashes); documents: (key, file name, hash). Those of the same name go
    first; after that a sermon and a document must be each other's only one.
    """
    same_name = library_layout.same_name
    pairs = {}
    for by_name in (True, False):
        taken = set(pairs.values())
        pairs.update(_only_pairs([
            (sermon, document)
            for sermon, sermon_name, hashes in sermons if sermon not in pairs
            for document, name, file_hash in documents if document not in taken
            if file_hash in hashes and (not by_name or same_name(sermon_name) == same_name(name))]))
    return pairs


def runs(text: str) -> Set[str]:
    """Every run of RUN words in a text."""
    words = re.findall(r"[^\W_]+", text.lower())
    return {" ".join(words[i:i + RUN]) for i in range(len(words) - RUN + 1)}


def likeness(a: Set[str], b: Set[str]) -> float:
    """How much of two texts' runs() is the same, 0 to 1; 0 when either is too short to say."""
    if min(len(a), len(b)) < MIN_RUNS:
        return 0.0
    return 2 * len(a & b) / (len(a) + len(b))


def pair_edited(bodies: Dict, texts: Dict) -> Dict:
    """{sermon: document} for a document that is a sermon's, edited; each the other's only one."""
    known = {key: runs(body or "") for key, body in bodies.items()}
    found = {key: runs(text) for key, text in texts.items()}
    return _only_pairs([(sermon, document) for sermon, a in known.items() for document, b in found.items()
                        if likeness(a, b) >= SAME_TEXT])

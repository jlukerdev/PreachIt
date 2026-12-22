"""moved_documents.py: pairing sermons with documents that were moved by hand."""

import json
from pathlib import Path

import pytest

import moved_documents as moved

CASES = json.loads((Path(__file__).parents[1] / "fixtures/moved_document_cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_same_sermon_edited(case):
    same = moved.likeness(moved.runs(case["stored"]), moved.runs(case["document"])) >= moved.SAME_TEXT
    assert same is case["same"]


def test_the_contents_a_sermon_is_known_by():
    assert moved.stored_hashes("a", '{"document_hash": "b"}') == {"a", "b"}
    assert moved.stored_hashes("", '{"document_hash": "b"}') == {"b"}
    assert moved.stored_hashes("", None) == moved.stored_hashes(None, "not json") == moved.stored_hashes("", "[]") == set()


def test_the_same_contents_go_by_name_then_alone():
    sermons = [(1, "A.docx", {"x"}), (2, "B.docx", {"x"}), (3, "C.docx", {"y"})]
    assert moved.pair_same(sermons, [("a", "a.docx", "x"), ("c", "Other.docx", "y")]) == {1: "a", 3: "c"}
    # With A paired, B and the renamed one are each other's only one
    assert moved.pair_same(sermons, [("a", "A.docx", "x"), ("z", "Z.docx", "x")]) == {1: "a", 2: "z"}
    assert moved.pair_same(sermons, [("y", "Y.docx", "x"), ("z", "Z.docx", "x")]) == {}


def test_an_edited_document_has_to_be_the_only_one():
    text = CASES[0]["stored"]
    assert moved.pair_edited({1: text, 2: "Another"}, {"a": text + " amen"}) == {1: "a"}
    assert moved.pair_edited({1: text, 2: text}, {"a": text}) == {}
    assert moved.pair_edited({1: text}, {"a": text, "b": text}) == {}

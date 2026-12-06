#!/usr/bin/env python3
"""
Consolidate the library's free-form themes and categories into one short,
grouped topic vocabulary (see topics.py).

    python consolidate_topics.py propose -d <db> [--model M]   # one Claude call; writes the proposal
    python consolidate_topics.py check   -d <db> [--proposal F] # what applying it would give
    python consolidate_topics.py apply   -d <db> [--proposal F] # backs up the database, then applies

The proposal is written beside the database as <db stem>.topic_proposal.json.
Review it (the app's Settings > Topics shows it), edit it if needed (groups,
topics, and "mapping": old term -> 1-2 topic names), then apply. Applying
needs no Claude and can be repeated: every sermon's raw themes are kept.
The app runs the same steps through the indexer (JSON proposeTopics /
applyTopics).
"""

import argparse
import sqlite3
import sys
from pathlib import Path

_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

import topics  # noqa: E402
from migrations import MigrationError, run_migrations  # noqa: E402

DEFAULT_MODEL = "claude-opus-5-5"


def _print(message, level="info"):
    if level != "trace":
        print(("Warning: " if level == "warning" else "") + message)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("action", choices=("propose", "check", "apply"))
    parser.add_argument("--database", "-d", required=True, help="SQLite database file")
    parser.add_argument("--proposal", help="Proposal file (default: beside the database)")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Claude model for propose (default: {DEFAULT_MODEL})")
    args = parser.parse_args(argv)

    db_path = Path(args.database)
    if not db_path.is_file():
        print(f"Database not found: {db_path}", file=sys.stderr)
        return 1
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        try:
            run_migrations(conn, db_path, output=_print)
        except MigrationError as e:
            print(f"Database upgrade failed: {e}", file=sys.stderr)
            return 1

        if args.action == "propose":
            try:
                import anthropic
            except ImportError:
                print("The 'anthropic' package is not installed (pip install -r src/Application/requirements.txt)",
                      file=sys.stderr)
                return 1
            if args.proposal:
                print("--proposal is for check/apply; propose always writes beside the database", file=sys.stderr)
                return 2
            summary = topics.run_propose(conn, db_path, anthropic.Anthropic(), args.model, _print)
            print(f"Wrote {summary['path']}: {summary['topics']} topics in {summary['groups']} groups; "
                  f"{summary['termsMapped']} of {summary['terms']} terms mapped")
            if summary["singleUseTopics"]:
                print(f"Topics with one sermon: {', '.join(summary['singleUseTopics'])}")
            return 0

        path = Path(args.proposal) if args.proposal else topics.proposal_path(db_path)
        if args.action == "check":
            proposal, warnings = topics.normalise_proposal(topics.read_proposal(path), topics.collect_terms(conn))
            for w in warnings:
                _print(w, "warning")
            counts = topics.projected_counts(conn, proposal)
            by_group = {}
            for t in proposal["topics"]:
                by_group.setdefault(t["group"] or "(no group)", []).append(t["name"])
            for group, names in by_group.items():
                print(f"{group}: " + ", ".join(f"{n} {counts[n]}" for n in sorted(names)))
            print(f"{len(proposal['topics'])} topics in {len(proposal['groups'])} groups; "
                  f"{sum(1 for c in counts.values() if c <= 1)} with fewer than 2 sermons")
            return 0

        summary = topics.run_apply(conn, db_path, path, _print)
        print(topics.describe_apply(summary))
        if summary["singleUseTopics"]:
            print(f"Topics with one sermon: {', '.join(summary['singleUseTopics'])}")
        return 0
    except topics.ProposalError as e:
        print(str(e), file=sys.stderr)
        return 1
    except (OSError, sqlite3.Error) as e:
        print(f"Failed: {e}", file=sys.stderr)
        return 1
    except Exception as e:  # an API error (network, key, rate limit) and the like
        print(f"Failed: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    finally:
        conn.close()


if __name__ == "__main__":
    sys.exit(main())

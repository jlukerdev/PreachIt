"""Shared pytest setup: make the indexer's modules importable."""

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
INDEXER_DIR = REPO_ROOT / "src" / "Application" / "Indexer"

if str(INDEXER_DIR) not in sys.path:
    sys.path.insert(0, str(INDEXER_DIR))

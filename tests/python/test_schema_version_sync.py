"""The app's REQUIRED_SCHEMA_VERSION must match the indexer's CURRENT_VERSION."""

import re
from pathlib import Path

from migrations import CURRENT_VERSION

DATABASE_SERVICE = (
    Path(__file__).resolve().parents[2]
    / "src" / "Application" / "App" / "electron" / "src" / "utils" / "databaseService.js"
)


def test_app_requires_the_indexers_current_schema_version():
    source = DATABASE_SERVICE.read_text(encoding="utf-8")
    found = re.findall(r"^const REQUIRED_SCHEMA_VERSION = (\d+);", source, re.MULTILINE)
    assert len(found) == 1, "REQUIRED_SCHEMA_VERSION not found (or defined twice) in databaseService.js"
    assert int(found[0]) == CURRENT_VERSION, (
        f"databaseService.js requires schema v{found[0]} but the indexer's migrations reach "
        f"v{CURRENT_VERSION}; bump REQUIRED_SCHEMA_VERSION with each migration the app depends on"
    )

#!/usr/bin/env python3
"""
Enhanced Sermon Document Indexer

Features:
- Scans nested directories for sermon series (folders with .library files)
- Extracts preached date and location from document footers
- Maintains series relationships and order
- Full support for SQLite backend
"""

import os
import sys
import sqlite3
import hashlib
import itertools
import re
import json
from datetime import datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple
from dataclasses import dataclass

# The embedded Windows Python (python._pth) doesn't put the script's folder on
# sys.path, so sibling modules (migrations, path_migration) wouldn't import.
_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from migrations import MigrationError, run_migrations  # noqa: E402
from scripture_refs import (  # noqa: E402
    citations_from_analysis, merge_roles, parser_from_db, promote_heading_reference, reparse_all,
    stored_citations, title_without_reference, write_citations,
)
import library_layout  # noqa: E402
import moved_documents  # noqa: E402
import search_index  # noqa: E402
from sermon_files import is_document_name  # noqa: E402
import topics  # noqa: E402

# What the layout's warnings mean, for the trace output
LAYOUT_WARNINGS = {
    library_layout.YEAR_MISMATCH: "the year in its name isn't its year folder's; the name's date is used",
    library_layout.YEAR_FOLDER_UNMATCHED: "its year folder has no year in its name",
}

# index_metadata key the app keeps dismissed location merges under
# (src/main/db/queries/locations.js DISMISSED_KEY); a full re-index keeps it
LOCATION_MERGES_DISMISSED_KEY = "location_merges_dismissed"


class LayoutConflict(Exception):
    """A layout given for a normal run on a library indexed under another one."""


@dataclass
class IndexerSettings:
    """Configuration settings for the sermon indexer."""
    documents_dir: str
    db_path: str = "sermon_index.db"
    is_running_as_app: bool = False
    enable_claude_integration: bool = False
    force_reindex: bool = False
    migrate_only: bool = False
    # Rebuild scripture_refs from the stored raw references, then exit
    reparse_scripture: bool = False
    # Re-extract every sermon's body text from its document and rebuild the
    # full-text index (no Claude), then exit
    rebuild_search: bool = False
    # Call Claude again for every non-archived sermon, ignoring file hashes,
    # then exit. reanalyze_only: None (full analysis) or "scripture-roles".
    reanalyze: bool = False
    reanalyze_only: Optional[str] = None
    # Topic consolidation (topics.py), then exit: ask Claude for a proposed
    # vocabulary (written beside the database), or apply the proposal file
    propose_topics: bool = False
    apply_topics: bool = False
    prompt_template: str = ""
    claude_model: str = "claude-haiku-4-5"
    # The library's folder layout for this run (library_layout.py), instead
    # of the one stored in the database; stored there when the run succeeds.
    # None: use the stored one (markers mode when none is stored).
    library_layout: Optional[Dict] = None
    # Recompute every sermon's series, order, date, location, year and
    # file-name title from its path and the stored analysis (no Claude), then exit
    reapply_layout: bool = False
    # With migrate_only: a missing database is created (first-run setup) instead of refused
    create_database: bool = False
    # An index run of these documents only (stored paths): the ones just filed
    only_documents: Optional[List[str]] = None


class OutputHandler:
    """Handles output formatting for CLI and Electron app environments."""
    
    def __init__(self, is_running_as_app: bool = False):
        """
        Initialize the output handler.
        
        Args:
            is_running_as_app: Whether running as Electron app
        """
        self._is_running_as_app = is_running_as_app
    
    def send(self, message: str, output_type: str = "log", level: str = "info", data: Optional[Dict] = None):
        """
        Send output message, formatted appropriately based on environment.
        
        When running as Electron app: sends JSON formatted message
        Otherwise: sends plain text output
        Always flushes stdout immediately.
        
        Args:
            message: The message to output
            output_type: Type of output (default: "log")
            level: Log level (default: "info", can be "trace", "warning", "error")
            data: Optional machine-readable details, sent as "data" (app only)
        """
        if self._is_running_as_app:
            event = {
                "type": output_type,
                "level": level,
                "payload": message
            }
            if data is not None:
                event["data"] = data
            output = json.dumps(event)
            print(output)
            sys.stdout.flush()
        else:
            print(message)

    def event(self, output_type: str, **fields):
        """
        A machine-readable event for the app, one JSON line: {"type", ...fields}
        (e.g. progress). Nothing is printed on the command line, where the
        log messages say the same.
        """
        if self._is_running_as_app:
            print(json.dumps({"type": output_type, **fields}))
            sys.stdout.flush()


# The schema's views use group_concat(... ORDER BY ...) (migrations/m0005_search.py)
MIN_SQLITE_VERSION = (3, 44, 0)


def sqlite_version_problem(version_info=None, version=None) -> Optional[str]:
    """Why this Python's SQLite can't run the indexer, or None if it can."""
    version_info = version_info or sqlite3.sqlite_version_info
    version = version or sqlite3.sqlite_version
    if tuple(version_info) >= MIN_SQLITE_VERSION:
        return None
    needed = ".".join(map(str, MIN_SQLITE_VERSION))
    return (f"The indexer needs SQLite {needed} or newer, but this Python ({sys.executable}) "
            f"has SQLite {version}. Use a newer Python (3.12+ from python.org includes one), "
            f"or the app's bundled Python.")


def only_documents_error(options: Dict) -> Optional[str]:
    """Why the JSON option onlyDocuments can't be used with the others, or None if it can."""
    value = options.get("onlyDocuments")
    if value is None:
        return None
    if not isinstance(value, list) or not value or not all(isinstance(v, str) and v for v in value):
        return "onlyDocuments must be a list of document paths"
    others = [name for name in ("migrateOnly", "reparseScripture", "rebuildSearch", "reindex", "reanalyze",
                                "proposeTopics", "applyTopics", "reapplyLayout") if options.get(name)]
    if options.get("libraryLayout") is not None:
        others.append("libraryLayout")
    return f"onlyDocuments can't be combined with {', '.join(others)}" if others else None


REANALYZE_ONLY_CHOICES = ("scripture-roles",)


def reanalyze_only_error(value: Optional[str]) -> Optional[str]:
    """Why a --only / reanalyzeOnly value can't be used, or None if it can."""
    if value is None or value in REANALYZE_ONLY_CHOICES:
        return None
    if value == "topics":
        return ("Re-analysing only topics isn't available: topics are re-mapped from the stored "
                "themes without Claude (Settings > Topics). Use --only scripture-roles, or no --only "
                "for a full re-analysis.")
    return f"Unknown re-analysis part {value!r}; the only choice is 'scripture-roles'"


# Asked once per sermon by --reanalyze --only scripture-roles. {references}
# and {text} are filled in (plain replace, so other braces are literal).
SCRIPTURE_ROLES_PROMPT = """Classify the Bible references in this sermon outline by the role each plays.

Roles:
- "main": the sermon's main text, the passage it is preached from (usually written beside the title or a main heading). Usually one; at most a few.
- "reading": a passage read aloud in full during the sermon (e.g. "Read Ephesians 3:1-21").
- "supporting": a verse quoted, explained or used to support a point.
- "mention": a passing reference, including references in parentheses such as "(see Romans 5:8)".

The references already recorded for this sermon are listed below. Return every one of them with exactly the same "reference" text, and its role. Also add any reference in the outline that the list misses (one in parentheses is a "mention"), with a one-sentence "context". Do not split a range that crosses chapters: "John 3:23-4:3" is one reference.

Return ONLY a JSON object, no other text:
{"scriptures": [{"reference": "John 3:16", "role": "supporting", "context": "How it is used"}]}

RECORDED REFERENCES:
{references}

SERMON OUTLINE:
{text}
"""


class EnhancedSermonIndexer:
   
    def __init__(self, settings: IndexerSettings):
        """
        Initialize the sermon indexer.
        
        Args:
            settings: IndexerSettings object containing configuration
        """
        self.settings = settings
        self.conn = None
        self.output_handler = OutputHandler(is_running_as_app=settings.is_running_as_app)
        self.client = None
        self.prompt_template = ""
        self._scripture_parser = None
        # Saved --reindex data put back on re-created rows this run
        self._restored_edits = 0
        self._restored_archived = 0
        # The sermons an index run starts with (_stored_by_name)
        self._by_name = {}
        if not settings.migrate_only:
            if not (settings.reparse_scripture or settings.rebuild_search or settings.apply_topics
                    or settings.reapply_layout):
                self.client = self._create_claude_client() if settings.enable_claude_integration else None
                self.prompt_template = settings.prompt_template or (
                    self._get_default_prompt_template() if settings.enable_claude_integration else ""
                )
            self._backup_database()

        self.layout = None
        self._marked = None    # markers mode's .library folders, read when first needed
        self._init_database()
        # Schema first: nothing may touch tables (or clear them) before this.
        # Raises MigrationError, leaving the database at its prior version.
        self.schema_versions = self._run_migrations()

        if settings.reparse_scripture or settings.propose_topics or settings.apply_topics:
            return
        # An upgrade can also store the library's layout (first-run setup)
        if settings.migrate_only and settings.library_layout is None:
            return

        # The folder layout, before anything is cleared or written: an invalid
        # one (given, or stored) stops the run here
        try:
            self.layout = (library_layout.validate(settings.library_layout) if settings.library_layout is not None
                           else library_layout.get_layout(self.conn))
        except library_layout.LayoutError:
            self.close()
            raise
        # A new layout for sermons indexed under another one would only reach
        # the documents that changed: those need --reapply-layout (or --reindex)
        if settings.library_layout is not None and not (settings.force_reindex or settings.reapply_layout):
            try:
                stored = library_layout.get_layout(self.conn)
            except library_layout.LayoutError:
                stored = None
            if self.layout != stored and self.conn.execute("SELECT EXISTS (SELECT 1 FROM sermons)").fetchone()[0]:
                self.close()
                raise LayoutConflict(
                    "This library already has sermons, indexed under another layout: apply the new layout "
                    "with reapplyLayout (--reapply-layout), which updates every sermon, or re-index")
        if settings.migrate_only:
            self._save_layout()
            return

        # Older databases (and databases indexed on another machine) store
        # absolute paths; rewrite them relative to the documents root. Also
        # before a --reindex clear, so the edits and archived flags it saves
        # are keyed by the relative paths the re-created rows will have. Not
        # before --reapply-layout, which changes what layout:diff showed and
        # nothing else (the next index run converts them).
        if not settings.reapply_layout:
            self._migrate_paths_to_relative()

        # Clear all data if force reindex is enabled
        if settings.force_reindex and not settings.rebuild_search and not settings.reanalyze \
                and not settings.reapply_layout:
            self._clear_database()
        
    def _get_default_prompt_template(self) -> str:
        """
        Load the default prompt template shipped with the app. Used when the
        caller (CLI, or an app without a saved template) supplies none.
        """
        script_dir = Path(__file__).resolve().parent
        candidates = [
            # Packaged app: resources/python/scripts/ -> resources/
            script_dir.parent.parent / "default_prompt_template.txt",
            # Development: src/Application/Indexer -> src/Application/App/electron/resources
            script_dir.parent / "App" / "electron" / "resources" / "default_prompt_template.txt",
        ]
        for candidate in candidates:
            if candidate.is_file():
                return candidate.read_text(encoding="utf-8")

        self.SendOutput("Default prompt template not found; using a minimal built-in prompt", level="warning")
        return (
            "Analyze this sermon and return only JSON with the keys: title, summary, "
            "category, themes (list of strings), scriptures (list of objects with "
            "reference, book, context, primary), preached (object with date as "
            "YYYY-MM-DD and location), additional_metadata (object).\n\n{text}"
        )

    def _create_claude_client(self):
        """
        Create the Anthropic client. The package is imported here rather than
        at module load so indexing without Claude works when it isn't installed.
        """
        try:
            import anthropic
        except ImportError:
            self.SendOutput(
                f"Claude integration is enabled but the 'anthropic' package is not installed "
                f"for {sys.executable}. Install the indexer's dependencies with "
                f"'pip install -r src/Application/requirements.txt', or turn off Claude integration.",
                level="error"
            )
            sys.exit(1)
        try:
            return anthropic.Anthropic()
        except Exception as e:
            # e.g. no API key configured
            self.SendOutput(f"Could not start Claude integration: {e}", level="error")
            sys.exit(1)

    def _init_database(self):
        """Initialize database connection."""
        self.conn = sqlite3.connect(Path(self.settings.db_path))
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.row_factory = sqlite3.Row

    # index_metadata key holding user data saved across a --reindex
    PRESERVED_KEY = "reindex_preserved"

    def _clear_database(self):
        """
        Clear all indexed data (keeps bible_books master data and the schema).

        The user's own data (edits in sermon_overrides and archived flags) is
        saved by document path in index_metadata, in the same transaction, and
        put back once the documents are indexed again (_restore_preserved).

        In a managed library, sermons whose document is there but not read by
        a run (waiting in the inbox, or left out until the user sorts it out)
        keep their rows: nothing would index them again.
        """
        cursor = self.conn.cursor()
        documents, not_indexed = library_layout.scan(self.settings.documents_dir, self.layout)
        # What is saved is found again by its document's path: follow those moved since the last run
        self._follow_moves(not_indexed, documents)
        self._follow_case_renames(documents)
        staying = self._sermons_not_read(documents)
        keep = f"({', '.join(str(sermon_id) for sermon_id in staying)})"
        
        self.SendOutput("Force reindex enabled: Clearing all existing data (your edits and archived sermons are kept)...")

        preserved = self._snapshot_user_data(staying)
        
        # Empty the full-text index first. It is external content (over
        # v_search_docs), so a plain DELETE would try to un-index rows from
        # values that are about to vanish.
        search_index.delete_all(self.conn)

        # Delete all data from tables (in correct order to respect foreign keys)
        cursor.execute(f"DELETE FROM sermon_text WHERE sermon_id NOT IN {keep}")
        # (scripture_refs are re-derived from the new analysis)
        cursor.execute(f"DELETE FROM scripture_refs WHERE sermon_id NOT IN {keep}")
        # The topic vocabulary (topics, groups, aliases, rejected names) stays;
        # each sermon's topics are derived again as it is re-analysed
        for table in ("sermon_topics", "sermon_raw_themes", "topic_suggestions", "sermon_overrides"):
            cursor.execute(f"DELETE FROM {table} WHERE sermon_id NOT IN {keep}")
        cursor.execute(f"DELETE FROM sermons WHERE id NOT IN {keep}")
        cursor.execute("DELETE FROM series WHERE id NOT IN (SELECT series_id FROM sermons WHERE series_id IS NOT NULL)")
        for sermon_id in staying:
            search_index.fts_add(self.conn, sermon_id)
        # (keeps the record that a curated topic vocabulary is in use, the
        # location merges the user dismissed and the library's folder layout;
        # locations themselves aren't tied to sermons and stay; the app's
        # file_operation:<computer> keys say which of its file moves were
        # finished, which another computer may still need to know)
        cursor.execute("DELETE FROM index_metadata WHERE key NOT IN (?, ?, ?) AND key NOT LIKE 'file!_operation:%' ESCAPE '!'",
                       (topics.APPLIED_KEY, LOCATION_MERGES_DISMISSED_KEY, library_layout.METADATA_KEY))
        
        # Reset autoincrement counters
        cursor.execute("DELETE FROM sqlite_sequence WHERE name IN ('series', 'sermons')")

        if preserved["overrides"] or preserved["archived"] or preserved["topics"]:
            cursor.execute(
                "INSERT INTO index_metadata (key, value) VALUES (?, ?)",
                (self.PRESERVED_KEY, json.dumps(preserved)),
            )
        
        self.conn.commit()
        self.SendOutput(
            f"Database cleared successfully; saved {len(preserved['overrides'])} edit(s), "
            f"{len(preserved['topics'])} sermon(s)' topics and "
            f"{len(preserved['archived'])} archived flag(s) to restore",
            level="trace",
        )

    def _load_preserved(self) -> Optional[Dict]:
        """User data saved by a --reindex that hasn't been fully restored yet."""
        row = self.conn.execute(
            "SELECT value FROM index_metadata WHERE key = ?", (self.PRESERVED_KEY,)
        ).fetchone()
        if not row:
            return None
        # Entries saved by an older indexer may be keyed by absolute paths
        preserved = json.loads(row[0])
        key = self._relative_key
        return {
            "overrides": [dict(o, filepath=key(o["filepath"])) for o in preserved["overrides"]],
            "archived": [key(f) for f in preserved["archived"]],
            # (saved by an indexer from before topics: none)
            "topics": [dict(t, filepath=key(t["filepath"])) for t in preserved.get("topics", [])],
        }

    def _snapshot_user_data(self, staying: Iterable[int] = ()) -> Dict:
        """
        The user's edits and archived flags, keyed by document path. Includes
        anything still waiting from an earlier, interrupted --reindex (the
        current rows win), but nothing of the sermons whose rows are staying.
        """
        paths = dict(self.conn.execute("SELECT id, filepath FROM sermons").fetchall())
        staying_paths = {self._relative_key(paths[sermon_id]) for sermon_id in staying}
        leftover = self._load_preserved() or {"overrides": [], "archived": [], "topics": []}
        key = self._relative_key

        overrides = {}
        for o in leftover["overrides"]:
            o = dict(o, filepath=key(o["filepath"]))
            overrides[(o["filepath"], o["field"])] = o
        for filepath, field, value, updated_at in self.conn.execute("""
            SELECT s.filepath, o.field, o.value, o.updated_at
            FROM sermon_overrides o JOIN sermons s ON s.id = o.sermon_id
        """):
            filepath = key(filepath)
            overrides[(filepath, field)] = {
                "filepath": filepath, "field": field, "value": value, "updated_at": updated_at,
            }

        archived = {key(f) for f in leftover["archived"]}
        archived.update(key(r[0]) for r in self.conn.execute("SELECT filepath FROM sermons WHERE archived = 1"))

        user_topics = {t["filepath"]: t for t in leftover["topics"]}
        for t in topics.snapshot_user_topics(self.conn, key):
            user_topics[t["filepath"]] = t

        return {"overrides": [o for o in overrides.values() if o["filepath"] not in staying_paths],
                "archived": sorted(archived - staying_paths),
                "topics": [t for t in user_topics.values() if t["filepath"] not in staying_paths]}

    def _relative_key(self, filepath: str) -> str:
        """
        A stored document path as the relative path a re-created row gets.

        Normally already relative (the path migration runs first); this also
        covers rows it had to leave alone and data saved by an older run.
        """
        from path_migration import to_relative_path

        root = Path(self.settings.documents_dir)
        return to_relative_path(filepath, root.name, str(root)) or filepath

    def _save_preserved(self, preserved: Dict) -> None:
        """Store what's still waiting to be restored (no commit)."""
        if preserved["overrides"] or preserved["archived"] or preserved.get("topics"):
            self.conn.execute(
                "INSERT OR REPLACE INTO index_metadata (key, value) VALUES (?, ?)",
                (self.PRESERVED_KEY, json.dumps(preserved)),
            )
        else:
            self.conn.execute("DELETE FROM index_metadata WHERE key = ?", (self.PRESERVED_KEY,))

    def _restore_for_new_row(self, relative_path: str, sermon_id: int) -> None:
        """
        Put back user data saved by --reindex for a document whose row has
        just been (re)created, in the same transaction (no commit).

        This is the only point where saved data is applied in full: the row
        is brand new, so nothing the user has done since the snapshot can be
        overwritten, and once its transaction commits the row never exists
        without its edits and archived flag, even if the run is interrupted.
        """
        preserved = self._load_preserved()
        if not preserved:
            return
        mine = [o for o in preserved["overrides"] if o["filepath"] == relative_path]
        archived = relative_path in preserved["archived"]
        my_topics = next((t for t in preserved["topics"] if t["filepath"] == relative_path), None)
        if not mine and not archived and my_topics is None:
            return
        if my_topics is not None:
            topics.set_user_topics(self.conn, sermon_id, my_topics["names"])
        for item in mine:
            self.conn.execute("""
                INSERT INTO sermon_overrides (sermon_id, field, value, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(sermon_id, field) DO NOTHING
            """, (sermon_id, item["field"], item["value"], item["updated_at"]))
        if archived:
            self.conn.execute("UPDATE sermons SET archived = 1 WHERE id = ?", (sermon_id,))
        self._save_preserved({
            "overrides": [o for o in preserved["overrides"] if o["filepath"] != relative_path],
            "archived": [f for f in preserved["archived"] if f != relative_path],
            "topics": [t for t in preserved["topics"] if t["filepath"] != relative_path],
        })
        self._restored_edits += len(mine)
        self._restored_archived += int(archived)

    def _restore_preserved(self):
        """
        End of a run: settle user data saved by --reindex that wasn't put back
        as rows were re-created (_restore_for_new_row did that).

        - A document that no longer exists: its data is dropped.
        - A document with no row yet (e.g. its analysis failed): its data
          stays saved for a later run.
        - A row that exists but never had its data restored (only possible
          when an older indexer was interrupted mid --reindex): the row has
          been visible and editable since, so nothing the user did is
          overwritten. A saved edit is added only for a field with no edit
          now; a saved archived flag is not re-applied (the row's current
          state is the user's) and is reported instead.
        """
        restored_edits, restored_archived = self._restored_edits, self._restored_archived
        self._restored_edits = self._restored_archived = 0
        preserved = self._load_preserved()
        if not preserved:
            if restored_edits or restored_archived:
                self.SendOutput(f"Restored {restored_edits} edit(s) and {restored_archived} archived flag(s) "
                                f"after re-indexing")
            return

        cursor = self.conn.cursor()
        root = Path(self.settings.documents_dir)

        def sermon_id(filepath):
            row = cursor.execute("SELECT id FROM sermons WHERE filepath = ?", (filepath,)).fetchone()
            return row[0] if row else None

        dropped = 0
        not_rearchived = []
        kept = {"overrides": [], "archived": [], "topics": []}

        for item in preserved["overrides"]:
            row_id = sermon_id(item["filepath"])
            if row_id is not None:
                search_index.fts_remove(self.conn, row_id)
                added = cursor.execute("""
                    INSERT INTO sermon_overrides (sermon_id, field, value, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(sermon_id, field) DO NOTHING
                """, (row_id, item["field"], item["value"], item["updated_at"])).rowcount
                search_index.fts_add(self.conn, row_id)
                restored_edits += max(added, 0)
            elif (root / item["filepath"]).is_file():
                kept["overrides"].append(item)
            else:
                dropped += 1

        for item in preserved["topics"]:
            row_id = sermon_id(item["filepath"])
            if row_id is not None:
                # Only where the user hasn't chosen topics since
                if not topics.has_user_topics(self.conn, row_id):
                    search_index.fts_remove(self.conn, row_id)
                    topics.set_user_topics(self.conn, row_id, item["names"])
                    search_index.fts_add(self.conn, row_id)
            elif (root / item["filepath"]).is_file():
                kept["topics"].append(item)
            else:
                dropped += 1

        for filepath in preserved["archived"]:
            if sermon_id(filepath) is not None:
                not_rearchived.append(filepath)
            elif (root / filepath).is_file():
                kept["archived"].append(filepath)
            else:
                dropped += 1

        self._save_preserved(kept)
        self.conn.commit()

        self.SendOutput(f"Restored {restored_edits} edit(s) and {restored_archived} archived flag(s) after re-indexing")
        if not_rearchived:
            self.SendOutput(
                f"Not re-archived (re-created by an interrupted re-index, so possibly changed since; "
                f"archive again if needed): {', '.join(not_rearchived)}",
                level="warning",
            )
        if dropped:
            self.SendOutput(
                f"Dropped {dropped} saved edit(s)/archived flag(s) for documents that no longer exist",
                level="warning",
            )
        waiting = len(kept["overrides"]) + len(kept["archived"]) + len(kept["topics"])
        if waiting:
            self.SendOutput(
                f"{waiting} saved edit(s)/archived flag(s) are waiting for documents that weren't indexed "
                f"this run; they'll be restored when those documents are indexed",
                level="warning",
            )
    
    def _to_relative_path(self, target: Path) -> str:
        """
        Convert an absolute path into a path relative to the documents root.

        Stored with forward slashes regardless of platform, so an index built
        on one machine stays valid on another (see path_migration.py).
        """
        root = Path(self.settings.documents_dir)
        try:
            relative = target.relative_to(root)
        except ValueError:
            relative = Path(os.path.relpath(target, root))
        return relative.as_posix()

    def _get_or_create_series(self, relative_folder: str, series_name: str) -> int:
        """
        The id of the series kept for this folder (relative to the sermon
        folder, "/"), created with this name if there is none. An existing
        series keeps its name (--reapply-layout renames), but in a --reindex,
        where it is only there for sermons whose rows stayed.
        """
        cursor = self.conn.cursor()

        cursor.execute("SELECT id, name FROM series WHERE folder_path = ?", (relative_folder,))
        result = cursor.fetchone()

        if result:
            if self.settings.force_reindex and result[1] != series_name:
                self._rename_series(result[0], series_name, relative_folder)
            return result[0]

        # A folder renamed only in letter case is the same series
        if self.layout["mode"] == "managed":
            folder = self._document_path(relative_folder)
            for series_id, stored in cursor.execute("SELECT id, folder_path FROM series").fetchall():
                if library_layout.same_name(stored) == library_layout.same_name(relative_folder):
                    old = self._document_path(stored)
                    if old is not None and old.is_dir() and folder.is_dir() and old.samefile(folder):
                        self._rename_series(series_id, series_name, relative_folder)
                        return series_id

        # Create new series
        cursor.execute("""
            INSERT INTO series (name, folder_path, created_at)
            VALUES (?, ?, ?)
        """, (series_name, relative_folder, datetime.now().isoformat()))

        return cursor.lastrowid
    

    def _rename_series(self, series_id: int, name: str, folder_path: str) -> None:
        """Give a series another name and folder (no commit); the name is in its sermons' search-index entries."""
        members = [r[0] for r in self.conn.execute("SELECT id FROM sermons WHERE series_id = ?", (series_id,))]
        for sermon_id in members:
            search_index.fts_remove(self.conn, sermon_id)
        self.conn.execute("UPDATE series SET name = ?, folder_path = ? WHERE id = ?", (name, folder_path, series_id))
        for sermon_id in members:
            search_index.fts_add(self.conn, sermon_id)

    def _read_document(self, filepath: Path, level: str = "error") -> Optional[search_index.DocumentText]:
        """
        Read a sermon document's text (search_index.read_document): the body
        (paragraphs and tables, footer stripped), stored for search, and the
        footer, which goes to Claude after it. None if it can't be read.
        """
        try:
            return search_index.read_document(filepath)
        except Exception as e:
            self.SendOutput(f"Error extracting text from {filepath}: {e}", level=level)
            return None

    def _sermon_id(self, relative_path: str) -> Optional[int]:
        row = self.conn.execute("SELECT id FROM sermons WHERE filepath = ?", (relative_path,)).fetchone()
        return row[0] if row else None

    def _write_body(self, sermon_id: int, body: str) -> None:
        """Store a sermon's body text, keeping its full-text index entry in step (no commit)."""
        search_index.fts_remove(self.conn, sermon_id)
        search_index.store_body(self.conn, sermon_id, body)
        search_index.fts_add(self.conn, sermon_id)

    def _fill_missing_body(self, sermon_id: int, filepath: Path) -> Optional[bool]:
        """
        Store the body text of a sermon the run otherwise skips (unchanged or
        archived) when it has none yet, e.g. the first run after upgrading.
        An archived sermon's document isn't re-analysed when it changes, so
        its body is also refreshed when the file is newer than the body.
        Returns whether a body was stored, or None if the document couldn't
        be read.
        """
        extracted_at = search_index.body_extracted_at(self.conn, sermon_id)
        if extracted_at is not None:
            archived = self.conn.execute("SELECT archived FROM sermons WHERE id = ?", (sermon_id,)).fetchone()[0]
            if not archived or datetime.fromtimestamp(filepath.stat().st_mtime) <= extracted_at:
                return False
        document = self._read_document(filepath, level="warning")
        if document is None:
            return None
        try:
            self._write_body(sermon_id, document.body)
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        self.SendOutput("Stored body text for search", level="trace")
        return True

    def _rebuild_search_index(self) -> None:
        """Rebuild sermons_fts from v_search_docs and commit (every run ends with this)."""
        try:
            seconds = search_index.rebuild(self.conn)
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        self.SendOutput(f"Rebuilt the search index in {seconds * 1000:.0f} ms", level="trace")
    
    def _get_file_hash(self, filepath: Path) -> str:
        """Calculate MD5 hash of file."""
        hash_md5 = hashlib.md5()
        with open(filepath, "rb") as f:
            for chunk in iter(lambda: f.read(4096), b""):
                hash_md5.update(chunk)
        return hash_md5.hexdigest()
    
    def _ask_claude(self, prompt: str) -> Dict:
        """Send one prompt; return Claude's JSON object. Raises on any failure."""
        # No temperature: newer models reject sampling parameters with a 400.
        # max_tokens leaves room for thinking, which newer models do by default.
        message = self.client.messages.create(
            model=self.settings.claude_model,
            max_tokens=16000,
            messages=[{"role": "user", "content": prompt}]
        )

        if message.stop_reason == "refusal":
            raise ValueError("model declined to analyze this sermon")

        # Newer models may return a thinking block before the text
        response_text = next(
            (block.text for block in message.content if block.type == "text"), ""
        ).strip()

        # Clean up response
        if response_text.startswith("```"):
            lines = response_text.split('\n')
            response_text = '\n'.join(lines[1:-1])
        if response_text.startswith("```json"):
            response_text = response_text[7:]
        if response_text.endswith("```"):
            response_text = response_text[:-3]

        result = json.loads(response_text.strip())
        if not isinstance(result, dict):
            raise ValueError("expected a JSON object")
        return result

    @staticmethod
    def _clean_scriptures(items) -> List[Dict]:
        """Claude's scripture list with malformed items dropped and odd fields cleared."""
        items = [
            s for s in items or []
            if isinstance(s, dict) and isinstance(s.get('reference'), str) and s['reference'].strip()
        ]
        for s in items:
            for key in ('context', 'book', 'role'):
                if not isinstance(s.get(key), (str, type(None))):
                    s[key] = None
        return items

    def _analyze_sermon_with_claude(self, text: str, filename: str) -> Optional[Dict]:
        """Use Claude to analyze sermon content. Returns None if analysis failed."""
        # Use the loaded prompt template and substitute {text} with the actual sermon text
        # {topics} becomes the topic vocabulary (topics.render_prompt)
        prompt = topics.render_prompt(self.prompt_template, text, self.conn)

        try:
            analysis = self._ask_claude(prompt)
            # Drop malformed items rather than failing on them later
            for key in ('themes', 'topics', 'new_topic_suggestions'):
                value = analysis.get(key)
                if isinstance(value, str):
                    value = [value]
                analysis[key] = [t.strip() for t in value or [] if isinstance(t, str) and t.strip()]
            analysis['scriptures'] = self._clean_scriptures(analysis.get('scriptures'))
            preached = analysis.get('preached')
            if isinstance(preached, dict):
                for key in ('date', 'location'):
                    if not isinstance(preached.get(key), (str, type(None))):
                        preached[key] = None
            else:
                analysis['preached'] = {}
            for key in ('title', 'summary'):
                if not isinstance(analysis.get(key), (str, type(None))):
                    analysis[key] = ''
            # The reference beside the title is a scripture, not part of the title
            analysis['title'] = title_without_reference(analysis.get('title'), self.scripture_parser)
            if not isinstance(analysis.get('category'), (str, type(None))):
                analysis['category'] = None
            return analysis
            
        except Exception as e:
            self.SendOutput(f"Error analyzing sermon: {e}", level="error")
            return None

    def _citations_for(self, scriptures, body: Optional[str], filename: str):
        """
        Citations from Claude's scripture list (roles, or `primary` from an
        older prompt). With no main text among them, the reference written
        in the sermon's title/heading is promoted (promote_heading_reference).
        """
        citations = citations_from_analysis(scriptures)
        citations, promoted = promote_heading_reference(citations, body, self.scripture_parser)
        if promoted is not None:
            self.SendOutput(
                f'No main text was identified in {filename}; using "{promoted.raw}" from its heading',
                level="trace")
        return citations
    
    def _adopt_moved_document(self, filepath: Path, series_id: Optional[int],
                              series_order: Optional[int], resolution: Dict) -> Optional[int]:
        """
        A document the index doesn't know by its path may be one that was
        renamed or moved: the same content (hash) as exactly one sermon whose
        document is no longer at its recorded path. That sermon takes the new
        path, name and folder's series, and what the new path says (date,
        location, year and a title from the name, merged again with what its
        analysis said), keeping its id, analysis, edits, topics and archived
        flag (no commit). Returns its id, or None.

        A document that was renamed and also changed can't be matched safely;
        it is indexed as new and the old entry is reported as missing.
        """
        relative = self._to_relative_path(filepath)
        if self._sermon_id(relative) is not None:
            return None
        file_hash = self._get_file_hash(filepath)
        candidates = []
        for sermon_id, stored, stored_hash, metadata in self.conn.execute(
                "SELECT id, filepath, file_hash, additional_metadata FROM sermons WHERE filepath != ?", (relative,)):
            if file_hash not in moved_documents.stored_hashes(stored_hash, metadata):
                continue
            old = self._document_path(stored)
            if old is not None and not old.exists():
                candidates.append((sermon_id, stored))
        # Several with the same contents: the one of this name
        if len(candidates) > 1:
            name = library_layout.same_name(filepath.name)
            candidates = [c for c in candidates if library_layout.same_name(c[1].rpartition("/")[2]) == name]
        # Renamed only in letter case: the same file, whatever its contents
        renamed = self._case_renamed(self._by_name, relative, filepath)
        if renamed is not None:
            candidates = [renamed]
        if len(candidates) != 1:
            return None
        sermon_id, old = candidates[0]
        document_values, meta = self._stored_document_values(sermon_id)
        merged = library_layout.merge(resolution, document_values)
        # The series name and title are in the full-text index: out with the old entry, in with the new
        search_index.fts_remove(self.conn, sermon_id)
        self.conn.execute("""
            UPDATE sermons SET filepath = ?, filename = ?, series_id = ?, series_order = ?,
                title = ?, preached_date = ?, preached_location = ?, preached_year = ?, additional_metadata = ?
            WHERE id = ?""",
            (relative, filepath.name, series_id, series_order, merged["title"], merged["preached_date"],
             merged["preached_location"], merged["preached_year"],
             self._with_sources(meta, document_values, merged), sermon_id))
        search_index.fts_add(self.conn, sermon_id)
        self.SendOutput(f"Found {old} again as {relative} (renamed or moved): kept its analysis and your edits")
        return sermon_id

    def _missing_documents(self) -> List[Tuple[int, str, bool]]:
        """(id, stored path, archived) of every sermon whose document isn't at its recorded path."""
        missing = []
        for sermon_id, stored, archived in self.conn.execute(
                "SELECT id, filepath, IFNULL(archived, 0) FROM sermons ORDER BY filepath"):
            path = self._document_path(stored)
            if path is None or not path.is_file():
                missing.append((sermon_id, stored, bool(archived)))
        return missing

    def _sermon_exists(self, filepath: Path) -> Optional[int]:
        """Check if sermon exists and is unchanged, or is archived."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id, file_hash, archived, last_modified FROM sermons WHERE filepath = ?",
                       (self._to_relative_path(filepath),))
        result = cursor.fetchone()
        
        if result:
            sermon_id, stored_hash, archived, last_modified = result
            
            # Skip archived sermons regardless of hash
            if archived:
                return sermon_id

            # With Claude off, a file recorded without analysis keeps a stale
            # (or empty) hash so it's analysed later; skip it while its
            # modification time shows it unchanged since it was recorded.
            if (not self.settings.enable_claude_integration
                    and last_modified == datetime.fromtimestamp(filepath.stat().st_mtime).isoformat()):
                return sermon_id
            
            # Skip unchanged sermons
            current_hash = self._get_file_hash(filepath)
            if stored_hash == current_hash:
                return sermon_id
        
        return None
    
    def _backup_database(self):
        """Create a backup copy of the database with a standard name."""
        try:
            import shutil
            
            self.SendOutput(f"Creating database backup...")

            db_path = Path(self.settings.db_path)
            backup_path = db_path.parent / f"{db_path.stem}{db_path.suffix}.backup"
            
            if db_path.exists():
                shutil.copy2(db_path, backup_path)
                self.SendOutput(f"Database backed up to {backup_path.name}", level="trace")
            else:
                self.SendOutput(f"Database file does not exist yet, skipping backup", level="trace")
        except Exception as e:
            self.SendOutput(f"Warning: Could not create database backup: {e}", level="warning")
    
    def SendOutput(self, message: str, output_type: str = "log", level: str = "info"):
        """Wrapper to send output using instance output handler."""
        self.output_handler.send(message, output_type, level)

    def _run_migrations(self) -> Tuple[int, int]:
        """Apply pending schema migrations; returns (from_version, to_version)."""
        try:
            return run_migrations(
                self.conn,
                self.settings.db_path,
                output=lambda message, level="info": self.SendOutput(message, level=level)
            )
        except MigrationError:
            self.close()
            raise

    def _migrate_paths_to_relative(self):
        """Convert any absolute paths left in the database to relative paths."""
        try:
            from path_migration import migrate_paths

            migrate_paths(
                self.conn,
                self.settings.documents_dir,
                output=lambda message, level="trace": self.SendOutput(message, level=level)
            )
        except Exception as e:
            self.SendOutput(f"Warning: Could not migrate stored paths: {e}", level="warning")
    
    def _stored_document_values(self, sermon_id: Optional[int]) -> Tuple[Dict, Dict]:
        """
        What the document (Claude's analysis) said about a stored sermon, as
        ({"date", "location", "title"}, its additional_metadata object):
        library_layout.stored_document_values over its row.
        """
        if sermon_id is None:
            return {"date": None, "location": None, "title": None}, {}
        row = self.conn.execute(
            "SELECT title, preached_date, preached_location, additional_metadata FROM sermons WHERE id = ?",
            (sermon_id,)).fetchone()
        return library_layout.stored_document_values(*row)

    @staticmethod
    def _with_sources(meta: Dict, document_values: Dict, merged: Dict) -> str:
        """additional_metadata as JSON, with Claude's own date and location and where each value came from."""
        meta = dict(meta)
        meta["preached_document"] = {"date": document_values.get("date"), "location": document_values.get("location")}
        meta["preached_source"] = merged["source"]
        return json.dumps(meta)

    def _write_document(self, filepath: Path, series_id: Optional[int], series_order: Optional[int],
                        document: search_index.DocumentText, analysis: Optional[Dict],
                        resolution: Dict) -> Tuple[int, bool]:
        """
        Upsert one document: its sermons row, and (with an analysis) its
        topics and scripture citations; its body text; and its
        search-index entry. No commit. Returns (sermon_id, whether the row is new).

        Date, location, year and title merge what the file system says
        (resolution, library_layout.resolve) with what the document says
        (library_layout.merge): the file system wins, Claude fills the gaps.
        Without an analysis (Claude off) the document's values are those
        stored from an earlier analysis, the summary, topics and scriptures
        are left as they are, and no hash is recorded, so the file counts as
        changed and is analysed once Claude integration is on.
        """
        cursor = self.conn.cursor()
        relative_path = self._to_relative_path(filepath)
        # The sermon's search-index entry is removed (with its current
        # values) before they change, and re-added after
        existing_id = self._sermon_id(relative_path)
        if existing_id is not None:
            search_index.fts_remove(self.conn, existing_id)
        document_hash = self._get_file_hash(filepath)
        file_values = (
            filepath.name,
            relative_path,
            document_hash if analysis is not None else '',
            datetime.fromtimestamp(filepath.stat().st_mtime).isoformat(),
            datetime.now().isoformat(),
            series_id,
            series_order,
        )

        # What the document says: this analysis, or (Claude off) what an
        # earlier one said
        if analysis is None:
            document_values, meta = self._stored_document_values(existing_id)
        else:
            preached_data = analysis.get('preached') or {}
            document_values = {"date": preached_data.get('date'), "location": preached_data.get('location'),
                               "title": analysis.get('title') or None}
            metadata = analysis.get('additional_metadata')
            meta = dict(metadata) if isinstance(metadata, dict) else {}
        meta["document_hash"] = document_hash
        merged = library_layout.merge(resolution, document_values)
        path_values = (merged["title"], merged["preached_date"], merged["preached_location"],
                       merged["preached_year"], self._with_sources(meta, document_values, merged))
        if merged["preached_date"] or merged["preached_location"]:
            self.SendOutput(f"Preached: {merged['preached_date'] or merged['preached_year'] or 'no date'}"
                            + (f" at {merged['preached_location']}" if merged["preached_location"] else "")
                            + f" (date from the {merged['source']['date'] or '-'}, location from the "
                            + f"{merged['source']['location'] or '-'})", level="trace")

        # Upsert keyed on filepath: an existing sermon keeps its id, its
        # archived flag and (unless re-analysed) its topics and scriptures.
        if analysis is None:
            cursor.execute("""
                INSERT INTO sermons
                (filename, filepath, file_hash, last_modified, indexed_at, series_id, series_order,
                 title, preached_date, preached_location, preached_year, additional_metadata, summary)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')
                ON CONFLICT(filepath) DO UPDATE SET
                    filename = excluded.filename,
                    last_modified = excluded.last_modified,
                    indexed_at = excluded.indexed_at,
                    series_id = excluded.series_id,
                    series_order = excluded.series_order,
                    title = excluded.title,
                    preached_date = excluded.preached_date,
                    preached_location = excluded.preached_location,
                    preached_year = excluded.preached_year,
                    additional_metadata = excluded.additional_metadata
            """, file_values + path_values)
            sermon_id = self._sermon_id(relative_path)
        else:
            cursor.execute("""
                INSERT INTO sermons
                (filename, filepath, file_hash, last_modified, indexed_at, series_id, series_order,
                 title, preached_date, preached_location, preached_year, additional_metadata, summary)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(filepath) DO UPDATE SET
                    filename = excluded.filename,
                    file_hash = excluded.file_hash,
                    last_modified = excluded.last_modified,
                    indexed_at = excluded.indexed_at,
                    series_id = excluded.series_id,
                    series_order = excluded.series_order,
                    title = excluded.title,
                    summary = excluded.summary,
                    preached_date = excluded.preached_date,
                    preached_location = excluded.preached_location,
                    preached_year = excluded.preached_year,
                    additional_metadata = excluded.additional_metadata
            """, file_values + path_values + (analysis.get('summary', ''),))

            # lastrowid isn't reliable after an upsert that updated; look the id up
            sermon_id = self._sermon_id(relative_path)

            # The sermon was re-analysed, so its topics and scripture
            # references are replaced (write_raw_terms and write_citations)

            # Topics: what Claude said is kept verbatim, then mapped onto the
            # vocabulary (unless the user chose this sermon's topics)
            topics.write_raw_terms(self.conn, sermon_id, analysis)
            topics.derive_sermon_topics(self.conn, sermon_id)
            queued = topics.queue_unmapped(self.conn, sermon_id)
            if queued:
                self.SendOutput(f"Queued for topic review: {', '.join(queued)}", level="trace")

            citations = self._citations_for(analysis.get('scriptures', []), document.body, filepath.name)
            written = write_citations(self.conn, self.scripture_parser, sermon_id, citations)
            for failure in written["failures"]:
                self.SendOutput(
                    f'Could not parse scripture reference "{failure.raw}" in {filepath.name}: '
                    f'{failure.error}; kept unparsed', level="warning")

            topic_count = self.conn.execute("SELECT COUNT(*) FROM sermon_topics WHERE sermon_id = ?", (sermon_id,)).fetchone()[0]
            self.SendOutput(f"Found {topic_count} topics, {len(citations)} scriptures", level="trace")

        if existing_id is None:
            # A re-created row gets back the user's edits/archived flag saved by --reindex
            self._restore_for_new_row(relative_path, sermon_id)
        search_index.store_body(self.conn, sermon_id, document.body)
        search_index.fts_add(self.conn, sermon_id)
        return sermon_id, existing_id is None

    def _progress(self, done: int, total: int, file: Optional[str] = None) -> None:
        """JSON-lines progress for the app: {"type": "progress", "done", "total", "file"}."""
        self.output_handler.event("progress", done=done, total=total, file=file)

    def index_documents(self) -> Dict:
        """
        Index all documents, respecting series structure.

        Emits a progress event per document (total = every document in every
        folder, counted first) and ends with a summary event; returns the
        summary's counts.

        With only_documents, the run reads just those and says nothing about
        the rest of the library: what is missing or left out, and when the
        library was last indexed, are for a run that looked at all of it.
        """
        root = Path(self.settings.documents_dir)
        self.SendOutput(f"Searching {root} directory for sermon files...")
        documents, not_indexed = library_layout.scan(root, self.layout)
        everything = documents
        only = self.settings.only_documents
        if only is not None:
            documents = [d for d in everything if d.relative in only]
            gone = sorted(set(only) - {d.relative for d in documents})
            if gone:
                self.SendOutput(f"Not among the library's sermons any more, so not read: {', '.join(gone)}",
                                level="warning")
        total = len(documents)
        self._by_name = self._stored_by_name()
        # Folder by folder, as collect() lists them
        folders = [(folder, list(docs)) for folder, docs in itertools.groupby(documents, key=lambda d: d.folder)]

        self.SendOutput(f"Found {len(folders)} folders to process ({total} documents)")
        series_ids = {}
        
        counts = {"new": 0, "updated": 0, "skipped": 0, "errors": 0, "empty": 0,
                  "bodies_filled": 0, "body_errors": 0, "moved": 0}
        done = 0
        self._progress(0, total)
        
        for folder, folder_documents in folders:
            series = folder_documents[0].resolution["series"]
            label = series["name"] if series else (self._to_relative_path(folder) if folder != root else root.name)
            self.SendOutput(f"{'='*15} Folder: {label} {'='*15}")

            fileCount = len(folder_documents)
            self.SendOutput(f"Found {fileCount} files in this folder", level="trace")
            
            for i, doc in enumerate(folder_documents, 1):
                filepath = doc.path
                resolution = doc.resolution
                for warning in resolution["warnings"]:
                    self.SendOutput(f"{doc.relative}: {LAYOUT_WARNINGS[warning]}", level="trace")
                series = resolution["series"]
                # Documents in no series (the sermon folder's own, or standalone) have no order
                series_id = None
                if series:
                    if series["folder"] not in series_ids:
                        series_ids[series["folder"]] = self._get_or_create_series(series["folder"], series["name"])
                    series_id = series_ids[series["folder"]]
                series_order = resolution["order"]
                self.SendOutput(f"Processing {filepath.name} ({i} of {fileCount})...")

                try:
                    # Check if already indexed and unchanged, or if archived.
                    # Those still get body text if they have none (archived
                    # sermons too: search can include them on request).
                    existing_id = self._sermon_exists(filepath)
                    if not existing_id:
                        # A renamed or moved document keeps its sermon
                        if self._adopt_moved_document(filepath, series_id, series_order, resolution):
                            self.conn.commit()
                            counts["moved"] += 1
                            # One renamed only in letter case can have changed too
                            existing_id = self._sermon_exists(filepath)
                    if existing_id:
                        self._note_document_hash(existing_id, filepath)
                        self.conn.commit()
                        filled = self._fill_missing_body(existing_id, filepath)
                        if filled:
                            counts["bodies_filled"] += 1
                        elif filled is None:
                            counts["body_errors"] += 1
                        counts["skipped"] += 1
                        continue
                
                    # Extract text
                    document = self._read_document(filepath)
                    text = document.prompt_text() if document else ""
                    if not text:
                        self.SendOutput(f"Warning: No text extracted", level="warning")
                        counts["empty"] += 1
                        continue
                
                    # Analyze with Claude. analysis stays None when Claude is off,
                    # in which case previously analysed fields are left as they are.
                    analysis = None
                    if self.settings.enable_claude_integration:  
                        self.SendOutput(f"Analyzing with Claude...", level="trace")
                        analysis = self._analyze_sermon_with_claude(text, filepath.name)
                        if analysis is None:
                            # Leave the row (and its hash) untouched so the file is
                            # retried next run; only its body text follows the document
                            row_id = self._sermon_id(self._to_relative_path(filepath))
                            if row_id is not None:
                                self._write_body(row_id, document.body)
                                self._note_document_hash(row_id, filepath, refresh=True)
                                self.conn.commit()
                            counts["errors"] += 1
                            continue
                    else:
                        self.SendOutput("Claude integration is off: recorded without analysis; it will be analysed once Claude is on", level="trace")

                    _, created = self._write_document(filepath, series_id, series_order, document, analysis,
                                                      resolution)
                    self.conn.commit()
                    counts["new" if created else "updated"] += 1
                except Exception as e:
                    # One bad document (locked file, odd Claude output) must not
                    # stop the run: undo its partial writes and move on
                    self.conn.rollback()
                    # A series created for this document was rolled back with it
                    series_ids.clear()
                    self.SendOutput(f"Error indexing {filepath.name}: {e}", level="error")
                    counts["errors"] += 1
                finally:
                    done += 1
                    self._progress(done, total, filepath.name)
        
        # Series whose names carry no numbers are put in date order
        self._order_series_by_date((d.resolution for d in documents), present={d.relative for d in everything})

        if only is not None:
            self.conn.commit()
            self._rebuild_search_index()
            summary = dict(counts, total=total, mode="only")
            self._send_summary(summary)
            return summary

        # Put back edits and archived flags saved by --reindex (this run's or
        # an interrupted earlier one's)
        self._restore_preserved()

        # Update metadata
        self.conn.execute("""
            INSERT OR REPLACE INTO index_metadata (key, value)
            VALUES ('last_updated', ?)
        """, (datetime.now().isoformat(),))
        
        self.conn.commit()

        # Rows were kept in step as they were written; the rebuild repairs
        # anything that drifted (it takes well under a second)
        self._rebuild_search_index()
        self._save_layout()
        
        # Print final statistics
        processed = counts["new"] + counts["updated"]
        self.SendOutput(f"{'='*15} INDEXING COMPLETE {'='*15}")
        self.SendOutput(f"Processed: {processed}  Skipped: {counts['skipped']}  Errors: {counts['errors']}")
        if counts["bodies_filled"]:
            self.SendOutput(f"Stored body text for {counts['bodies_filled']} already-indexed sermon(s)")
        if counts["moved"]:
            self.SendOutput(f"Found {counts['moved']} renamed or moved document(s) again under their new names")
        if counts["body_errors"]:
            self.SendOutput(
                f"Could not read {counts['body_errors']} already-indexed document(s) for their body text",
                level="warning")
        self._print_totals()

        # A sermon moved to where no run reads it isn't missing
        self._follow_moves(not_indexed)

        # Sermons whose document is gone (deleted, or renamed and changed):
        # the app shows them as missing and can delete them
        missing = self._missing_documents()
        if missing:
            names = [stored for _, stored, _ in missing]
            self.SendOutput(
                f"{len(missing)} sermon(s) have no document at their recorded path (moved, renamed or deleted); "
                f"open one in the app to delete it: " + ", ".join(names[:10]) + (" …" if len(names) > 10 else ""),
                level="warning")

        left_out = self._report_not_indexed(not_indexed + self._replaced_sermons(documents, not_indexed))

        summary = dict(counts, missing=len(missing), total=total, **left_out,
                       mode="reindex" if self.settings.force_reindex else "index")
        self._send_summary(summary)
        return summary

    def _follow_moves(self, not_indexed: List[Dict], documents: Iterable = ()) -> None:
        """
        Managed mode: a sermon whose document is gone from its place, while a
        document no run reads is the same one, was moved there: to the inbox
        to be filed again, into a folder where the user has to choose the
        sermon, outside the structure (not_indexed, as from scan()), or, when
        it is in none of those, among another sermon's extra files. Only its
        path changes, so nothing of it is lost before the document is in its
        place again. documents: ones a run does read, to follow too.

        The same document is one with the same contents; of several sermons
        or documents with those contents, the one with the same name. In the
        inbox also one that was edited there: most of its text is the same.
        """
        if self.layout["mode"] != "managed":
            return
        gone = [(sermon_id, stored, self._stored_hashes(sermon_id)) for sermon_id, stored, _ in self._missing_documents()]
        if not gone:
            return
        known = {r[0] for r in self.conn.execute("SELECT filepath FROM sermons")}
        root = Path(self.settings.documents_dir)
        inbox = library_layout.inbox_documents(root)
        paths = inbox + [d.path for d in documents]
        for entry in not_indexed:
            path = root / entry["path"]
            paths += sorted(p for p in path.iterdir() if p.is_file() and is_document_name(p.name)) if path.is_dir() else [path]
        listed = set(paths)
        extras = [path for path in library_layout.every_document(root) if path not in listed]
        found = {}
        waiting = []
        for some in (paths, extras):
            unknown = []
            for path in some:
                if self._to_relative_path(path) not in known:
                    try:
                        unknown.append((path, self._get_file_hash(path)))
                    except OSError as e:
                        self.SendOutput(f"Could not read {path.name}: {e}", level="warning")
            waiting += unknown
            found.update(moved_documents.pair_same(
                [(sermon_id, stored.rpartition("/")[2], hashes) for sermon_id, stored, hashes in gone
                 if sermon_id not in found],
                [(path, path.name, file_hash) for path, file_hash in unknown]))
        left = [sermon_id for sermon_id, _, _ in gone if sermon_id not in found]
        in_inbox = set(inbox)
        edited = [path for path, _ in waiting if path in in_inbox and path not in found.values()]
        if left and edited:
            bodies = {sermon_id: row[0] for sermon_id in left for row in self.conn.execute(
                "SELECT body FROM sermon_text WHERE sermon_id = ?", (sermon_id,))}
            texts = {}
            for path in edited:
                document = self._read_document(path, level="trace")
                if document is not None:
                    texts[path] = document.body
            found.update(moved_documents.pair_edited(bodies, texts))
        for sermon_id, old, _ in gone:
            if sermon_id in found:
                path = found[sermon_id]
                relative = self._to_relative_path(path)
                self.conn.execute("UPDATE sermons SET filepath = ?, filename = ? WHERE id = ?",
                                  (relative, path.name, sermon_id))
                self.SendOutput(f"Found {old} again as {relative}: kept its analysis and your edits")
        self.conn.commit()

    def _stored_hashes(self, sermon_id: int) -> Set[str]:
        """The contents a sermon's document was last seen with, and those that were analysed."""
        file_hash, metadata = self.conn.execute(
            "SELECT file_hash, additional_metadata FROM sermons WHERE id = ?", (sermon_id,)).fetchone()
        return moved_documents.stored_hashes(file_hash, metadata)

    def _note_document_hash(self, sermon_id: int, filepath: Path, refresh: bool = False) -> None:
        """
        Record what a sermon's document holds (additional_metadata
        document_hash) when its file_hash can't say: that is only of what
        Claude analysed. Without refresh, only when neither is known. No commit.
        """
        if not refresh and self._stored_hashes(sermon_id):
            return
        _, meta = self._stored_document_values(sermon_id)
        meta["document_hash"] = self._get_file_hash(filepath)
        self.conn.execute("UPDATE sermons SET additional_metadata = ? WHERE id = ?", (json.dumps(meta), sermon_id))

    def _stored_by_name(self) -> Dict[str, Tuple[int, str]]:
        """Every sermon's (id, stored path) by its path as compared (library_layout.same_name)."""
        return {library_layout.same_name(stored): (sermon_id, stored)
                for sermon_id, stored in self.conn.execute("SELECT id, filepath FROM sermons")}

    def _case_renamed(self, by_name: Dict[str, Tuple[int, str]], relative: str, path: Path) -> Optional[Tuple[int, str]]:
        """
        The sermon stored under this path in other letter case or accents,
        when that is the same file: its document (or a folder above it) was
        renamed so, and on macOS and Windows the old path still opens it.
        """
        sermon = by_name.get(library_layout.same_name(relative))
        if sermon is None or sermon[1] == relative:
            return None
        old = self._document_path(sermon[1])
        try:
            return sermon if old is not None and old.samefile(path) else None
        except OSError:
            return None

    def _follow_case_renames(self, documents: List) -> None:
        """Before a --reindex: sermons whose document was renamed only in case take its new path (no commit)."""
        by_name = self._stored_by_name()
        for document in documents:
            sermon = self._case_renamed(by_name, document.relative, document.path)
            if sermon is not None and self._sermon_id(document.relative) is None:
                self.conn.execute("UPDATE sermons SET filepath = ?, filename = ? WHERE id = ?",
                                  (document.relative, document.path.name, sermon[0]))

    def _sermons_not_read(self, documents: List) -> List[int]:
        """Managed mode: the ids of indexed sermons whose document is there, but isn't one a run reads."""
        if self.layout["mode"] != "managed":
            return []
        read = {d.relative for d in documents}
        ids = []
        for sermon_id, stored in self.conn.execute("SELECT id, filepath FROM sermons").fetchall():
            path = self._document_path(stored)
            if self._waiting_in_inbox(stored) or (stored not in read and path is not None and path.is_file()):
                ids.append(sermon_id)
        return ids

    def _replaced_sermons(self, documents: List, not_indexed: List[Dict]) -> List[Dict]:
        """
        Managed mode: indexed sermons whose document is still there but no
        longer the sermon of its folder (another document took the folder's
        name), as scan()'s entries. Not those scan() reports already.
        """
        if self.layout["mode"] != "managed":
            return []
        read = {d.relative for d in documents}
        reported = {entry["path"] for entry in not_indexed}
        replaced = []
        for (stored,) in self.conn.execute("SELECT filepath FROM sermons ORDER BY filepath"):
            if stored in read or stored in reported or stored.rpartition("/")[0] in reported:
                continue
            path = self._document_path(stored)
            if path is not None and path.is_file() and not self._waiting_in_inbox(stored):
                replaced.append({"path": stored, "reason": library_layout.REPLACED_SERMON})
        return replaced

    def _report_not_indexed(self, not_indexed: List[Dict]) -> Dict:
        """
        Say what a managed library holds that isn't indexed until the user
        sorts it out (library_layout.scan). Returns the summary's counts (none
        for another layout).
        """
        counts = {}
        if self.layout["mode"] != "managed":
            return counts
        for key, reason, text in (
                ("needsChoice", library_layout.CHOOSE_SERMON,
                 "folder(s) hold several documents and none has the folder's name, so which one is the sermon "
                 "isn't clear; give the sermon the folder's name"),
                ("outside", library_layout.OUTSIDE_STRUCTURE,
                 "document(s) are outside the library's folders and weren't indexed; move them to the Inbox"),
                ("replaced", library_layout.REPLACED_SERMON,
                 "sermon(s) are now an extra file of another sermon in the same folder and are no longer updated; "
                 "open one in the app to delete it")):
            paths = [entry["path"] for entry in not_indexed if entry["reason"] == reason]
            counts[key] = len(paths)
            if paths:
                self.SendOutput(f"{len(paths)} {text}: " + ", ".join(paths[:10]) + (" …" if len(paths) > 10 else ""),
                                level="warning")
        return counts

    def _order_series_by_date(self, resolutions: Iterable[Dict], commit: bool = True,
                              present: Optional[Set[str]] = None) -> int:
        """
        Levels mode: a series none of whose documents has a number in its name
        ("Part 2", "01_") is ordered by date (a year-only sermon after its
        year's dates), then by file name. Managed mode: every series is in
        date order (library_layout.managed_order); present, when given, is the
        documents that are there, and other sermons (their document gone)
        keep their order and don't affect the rest. Commits unless commit is False (then
        in the caller's transaction); returns the sermons whose order changed.
        """
        if self.layout["mode"] == "markers":
            return 0
        managed = self.layout["mode"] == "managed"
        order_members = library_layout.managed_order if managed else library_layout.date_ordered
        numbered = {}
        for resolution in resolutions:
            series = resolution["series"]
            if series:
                numbered[series["folder"]] = numbered.get(series["folder"], False) or resolution["order"] is not None
        changed = 0
        try:
            for folder, has_numbers in numbered.items():
                if has_numbers and not managed:
                    continue
                row = self.conn.execute("SELECT id FROM series WHERE folder_path = ?", (folder,)).fetchone()
                if row is None:
                    continue
                members = self.conn.execute(
                    "SELECT id, preached_date, preached_year, filename, series_order, filepath "
                    "FROM v_sermons WHERE series_id = ?",
                    (row[0],)).fetchall()
                if managed and present is not None:
                    members = [m for m in members if m[5] in present]
                order = order_members([(m[0], m[1], m[2], m[3]) for m in members])
                for sermon_id, _, _, _, current, _ in members:
                    if current != order[sermon_id]:
                        self.conn.execute("UPDATE sermons SET series_order = ? WHERE id = ?", (order[sermon_id], sermon_id))
                        changed += 1
            if commit:
                self.conn.commit()
        except Exception:
            if commit:
                self.conn.rollback()
            raise
        if changed:
            self.SendOutput(f"Put {changed} sermon(s) in date order in their series"
                            + ("" if managed else " (those with no part numbers)"), level="trace")
        return changed

    # ----- --reapply-layout

    REAPPLIED_FIELDS = ("series", "order", "date", "location", "year", "title")

    def reapply_layout(self) -> Dict:
        """
        Apply the layout again to every sermon, without Claude or reading any
        document: its series, order, date, location, year and file-name title
        are recomputed from its stored path and what its analysis said
        (preached_document). Series that are needed are created, renamed to
        the layout's name, and those left with no sermons removed. User edits
        (sermon_overrides), topics and archived flags are untouched. The
        database is backed up to <db>.pre-layout-<stamp>.backup first.
        Returns the summary.
        """
        backup = self._backup_before("layout")
        self.SendOutput(f"Backed up the database to {backup.name}" if backup else "No database to back up yet",
                        level="trace")
        fields = ("series_id", "series_order", "preached_date", "preached_location", "preached_year", "title")
        rows = self.conn.execute(
            f"SELECT id, filepath, {', '.join(fields)} FROM sermons ORDER BY id").fetchall()
        before = {r["id"]: tuple(r[f] for f in fields) for r in rows}
        total = len(rows)
        self.SendOutput(f"Applying the library layout ({self.layout['mode']}) to {total} sermon(s)...")
        self._progress(0, total)

        # A managed library's series are ordered by the documents a run reads
        present = ({d.relative for d in library_layout.collect(self.settings.documents_dir, self.layout)}
                   if self.layout["mode"] == "managed" else None)
        resolutions = []
        series_ids = {}
        renamed = outside = 0
        # One transaction: rows, series, order, search index and the stored
        # layout change together or not at all (a stop or an error leaves the
        # database as it was). The search index is rebuilt at the end, inside
        # it, so rows aren't removed and re-added one by one.
        try:
            occupied_before = {r[0] for r in self.conn.execute(
                "SELECT DISTINCT series_id FROM sermons WHERE series_id IS NOT NULL")}
            series_before = {r[0] for r in self.conn.execute("SELECT id FROM series")}
            for done, row in enumerate(rows, 1):
                resolution = self._resolve_stored(row["filepath"])
                if not resolution["indexed"]:
                    # Not in the library by this layout (e.g. a folder that isn't marked): left as it is
                    outside += 1
                    self._progress(done, total, row["filepath"])
                    continue
                resolutions.append(resolution)
                series = resolution["series"]
                series_id = None
                if series:
                    folder = series["folder"]
                    if folder not in series_ids:
                        existing = self.conn.execute(
                            "SELECT id, name FROM series WHERE folder_path = ?", (folder,)).fetchone()
                        if existing is not None and existing[1] != series["name"]:
                            self.conn.execute("UPDATE series SET name = ? WHERE id = ?", (series["name"], existing[0]))
                            renamed += 1
                        series_ids[folder] = self._get_or_create_series(folder, series["name"])
                    series_id = series_ids[folder]
                document_values, meta = self._stored_document_values(row["id"])
                merged = library_layout.merge(resolution, document_values)
                order = resolution["order"]
                if present is not None and row["filepath"] not in present and series_id == row["series_id"]:
                    order = row["series_order"]  # its document isn't read: it keeps its place
                after = (series_id, order, merged["preached_date"], merged["preached_location"],
                         merged["preached_year"], merged["title"])
                self.conn.execute(f"""
                    UPDATE sermons SET {', '.join(f + ' = ?' for f in fields)}, additional_metadata = ?
                    WHERE id = ?""", after + (self._with_sources(meta, document_values, merged), row["id"]))
                self._progress(done, total, row["filepath"])
            # Series left with no sermons go; those this run emptied are counted
            occupied = {r[0] for r in self.conn.execute(
                "SELECT DISTINCT series_id FROM sermons WHERE series_id IS NOT NULL")}
            emptied = [r[0] for r in self.conn.execute("SELECT id FROM series")
                       if r[0] not in occupied and r[0] in occupied_before]
            self.conn.execute(
                "DELETE FROM series WHERE id NOT IN (SELECT series_id FROM sermons WHERE series_id IS NOT NULL)")
            removed = len(emptied)
            # Created and then emptied within the run doesn't count either way
            remaining = {r[0] for r in self.conn.execute("SELECT id FROM series")}
            created = len(remaining - series_before)
            self._order_series_by_date(resolutions, commit=False, present=present)
            search_index.rebuild(self.conn)
            self._save_layout(commit=False)
            self.conn.commit()
        except BaseException:
            self.conn.rollback()
            raise

        changed = {name: 0 for name in self.REAPPLIED_FIELDS}
        sermons_changed = 0
        for r in self.conn.execute(f"SELECT id, {', '.join(fields)} FROM sermons"):
            now = tuple(r[f] for f in fields)
            # An empty value stored as NULL or "" is the same value
            differs = [name for name, a, b in zip(self.REAPPLIED_FIELDS, before[r["id"]], now)
                       if (None if a == "" else a) != (None if b == "" else b)]
            for name in differs:
                changed[name] += 1
            sermons_changed += bool(differs)
        summary = {"sermons": total, "changed": sermons_changed, "fields": changed, "seriesCreated": created,
                   "seriesRenamed": renamed, "seriesRemoved": removed, "notInLayout": outside,
                   "mode": "reapply-layout"}
        parts = [f"{n} {name}" for name, n in changed.items() if n]
        text = (f"Applied the library layout to {total} sermon(s): {sermons_changed} changed"
                + (f" ({', '.join(parts)})" if parts else "")
                + f"; series: {created} new, {renamed} renamed, {removed} removed")
        if outside:
            text += f"; {outside} not in the library by this layout (left as they were)"
        self.output_handler.send(text, output_type="reapply-layout", data=summary)
        return summary

    def _backup_before(self, what: str) -> Optional[Path]:
        """Copy the database to <db>.pre-<what>-<stamp>.backup beside it; None if there is none yet."""
        import shutil
        db_path = Path(self.settings.db_path)
        if not db_path.exists():
            return None
        backup = db_path.with_name(f"{db_path.name}.pre-{what}-{datetime.now().strftime('%Y%m%d-%H%M%S')}.backup")
        shutil.copy2(db_path, backup)
        return backup

    def _send_summary(self, summary: Dict) -> None:
        """The end-of-run summary event: {"type": "summary", "payload", "data"}."""
        parts = [f"{summary.get(key, 0)} {label}" for key, label in (
            ("new", "new"), ("updated", "updated"), ("skipped", "skipped"), ("errors", "error(s)"))]
        if summary.get("empty"):
            parts.append(f"{summary['empty']} without text")
        self.output_handler.send(
            "Summary: " + ", ".join(parts), output_type="summary",
            level="warning" if summary.get("errors") else "info", data=summary)

    def _print_totals(self) -> None:
        cursor = self.conn.cursor()
        cursor.execute("SELECT COUNT(*) FROM sermons")
        self.SendOutput(f"Total sermons: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM series")
        self.SendOutput(f"Total series: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM topics")
        self.SendOutput(f"Topics: {cursor.fetchone()[0]}")
        cursor.execute("SELECT COUNT(DISTINCT name) FROM topic_suggestions")
        pending = cursor.fetchone()[0]
        if pending:
            self.SendOutput(f"Topic names waiting for review (Settings > Topics): {pending}")
        
        cursor.execute("SELECT COUNT(*), COUNT(*) - COUNT(start_idx) FROM scripture_refs")
        refs, unparsed = cursor.fetchone()
        self.SendOutput(f"Scripture references: {refs} ({unparsed} unparsed)")

        cursor.execute("SELECT role, COUNT(*) FROM scripture_refs GROUP BY role ORDER BY role")
        roles = ", ".join(f"{role} {n}" for role, n in cursor.fetchall())
        if roles:
            self.SendOutput(f"Scripture roles: {roles}", level="trace")

        cursor.execute("SELECT COUNT(*) FROM sermon_text")
        self.SendOutput(f"Sermons with body text: {cursor.fetchone()[0]}")

    # ----- --reanalyze

    def _document_path(self, stored_path: str) -> Optional[Path]:
        """A stored (relative) document path under the sermon folder; None if it isn't relative."""
        if library_layout.ABSOLUTE_STORED.match(stored_path):
            return None
        return Path(self.settings.documents_dir).joinpath(*stored_path.split("/"))

    def reanalyze(self) -> Dict:
        """
        Call Claude again for every non-archived sermon (but those waiting in
        a managed library's inbox), whatever its file
        hash (one call each). With reanalyze_only == "scripture-roles", only
        the citations' roles are asked for (SCRIPTURE_ROLES_PROMPT) and only
        scripture_refs changes; otherwise it is a full re-analysis, as for a
        changed document. User edits and archived flags live in their own
        tables/columns and are untouched either way.
        """
        roles_only = self.settings.reanalyze_only == "scripture-roles"
        rows = self.conn.execute("""
            SELECT id, filepath, filename, series_id, series_order
            FROM sermons WHERE archived = 0 ORDER BY id
        """).fetchall()
        # A sermon waiting in the inbox is left as it is until it is filed
        rows = [row for row in rows if not self._waiting_in_inbox(row[1])]
        total = len(rows)
        what = "scripture roles" if roles_only else "full analysis"
        self.SendOutput(
            f"Re-analysing {total} sermon(s) with Claude ({what}): up to {total} API call(s), one per sermon")

        counts = {"updated": 0, "skipped": 0, "errors": 0, "calls": 0, "roles_changed": 0, "refs_added": 0}
        self._progress(0, total)
        for done, (sermon_id, stored_path, filename, series_id, series_order) in enumerate(rows, 1):
            self.SendOutput(f"Re-analysing {filename} ({done} of {total})...")
            try:
                if roles_only:
                    outcome = self._reanalyze_roles(sermon_id, stored_path, filename, counts)
                else:
                    outcome = self._reanalyze_full(stored_path, filename, series_id, series_order, counts)
                counts[outcome] += 1
            except Exception as e:
                self.conn.rollback()
                self.SendOutput(f"Error re-analysing {filename}: {e}", level="error")
                counts["errors"] += 1
            finally:
                self._progress(done, total, filename)

        # New dates can change the order of a managed library's series
        if not roles_only and self.layout["mode"] == "managed":
            documents = library_layout.collect(self.settings.documents_dir, self.layout)
            self._order_series_by_date((d.resolution for d in documents), present={d.relative for d in documents})

        # As at the end of indexing: put back any edits/archived flags still
        # waiting from an interrupted --reindex, and record the run
        self._restore_preserved()
        self.conn.execute("INSERT OR REPLACE INTO index_metadata (key, value) VALUES ('last_updated', ?)",
                          (datetime.now().isoformat(),))
        self.conn.commit()
        self._rebuild_search_index()
        self.SendOutput(f"{'='*15} RE-ANALYSIS COMPLETE {'='*15}")
        self.SendOutput(f"Updated: {counts['updated']}  Skipped: {counts['skipped']}  Errors: {counts['errors']}  "
                        f"Claude calls: {counts['calls']}")
        if roles_only:
            self.SendOutput(f"Scripture roles changed: {counts['roles_changed']}; "
                            f"references added: {counts['refs_added']}")
        self._print_totals()
        summary = dict(counts, new=0, total=total,
                       mode="reanalyze-scripture-roles" if roles_only else "reanalyze")
        self._send_summary(summary)
        return summary

    def _reanalyze_full(self, stored_path, filename, series_id, series_order, counts) -> str:
        path = self._document_path(stored_path)
        if path is None or not path.is_file():
            self.SendOutput(f"Document not found for {filename}; skipped", level="warning")
            return "skipped"
        document = self._read_document(path)
        text = document.prompt_text() if document else ""
        if not text:
            self.SendOutput(f"No text extracted from {filename}; skipped", level="warning")
            return "skipped"
        counts["calls"] += 1
        analysis = self._analyze_sermon_with_claude(text, filename)
        if analysis is None:
            return "errors"
        self._write_document(path, series_id, series_order, document, analysis, self._resolve_stored(stored_path))
        self.conn.commit()
        return "updated"

    def _reanalyze_roles(self, sermon_id, stored_path, filename, counts) -> str:
        row = self.conn.execute("SELECT body FROM sermon_text WHERE sermon_id = ?", (sermon_id,)).fetchone()
        body = row[0] if row else None
        if not body:
            path = self._document_path(stored_path)
            document = self._read_document(path, level="warning") if path is not None and path.is_file() else None
            body = document.body if document else None
        if not body:
            self.SendOutput(f"No body text for {filename} (document not found or empty); skipped", level="warning")
            return "skipped"

        existing = stored_citations(self.conn, sermon_id)
        listed = "\n".join(f"{i}. {c.raw}" for i, c in enumerate(existing, 1)) or "(none recorded)"
        prompt = SCRIPTURE_ROLES_PROMPT.replace("{references}", listed).replace("{text}", body)
        counts["calls"] += 1
        try:
            answer = self._ask_claude(prompt)
        except Exception as e:
            self.SendOutput(f"Error asking Claude for scripture roles: {e}", level="error")
            return "errors"
        returned = self._clean_scriptures(answer.get("scriptures"))
        citations, added = merge_roles(existing, returned, self.scripture_parser)
        citations, promoted = promote_heading_reference(citations, body, self.scripture_parser)
        if promoted is not None:
            self.SendOutput(f'No main text was identified; using "{promoted.raw}" from the heading', level="trace")
        # Stored citations come first, in order: compare final roles with stored ones
        changed = sum(new.role != old.role for new, old in zip(citations, existing))

        search_index.fts_remove(self.conn, sermon_id)
        written = write_citations(self.conn, self.scripture_parser, sermon_id, citations)
        search_index.fts_add(self.conn, sermon_id)
        self.conn.commit()

        for failure in written["failures"]:
            self.SendOutput(f'Could not parse scripture reference "{failure.raw}" in {filename}: '
                            f'{failure.error}; kept unparsed', level="warning")
        counts["roles_changed"] += changed
        counts["refs_added"] += added
        self.SendOutput(f"Roles: {', '.join(f'{c.raw} = {c.role}' for c in citations) or 'no references'}",
                        level="trace")
        return "updated"

    @property
    def scripture_parser(self):
        """Parser built from this database's bible_books / book_aliases (once)."""
        if self._scripture_parser is None:
            self._scripture_parser = parser_from_db(self.conn)
        return self._scripture_parser

    def reparse_scripture(self) -> Dict:
        """
        Rebuild scripture_refs from the raw references already stored in it
        (no Claude, no documents), in one transaction. Returns the counts.
        """
        self.SendOutput("Re-parsing stored scripture references...")
        try:
            result = reparse_all(self.conn, self.scripture_parser)
            # The index's scriptures column reads scripture_refs
            search_index.rebuild(self.conn)
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise
        for failure in result["failures"]:
            self.SendOutput(
                f'Could not parse scripture reference "{failure.raw}" (sermon {failure.sermon_id}): '
                f'{failure.error}; kept unparsed', level="warning")
        summary = {
            "sermons": result["sermons"],
            "citations": result["citations"],
            "refs": result["refs"],
            "failed": len(result["failures"]),
        }
        self.output_handler.send(
            f"Re-parsed {summary['citations']} scripture citation(s) in {summary['sermons']} sermon(s): "
            f"{summary['refs']} reference(s), {summary['failed']} could not be parsed",
            output_type="reparse", level="warning" if summary["failed"] else "info", data=summary,
        )
        return summary
    
    def rebuild_search(self) -> Dict:
        """
        Re-extract the body text of every sermon (archived ones too) from its
        document, then rebuild the full-text index. No Claude. A sermon whose
        document is missing or unreadable keeps the body text it has.
        Returns the counts.
        """
        root = Path(self.settings.documents_dir)
        rows = self.conn.execute("SELECT id, filepath, filename FROM sermons ORDER BY id").fetchall()
        self.SendOutput(f"Re-extracting body text for {len(rows)} sermon(s)...")

        extracted = missing = failed = 0
        self._progress(0, len(rows))
        for i, (sermon_id, stored_path, filename) in enumerate(rows, 1):
            try:
                path = Path(stored_path)
                if not path.is_absolute():
                    path = root.joinpath(*stored_path.split("/"))
                if not path.is_file():
                    missing += 1
                    self.SendOutput(f"Document not found for {filename}: {path}", level="warning")
                    continue
                self.SendOutput(f"Reading {filename} ({i} of {len(rows)})...", level="trace")
                document = self._read_document(path)
                if document is None:
                    failed += 1
                    continue
                try:
                    self._write_body(sermon_id, document.body)
                    self.conn.commit()
                except Exception:
                    self.conn.rollback()
                    raise
                extracted += 1
            finally:
                self._progress(i, len(rows), filename)

        try:
            seconds = search_index.rebuild(self.conn)
            self.conn.commit()
        except Exception:
            self.conn.rollback()
            raise

        summary = {
            "sermons": len(rows),
            "extracted": extracted,
            "missing": missing,
            "failed": failed,
            "rebuildMs": round(seconds * 1000),
        }
        self.output_handler.send(
            f"Rebuilt the search index: body text from {extracted} of {len(rows)} document(s) "
            f"({missing} not found, {failed} unreadable); index rebuilt in {summary['rebuildMs']} ms",
            output_type="rebuild-search", level="warning" if missing or failed else "info", data=summary,
        )
        return summary

    def propose_topics(self) -> Dict:
        """
        Ask Claude (one call) to consolidate every stored theme and category
        into a short grouped vocabulary; writes the proposal beside the
        database for review (topics.run_propose). Changes nothing else.
        """
        summary = topics.run_propose(
            self.conn, self.settings.db_path, self.client, self.settings.claude_model,
            lambda message, level="info": self.SendOutput(message, level=level))
        text = (f"Proposed {summary['topics']} topics in {summary['groups']} groups, mapping "
                f"{summary['termsMapped']} of {summary['terms']} terms. Review it in Settings > Topics.")
        self.output_handler.send(text, output_type="topics-proposal",
                                 level="warning" if summary["warnings"] else "info", data=summary)
        return summary

    def apply_topics(self) -> Dict:
        """
        Apply the proposal file beside the database: replaces the topic
        vocabulary and re-tags every sermon from its stored themes, no Claude
        (topics.run_apply; the database is backed up first).
        """
        summary = topics.run_apply(
            self.conn, self.settings.db_path,
            output=lambda message, level="info": self.SendOutput(message, level=level))
        self.output_handler.send(topics.describe_apply(summary), output_type="topics-apply",
                                 level="warning" if summary["warnings"] else "info", data=summary)
        return summary

    def _waiting_in_inbox(self, stored_path: str) -> bool:
        """
        Whether an indexed sermon's document is in a managed library's inbox:
        analysed before, and waiting to be filed. Runs leave its row alone.
        """
        return self.layout["mode"] == "managed" and library_layout.in_inbox(stored_path)

    def _resolve_stored(self, stored_path: str) -> Dict:
        """
        What the layout says about a stored document path (resolve()). In
        markers mode the .library folders are read from disk once per run. A
        path the layout doesn't take in gives nothing (all None).
        """
        marked = None
        if self.layout["mode"] == "markers":
            if self._marked is None:
                self._marked = library_layout.marked_folders(self.settings.documents_dir)
            marked = self._marked
        return library_layout.resolve_stored(stored_path, self.layout, marked)

    def _save_layout(self, commit: bool = True) -> None:
        """Store the layout this run was given (settings.library_layout), once the run has succeeded."""
        if self.settings.library_layout is None:
            return
        library_layout.set_layout(self.conn, self.layout)
        if commit:
            self.conn.commit()
        self.SendOutput(f"Saved the library layout ({self.layout['mode']})", level="trace")

    def close(self):
        """Close database connection."""
        if self.conn:
            self.conn.close()


def main():
    """Command-line interface supporting both argparse and JSON arguments."""
    import argparse
    import json

    # Check if first argument is JSON (from Electron) or standard CLI args
    options = None
    if len(sys.argv) > 1:
        try:
            # Try to parse as JSON
            options = json.loads(sys.argv[1])
        except (json.JSONDecodeError, ValueError):
            # Not JSON, use standard argparse
            pass
    
    if options is not None:
        # Called from Electron with JSON options
        documents_dir = options.get('sermonFolder', '')
        database = options.get('databaseLocation', 'sermon_index.db')
        force_reindex = options.get('reindex', False)
        migrate_only = bool(options.get('migrateOnly', False))
        reparse_scripture = bool(options.get('reparseScripture', False)) and not migrate_only
        rebuild_search = (bool(options.get('rebuildSearch', False))
                          and not migrate_only and not reparse_scripture)
        reanalyze = bool(options.get('reanalyze', False))
        reanalyze_only = options.get('reanalyzeOnly') or None
        propose_topics = bool(options.get('proposeTopics', False))
        apply_topics = bool(options.get('applyTopics', False))
        reapply = bool(options.get('reapplyLayout', False))
        api_key = options.get('anthropicApiKey', '')
        enable_claude = (options.get('enableClaudeIntegration', False)
                         and not migrate_only and not reparse_scripture and not rebuild_search
                         and not apply_topics and not reapply)

        problem = only_documents_error(options)
        topic_modes = [name for name, on in (("proposeTopics", propose_topics), ("applyTopics", apply_topics)) if on]
        if topic_modes and not problem:
            others = [name for name, on in (("migrateOnly", migrate_only), ("reparseScripture", options.get('reparseScripture')),
                                            ("rebuildSearch", options.get('rebuildSearch')), ("reindex", options.get('reindex')),
                                            ("reanalyze", reanalyze), ("reapplyLayout", reapply)) if on] + topic_modes[1:]
            if others:
                problem = f"{topic_modes[0]} can't be combined with {', '.join(others)}"
            elif propose_topics and not enable_claude:
                problem = "Proposing topics calls Claude: turn on Claude integration first"
        if problem:
            pass
        elif reapply and (others := [name for name, on in (
                ("migrateOnly", migrate_only), ("reparseScripture", options.get('reparseScripture')),
                ("rebuildSearch", options.get('rebuildSearch')), ("reindex", options.get('reindex')),
                ("reanalyze", reanalyze)) if on]):
            problem = f"reapplyLayout can't be combined with {', '.join(others)}"
        elif options.get('libraryLayout') is not None and (others := [name for name, on in (
                ("reparseScripture", options.get('reparseScripture')),
                ("rebuildSearch", options.get('rebuildSearch')), ("reanalyze", reanalyze)) if on]):
            problem = (f"libraryLayout is for an indexing run, migrateOnly or reapplyLayout, not {', '.join(others)}")
        elif options.get('createDatabase') and not migrate_only:
            problem = "createDatabase needs migrateOnly"
        elif reanalyze_only is not None and not reanalyze:
            problem = "reanalyzeOnly needs reanalyze"
        elif reanalyze:
            problem = reanalyze_only_error(reanalyze_only)
            others = [name for name, on in (("migrateOnly", migrate_only), ("reparseScripture", reparse_scripture),
                                            ("rebuildSearch", rebuild_search), ("reindex", options.get('reindex')))
                      if on]
            if problem is None and others:
                problem = f"reanalyze can't be combined with {', '.join(others)}"
            if problem is None and not enable_claude:
                problem = "Re-analysis calls Claude: turn on Claude integration first"
        if problem:
            OutputHandler(True).send(problem, level="error")
            sys.exit(1)
        prompt_template = options.get('promptTemplate', '')
        claude_model = options.get('claudeModel') or IndexerSettings.claude_model
        layout = options.get('libraryLayout')
        if layout is not None:
            try:
                layout = library_layout.validate(layout)
            except library_layout.LayoutError as e:
                OutputHandler(True).send(f"Invalid library layout: {e}", level="error")
                sys.exit(1)

        # Set Anthropic API key if provided
        if enable_claude and api_key:
            os.environ['ANTHROPIC_API_KEY'] = api_key

        if not documents_dir and not migrate_only and not reparse_scripture and not topic_modes:
            print("Error: sermonFolder is required in options")
            sys.exit(1)
        
        settings = IndexerSettings(
            documents_dir=documents_dir,
            db_path=database,
            is_running_as_app=True,
            enable_claude_integration=enable_claude,
            force_reindex=force_reindex and not rebuild_search,
            migrate_only=migrate_only,
            reparse_scripture=reparse_scripture,
            rebuild_search=rebuild_search,
            reanalyze=reanalyze,
            reanalyze_only=reanalyze_only,
            propose_topics=propose_topics,
            apply_topics=apply_topics,
            prompt_template=prompt_template,
            claude_model=claude_model,
            library_layout=layout,
            reapply_layout=reapply,
            create_database=bool(options.get('createDatabase')) and migrate_only,
            only_documents=options.get('onlyDocuments'),
        )
    else:
        # Standard CLI usage
        parser = argparse.ArgumentParser(description="Enhanced Sermon Indexer with Series Support")
        parser.add_argument("documents_dir", nargs="?", default="",
                           help="Root directory containing sermon documents "
                                "(optional with --migrate-only / --reparse-scripture)")
        parser.add_argument("--database", "-d", default="sermon_index.db",
                           help="SQLite database file (default: sermon_index.db)")
        parser.add_argument("--reindex", action="store_true",
                           help="Force reindex of all documents")
        parser.add_argument("--migrate-only", action="store_true",
                           help="Upgrade the database schema, then exit without indexing")
        parser.add_argument("--reparse-scripture", action="store_true",
                           help="Rebuild parsed scripture references from the stored raw references "
                                "(no Claude, no documents), then exit")
        parser.add_argument("--rebuild-search", action="store_true",
                           help="Re-extract every sermon's body text from its document and rebuild "
                                "the full-text search index (no Claude), then exit")
        parser.add_argument("--reanalyze", action="store_true",
                           help="Call Claude again for every non-archived sermon (one API call each), "
                                "ignoring file hashes; keeps your edits and archived flags. Implies --claude")
        parser.add_argument("--only", metavar="PART",
                           help="With --reanalyze: only re-analyse this part (scripture-roles)")
        parser.add_argument("--claude", action="store_true",
                           help="Enable Claude integration")
        parser.add_argument("--model", default=IndexerSettings.claude_model,
                           help=f"Claude model for sermon analysis (default: {IndexerSettings.claude_model})")
        parser.add_argument("--reapply-layout", action="store_true",
                           help="Apply the library layout again to every sermon (series, order, date, location, "
                                "year, title from the file name) without Claude, then exit; backs up first")
        parser.add_argument("--layout", metavar="FILE",
                           help="The library's folder layout for this "
                                "run instead of the stored one; stored when the run succeeds")

        args = parser.parse_args()
        modes = [flag for flag, on in (("--migrate-only", args.migrate_only),
                                       ("--reparse-scripture", args.reparse_scripture),
                                       ("--rebuild-search", args.rebuild_search),
                                       ("--reanalyze", args.reanalyze),
                                       ("--reapply-layout", args.reapply_layout)) if on]
        if len(modes) > 1:
            parser.error(f"{' and '.join(modes)} can't be combined")
        for flag, on in (("--rebuild-search", args.rebuild_search), ("--reanalyze", args.reanalyze),
                         ("--reapply-layout", args.reapply_layout)):
            if on and args.reindex:
                parser.error(f"{flag} and --reindex can't be combined")
        if args.only is not None and not args.reanalyze:
            parser.error("--only needs --reanalyze")
        if args.layout and modes and modes[0] not in ("--reapply-layout", "--migrate-only"):
            parser.error(f"--layout is for an indexing run, --migrate-only or --reapply-layout, not {modes[0]}")
        if args.reanalyze and reanalyze_only_error(args.only):
            parser.error(reanalyze_only_error(args.only))
        if not args.documents_dir and not args.migrate_only and not args.reparse_scripture:
            parser.error("documents_dir is required unless --migrate-only or --reparse-scripture is given")
        layout = None
        if args.layout:
            try:
                layout = library_layout.validate(json.loads(Path(args.layout).read_text(encoding="utf-8")))
            except (OSError, ValueError) as e:
                parser.error(f"--layout {args.layout}: {e}")
        
        settings = IndexerSettings(
            documents_dir=args.documents_dir,
            db_path=args.database,
            is_running_as_app=False,
            enable_claude_integration=((args.claude or args.reanalyze) and not args.migrate_only
                                       and not args.reparse_scripture and not args.rebuild_search
                                       and not args.reapply_layout),
            force_reindex=args.reindex,
            migrate_only=args.migrate_only,
            reparse_scripture=args.reparse_scripture,
            rebuild_search=args.rebuild_search,
            reanalyze=args.reanalyze,
            reanalyze_only=args.only,
            claude_model=args.model,
            library_layout=layout,
            reapply_layout=args.reapply_layout,
        )
    
    output = OutputHandler(settings.is_running_as_app)

    problem = sqlite_version_problem()
    if problem:
        output.send(problem, level="error")
        sys.exit(1)

    if settings.migrate_only or settings.reparse_scripture or settings.propose_topics or settings.apply_topics:
        # Upgrading a database that isn't there would silently create a new
        # one; first-run setup asks for that (createDatabase)
        if not Path(settings.db_path).is_file() and not (settings.migrate_only and settings.create_database):
            output.send(f"Database not found: {settings.db_path}", level="error")
            sys.exit(1)
    elif not Path(settings.documents_dir).is_dir():
        output.send(f"Sermon folder not found: {settings.documents_dir}", level="error")
        sys.exit(1)

    try:
        indexer = EnhancedSermonIndexer(settings)
    except MigrationError as e:
        output.send(f"Database upgrade failed: {e}", level="error")
        sys.exit(1)
    except LayoutConflict as e:
        output.send(str(e), level="error")
        sys.exit(1)
    except library_layout.LayoutError as e:
        output.send(f"The stored library layout can't be used: {e}", level="error")
        sys.exit(1)

    try:
        if settings.migrate_only:
            from_version, to_version = indexer.schema_versions
            if from_version == to_version:
                message = f"Database schema is up to date (version {to_version})"
            else:
                message = f"Database schema upgraded from version {from_version} to {to_version}"
            output.send(message, output_type="schema",
                        data={"from": from_version, "to": to_version})
        elif settings.reparse_scripture:
            indexer.reparse_scripture()
        elif settings.rebuild_search:
            indexer.rebuild_search()
        elif settings.reanalyze:
            indexer.reanalyze()
        elif settings.reapply_layout:
            indexer.reapply_layout()
        elif settings.propose_topics or settings.apply_topics:
            try:
                indexer.propose_topics() if settings.propose_topics else indexer.apply_topics()
            except topics.ProposalError as e:
                output.send(str(e), level="error")
                sys.exit(1)
            except Exception as e:
                # e.g. an API error: say what failed, not a traceback
                output.send(f"{'Proposing' if settings.propose_topics else 'Applying'} topics failed: {e}", level="error")
                sys.exit(1)
        else:
            indexer.index_documents()
    finally:
        indexer.close()


if __name__ == "__main__":
    main()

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
import re
import json
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass

# The embedded Windows Python (python._pth) doesn't put the script's folder on
# sys.path, so sibling modules (migrations, path_migration) wouldn't import.
_SCRIPT_DIR = str(Path(__file__).resolve().parent)
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

from migrations import MigrationError, run_migrations  # noqa: E402
from scripture_parser import normalize_alias  # noqa: E402
from scripture_refs import citations_from_analysis, parser_from_db, reparse_all, write_citations  # noqa: E402
import search_index  # noqa: E402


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
    prompt_template: str = ""
    claude_model: str = "claude-haiku-4-5"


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
        if not settings.migrate_only:
            if not settings.reparse_scripture and not settings.rebuild_search:
                self.client = self._create_claude_client() if settings.enable_claude_integration else None
                self.prompt_template = settings.prompt_template or (
                    self._get_default_prompt_template() if settings.enable_claude_integration else ""
                )
            self._backup_database()

        self._init_database()
        # Schema first: nothing may touch tables (or clear them) before this.
        # Raises MigrationError, leaving the database at its prior version.
        self.schema_versions = self._run_migrations()

        if settings.migrate_only or settings.reparse_scripture:
            return

        # Older databases (and databases indexed on another machine) store
        # absolute paths; rewrite them relative to the documents root. Also
        # before a --reindex clear, so the edits and archived flags it saves
        # are keyed by the relative paths the re-created rows will have.
        self._migrate_paths_to_relative()

        # Clear all data if force reindex is enabled
        if settings.force_reindex and not settings.rebuild_search:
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
        """
        cursor = self.conn.cursor()
        
        self.SendOutput("Force reindex enabled: Clearing all existing data (your edits and archived sermons are kept)...")

        preserved = self._snapshot_user_data()
        
        # Empty the full-text index first. It is external content (over
        # v_search_docs), so a plain DELETE would try to un-index rows from
        # values that are about to vanish.
        search_index.delete_all(self.conn)

        # Delete all data from tables (in correct order to respect foreign keys)
        cursor.execute("DELETE FROM sermon_text")
        cursor.execute("DELETE FROM sermon_scriptures")
        cursor.execute("DELETE FROM scripture_refs")  # re-derived from the new analysis
        cursor.execute("DELETE FROM sermon_categories")
        cursor.execute("DELETE FROM sermon_themes")
        cursor.execute("DELETE FROM sermon_overrides")
        cursor.execute("DELETE FROM sermons")
        cursor.execute("DELETE FROM series")
        cursor.execute("DELETE FROM scriptures")
        cursor.execute("DELETE FROM categories")
        cursor.execute("DELETE FROM themes")
        cursor.execute("DELETE FROM index_metadata")
        
        # Reset autoincrement counters
        cursor.execute("DELETE FROM sqlite_sequence WHERE name IN ('series', 'sermons', 'themes', 'categories', 'scriptures')")

        if preserved["overrides"] or preserved["archived"]:
            cursor.execute(
                "INSERT INTO index_metadata (key, value) VALUES (?, ?)",
                (self.PRESERVED_KEY, json.dumps(preserved)),
            )
        
        self.conn.commit()
        self.SendOutput(
            f"Database cleared successfully; saved {len(preserved['overrides'])} edit(s) and "
            f"{len(preserved['archived'])} archived flag(s) to restore",
            level="trace",
        )

    def _load_preserved(self) -> Optional[Dict]:
        """User data saved by a --reindex that hasn't been fully restored yet."""
        row = self.conn.execute(
            "SELECT value FROM index_metadata WHERE key = ?", (self.PRESERVED_KEY,)
        ).fetchone()
        return json.loads(row[0]) if row else None

    def _snapshot_user_data(self) -> Dict:
        """
        The user's edits and archived flags, keyed by document path. Includes
        anything still waiting from an earlier, interrupted --reindex (the
        current rows win).
        """
        leftover = self._load_preserved() or {"overrides": [], "archived": []}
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

        return {"overrides": list(overrides.values()), "archived": sorted(archived)}

    def _relative_key(self, filepath: str) -> str:
        """
        A stored document path as the relative path a re-created row gets.

        Normally already relative (the path migration runs first); this also
        covers rows it had to leave alone and data saved by an older run.
        """
        from path_migration import to_relative_path

        root = Path(self.settings.documents_dir)
        return to_relative_path(filepath, root.name, str(root)) or filepath

    def _restore_preserved(self):
        """
        Put back user data saved by --reindex onto the re-created rows.

        Data for a document that no longer exists is dropped. Data for a
        document that exists but has no row yet (e.g. its analysis failed this
        run) stays saved and is restored by a later run.
        """
        preserved = self._load_preserved()
        if not preserved:
            return

        cursor = self.conn.cursor()
        root = Path(self.settings.documents_dir)

        def sermon_id(filepath):
            row = cursor.execute("SELECT id FROM sermons WHERE filepath = ?", (filepath,)).fetchone()
            return row[0] if row else None

        restored_edits = restored_archived = dropped = 0
        kept = {"overrides": [], "archived": []}

        for item in preserved["overrides"]:
            row_id = sermon_id(item["filepath"])
            if row_id is not None:
                search_index.fts_remove(self.conn, row_id)
                cursor.execute("""
                    INSERT INTO sermon_overrides (sermon_id, field, value, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(sermon_id, field) DO UPDATE SET
                        value = excluded.value, updated_at = excluded.updated_at
                """, (row_id, item["field"], item["value"], item["updated_at"]))
                search_index.fts_add(self.conn, row_id)
                restored_edits += 1
            elif (root / item["filepath"]).is_file():
                kept["overrides"].append(item)
            else:
                dropped += 1

        for filepath in preserved["archived"]:
            if sermon_id(filepath) is not None:
                cursor.execute("UPDATE sermons SET archived = 1 WHERE filepath = ?", (filepath,))
                restored_archived += 1
            elif (root / filepath).is_file():
                kept["archived"].append(filepath)
            else:
                dropped += 1

        if kept["overrides"] or kept["archived"]:
            cursor.execute(
                "INSERT OR REPLACE INTO index_metadata (key, value) VALUES (?, ?)",
                (self.PRESERVED_KEY, json.dumps(kept)),
            )
        else:
            cursor.execute("DELETE FROM index_metadata WHERE key = ?", (self.PRESERVED_KEY,))
        self.conn.commit()

        self.SendOutput(f"Restored {restored_edits} edit(s) and {restored_archived} archived flag(s) after re-indexing")
        if dropped:
            self.SendOutput(
                f"Dropped {dropped} saved edit(s)/archived flag(s) for documents that no longer exist",
                level="warning",
            )
        waiting = len(kept["overrides"]) + len(kept["archived"])
        if waiting:
            self.SendOutput(
                f"{waiting} saved edit(s)/archived flag(s) are waiting for documents that weren't indexed "
                f"this run; they'll be restored when those documents are indexed",
                level="warning",
            )
    
    def _find_sermon_folders(self) -> List[Tuple[Path, str]]:
        """
        Find all folders containing .library files (or the main documents directory)
        
        Returns:
            List of tuples: (folder_path, series_name)
        """
        sermon_folders = []

        self.SendOutput(f"Searching {Path(self.settings.documents_dir)} directory for sermon files...")
        
        # Always include the main documents directory
        main_path = Path(self.settings.documents_dir)
        sermon_folders.append((main_path, main_path.name))
        
        for root, dirs, files in os.walk(main_path):
            folder_path = Path(root)
            
            # Skip the main directory, it's already added
            if folder_path == main_path:
                continue
            
            # Check if this subfolder has a .library file
            scan_files = [f for f in files if f.endswith('.library')]
            
            if scan_files:
                # Build series name from relative path (parent folders + current folder)
                relative_path = folder_path.relative_to(main_path)
                series_name = ": ".join(relative_path.parts[-2:] if len(relative_path.parts) > 2 else relative_path.parts)
                sermon_folders.append((folder_path, series_name))
        
        return sermon_folders
    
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

    def _get_or_create_series(self, folder_path: Path, series_name: str) -> int:
        """Get series ID or create if doesn't exist."""
        cursor = self.conn.cursor()

        relative_folder = self._to_relative_path(folder_path)

        cursor.execute("SELECT id FROM series WHERE folder_path = ?", (relative_folder,))
        result = cursor.fetchone()

        if result:
            return result[0]

        # Create new series
        cursor.execute("""
            INSERT INTO series (name, folder_path, created_at)
            VALUES (?, ?, ?)
        """, (series_name, relative_folder, datetime.now().isoformat()))

        return cursor.lastrowid
    

    def _read_document(self, filepath: Path, level: str = "error") -> Optional[search_index.DocumentText]:
        """
        Read a Word document's text (search_index.read_docx): the body
        (paragraphs and tables, footer stripped), stored for search, and the
        footer, which goes to Claude after it. None if it can't be read.
        """
        try:
            return search_index.read_docx(filepath)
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
    
    def _analyze_sermon_with_claude(self, text: str, filename: str) -> Optional[Dict]:
        """Use Claude to analyze sermon content. Returns None if analysis failed."""
        # Use the loaded prompt template and substitute {text} with the actual sermon text
        prompt = self.prompt_template.replace('{text}', text)

        try:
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
            
            analysis = json.loads(response_text.strip())
            if not isinstance(analysis, dict):
                raise ValueError("expected a JSON object")
            # Drop malformed items rather than failing on them later
            analysis['themes'] = [t.strip() for t in analysis.get('themes') or [] if isinstance(t, str) and t.strip()]
            analysis['scriptures'] = [
                s for s in analysis.get('scriptures') or []
                if isinstance(s, dict) and isinstance(s.get('reference'), str) and s['reference'].strip()
            ]
            for s in analysis['scriptures']:
                for key in ('context', 'book'):
                    if not isinstance(s.get(key), (str, type(None))):
                        s[key] = None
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
            if not isinstance(analysis.get('category'), (str, type(None))):
                analysis['category'] = None
            return analysis
            
        except Exception as e:
            self.SendOutput(f"Error analyzing sermon: {e}", level="error")
            return None
    
    def _determine_series_order(self, filepath: Path, series_folder: Path) -> Optional[int]:
        """
        Determine the order of this sermon within its series.
        Looks for patterns like "Part 1", "Week 2", "01_", etc.
        """
        filename = filepath.stem  # Without extension
        
        # Pattern 1: "Part N" or "Part N:"
        match = re.search(r'part\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        # Pattern 2: "Week N" or "Session N"
        match = re.search(r'(?:week|session)\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        # Pattern 3: Leading number "01_", "02_", etc.
        match = re.match(r'^(\d+)', filename)
        if match:
            return int(match.group(1))
        
        # Pattern 4: "Message N"
        match = re.search(r'message\s*(\d+)', filename, re.IGNORECASE)
        if match:
            return int(match.group(1))
        
        return None
    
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
    
    def _resolve_book(self, book_name: str) -> Tuple[str, Optional[str]]:
        """
        Canonical name and testament for a book name or alias, via book_aliases.

        "Psalm" -> ("Psalms", "OT"), "1 Cor" -> ("1 Corinthians", "NT"). An
        unknown name is returned unchanged with testament None.
        """
        row = self.conn.execute(
            "SELECT b.book_name, b.testament FROM book_aliases a "
            "JOIN bible_books b ON b.id = a.book_id WHERE a.alias = ?",
            (normalize_alias(book_name),),
        ).fetchone()
        if row:
            return row[0], row[1]
        return book_name, None

    def _get_or_create_category(self, category_name: str) -> int:
        """Get category ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM categories WHERE category_name = ? COLLATE NOCASE", (category_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        cursor.execute("INSERT INTO categories (category_name) VALUES (?)", (category_name,))
        return cursor.lastrowid
    
    def _get_or_create_theme(self, theme_name: str) -> int:
        """Get theme ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM themes WHERE theme_name = ? COLLATE NOCASE", (theme_name,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        cursor.execute("INSERT INTO themes (theme_name) VALUES (?)", (theme_name,))
        return cursor.lastrowid
    
    def _get_or_create_scripture(self, reference: str, book: str) -> int:
        """Get scripture ID or create if doesn't exist."""
        cursor = self.conn.cursor()
        cursor.execute("SELECT id FROM scriptures WHERE reference = ?", (reference,))
        result = cursor.fetchone()
        
        if result:
            return result[0]
        
        # Parse reference - book is already provided, extract chapter and verses
        # Matches: "Genesis 1", "John 3:16", "1 Samuel 2:4-8", "Genesis 35-45", or just "1", "3:16", "8:28-30"
        pattern = r'^(?:(?:\d\s)?[A-Za-z\s]+?\s+)?(\d+)(?::(\d+)(?:-(\d+))?|-(\d+))?$'
        match = re.match(pattern, reference.strip())
        
        if match:
            chapter = int(match.group(1))
            
            # Check if this is a chapter range (group 4) or verse reference (group 2)
            if match.group(4):  # Chapter range like "35-45"
                verse_start = None
                verse_end = None
            elif match.group(2):  # Verse reference like "3:16" or "8:28-30"
                verse_start = int(match.group(2))
                verse_end = int(match.group(3)) if match.group(3) else verse_start
            else:  # Just chapter like "1"
                verse_start = None
                verse_end = None
        else:
            # If pattern doesn't match, set all to None
            chapter = None
            verse_start = None
            verse_end = None
        
        # Store the canonical book name ("Psalm" -> "Psalms") and its testament
        testament = None
        if book:
            book, testament = self._resolve_book(book)
        
        cursor.execute("""
            INSERT INTO scriptures (reference, book, chapter, verse_start, verse_end, testament)
            VALUES (?, ?, ?, ?, ?, ?)
        """, (reference, book, chapter, verse_start, verse_end, testament))
        
        return cursor.lastrowid
    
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
    
    def index_documents(self):
        """Index all documents, respecting series structure."""
        # Find all series folders
        sermon_folders = self._find_sermon_folders()
        
        self.SendOutput(f"Found {len(sermon_folders)} folders to process")
        
        total_processed = 0
        total_skipped = 0
        total_errors = 0
        total_bodies_filled = 0
        total_body_errors = 0
        
        cursor = self.conn.cursor()
        
        for sFolder, sName in sermon_folders:
            # self.SendOutput(f"")
            self.SendOutput(f"{'='*15} Folder: {sName} {'='*15}")

            # Skip series classification if this is the main documents directory
            processAsSeries = False
            series_id = None

            if sFolder != Path(self.settings.documents_dir):
                # Get or create series
                processAsSeries = True
                series_id = self._get_or_create_series(sFolder, sName)
            
            # Find all .docx files in this series folder
            docx_files = list(sFolder.glob("*.docx"))
            docx_files = [f for f in docx_files if not f.name.startswith("~$")]
            
            fileCount = len(docx_files)

            self.SendOutput(f"Found {fileCount} files in this folder", level="trace")
            
            for i, filepath in enumerate(docx_files, 1):
                # self.SendOutput(f"")
                self.SendOutput(f"Processing {filepath.name} ({i} of {fileCount})...")

                try:
                    # Check if already indexed and unchanged, or if archived.
                    # Those still get body text if they have none (archived
                    # sermons too: search can include them on request).
                    existing_id = self._sermon_exists(filepath)
                    if existing_id:
                        filled = self._fill_missing_body(existing_id, filepath)
                        if filled:
                            total_bodies_filled += 1
                        elif filled is None:
                            total_body_errors += 1
                        total_skipped += 1
                        continue
                
                    # Extract text
                    document = self._read_document(filepath)
                    text = document.prompt_text() if document else ""
                    if not text:
                        self.SendOutput(f"Warning: No text extracted", level="warning")
                        continue
                
                    # Determine series order
                    series_order = None
                    if processAsSeries:
                        series_order = self._determine_series_order(filepath, sFolder)
                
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
                                self.conn.commit()
                            total_errors += 1
                            continue
                    
                        # Extract preached date and location from Claude's analysis if available
                        preached_data = analysis.get('preached', {})
                        preached_date = preached_data.get('date') if isinstance(preached_data, dict) else None
                        preached_location = preached_data.get('location') if isinstance(preached_data, dict) else None
                    
                        if preached_date:
                            self.SendOutput(f"Preached: {preached_date}" + (f" at {preached_location}" if preached_location else ""), level="trace")
                    else:
                        self.SendOutput("Claude integration is off: recorded without analysis; it will be analysed once Claude is on", level="trace")

                    relative_path = self._to_relative_path(filepath)
                    # The sermon's search-index entry is removed (with its
                    # current values) before they change, and re-added after
                    existing_id = self._sermon_id(relative_path)
                    if existing_id is not None:
                        search_index.fts_remove(self.conn, existing_id)
                    file_values = (
                        filepath.name,
                        relative_path,
                        # Without analysis, record no hash: the file then counts as
                        # changed and is analysed once Claude integration is on.
                        self._get_file_hash(filepath) if analysis is not None else '',
                        datetime.fromtimestamp(filepath.stat().st_mtime).isoformat(),
                        datetime.now().isoformat(),
                        series_id,
                        series_order,
                    )

                    # Upsert keyed on filepath: an existing sermon keeps its id, its
                    # archived flag and (unless re-analysed) its themes/scriptures.
                    if analysis is None:
                        cursor.execute("""
                            INSERT INTO sermons
                            (filename, filepath, file_hash, last_modified, indexed_at, series_id, series_order,
                             title, summary)
                            VALUES (?, ?, ?, ?, ?, ?, ?, '', '')
                            ON CONFLICT(filepath) DO UPDATE SET
                                filename = excluded.filename,
                                last_modified = excluded.last_modified,
                                indexed_at = excluded.indexed_at,
                                series_id = excluded.series_id,
                                series_order = excluded.series_order
                        """, file_values)
                        sermon_id = self._sermon_id(relative_path)
                        search_index.store_body(self.conn, sermon_id, document.body)
                        search_index.fts_add(self.conn, sermon_id)
                        self.conn.commit()
                        total_processed += 1
                        continue

                    additional_metadata_json = json.dumps(analysis.get('additional_metadata', {})) if analysis.get('additional_metadata') else None
                
                    cursor.execute("""
                        INSERT INTO sermons 
                        (filename, filepath, file_hash, last_modified, indexed_at, series_id, series_order,
                         title, summary, preached_date, preached_location, additional_metadata)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                            additional_metadata = excluded.additional_metadata
                    """, file_values + (
                        analysis.get('title', ''),
                        analysis.get('summary', ''),
                        preached_date,
                        preached_location,
                        additional_metadata_json,
                    ))
                
                    # lastrowid isn't reliable after an upsert that updated; look the id up
                    cursor.execute("SELECT id FROM sermons WHERE filepath = ?", (relative_path,))
                    sermon_id = cursor.fetchone()[0]
                
                    # The sermon was re-analysed, so its relationships are replaced
                    cursor.execute("DELETE FROM sermon_themes WHERE sermon_id = ?", (sermon_id,))
                    cursor.execute("DELETE FROM sermon_categories WHERE sermon_id = ?", (sermon_id,))
                    cursor.execute("DELETE FROM sermon_scriptures WHERE sermon_id = ?", (sermon_id,))
                    # (scripture_refs rows are replaced by write_citations below)
                
                    # Add category
                    category = analysis.get('category')
                    if category:
                        category_id = self._get_or_create_category(category)
                        cursor.execute("""
                            INSERT INTO sermon_categories (sermon_id, category_id)
                            VALUES (?, ?)
                        """, (sermon_id, category_id))
                
                    # Add themes
                    for theme in analysis.get('themes', []):
                        theme_id = self._get_or_create_theme(theme)
                        cursor.execute("""
                            INSERT OR IGNORE INTO sermon_themes (sermon_id, theme_id)
                            VALUES (?, ?)
                        """, (sermon_id, theme_id))
                
                    # Add scriptures
                    for scripture in analysis.get('scriptures', []):
                        reference = scripture.get('reference', '')
                        context = scripture.get('context', '')
                        is_primary = scripture.get('primary', False)
                        book = scripture.get('book', '')
                    
                        scripture_id = self._get_or_create_scripture(reference, book)

                        cursor.execute("""
                            INSERT INTO sermon_scriptures (sermon_id, scripture_id, context, primary_scripture)
                            VALUES (?, ?, ?, ?)
                            ON CONFLICT(sermon_id, scripture_id) DO UPDATE SET
                                primary_scripture = MAX(primary_scripture, excluded.primary_scripture)
                        """, (sermon_id, scripture_id, context, bool(is_primary)))

                    # scripture_refs: the parsed references (the old tables
                    # above are still written for one release)
                    written = write_citations(
                        self.conn, self.scripture_parser, sermon_id,
                        citations_from_analysis(analysis.get('scriptures', [])),
                    )
                    for failure in written["failures"]:
                        self.SendOutput(
                            f'Could not parse scripture reference "{failure.raw}" in {filepath.name}: '
                            f'{failure.error}; kept unparsed', level="warning")

                    search_index.store_body(self.conn, sermon_id, document.body)
                    search_index.fts_add(self.conn, sermon_id)
                
                    self.conn.commit()
                
                    self.SendOutput(f"Found {len(analysis.get('themes', []))} themes, {len(analysis.get('scriptures', []))} scriptures", level="trace")
                    total_processed += 1
                except Exception as e:
                    # One bad document (locked file, odd Claude output) must not
                    # stop the run: undo its partial writes and move on
                    self.conn.rollback()
                    self.SendOutput(f"Error indexing {filepath.name}: {e}", level="error")
                    total_errors += 1
        
        # Put back edits and archived flags saved by --reindex (this run's or
        # an interrupted earlier one's)
        self._restore_preserved()

        # Update metadata
        cursor.execute("""
            INSERT OR REPLACE INTO index_metadata (key, value)
            VALUES ('last_updated', ?)
        """, (datetime.now().isoformat(),))
        
        self.conn.commit()

        # Rows were kept in step as they were written; the rebuild repairs
        # anything that drifted (it takes well under a second)
        self._rebuild_search_index()
        
        # Print final statistics
        # self.SendOutput(f"")
        self.SendOutput(f"{'='*15} INDEXING COMPLETE {'='*15}")
        self.SendOutput(f"Processed: {total_processed}  Skipped: {total_skipped}  Errors: {total_errors}")
        if total_bodies_filled:
            self.SendOutput(f"Stored body text for {total_bodies_filled} already-indexed sermon(s)")
        if total_body_errors:
            self.SendOutput(
                f"Could not read {total_body_errors} already-indexed document(s) for their body text",
                level="warning")
        
        cursor.execute("SELECT COUNT(*) FROM sermons")
        self.SendOutput(f"Total sermons: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM series")
        self.SendOutput(f"Total series: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM categories")
        self.SendOutput(f"Unique categories: {cursor.fetchone()[0]}")

        cursor.execute("SELECT COUNT(*) FROM themes")
        self.SendOutput(f"Unique themes: {cursor.fetchone()[0]}")
        
        cursor.execute("SELECT COUNT(*) FROM scriptures")
        self.SendOutput(f"Unique scriptures: {cursor.fetchone()[0]}")

        cursor.execute("SELECT COUNT(*), COUNT(*) - COUNT(start_idx) FROM scripture_refs")
        refs, unparsed = cursor.fetchone()
        self.SendOutput(f"Scripture references: {refs} ({unparsed} unparsed)")

        cursor.execute("SELECT COUNT(*) FROM sermon_text")
        self.SendOutput(f"Sermons with body text: {cursor.fetchone()[0]}")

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
        for i, (sermon_id, stored_path, filename) in enumerate(rows, 1):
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
        api_key = options.get('anthropicApiKey', '')
        enable_claude = (options.get('enableClaudeIntegration', False)
                         and not migrate_only and not reparse_scripture and not rebuild_search)
        prompt_template = options.get('promptTemplate', '')
        claude_model = options.get('claudeModel') or IndexerSettings.claude_model

        # Set Anthropic API key if provided
        if enable_claude and api_key:
            os.environ['ANTHROPIC_API_KEY'] = api_key

        if not documents_dir and not migrate_only and not reparse_scripture:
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
            prompt_template=prompt_template,
            claude_model=claude_model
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
        parser.add_argument("--claude", action="store_true",
                           help="Enable Claude integration")
        parser.add_argument("--model", default=IndexerSettings.claude_model,
                           help=f"Claude model for sermon analysis (default: {IndexerSettings.claude_model})")

        args = parser.parse_args()
        modes = [flag for flag, on in (("--migrate-only", args.migrate_only),
                                       ("--reparse-scripture", args.reparse_scripture),
                                       ("--rebuild-search", args.rebuild_search)) if on]
        if len(modes) > 1:
            parser.error(f"{' and '.join(modes)} can't be combined")
        if args.rebuild_search and args.reindex:
            parser.error("--rebuild-search and --reindex can't be combined")
        if not args.documents_dir and not args.migrate_only and not args.reparse_scripture:
            parser.error("documents_dir is required unless --migrate-only or --reparse-scripture is given")
        
        settings = IndexerSettings(
            documents_dir=args.documents_dir,
            db_path=args.database,
            is_running_as_app=False,
            enable_claude_integration=(args.claude and not args.migrate_only and not args.reparse_scripture
                                       and not args.rebuild_search),
            force_reindex=args.reindex,
            migrate_only=args.migrate_only,
            reparse_scripture=args.reparse_scripture,
            rebuild_search=args.rebuild_search,
            claude_model=args.model
        )
    
    output = OutputHandler(settings.is_running_as_app)

    if settings.migrate_only or settings.reparse_scripture:
        # Upgrading a database that isn't there would silently create a new one
        if not Path(settings.db_path).is_file():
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
        else:
            indexer.index_documents()
    finally:
        indexer.close()


if __name__ == "__main__":
    main()

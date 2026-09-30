#!/usr/bin/env python3
"""
Migrate absolute document paths in a sermon index to root-relative paths.

Paths in `sermons.filepath` and `series.folder_path` are stored relative to the
configured sermon folder, using forward slashes, so an index built on one
machine (or one operating system) stays valid on another.

Safe to run repeatedly: rows that are already relative are left untouched.
Rows whose old root cannot be identified are also left untouched and reported,
so a partial migration never loses information.

Usage:
    python path_migration.py <documents_dir> --database <sermon_index.db>
    python path_migration.py <documents_dir> -d <sermon_index.db> --dry-run
"""

import argparse
import re
import sqlite3
import sys
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

# Tables and columns holding a path to a document or folder under the sermon root.
# (table, column, kind) where kind is "file" or "dir" -- used to verify results.
PATH_COLUMNS: Tuple[Tuple[str, str, str], ...] = (
    ("sermons", "filepath", "file"),
    ("series", "folder_path", "dir"),
)

_WINDOWS_DRIVE = re.compile(r"^[A-Za-z]:/")


def normalize_separators(raw: str) -> str:
    """Convert Windows separators to POSIX so paths compare across platforms."""
    return raw.replace("\\", "/")


def is_absolute_path(path: str) -> bool:
    """True for POSIX absolute, Windows drive-absolute, and UNC paths.

    Expects a path that has already been through normalize_separators, which
    turns a UNC prefix (\\\\server\\share) into a leading double slash.
    """
    return path.startswith("/") or bool(_WINDOWS_DRIVE.match(path))


def to_relative_path(raw: str, root_name: str, configured_root: str) -> Optional[str]:
    """
    Convert one stored path into a root-relative POSIX path.

    Args:
        raw: The path as stored in the database.
        root_name: Folder name of the sermon root (e.g. "Sermon_Library").
        configured_root: Absolute path of the currently configured sermon root.

    Returns:
        The relative path, or None when the old root cannot be identified.
    """
    path = normalize_separators(raw).rstrip("/")
    if not path:
        return None

    # Already migrated.
    if not is_absolute_path(path):
        return path

    # Preferred: cut everything up to and including the root folder itself.
    # This is what lets a Windows-indexed database work on macOS, where the
    # absolute prefix differs entirely but the library folder name does not.
    parts = path.split("/")
    for i in range(len(parts) - 1, -1, -1):
        if parts[i].lower() == root_name.lower():
            return "/".join(parts[i + 1:]) or "."

    # Fallback: the root folder may since have been renamed, so match the
    # configured root as a literal prefix instead.
    root = normalize_separators(configured_root).rstrip("/")
    if root:
        if path.lower() == root.lower():
            return "."
        if path.lower().startswith(root.lower() + "/"):
            return path[len(root) + 1:]

    return None


def _exists_under_root(root: Path, relative: str, kind: str) -> bool:
    """Check that a migrated relative path still points at something real."""
    if relative == ".":
        return root.is_dir()
    target = root / relative
    return target.is_file() if kind == "file" else target.is_dir()


def _plan_table(
    conn: sqlite3.Connection,
    table: str,
    column: str,
    kind: str,
    root: Path,
) -> Dict:
    """
    Work out what a single table's rewrite would look like, without writing.

    Returns a dict with the rewrites to apply plus the rows that must be
    skipped (unresolved old root, or a relative path that would collide with
    another row and violate the UNIQUE constraint).
    """
    cursor = conn.cursor()
    cursor.execute(f"SELECT id, {column} FROM {table} ORDER BY id")
    rows = [(r[0], r[1]) for r in cursor.fetchall()]

    changes: List[Tuple[int, str, str]] = []   # (id, old, new)
    already_relative = 0
    unresolved: List[Tuple[int, str]] = []
    # Every value the table will hold, so collisions are caught before writing.
    claimed: Dict[str, int] = {}
    collisions: List[Tuple[int, str, str]] = []

    for row_id, raw in rows:
        if raw is None:
            continue

        new_value = to_relative_path(raw, root.name, str(root))

        if new_value is None:
            unresolved.append((row_id, raw))
            claimed.setdefault(raw, row_id)
            continue

        # Compare against the raw value, not its normalized form, so a
        # relative path still stored with backslashes gets rewritten too.
        if new_value == raw:
            already_relative += 1
            claimed.setdefault(new_value, row_id)
            continue

        owner = claimed.get(new_value)
        if owner is not None:
            collisions.append((row_id, raw, new_value))
            continue

        claimed[new_value] = row_id
        changes.append((row_id, raw, new_value))

    missing = [
        (row_id, new_value)
        for row_id, _old, new_value in changes
        if not _exists_under_root(root, new_value, kind)
    ]

    return {
        "table": table,
        "column": column,
        "total": len(rows),
        "changes": changes,
        "already_relative": already_relative,
        "unresolved": unresolved,
        "collisions": collisions,
        "missing": missing,
    }


def migrate_paths(
    conn: sqlite3.Connection,
    documents_dir: str,
    output: Optional[Callable[..., None]] = None,
    apply_changes: bool = True,
) -> Dict:
    """
    Rewrite stored absolute paths as paths relative to `documents_dir`.

    Args:
        conn: Open SQLite connection to the sermon index.
        documents_dir: The configured sermon root folder.
        output: Callback taking (message, level) for progress reporting.
        apply_changes: When False, report what would change but write nothing.

    Returns:
        A report dict with a per-table breakdown and a `migrated` total.
    """
    def report(message: str, level: str = "trace"):
        if output:
            output(message, level)

    root = Path(documents_dir)
    reports = [
        _plan_table(conn, table, column, kind, root)
        for table, column, kind in PATH_COLUMNS
    ]

    total_changes = sum(len(r["changes"]) for r in reports)

    if total_changes == 0:
        # Distinguish "nothing to do" from "nothing could be done".
        if any(r["unresolved"] for r in reports):
            for r in reports:
                for row_id, raw in r["unresolved"]:
                    report(
                        f"Could not determine the sermon root for "
                        f"{r['table']}.{r['column']} id={row_id}: {raw}",
                        "warning",
                    )
        else:
            report("Stored paths are already relative; no migration needed")
        return {"migrated": 0, "tables": reports, "applied": False}

    for r in reports:
        if not r["changes"]:
            continue
        report(
            f"{r['table']}.{r['column']}: converting {len(r['changes'])} of "
            f"{r['total']} paths to relative",
            "info",
        )
        for row_id, old, new in r["changes"][:3]:
            report(f"  e.g. {old}  ->  {new}", "trace")

        if r["missing"]:
            report(
                f"  {len(r['missing'])} converted path(s) do not currently "
                f"exist under {root} (archived or moved documents)",
                "warning",
            )
        for row_id, raw in r["unresolved"]:
            report(
                f"  skipped id={row_id}, sermon root not recognized: {raw}",
                "warning",
            )
        for row_id, raw, new in r["collisions"]:
            report(
                f"  skipped id={row_id}, relative path collides with an "
                f"existing row ({new}): {raw}",
                "warning",
            )

    if not apply_changes:
        report("Dry run: no changes written", "info")
        return {"migrated": total_changes, "tables": reports, "applied": False}

    try:
        cursor = conn.cursor()
        for r in reports:
            for row_id, _old, new in r["changes"]:
                cursor.execute(
                    f"UPDATE {r['table']} SET {r['column']} = ? WHERE id = ?",
                    (new, row_id),
                )
        cursor.execute(
            "INSERT OR REPLACE INTO index_metadata (key, value) VALUES ('path_format', 'relative')"
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise

    report(f"Migrated {total_changes} path(s) to relative form", "info")
    return {"migrated": total_changes, "tables": reports, "applied": True}


def main():
    parser = argparse.ArgumentParser(
        description="Convert absolute document paths in a sermon index to relative paths"
    )
    parser.add_argument("documents_dir", help="Root sermon folder the paths become relative to")
    parser.add_argument("--database", "-d", default="sermon_index.db",
                        help="SQLite database file (default: sermon_index.db)")
    parser.add_argument("--dry-run", action="store_true",
                        help="Report what would change without writing")
    parser.add_argument("--no-backup", action="store_true",
                        help="Skip the pre-migration backup copy")
    args = parser.parse_args()

    db_path = Path(args.database)
    if not db_path.exists():
        print(f"Error: database not found: {db_path}")
        sys.exit(1)

    root = Path(args.documents_dir)
    if not root.is_dir():
        print(f"Warning: sermon folder does not exist: {root}")
        print("Paths will still be rewritten, but cannot be verified against disk.")

    if not args.dry_run and not args.no_backup:
        import shutil
        backup = db_path.parent / f"{db_path.stem}{db_path.suffix}.premigration.backup"
        shutil.copy2(db_path, backup)
        print(f"Backed up database to {backup}")

    conn = sqlite3.connect(db_path)
    try:
        result = migrate_paths(
            conn,
            str(root),
            output=lambda message, level="info": print(message),
            apply_changes=not args.dry_run,
        )
    finally:
        conn.close()

    unresolved = sum(len(t["unresolved"]) for t in result["tables"])
    collisions = sum(len(t["collisions"]) for t in result["tables"])
    if unresolved or collisions:
        print(f"Finished with {unresolved} unresolved and {collisions} colliding row(s) left unchanged.")
        sys.exit(2)


if __name__ == "__main__":
    main()

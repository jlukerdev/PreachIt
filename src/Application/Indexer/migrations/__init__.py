"""
Numbered schema migrations for the sermon index database.

Each migration is a module in this package named ``m<NNNN>_<name>.py`` that
defines ``VERSION`` (an int, equal to NNNN) and ``up(conn)``. Versions start at
1 and are contiguous. Applied versions are recorded in ``schema_version``; the
database's version is ``MAX(version)`` (0 when the table is absent or empty).

Rules for writing a migration:
- ``up(conn)`` runs inside a transaction opened by the runner. Use
  ``conn.execute`` / ``conn.executemany`` only: never ``commit()``,
  ``rollback()`` or ``executescript()`` (which commits first), so a failure
  rolls back the whole migration.
- Never edit a migration that has shipped; add a new one instead.
- ``up(conn, report)`` may take a second argument: a callback
  ``report(message, level="info")`` for progress and warnings (e.g. data the
  migration could not convert). It is never None.

Databases created before this framework have no ``schema_version`` table. If
one already holds the original schema (a ``sermons`` table exists), it is
stamped as version 1 instead of running the baseline again.

The indexer runs ``run_migrations`` on startup (and ``--migrate-only`` runs
nothing else). The Electron app never migrates; it only reads the version.
"""

import importlib
import inspect
import pkgutil
import re
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Callable, List, NamedTuple, Optional, Sequence, Tuple, Union


class Migration(NamedTuple):
    version: int
    name: str
    up: Callable[[sqlite3.Connection], None]


class MigrationError(Exception):
    """A migration could not be applied; the database was left at its prior version."""


_MODULE_NAME = re.compile(r"^m(\d{4})_(\w+)$")

# Tables the original (pre-framework) indexer always created. A database that
# has `sermons` but no `schema_version` is one of these.
_LEGACY_MARKER_TABLE = "sermons"
_V1_TABLES = (
    "series", "sermons", "themes", "categories", "scriptures",
    "sermon_themes", "sermon_categories", "sermon_scriptures",
    "index_metadata", "bible_books", "sermons_fts",
)


def _discover() -> List[Migration]:
    """Load every ``mNNNN_*`` module in this package, ordered by version."""
    found = []
    for info in pkgutil.iter_modules(__path__):
        match = _MODULE_NAME.match(info.name)
        if not match:
            continue
        module = importlib.import_module(f"{__name__}.{info.name}")
        version = getattr(module, "VERSION", None)
        if version != int(match.group(1)):
            raise ImportError(
                f"Migration {info.name} declares VERSION={version!r}; "
                f"expected {int(match.group(1))}"
            )
        found.append(Migration(version, match.group(2), module.up))

    found.sort(key=lambda m: m.version)
    expected = list(range(1, len(found) + 1))
    if [m.version for m in found] != expected:
        raise ImportError(
            f"Migration versions must run 1..N without gaps; found {[m.version for m in found]}"
        )
    return found


MIGRATIONS: List[Migration] = _discover()
CURRENT_VERSION: int = MIGRATIONS[-1].version if MIGRATIONS else 0


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    row = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", (name,)
    ).fetchone()
    return row is not None


def _has_any_table(conn: sqlite3.Connection) -> bool:
    return conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' LIMIT 1"
    ).fetchone() is not None


def get_schema_version(conn: sqlite3.Connection) -> int:
    """The database's schema version: ``MAX(version)`` of ``schema_version``, or 0."""
    if not _table_exists(conn, "schema_version"):
        return 0
    row = conn.execute("SELECT MAX(version) FROM schema_version").fetchone()
    return row[0] or 0


def is_legacy_database(conn: sqlite3.Connection) -> bool:
    """True for a database built by the indexer before migrations existed."""
    return not _table_exists(conn, "schema_version") and _table_exists(conn, _LEGACY_MARKER_TABLE)


def backup_path_for(db_path: Union[str, Path], target_version: int) -> Path:
    """``<db>.pre-v<N>.backup`` alongside the database."""
    db_path = Path(db_path)
    return db_path.with_name(f"{db_path.name}.pre-v{target_version}.backup")


def _backup(conn: sqlite3.Connection, db_path: Union[str, Path], target_version: int) -> Path:
    """Copy the database with SQLite's backup API (consistent even while open)."""
    destination = backup_path_for(db_path, target_version)
    partial = destination.with_name(destination.name + ".partial")
    if partial.exists():
        partial.unlink()
    target = sqlite3.connect(str(partial))
    try:
        conn.backup(target)
    finally:
        target.close()
    try:
        # Keep the database's permissions: the backup holds the same private data
        shutil.copymode(str(db_path), str(partial))
    except OSError:
        pass
    partial.replace(destination)
    return destination


def _call_up(migration: Migration, conn: sqlite3.Connection, report: Callable[..., None]) -> None:
    """Run ``up(conn)`` or, when it takes a second argument, ``up(conn, report)``."""
    try:
        takes_report = len(inspect.signature(migration.up).parameters) >= 2
    except (TypeError, ValueError):
        takes_report = False
    if takes_report:
        migration.up(conn, report)
    else:
        migration.up(conn)


def _ensure_version_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
    """)


def _record(conn: sqlite3.Connection, version: int, name: str) -> None:
    conn.execute(
        "INSERT INTO schema_version (version, name, applied_at) VALUES (?, ?, ?)",
        (version, name, datetime.now().isoformat(timespec="seconds")),
    )


def _in_transaction(conn: sqlite3.Connection, work: Callable[[], None]) -> None:
    """Run ``work`` in one explicit transaction; roll back on any error."""
    conn.execute("BEGIN")
    try:
        work()
        conn.execute("COMMIT")
    except BaseException:
        # Some errors (e.g. disk full) make SQLite roll back on its own
        if conn.in_transaction:
            conn.execute("ROLLBACK")
        raise


def run_migrations(
    conn: sqlite3.Connection,
    db_path: Optional[Union[str, Path]] = None,
    output: Optional[Callable[..., None]] = None,
    migrations: Optional[Sequence[Migration]] = None,
) -> Tuple[int, int]:
    """
    Bring the database up to the newest schema version.

    Args:
        conn: Open connection with no transaction in progress.
        db_path: The database file, used for the pre-migration backup. When
            None (or ":memory:"), no backup is made.
        output: Callback taking (message, level) for progress reporting.
        migrations: Override the migration list (tests); defaults to MIGRATIONS.

    Returns:
        (from_version, to_version). Equal when nothing was pending.

    Raises:
        MigrationError: the database is newer than this code, the backup
            failed, or a migration failed. A failed migration is rolled back
            and not recorded; migrations applied before it stay applied.
    """
    def report(message: str, level: str = "info"):
        if output:
            output(message, level)

    migrations = list(MIGRATIONS if migrations is None else migrations)
    target = migrations[-1].version if migrations else 0

    if conn.in_transaction:
        raise MigrationError("Cannot migrate: the connection has a transaction in progress")

    legacy = is_legacy_database(conn)
    start = get_schema_version(conn)

    if start > target:
        raise MigrationError(
            f"Database schema is version {start}, newer than this indexer supports "
            f"(version {target}). Update the app before indexing this database."
        )

    pending = [m for m in migrations if m.version > start]
    if not pending:
        return start, start

    # Back up an existing database before changing it. A brand-new database
    # (no tables yet) has nothing to lose.
    if db_path is not None and str(db_path) != ":memory:" and _has_any_table(conn):
        try:
            backup = _backup(conn, db_path, target)
        except Exception as e:
            raise MigrationError(f"Could not back up the database before migrating: {e}") from e
        report(f"Backed up database to {backup.name} before migrating", "trace")

    report(f"Upgrading database schema from version {start} to {target}...")

    # The runner manages transactions explicitly; restore the caller's mode after.
    saved_isolation = conn.isolation_level
    conn.isolation_level = None
    current = start
    try:
        for migration in pending:
            stamp_only = legacy and migration.version == 1

            def apply(m=migration, stamp_only=stamp_only):
                _ensure_version_table(conn)
                if stamp_only:
                    # The original schema is already there; record it, don't rebuild it.
                    missing = [t for t in _V1_TABLES if not _table_exists(conn, t)]
                    if missing:
                        # Only possible for a database the old indexer never
                        # finished setting up; the baseline is all
                        # CREATE ... IF NOT EXISTS, so this adds what's missing
                        # and leaves existing tables and rows alone.
                        report(f"Existing database lacks {', '.join(missing)}; creating", "warning")
                        _call_up(m, conn, report)
                    _record(conn, m.version, f"{m.name} (existing database)")
                else:
                    _call_up(m, conn, report)
                    _record(conn, m.version, m.name)

            try:
                _in_transaction(conn, apply)
            except Exception as e:
                raise MigrationError(
                    f"Migration {migration.version} ({migration.name}) failed and was rolled back; "
                    f"the database remains at schema version {current}: {e}"
                ) from e

            current = migration.version
            if stamp_only:
                report("Recorded the existing database as schema version 1", "trace")
            else:
                report(f"Applied migration {migration.version}: {migration.name}", "trace")
    finally:
        conn.isolation_level = saved_isolation

    report(f"Database schema is now version {current}")
    return start, current


__all__ = [
    "CURRENT_VERSION",
    "MIGRATIONS",
    "Migration",
    "MigrationError",
    "backup_path_for",
    "get_schema_version",
    "is_legacy_database",
    "run_migrations",
]

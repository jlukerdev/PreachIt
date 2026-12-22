"""Sermon body text and the `sermons_fts` index (schema in migrations/m0005_search.py).

`sermons_fts` is an FTS5 external-content index over the `v_search_docs`
view, so it only changes when told to:
- before anything that feeds the view changes for a sermon (its sermons row,
  overrides, themes, categories, scripture_refs, sermon_text), call
  `fts_remove` (it reads the row's current values, which FTS5 needs to
  delete them), and `fts_add` after, in the same transaction;
- `delete_all` empties the index (never a plain DELETE on it);
- `rebuild` re-reads the whole view.
The indexer keeps rows in step as it writes and rebuilds at the end of every
run, so the index is right at each commit and any drift is repaired.
"""

import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Callable, Dict, List, NamedTuple, Optional, Union

FTS_COLUMNS = ("title", "summary", "topics", "scriptures", "application_points", "series", "body")
_COLUMNS = ", ".join(FTS_COLUMNS)


class DocumentText(NamedTuple):
    """Text read from one sermon document."""
    body: str               # paragraphs and table cell text in document order; no headers/footers
    footer: List[str]       # footer paragraphs of every section (non-empty)

    def prompt_text(self) -> str:
        """The text given to Claude: the body, then the footer (date/location) section."""
        text = self.body
        if self.footer:
            text += "\n\n--- FOOTER ---\n" + "\n".join(self.footer)
        return text


def _block_lines(container, lines: List[str], seen_cells: set) -> None:
    """Non-empty lines of a document or cell's paragraphs and tables, in order."""
    from docx.table import Table

    for block in container.iter_inner_content():
        if isinstance(block, Table):
            for row in block.rows:
                for cell in row.cells:
                    # A merged cell is returned once per grid position it
                    # spans. (Holding the element keeps lxml's proxy, so
                    # identity comparison is stable.)
                    if cell._tc in seen_cells:
                        continue
                    seen_cells.add(cell._tc)
                    _block_lines(cell, lines, seen_cells)
        else:
            text = block.text.strip()
            if text:
                lines.append(text)


def read_docx(path: Union[str, Path]) -> DocumentText:
    """Read a Word document's text. Raises on an unreadable file."""
    from docx import Document

    doc = Document(str(path))
    lines: List[str] = []
    _block_lines(doc, lines, set())
    footer = [
        p.text
        for section in doc.sections
        for p in section.footer.paragraphs
        if p.text.strip()
    ]
    return DocumentText("\n".join(lines), footer)


# A reader for every type in sermon_files.EXTENSIONS
READERS: Dict[str, Callable[[Union[str, Path]], DocumentText]] = {".docx": read_docx}


def read_document(path: Union[str, Path]) -> DocumentText:
    """
    Read a sermon document's text with its type's reader. Raises on an
    unreadable file or type. The extension counts in any case: a document
    indexed on Windows as "X.DOCX" is read elsewhere too.
    """
    extension = Path(path).suffix.lower()
    if extension not in READERS:
        raise ValueError(f"No reader for {extension or 'a file with no extension'}")
    return READERS[extension](path)


def store_body(conn: sqlite3.Connection, sermon_id: int, body: str) -> None:
    """Insert or replace a sermon's body text. Call between fts_remove and fts_add."""
    conn.execute("""
        INSERT INTO sermon_text (sermon_id, body, extracted_at) VALUES (?, ?, ?)
        ON CONFLICT(sermon_id) DO UPDATE SET body = excluded.body, extracted_at = excluded.extracted_at
    """, (sermon_id, body, datetime.now().isoformat()))


def body_extracted_at(conn: sqlite3.Connection, sermon_id: int) -> Optional[datetime]:
    """When a sermon's body text was stored, or None if it has none."""
    row = conn.execute("SELECT extracted_at FROM sermon_text WHERE sermon_id = ?", (sermon_id,)).fetchone()
    if row is None:
        return None
    try:
        return datetime.fromisoformat(row[0])
    except (TypeError, ValueError):
        return datetime.min


def fts_remove(conn: sqlite3.Connection, sermon_id: int) -> None:
    """Remove a sermon's index entry, using its current v_search_docs values. No-op for a new sermon."""
    conn.execute(f"""
        INSERT INTO sermons_fts (sermons_fts, rowid, {_COLUMNS})
        SELECT 'delete', id, {_COLUMNS} FROM v_search_docs WHERE id = ?
    """, (sermon_id,))


def fts_add(conn: sqlite3.Connection, sermon_id: int) -> None:
    """Index a sermon's current v_search_docs values."""
    conn.execute(f"""
        INSERT INTO sermons_fts (rowid, {_COLUMNS})
        SELECT id, {_COLUMNS} FROM v_search_docs WHERE id = ?
    """, (sermon_id,))


def delete_all(conn: sqlite3.Connection) -> None:
    """Empty the index (the external-content way)."""
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('delete-all')")


def rebuild(conn: sqlite3.Connection) -> float:
    """Rebuild the index from v_search_docs, in the caller's transaction. Returns seconds taken."""
    started = time.perf_counter()
    conn.execute("INSERT INTO sermons_fts (sermons_fts) VALUES ('rebuild')")
    return time.perf_counter() - started

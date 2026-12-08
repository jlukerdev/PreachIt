"""
How a sermon folder is organised, and what that says about each document.

A *layout* describes the folder structure (docs/library-layout-plan.md §1):

- ``markers`` mode is the original behaviour: series are the folders marked
  with a ``.library`` file, named from the last two parts of their path;
  documents directly in the sermon folder are indexed too.
- ``levels`` mode gives each folder level below the sermon folder a role
  (``location``, ``year``, ``series`` or ``group``), so series, location and
  year come from the folders; every Word document is indexed.

Either mode can also read a date and a title from the file name.

``resolve(relative_path, layout)`` works out one document; ``collect(root,
layout)`` lists the documents a run indexes. The app has the same rules in
src/Application/App/electron/src/main/library-layout.js (for its preview and
library-scan.js); tests/fixtures/layout_cases.json keeps the two in step, so
a change here needs the same change there.
"""

import calendar
import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple

# index_metadata key the layout is stored under
METADATA_KEY = "library_layout"

VERSION = 1
MODES = ("markers", "levels")
ROLES = ("location", "year", "series", "group")
UNIQUE_ROLES = ("location", "year", "series")
SERIES_NAMES = ("folder", "folderWithYear", "folderWithLocation")
DATE_ORDERS = ("YMD", "MDY", "DMY", "MD", "DM")

# The layout of a library that has none saved: today's behaviour
DEFAULT_LAYOUT = {
    "version": VERSION,
    "mode": "markers",
    "levels": [],
    "notSeries": [],
    "seriesName": "folder",
    "filename": {"date": None, "title": False},
}

# Warnings resolve() can give a document
YEAR_MISMATCH = "yearMismatch"            # the file name's year isn't its year folder's
YEAR_FOLDER_UNMATCHED = "yearFolderUnmatched"  # a year-level folder with no year in its name

# Two-digit years: below the pivot are 20xx, the rest 19xx
TWO_DIGIT_YEAR_PIVOT = 70


class LayoutError(ValueError):
    """A layout that can't be used; the message says why."""


# ---------------------------------------------------------------- validation

def validate(layout) -> Dict:
    """
    The layout with every key filled in, or LayoutError. Unknown keys and
    values are refused rather than ignored, so a typo can't silently change
    what is indexed.
    """
    if not isinstance(layout, dict):
        raise LayoutError("A layout must be an object")
    unknown = set(layout) - set(DEFAULT_LAYOUT)
    if unknown:
        raise LayoutError(f"Unknown layout key(s): {', '.join(sorted(unknown))}")
    if layout.get("version") != VERSION:
        raise LayoutError(f"Unsupported layout version {layout.get('version')!r} (expected {VERSION})")

    mode = layout.get("mode", DEFAULT_LAYOUT["mode"])
    if mode not in MODES:
        raise LayoutError(f"Unknown layout mode {mode!r}")

    levels = layout.get("levels", [])
    if not isinstance(levels, list):
        raise LayoutError("levels must be a list of folder roles")
    for role in levels:
        if role not in ROLES:
            raise LayoutError(f"Unknown folder role {role!r} (roles: {', '.join(ROLES)})")
    for role in UNIQUE_ROLES:
        if levels.count(role) > 1:
            raise LayoutError(f"Only one folder level can be {role!r}")

    not_series = layout.get("notSeries", [])
    if not isinstance(not_series, list) or not all(isinstance(p, str) for p in not_series):
        raise LayoutError("notSeries must be a list of folder paths")

    series_name = layout.get("seriesName", DEFAULT_LAYOUT["seriesName"])
    if series_name not in SERIES_NAMES:
        raise LayoutError(f"Unknown seriesName {series_name!r}")

    filename = layout.get("filename", {})
    if not isinstance(filename, dict):
        raise LayoutError("filename must be an object")
    unknown = set(filename) - set(DEFAULT_LAYOUT["filename"])
    if unknown:
        raise LayoutError(f"Unknown filename key(s): {', '.join(sorted(unknown))}")
    date = filename.get("date")
    if date is not None and date not in DATE_ORDERS:
        raise LayoutError(f"Unknown date order {date!r} (orders: {', '.join(DATE_ORDERS)})")
    title = filename.get("title", False)
    if not isinstance(title, bool):
        raise LayoutError("filename.title must be true or false")

    return {
        "version": VERSION,
        "mode": mode,
        "levels": list(levels),
        "notSeries": [_clean_folder(p) for p in not_series],
        "seriesName": series_name,
        "filename": {"date": date, "title": title},
    }


def _clean_folder(path: str) -> str:
    return path.replace("\\", "/").strip("/")


# ---------------------------------------------------------------- dates in file names

# A month name (group mn), not the start of a longer word ("Marriage")
_MONTH = (r"(?<![a-z])(?P<mn>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?"
          r"|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?![a-z])\.?")
_MONTHS = {name: i for i, name in enumerate(
    ("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
_ORDINAL = r"(?:st|nd|rd|th)?"

# Numeric patterns for each order. Groups are named y/m/d; a two-digit year is y2.
_NUMERIC = {
    "YMD": [
        r"(?<!\d)(?P<y>\d{4})(?P<s>[-._ ])(?P<m>\d{1,2})(?P=s)(?P<d>\d{1,2})(?!\d)",
        r"(?<!\d)(?P<y>\d{4})(?P<m>\d{2})(?P<d>\d{2})(?!\d)",
    ],
    "MDY": [
        r"(?<!\d)(?P<m>\d{1,2})(?P<s>[-._ ])(?P<d>\d{1,2})(?P=s)(?:(?P<y>\d{4})|(?P<y2>\d{2}))(?!\d)",
        r"(?<!\d)(?P<m>\d{2})(?P<d>\d{2})(?P<y>\d{4})(?!\d)",
    ],
    "DMY": [
        r"(?<!\d)(?P<d>\d{1,2})(?P<s>[-._ ])(?P<m>\d{1,2})(?P=s)(?:(?P<y>\d{4})|(?P<y2>\d{2}))(?!\d)",
        r"(?<!\d)(?P<d>\d{2})(?P<m>\d{2})(?P<y>\d{4})(?!\d)",
    ],
    # No year: not next to another separated number, so a full date isn't half-read
    "MD": [r"(?<!\d)(?<!\d[-._])(?P<m>\d{1,2})[-._](?P<d>\d{1,2})(?!\d)(?![-._]\d)"],
    "DM": [r"(?<!\d)(?<!\d[-._])(?P<d>\d{1,2})[-._](?P<m>\d{1,2})(?!\d)(?![-._]\d)"],
}

# Month names are unambiguous, so they are read whatever the order; the year is optional
_NAMED = [
    # March 4, 2019 · Mar 4 · Mar. 4th 2019
    _MONTH + r"[ ._-]*(?P<d>\d{1,2})" + _ORDINAL + r"(?![a-z\d])(?:,?[ ._-]*(?P<y>\d{4}))?(?!\d)",
    # 4 March 2019 · 4-Mar-2019 · 4th of March
    r"(?<!\d)(?P<d>\d{1,2})" + _ORDINAL + r"[ ._-]*(?:of[ ._-]+)?" + _MONTH
    + r"(?:,?[ ._-]*(?P<y>\d{4}))?(?!\d)",
    # 2019 March 4 · 2019-Sep-08
    r"(?<!\d)(?P<y>\d{4})[ ._-]+" + _MONTH + r"[ ._-]*(?P<d>\d{1,2})" + _ORDINAL + r"(?!\d)",
]

_COMPILED = {order: [re.compile(p, re.IGNORECASE) for p in _NUMERIC[order] + _NAMED] for order in DATE_ORDERS}


@dataclass
class DateMatch:
    start: int
    end: int
    year: Optional[int]     # None: the name has no year
    month: int
    day: int


def _valid(year: int, month: int, day: int) -> bool:
    return 1 <= month <= 12 and 1 <= day <= calendar.monthrange(year, month)[1]


def find_date(stem: str, order: Optional[str]) -> Optional[DateMatch]:
    """
    The first date in a file name (without its extension) for this date
    order, or None. A match with no year in the name is returned with year
    None (its month and day are checked against a leap year).
    """
    if order is None:
        return None
    found = []
    for pattern in _COMPILED[order]:
        for m in pattern.finditer(stem):
            groups = m.groupdict()
            if groups.get("mn"):
                month = _MONTHS[groups["mn"][:3].lower()]
            else:
                month = int(groups["m"])
            day = int(groups["d"])
            year = None
            if groups.get("y"):
                year = int(groups["y"])
                if not 1900 <= year <= 2100:
                    continue
            elif groups.get("y2"):
                yy = int(groups["y2"])
                year = (2000 if yy < TWO_DIGIT_YEAR_PIVOT else 1900) + yy
            if not _valid(year if year is not None else 2000, month, day):
                continue
            found.append(DateMatch(m.start(), m.end(), year, month, day))
    if not found:
        return None
    # The earliest in the name; at the same place, the longest
    return min(found, key=lambda d: (d.start, -(d.end - d.start)))


# ---------------------------------------------------------------- titles and order

_SEPARATORS = " \t-–—_.,;:"
_YEAR_IN_NAME = re.compile(r"(?<!\d)(19\d\d|20\d\d|2100)(?!\d)")
_LEADING_NUMBER = re.compile(r"^\s*(?:\d{1,3}\s*[-_.)]+|0\d{0,2}(?=\s))\s*")


def year_in_name(name: str) -> Optional[int]:
    """The first year (1900-2100) in a folder name: "2019", "2019-2020 season", "FY2021"."""
    m = _YEAR_IN_NAME.search(name)
    return int(m.group(1)) if m else None


def _without_date(stem: str, match: Optional[DateMatch], joiner: str) -> str:
    """The name with the date (and the separators and brackets around it) taken out."""
    if match is None:
        return stem
    start, end = match.start, match.end
    # "Romans 4 (2019-03-25)": the brackets go too
    left, right = stem[:start].rstrip(), stem[end:].lstrip()
    if left.endswith(("(", "[")) and right.startswith((")", "]")):
        left, right = left[:-1], right[1:]
    left, right = left.rstrip(_SEPARATORS), right.lstrip(_SEPARATORS)
    return joiner.join(part for part in (left, right) if part)


def title_from_name(stem: str, match: Optional[DateMatch]) -> Optional[str]:
    """
    A title from the file name: without the date, the separators around it
    and a leading order number ("01_", "1. "); underscores become spaces.
    "Part 3" and a book number ("1 Corinthians") are kept. None if nothing
    is left.
    """
    text = _without_date(stem, match, " - ")
    stripped = _LEADING_NUMBER.sub("", text, count=1)
    if stripped.strip(_SEPARATORS):
        text = stripped
    text = re.sub(r"\s+", " ", text.replace("_", " ")).strip(_SEPARATORS)
    return text or None


def order_from_name(stem: str) -> Optional[int]:
    """A document's place in its series from its name: "Part N", "Week N"/"Session N", "01_", "Message N"."""
    for pattern, anchored in ((r"part\s*(\d+)", False), (r"(?:week|session)\s*(\d+)", False),
                              (r"^(\d+)", True), (r"message\s*(\d+)", False)):
        m = (re.match if anchored else re.search)(pattern, stem, re.IGNORECASE)
        if m:
            return int(m.group(1))
    return None


# ---------------------------------------------------------------- one document

def _split(relative_path: str) -> List[str]:
    return [part for part in relative_path.replace("\\", "/").split("/") if part]


def is_document_name(name: str) -> bool:
    """A Word document an index run reads: .docx, not a "~$" lock file or a hidden file (as glob("*.docx"))."""
    if name.startswith(("~$", ".")):
        return False
    return name.lower().endswith(".docx") if os.name == "nt" else name.endswith(".docx")


def _empty(indexed: bool) -> Dict:
    return {"indexed": indexed, "series": None, "location": None, "year": None, "date": None,
            "title": None, "order": None, "warnings": []}


def resolve(relative_path: str, layout: Dict, marked: Optional[Iterable[str]] = None) -> Dict:
    """
    What the file system says about one document (path relative to the
    sermon folder; either separator):

    {"indexed": bool, "series": {"folder", "name"} | None, "location",
     "year", "date" ("YYYY-MM-DD"), "title", "order", "warnings": [...]}

    marked: in markers mode, the folders (relative, "/") holding a .library
    file. The layout must already be validated.
    """
    parts = _split(relative_path)
    if not parts or not is_document_name(parts[-1]):
        return _empty(False)
    folders, name = parts[:-1], parts[-1]
    stem = name[: -len(".docx")]
    result = _empty(True)

    series = None
    location = None
    folder_year = None
    if layout["mode"] == "markers":
        if folders:
            folder = "/".join(folders)
            if folder not in (marked or ()):
                return _empty(False)
            series = {"folder": folder, "name": ": ".join(folders[-2:])}
    else:
        if any(f.startswith(".") for f in folders):
            return _empty(False)
        levels = layout["levels"]
        roles = {role: i for i, role in enumerate(levels)}
        if "location" in roles and roles["location"] < len(folders):
            location = folders[roles["location"]].strip() or None
        if "year" in roles and roles["year"] < len(folders):
            folder_year = year_in_name(folders[roles["year"]])
            if folder_year is None:
                result["warnings"].append(YEAR_FOLDER_UNMATCHED)
        if "series" in roles and roles["series"] < len(folders):
            index = roles["series"]
            folder = "/".join(folders[: index + 1])
            excluded = {p.lower() for p in layout["notSeries"]}
            if folder.lower() not in excluded:
                series_name = folders[index].strip()
                extra = None
                if layout["seriesName"] == "folderWithYear" and roles.get("year", index) < index:
                    extra = year_in_name(folders[roles["year"]])
                elif layout["seriesName"] == "folderWithLocation" and roles.get("location", index) < index:
                    extra = folders[roles["location"]].strip() or None
                if extra is not None:
                    series_name = f"{series_name} ({extra})"
                series = {"folder": folder, "name": series_name}

    match = find_date(stem, layout["filename"]["date"])
    date = None
    if match is not None:
        year = match.year if match.year is not None else folder_year
        if year is not None and _valid(year, match.month, match.day):
            date = f"{year:04d}-{match.month:02d}-{match.day:02d}"
            if match.year is not None and folder_year is not None and match.year != folder_year:
                result["warnings"].append(YEAR_MISMATCH)

    result.update(
        series=series,
        location=location,
        date=date,
        year=int(date[:4]) if date else folder_year,
        title=title_from_name(stem, match) if layout["filename"]["title"] else None,
        order=order_from_name(_without_date(stem, match, " ")) if series else None,
    )
    return result


# ---------------------------------------------------------------- every document

@dataclass
class Document:
    path: Path              # absolute
    relative: str           # relative to the sermon folder, "/"
    folder: Path            # the folder it is in
    resolution: Dict        # resolve()'s result


def collect(root, layout: Dict) -> List[Document]:
    """
    Every document an index run reads, in run order: folder by folder
    (the sermon folder first), files by name. Markers mode reads the sermon
    folder and the folders holding a .library file; levels mode reads every
    folder that isn't hidden.
    """
    root = Path(root)
    documents = []
    markers = layout["mode"] == "markers"
    folders: List[Tuple[Path, List[str]]] = []
    marked: Set[str] = set()
    for folder, dirs, files in os.walk(root):
        folder = Path(folder)
        if not markers:
            dirs[:] = sorted((d for d in dirs if not d.startswith(".")), key=str.casefold)
        elif folder != root and any(f.endswith(".library") for f in files):
            marked.add(folder.relative_to(root).as_posix())
        folders.append((folder, files))
    for folder, files in folders:
        relative_folder = folder.relative_to(root).as_posix() if folder != root else ""
        if markers and relative_folder and relative_folder not in marked:
            continue
        for name in sorted((f for f in files if is_document_name(f)), key=str.casefold):
            relative = f"{relative_folder}/{name}" if relative_folder else name
            resolution = resolve(relative, layout, marked)
            if resolution["indexed"]:
                documents.append(Document(folder / name, relative, folder, resolution))
    return documents


# ---------------------------------------------------------------- storage

def get_layout(conn) -> Dict:
    """The library's stored layout (validated), or the default (markers) when none is saved."""
    row = conn.execute("SELECT value FROM index_metadata WHERE key = ?", (METADATA_KEY,)).fetchone()
    if not row or not row[0]:
        return validate(DEFAULT_LAYOUT)
    try:
        return validate(json.loads(row[0]))
    except json.JSONDecodeError as e:
        raise LayoutError(f"The stored library layout is not valid JSON: {e}") from e


def set_layout(conn, layout) -> Dict:
    """Validate and store the library's layout (no commit). Returns it with defaults filled in."""
    layout = validate(layout)
    conn.execute("INSERT OR REPLACE INTO index_metadata (key, value) VALUES (?, ?)",
                 (METADATA_KEY, json.dumps(layout)))
    return layout

"""
How a sermon folder is organized, and what that says about each document.

A *layout* describes the folder structure:

- ``markers`` mode is the original behaviour: series are the folders marked
  with a ``.library`` file, named from the last two parts of their path;
  documents directly in the sermon folder are indexed too.
- ``levels`` mode gives each folder level below the sermon folder a role
  (``location``, ``year``, ``series`` or ``group``), so series, location and
  year come from the folders; every Word document is indexed.
- ``managed`` mode is the structure the app itself keeps (``managed_place``):
  ``[year]/[sermon]`` and ``[year]/Series/[name]/[sermon]``, where a sermon
  with extra files has a folder of its own, and ``Inbox`` holds what isn't
  filed yet. It has no options.

The first two can also read a date and a title from the file name. In managed
mode the file name is the title when nothing else gives one, and dates are
only in the database.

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
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Set, Tuple

from sermon_files import EXTENSIONS, document_extension, document_stem, is_document_name

# index_metadata key the layout is stored under
METADATA_KEY = "library_layout"

VERSION = 1
MODES = ("markers", "levels", "managed")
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


# Managed mode's own folders (matched in any case)
INBOX_FOLDER = "Inbox"      # in the library's root
ASIDE_FOLDER = "Set Aside"  # beside it: files the user keeps there, never read
SERIES_FOLDER = "Series"    # in a year folder

# Why scan() left something out of a managed library
CHOOSE_SERMON = "chooseSermon"            # a sermon folder where several documents could be the sermon
OUTSIDE_STRUCTURE = "outsideStructure"    # a document where the structure has no place for one
# ...and a sermon in the index that another document has replaced (the indexer's own check)
REPLACED_SERMON = "replacedSermon"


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
    version = layout.get("version")
    if type(version) is not int or version != VERSION:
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

    valid = {
        "version": VERSION,
        "mode": mode,
        "levels": list(levels),
        "notSeries": [_clean_folder(p) for p in not_series],
        "seriesName": series_name,
        "filename": {"date": date, "title": title},
    }
    if mode == "managed" and valid != dict(DEFAULT_LAYOUT, mode="managed"):
        raise LayoutError("A managed library's structure is fixed: it takes no other layout settings")
    return valid


def _clean_folder(path: str) -> str:
    return path.replace("\\", "/").strip("/")


# ---------------------------------------------------------------- dates in file names

# What JavaScript calls whitespace (its \s and trim()), so both sides agree
_WS_CHARS = ("\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008"
             "\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")
_WS = "[" + _WS_CHARS.replace("\t", "\\t").replace("\n", "\\n").replace("\v", "\\v").replace(
    "\f", "\\f").replace("\r", "\\r") + "]"


def _trim(text: str) -> str:
    return text.strip(_WS_CHARS)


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

# ASCII: digits are 0-9 and letters fold as in English only, as in the app's JS
_COMPILED = {order: [re.compile(p, re.IGNORECASE | re.ASCII) for p in _NUMERIC[order] + _NAMED]
             for order in DATE_ORDERS}
_MD_ORDERS = ("MD", "DM")
_MD_PATTERNS = {id(p) for order in _MD_ORDERS for p in _COMPILED[order][:len(_NUMERIC[order])]}
_DAY_FIRST_PATTERNS = {id(_COMPILED[order][len(_NUMERIC[order]) + 1]) for order in DATE_ORDERS}
_MAY_CONTEXT = re.compile(r"(st|nd|rd|th|of)(?![a-z])|[0-9]{4}", re.IGNORECASE | re.ASCII)


@dataclass
class DateMatch:
    start: int
    end: int
    year: Optional[int]     # None: the name has no year
    month: int
    day: int


def _valid(year: int, month: int, day: int) -> bool:
    return 1 <= month <= 12 and 1 <= day <= calendar.monthrange(year, month)[1]


def _md_in_place(stem: str, start: int, end: int, text: str) -> bool:
    """
    Whether a month/day with no year ("03-04") stands where a date would: at
    the start of the name with two-digit numbers, in brackets, or at the end
    after a dash. Not a chapter and verse ("Romans 1.11", "Psalm 23 1-6") or a
    book range ("1-2 Kings").
    """
    before, after = stem[:start], stem[end:]
    if before.rstrip(_WS_CHARS).endswith(("(", "[")) and after.lstrip(_WS_CHARS).startswith((")", "]")):
        return True
    if not before.strip(" _-([") and re.fullmatch(r"[0-9]{2}[-._][0-9]{2}", text):
        return True
    return not after.strip(" _-)]") and re.search(r"[-_\u2013\u2014]" + _WS + "*$", before) is not None


def find_date(stem: str, order: Optional[str]) -> Optional[DateMatch]:
    """
    The first date in a file name (without its extension) for this date
    order, or None. A match with no year in the name is returned with year
    None (its month and day are checked against a leap year). A month and
    day with no year only count where a date would stand (_md_in_place), and
    "May" before a day only with a year, an ordinal or "of" ("Psalm 67 1-7
    May God Be Gracious" has no date).
    """
    if order is None:
        return None
    found = []
    for pattern in _COMPILED[order]:
        for m in pattern.finditer(stem):
            if id(pattern) in _MD_PATTERNS and not _md_in_place(stem, m.start(), m.end(), m.group(0)):
                continue
            groups = m.groupdict()
            if (id(pattern) in _DAY_FIRST_PATTERNS and groups["mn"].lower() == "may"
                    and not _MAY_CONTEXT.search(m.group(0))):
                continue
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
_YEAR_IN_NAME = re.compile(r"(?<![0-9])(19[0-9][0-9]|20[0-9][0-9]|2100)(?![0-9])")
# A range of years: "2019-2020", "2019-20", "2019/2020"
_YEAR_RANGE = re.compile(r"(?<![0-9])(19[0-9][0-9]|20[0-9][0-9])" + _WS + r"*[-\u2013/]" + _WS
                         + r"*([0-9]{4}|[0-9]{2})(?![0-9])")
# "01_", "1. ", "3) ", "01 " -- not "1-2 Kings" or "1 Corinthians"
_LEADING_NUMBER = re.compile(("^W*(?:[0-9]{1,3}W*[-_.)]+(?![0-9])|0[0-9]{0,2}(?=W))W*").replace("W", _WS))
# Larger numbers aren't an order (and don't fit an INTEGER column)
_MAX_ORDER = 2 ** 31 - 1


def year_in_name(name: str) -> Optional[int]:
    """The first year (1900-2100) in a folder name: "2019", "2019-2020 season", "FY2021"."""
    m = _YEAR_IN_NAME.search(name)
    return int(m.group(1)) if m else None


def is_year_range(name: str) -> bool:
    """Whether a folder name spans two years ("2019-2020 season"), so its first year may not be the date's."""
    m = _YEAR_RANGE.search(name)
    if not m:
        return False
    first, second = int(m.group(1)), m.group(2)
    second = int(second) if len(second) == 4 else first // 100 * 100 + int(second)
    return second == first + 1


def _without_date(stem: str, match: Optional[DateMatch], joiner: str) -> str:
    """The name with the date (and the separators and brackets around it) taken out."""
    if match is None:
        return stem
    start, end = match.start, match.end
    # "Romans 4 (2019-03-25)": the brackets go too
    left, right = stem[:start].rstrip(_WS_CHARS), stem[end:].lstrip(_WS_CHARS)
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
    text = re.sub(_WS + "+", " ", text.replace("_", " ")).strip(_SEPARATORS)
    return text or None


def order_from_name(stem: str) -> Optional[int]:
    """A document's place in its series from its name: "Part N", "Week N"/"Session N", "01_", "Message N"."""
    for pattern, anchored in (("partW*([0-9]+)", False), ("(?:week|session)W*([0-9]+)", False),
                              ("^([0-9]+)", True), ("messageW*([0-9]+)", False)):
        pattern = pattern.replace("W", _WS)
        m = (re.match if anchored else re.search)(pattern, stem, re.IGNORECASE | re.ASCII)
        if m:
            n = int(m.group(1))
            return n if n <= _MAX_ORDER else None
    return None


# ---------------------------------------------------------------- the managed structure

# No series has more parts: a larger number in a name is a year or a date
_MAX_PART = 999
_NAMED_PART = re.compile("(?:part|week|session|message)" + _WS + "*[0-9]+", re.IGNORECASE | re.ASCII)

_YEAR_FOLDER = re.compile(r"19[0-9]{2}|20[0-9]{2}|2100")

# Where managed_place() says a document is
IN_LIBRARY = "loose"            # [year]/x or [year]/Series/[name]/x: a sermon
IN_SERMON_FOLDER = "folder"     # one folder further down: the sermon or one of its extras
EXTRA = "extra"                 # deeper in a sermon folder
INBOX = "inbox"
ASIDE = "aside"
OUTSIDE = "outside"
HIDDEN = "hidden"


def managed_place(folders: List[str]) -> Tuple[str, Optional[int], Optional[str]]:
    """
    What a folder (its path as parts, from the library's root) is for in a
    managed library, as (place, year, series folder path or None).
    """
    if any(f.startswith(".") for f in folders):
        return HIDDEN, None, None
    if folders and folders[0].lower() == INBOX_FOLDER.lower():
        return INBOX, None, None
    if folders and folders[0].lower() == ASIDE_FOLDER.lower():
        return ASIDE, None, None
    if not folders or not _YEAR_FOLDER.fullmatch(folders[0]):
        return OUTSIDE, None, None
    year, rest, series = int(folders[0]), folders[1:], None
    if rest and rest[0].lower() == SERIES_FOLDER.lower():
        if len(rest) == 1:
            return OUTSIDE, None, None
        series, rest = "/".join(folders[:3]), rest[2:]
    return (IN_LIBRARY, IN_SERMON_FOLDER, EXTRA)[min(len(rest), 2)], year, series


def in_inbox(stored_path: str) -> bool:
    """Whether a stored document path is in a managed library's inbox."""
    return stored_path.lower().startswith(INBOX_FOLDER.lower() + "/")


def inbox_documents(root) -> List[Path]:
    """Every sermon document in a managed library's inbox, its folders included."""
    root = Path(root)
    found = []
    for inbox in sorted(d for d in root.iterdir() if d.is_dir() and d.name.lower() == INBOX_FOLDER.lower()):
        for folder, dirs, files in os.walk(inbox):
            dirs[:] = sorted(d for d in dirs if not d.startswith("."))
            found += [Path(folder) / name for name in sorted(_regular_files(Path(folder), files))
                      if is_document_name(name)]
    return found


def every_document(root) -> List[Path]:
    """
    Every sermon document under a managed library's folders that aren't
    hidden, whether or not a run reads it. Not what the user set aside: that
    isn't a sermon any more, even one a sermon's document is a copy of.
    """
    root = Path(root)
    found = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".")
                         and not (Path(folder) == root and d.lower() == ASIDE_FOLDER.lower()))
        found += [Path(folder) / name for name in sorted(_regular_files(Path(folder), files)) if is_document_name(name)]
    return found


def same_name(text: str) -> str:
    """
    A name or path as compared: in any case, and with accents composed or
    decomposed (macOS and OneDrive differ).
    """
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", text).casefold())


def part_number(stem: str) -> Optional[int]:
    """
    order_from_name for a managed library's names, where a full date isn't
    read as a number: "2025-03-04 Hope" and "2024 Focus" have none. A number
    called a part, week, session or message is it whatever else is there
    ("Part 3 - December 7"), and a date with no year isn't looked for
    ("3 - December").
    """
    named = _NAMED_PART.search(stem)
    if named:
        number = order_from_name(named.group(0))
    else:
        dates = (find_date(stem, order) for order in ("YMD", "MDY", "DMY"))
        match = next((d for d in dates if d is not None and d.year is not None), None)
        number = order_from_name(_without_date(stem, match, " "))
    return number if number is not None and number <= _MAX_PART else None


def sermon_in_folder(folder_name: str, names: Iterable[str]) -> Optional[str]:
    """
    Which of a sermon folder's documents is the sermon: the one with the
    folder's name (of two types, the preferred one), else the only one. None
    when that doesn't settle it.
    """
    names = list(names)
    named = [n for n in names if same_name(document_stem(n)) == same_name(folder_name)]
    if named:
        ranks = [EXTENSIONS.index(document_extension(n)) for n in named]
        best = [n for n, rank in zip(named, ranks) if rank == min(ranks)]
        return best[0] if len(best) == 1 else None
    return names[0] if len(names) == 1 else None


# ---------------------------------------------------------------- one document

def _split(relative_path: str) -> List[str]:
    return [part for part in relative_path.replace("\\", "/").split("/") if part]


def _empty(indexed: bool) -> Dict:
    return {"indexed": indexed, "series": None, "location": None, "year": None, "seriesYear": False,
            "date": None, "title": None, "order": None, "warnings": []}


def resolve(relative_path: str, layout: Dict, marked: Optional[Iterable[str]] = None) -> Dict:
    """
    What the file system says about one document (path relative to the
    sermon folder; either separator). In managed mode, a document in a sermon
    folder resolves as that sermon: which of several it is takes the folder's
    contents (scan).

    {"indexed": bool, "series": {"folder", "name"} | None, "location",
     "year", "seriesYear" (bool: the year is only when its series started),
     "date" ("YYYY-MM-DD"), "title", "order", "warnings": [...]}

    marked: in markers mode, the folders (relative, "/") holding a .library
    file. The layout must already be validated.
    """
    return _resolve_parts(_split(relative_path), layout, marked)


# A stored path that is absolute on any system (one path_migration couldn't convert)
ABSOLUTE_STORED = re.compile(r"^[\\/]|^[A-Za-z]:[\\/]")


def resolve_stored(stored_path: str, layout: Dict, marked: Optional[Iterable[str]] = None) -> Dict:
    """
    resolve() for a path stored in the database: relative, split on "/" only
    (as collect() splits, so a "\\" in a file name stays in it). An absolute
    path isn't in the library: nothing.
    """
    if ABSOLUTE_STORED.match(stored_path):
        return _resolve_parts([], layout, marked)
    return _resolve_parts([part for part in stored_path.split("/") if part], layout, marked)


def _resolve_parts(parts: List[str], layout: Dict, marked: Optional[Iterable[str]]) -> Dict:
    """resolve() for a path already split into folders and the file name."""
    if not parts or not is_document_name(parts[-1]):
        return _empty(False)
    folders, name = parts[:-1], parts[-1]
    stem = document_stem(name)
    result = _empty(True)
    if layout["mode"] == "managed":
        place, year, series_folder = managed_place(folders)
        if place not in (IN_LIBRARY, IN_SERMON_FOLDER):
            return _empty(False)
        result.update(
            series={"folder": series_folder, "name": _trim(folders[2])} if series_folder else None,
            year=year,
            seriesYear=series_folder is not None,
            title=title_from_name(stem, None),
            order=part_number(stem) if series_folder else None,
        )
        return result

    series = None
    location = None
    folder_year = None
    year_range = False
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
            location = _trim(folders[roles["location"]]) or None
        if "year" in roles and roles["year"] < len(folders):
            folder_year = year_in_name(folders[roles["year"]])
            year_range = is_year_range(folders[roles["year"]])
            if folder_year is None:
                result["warnings"].append(YEAR_FOLDER_UNMATCHED)
        if "series" in roles and roles["series"] < len(folders):
            index = roles["series"]
            folder = "/".join(folders[: index + 1])
            excluded = {p.lower() for p in layout["notSeries"]}
            if folder.lower() not in excluded:
                series_name = _trim(folders[index])
                extra = None
                if layout["seriesName"] == "folderWithYear" and roles.get("year", index) < index:
                    extra = year_in_name(folders[roles["year"]])
                elif layout["seriesName"] == "folderWithLocation" and roles.get("location", index) < index:
                    extra = _trim(folders[roles["location"]]) or None
                if extra is not None:
                    series_name = f"{series_name} ({extra})"
                series = {"folder": folder, "name": series_name}

    match = find_date(stem, layout["filename"]["date"])
    date = None
    if match is not None:
        # A folder spanning two years ("2019-2020 season") can't say which a month and day are in
        year = match.year if match.year is not None else (None if year_range else folder_year)
        if year is not None and _valid(year, match.month, match.day):
            date = f"{year:04d}-{match.month:02d}-{match.day:02d}"
            in_folder = folder_year is None or match.year in (folder_year, folder_year + 1 if year_range else None)
            if match.year is not None and not in_folder:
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


# ---------------------------------------------------------------- the file system and the document together

def year_of(date) -> Optional[int]:
    """The year a stored date starts with ('2019-03-04' -> 2019), or None."""
    if isinstance(date, str) and re.match(r"^[0-9]{4}", date):
        return int(date[:4])
    return None


# A date from the document that looks like a number (a year alone, 20190304)
# gives only its year: stored in a DATE column it would become a number.
NUMBER_LIKE = re.compile(r"^\s*[-+]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][-+]?[0-9]+)?\s*$")


def merge(resolution: Dict, document: Dict) -> Dict:
    """
    A sermon's indexed values from what the file system says (resolve()) and
    what the document says (Claude's analysis: {"date", "location", "title"},
    any of them None). The file system wins; the document fills the gaps. But
    a year that is only when the series started (seriesYear) gives way to one
    the document says.
    User edits (sermon_overrides) are applied on top by v_sermons, as before.

    Returns {"preached_date", "preached_location", "preached_year", "title",
    "source": {"date", "location", "year", "title"}}, where each source is
    "filename", "folder", "document" or None (no value).
    """
    source = {"date": None, "location": None, "year": None, "title": None}

    document_date = document.get("date")
    if document_date is not None and not isinstance(document_date, str):
        document_date = str(document_date)
    date = resolution.get("date")
    if date:
        source["date"] = "filename"
    elif document_date and not NUMBER_LIKE.match(document_date):
        date = document_date
        source["date"] = "document"

    location = resolution.get("location")
    if location:
        source["location"] = "folder"
    elif document.get("location"):
        location = document["location"]
        source["location"] = "document"

    year = year_of(date)
    if year is not None:
        source["year"] = source["date"]
    elif resolution.get("year") is not None and not (resolution.get("seriesYear") and year_of(document_date) is not None):
        year = resolution["year"]
        source["year"] = "folder"
    elif year_of(document_date) is not None:
        year = year_of(document_date)
        source["year"] = "document"

    title = document.get("title")
    if title:
        source["title"] = "document"
    elif resolution.get("title"):
        title = resolution["title"]
        source["title"] = "filename"
    else:
        title = ""

    return {"preached_date": date or None, "preached_location": location or None, "preached_year": year,
            "title": title, "source": source}


def stored_document_values(title, date, location, additional_metadata) -> Tuple[Dict, Dict]:
    """
    What the document (Claude's analysis) said about an indexed sermon, from
    its stored columns, as ({"date", "location", "title"}, its
    additional_metadata object), so the file system's values can be merged
    again without calling Claude.

    additional_metadata.preached_document holds Claude's date and location,
    and preached_source where each indexed value came from. A sermon indexed
    before folder layouts has neither: its columns are Claude's. The title is
    the document's only when it came from it. Metadata that isn't a JSON
    object (stored by older versions) is kept as {"legacy_metadata": value}.
    """
    try:
        meta = json.loads(additional_metadata) if additional_metadata else {}
    except ValueError:
        meta = {"legacy_metadata": additional_metadata}
    if not isinstance(meta, dict):
        meta = {"legacy_metadata": meta} if meta not in (None, "") else {}
    source = meta.get("preached_source")
    stored = meta.get("preached_document")
    if isinstance(stored, dict):
        values = {"date": stored.get("date"), "location": stored.get("location")}
    elif not isinstance(source, dict):
        values = {"date": date, "location": location}
    else:
        values = {"date": None, "location": None}
    from_document = source.get("title") == "document" if isinstance(source, dict) else bool(title)
    values["title"] = title if from_document else None
    return values, meta


def marked_folders(root) -> Set[str]:
    """The folders under root (relative, "/") holding a .library file: markers mode's series."""
    root = Path(root)
    marked = set()
    for folder, _, files in os.walk(root):
        if Path(folder) != root and _regular_files(Path(folder), (f for f in files if f.endswith(".library"))):
            marked.add(Path(folder).relative_to(root).as_posix())
    return marked


def date_ordered(members: List[Tuple[int, Optional[str], Optional[int], str]]) -> Dict[int, int]:
    """
    Order for a series none of whose documents has a number in its name:
    by date (a year-only sermon after its year's dates), then by file name.
    members: (sermon id, date, year, filename). Returns sermon id -> 1..n.
    """
    def key(member):
        _, date, year, filename = member
        sort_date = str(date) if date else (f"{year}-99" if year is not None else None)
        return (sort_date is None, sort_date or "", filename.casefold(), member[0])
    return {member[0]: i for i, member in enumerate(sorted(members, key=key), 1)}


def managed_order(members: List[Tuple[int, Optional[str], Optional[int], str]]) -> Dict[int, int]:
    """
    Order for a managed library's series, whether or not its names are
    numbered: by date, then by the number in the name, then by name. Undated
    sermons come last: the year they have is only their series' folder's.
    members as for date_ordered.

    Returns sermon id -> the number in its name when every name has its own
    and those of the dated sermons rise with their dates (so "Part 22" stays
    22 with part 20 missing, and an undated part has its place by number),
    else 1..n.
    """
    def key(member):
        sermon_id, date, _, filename = member
        number = part_number(document_stem(filename))
        return (not date, str(date) if date else "", number is None, number or 0, filename.casefold(), sermon_id)
    ordered = sorted(members, key=key)
    numbers = {m[0]: part_number(document_stem(m[3])) for m in ordered}
    dated = [numbers[m[0]] for m in ordered if m[1]]
    if None not in numbers.values() and len(set(numbers.values())) == len(numbers) and dated == sorted(dated):
        return numbers
    return {m[0]: i for i, m in enumerate(ordered, 1)}


# ---------------------------------------------------------------- every document

@dataclass
class Document:
    path: Path              # absolute
    relative: str           # relative to the sermon folder, "/"
    folder: Path            # the folder it is in
    resolution: Dict        # resolve()'s result


def _regular_files(folder: Path, names) -> List[str]:
    return [name for name in names if (folder / name).is_file()]


def collect(root, layout: Dict) -> List[Document]:
    """Every document an index run reads (scan without what it leaves out)."""
    return scan(root, layout)[0]


def scan(root, layout: Dict) -> Tuple[List[Document], List[Dict]]:
    """
    Every document an index run reads, in run order: folder by folder
    (the sermon folder first), files by name. Markers mode reads the sermon
    folder and the folders holding a .library file; levels mode reads every
    folder that isn't hidden; managed mode reads one sermon from each sermon
    folder.

    And, in managed mode, what the user has to sort out for it to be read:
    [{"path", "reason"}], with a folder's path for CHOOSE_SERMON and a
    document's for OUTSIDE_STRUCTURE. Extra files, the inbox and
    what was set aside aren't listed.
    """
    root = Path(root)
    documents = []
    not_indexed = []
    sermon_folders = set()  # managed mode: those with a document of their own
    markers = layout["mode"] == "markers"
    folders: List[Tuple[Path, List[str]]] = []
    marked: Set[str] = set()
    for folder, dirs, files in os.walk(root):
        folder = Path(folder)
        # Only regular files (a symlink to one included), as the app's scan:
        # not a broken link or a pipe, whose read would never end
        files = _regular_files(folder, (f for f in files if f.endswith(".library") or is_document_name(f)))
        if not markers:
            dirs[:] = sorted((d for d in dirs if not d.startswith(".")), key=str.casefold)
        elif folder != root and any(f.endswith(".library") for f in files):
            marked.add(folder.relative_to(root).as_posix())
        folders.append((folder, files))
    for folder, files in folders:
        relative_folder = folder.relative_to(root).as_posix() if folder != root else ""
        if markers and relative_folder and relative_folder not in marked:
            continue
        names = sorted((f for f in files if is_document_name(f)), key=str.casefold)
        if layout["mode"] == "managed" and names:
            parts = relative_folder.split("/") if relative_folder else []
            place, _, series_folder = managed_place(parts)
            if place == IN_SERMON_FOLDER:
                sermon_folders.add(relative_folder)
                sermon = sermon_in_folder(folder.name, names)
                if sermon is None:
                    not_indexed.append({"path": relative_folder, "reason": CHOOSE_SERMON})
                names = [sermon] if sermon is not None else []
            # Deeper documents are a sermon's extras, unless there is no sermon
            # above them (folders come before their subfolders)
            elif place == OUTSIDE or (place == EXTRA
                                      and "/".join(parts[:4 if series_folder else 2]) not in sermon_folders):
                not_indexed += [{"path": f"{relative_folder}/{name}" if relative_folder else name,
                                 "reason": OUTSIDE_STRUCTURE} for name in names]
        for name in names:
            relative = f"{relative_folder}/{name}" if relative_folder else name
            # Split here, not by resolve(): on macOS and Linux a backslash is part of a name
            parts = (relative_folder.split("/") if relative_folder else []) + [name]
            resolution = _resolve_parts(parts, layout, marked)
            if resolution["indexed"]:
                documents.append(Document(folder / name, relative, folder, resolution))
    return documents, not_indexed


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

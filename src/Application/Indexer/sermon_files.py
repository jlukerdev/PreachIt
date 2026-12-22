"""
Which files are sermon documents: the types the indexer can read, by file
name. The one place that names a file type; everything else asks
`is_document_name` and `document_stem`.

The app has the same list in
src/Application/App/electron/src/main/sermon-files.js; "documentNames" in
tests/fixtures/layout_cases.json keeps the two in step. A type also needs a
reader in search_index.READERS.
"""

import os
from typing import Optional

# In order of preference: when a sermon is there twice under one name, in two
# types, the earlier type is the sermon and the other an extra file.
EXTENSIONS = (".docx",)


def document_extension(name: str) -> Optional[str]:
    """
    The sermon type (an entry of EXTENSIONS) a file name has, or None for a
    file that isn't a sermon document. The extension is matched in any case on
    Windows only, as glob("*.docx") does. Not a "~$" lock file, and not a
    hidden file: "._x.docx" (macOS resource forks on some drives) never holds
    text.
    """
    if name.startswith(("~$", ".")):
        return None
    compared = name.lower() if os.name == "nt" else name
    return next((ext for ext in EXTENSIONS if compared.endswith(ext)), None)


def is_document_name(name: str) -> bool:
    """Whether a file name is a sermon document's."""
    return document_extension(name) is not None


def document_stem(name: str) -> str:
    """A sermon document's name without its extension (another name is returned as it is)."""
    extension = document_extension(name)
    return name[: -len(extension)] if extension else name

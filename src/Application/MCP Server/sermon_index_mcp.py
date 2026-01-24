#!/usr/bin/env python3
"""
Sermon Index MCP Server

MCP server that provides tools for searching and querying sermon document indexes.
Enables Claude Desktop to search sermons by theme, scripture, book, or natural language.
"""

import json
import os
from pathlib import Path
from typing import Optional, List, Dict, Any
from enum import Enum

from mcp.server.fastmcp import FastMCP
from pydantic import BaseModel, Field, ConfigDict, field_validator
import anthropic


# Initialize MCP server
mcp = FastMCP("sermon_index_mcp")

# Global state for index
INDEX_FILE_PATH: Optional[Path] = None
INDEX_DATA: Optional[Dict] = None
ANTHROPIC_CLIENT: Optional[anthropic.Anthropic] = None


class ResponseFormat(str, Enum):
    """Output format for tool responses."""
    MARKDOWN = "markdown"
    JSON = "json"


# ============================================================================
# Helper Functions
# ============================================================================

def load_index(index_path: str) -> Dict:
    """Load the sermon index from file."""
    global INDEX_FILE_PATH, INDEX_DATA
    
    path = Path(index_path).expanduser().resolve()
    if not path.exists():
        raise FileNotFoundError(f"Index file not found: {index_path}")
    
    with open(path, 'r') as f:
        INDEX_DATA = json.load(f)
    
    INDEX_FILE_PATH = path
    return INDEX_DATA


def ensure_index_loaded():
    """Ensure the index is loaded before operations."""
    if INDEX_DATA is None:
        raise ValueError(
            "Sermon index not loaded. Please use 'sermon_index_load' tool first to specify the index file path."
        )


def format_markdown_results(results: List[Dict], result_type: str = "general") -> str:
    """Format search results as markdown."""
    if not results:
        return "No results found."
    
    output = [f"# Search Results ({len(results)} found)\n"]
    
    for i, result in enumerate(results, 1):
        output.append(f"## {i}. {result.get('filename', 'Unknown')}\n")
        
        if 'series' in result and result['series']:
            output.append(f"**Series:** {result['series']}\n")
        
        if 'summary' in result:
            output.append(f"**Summary:** {result['summary']}\n")
        
        if 'matched_theme' in result:
            output.append(f"**Matched Theme:** {result['matched_theme']}\n")
        
        if 'scripture' in result:
            output.append(f"**Scripture:** {result['scripture']}\n")
            if 'context' in result:
                output.append(f"**Context:** {result['context']}\n")
        
        if 'all_themes' in result and result['all_themes']:
            output.append(f"**All Themes:** {', '.join(result['all_themes'])}\n")
        
        if 'scriptures' in result and result['scriptures']:
            output.append(f"**Scriptures Referenced:** {', '.join(result['scriptures'])}\n")
        
        if 'filepath' in result:
            output.append(f"**Path:** `{result['filepath']}`\n")
        
        output.append("")  # Blank line between results
    
    return "\n".join(output)


def format_json_results(results: List[Dict]) -> str:
    """Format search results as JSON."""
    return json.dumps(results, indent=2)


def search_by_theme_helper(theme: str) -> List[Dict]:
    """Helper function to search by theme."""
    ensure_index_loaded()
    
    theme_lower = theme.lower()
    results = []
    
    for theme_key, theme_data in INDEX_DATA["themes"].items():
        if theme_lower in theme_key:
            for doc_key in theme_data["documents"]:
                doc = INDEX_DATA["documents"][doc_key]
                results.append({
                    "filename": doc["filename"],
                    "filepath": doc["filepath"],
                    "series": doc.get("series"),
                    "matched_theme": theme_data["theme"],
                    "all_themes": doc["themes"],
                    "summary": doc["summary"],
                    "scriptures": [s["reference"] for s in doc["scriptures"]]
                })
    
    return results


def search_by_scripture_helper(reference: str) -> List[Dict]:
    """Helper function to search by scripture reference."""
    ensure_index_loaded()
    
    ref_lower = reference.lower()
    results = []
    
    for scripture_ref, scripture_data in INDEX_DATA["scriptures"].items():
        if ref_lower in scripture_ref.lower():
            for doc_usage in scripture_data["documents"]:
                doc = INDEX_DATA["documents"][doc_usage["document"]]
                results.append({
                    "filename": doc["filename"],
                    "filepath": doc["filepath"],
                    "series": doc.get("series"),
                    "scripture": scripture_ref,
                    "context": doc_usage["context"],
                    "summary": doc["summary"],
                    "all_themes": doc["themes"]
                })
    
    return results


def search_by_book_helper(book: str) -> List[Dict]:
    """Helper function to search by book of the Bible."""
    ensure_index_loaded()
    
    book_lower = book.lower()
    results = []
    seen_docs = set()
    
    for scripture_ref in INDEX_DATA["scriptures"].keys():
        if scripture_ref.lower().startswith(book_lower):
            for doc_usage in INDEX_DATA["scriptures"][scripture_ref]["documents"]:
                doc_key = doc_usage["document"]
                if doc_key not in seen_docs:
                    seen_docs.add(doc_key)
                    doc = INDEX_DATA["documents"][doc_key]
                    # Get all scriptures from this book
                    book_scriptures = [
                        s["reference"] for s in doc["scriptures"]
                        if s["reference"].lower().startswith(book_lower)
                    ]
                    results.append({
                        "filename": doc["filename"],
                        "filepath": doc["filepath"],
                        "series": doc.get("series"),
                        "book_scriptures": book_scriptures,
                        "summary": doc["summary"],
                        "all_themes": doc["themes"]
                    })
    
    return results


def search_by_series_helper(series_name: str) -> List[Dict]:
    """Helper function to search by sermon series."""
    ensure_index_loaded()
    
    series_lower = series_name.lower()
    results = []
    
    for series_key, series_data in INDEX_DATA.get("series", {}).items():
        if series_lower in series_key.lower():
            for doc_key in series_data["documents"]:
                doc = INDEX_DATA["documents"][doc_key]
                results.append({
                    "filename": doc["filename"],
                    "filepath": doc["filepath"],
                    "series": series_key,
                    "themes": doc["themes"],
                    "summary": doc["summary"],
                    "scriptures": [s["reference"] for s in doc["scriptures"]]
                })
    
    return sorted(results, key=lambda x: x["filename"])


def get_series_info_helper(series_name: str) -> Optional[Dict]:
    """Helper function to get detailed info about a series."""
    ensure_index_loaded()
    
    for series_key, series_data in INDEX_DATA.get("series", {}).items():
        if series_name.lower() in series_key.lower():
            sermons = []
            for doc_key in series_data["documents"]:
                doc = INDEX_DATA["documents"][doc_key]
                sermons.append({
                    "filename": doc["filename"],
                    "filepath": doc["filepath"],
                    "summary": doc["summary"]
                })
            
            return {
                "name": series_key,
                "count": series_data["count"],
                "themes": series_data.get("themes", []),
                "sermons": sermons
            }
    
    return None


# ============================================================================
# MCP Tools
# ============================================================================

class LoadIndexInput(BaseModel):
    """Input for loading the sermon index file."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    index_path: str = Field(
        ...,
        description="Path to the sermon_index.json file (e.g., '/path/to/sermon_index.json' or '~/Documents/sermon_index.json')"
    )


@mcp.tool(
    name="sermon_index_load",
    annotations={
        "title": "Load Sermon Index",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def load_index_tool(params: LoadIndexInput) -> str:
    """Load the sermon index file for querying.
    
    This must be called first before using any other sermon search tools.
    It loads the sermon_index.json file that was created by the sermon_indexer.py script.
    
    Args:
        params (LoadIndexInput): Contains:
            - index_path (str): Path to the sermon_index.json file
    
    Returns:
        str: Confirmation message with index statistics in markdown format
    """
    try:
        index = load_index(params.index_path)
        
        output = [
            "# Sermon Index Loaded Successfully\n",
            f"**Index File:** `{INDEX_FILE_PATH}`\n",
            f"**Last Updated:** {index.get('last_updated', 'Unknown')}\n",
            "\n## Statistics\n",
            f"- **Total Sermons:** {index['metadata']['total_documents']}",
            f"- **Sermon Series:** {index['metadata'].get('total_series', 0)}",
            f"- **Unique Themes:** {index['metadata']['total_themes']}",
            f"- **Unique Scriptures:** {index['metadata']['total_scriptures']}\n",
            "\nYou can now use the search tools to query this index."
        ]
        
        return "\n".join(output)
    
    except FileNotFoundError as e:
        return f"Error: {str(e)}\n\nPlease provide the correct path to your sermon_index.json file."
    except json.JSONDecodeError:
        return f"Error: The file at {params.index_path} is not valid JSON. Please check the file."
    except Exception as e:
        return f"Error loading index: {type(e).__name__}: {str(e)}"


class SearchThemeInput(BaseModel):
    """Input for searching sermons by theme."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    theme: str = Field(
        ...,
        description="Theme to search for (e.g., 'grace', 'faith', 'prayer', 'redemption'). Partial matches are supported.",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_search_theme",
    annotations={
        "title": "Search Sermons by Theme",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def search_theme(params: SearchThemeInput) -> str:
    """Search for sermons containing a specific theological theme.
    
    Searches the sermon index for documents that contain themes matching the query.
    Supports partial matching (e.g., searching 'grace' will match 'grace', 'saving grace', etc.).
    
    Args:
        params (SearchThemeInput): Contains:
            - theme (str): Theme to search for (partial match supported)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Search results containing:
            - filename: Name of the sermon file
            - matched_theme: The specific theme that matched the search
            - all_themes: All themes in the sermon
            - summary: Brief summary of the sermon
            - scriptures: List of scripture references used
            - filepath: Full path to the document
    """
    try:
        results = search_by_theme_helper(params.theme)
        
        if params.response_format == ResponseFormat.MARKDOWN:
            return format_markdown_results(results, "theme")
        else:
            return format_json_results(results)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error searching by theme: {type(e).__name__}: {str(e)}"


class SearchScriptureInput(BaseModel):
    """Input for searching sermons by scripture reference."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    reference: str = Field(
        ...,
        description="Scripture reference to search for (e.g., 'John 3:16', 'Romans 8', 'Ephesians 2:8-9'). Partial matches supported.",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_search_scripture",
    annotations={
        "title": "Search Sermons by Scripture",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def search_scripture(params: SearchScriptureInput) -> str:
    """Search for sermons that reference a specific Bible verse or passage.
    
    Searches the sermon index for documents that reference specific scripture verses.
    Supports partial matching (e.g., 'Romans 8' matches 'Romans 8:28', 'Romans 8:1', etc.).
    
    Args:
        params (SearchScriptureInput): Contains:
            - reference (str): Scripture reference (partial match supported)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Search results containing:
            - filename: Name of the sermon file
            - scripture: The scripture reference
            - context: How the scripture is used in the sermon
            - summary: Brief summary of the sermon
            - all_themes: All themes in the sermon
            - filepath: Full path to the document
    """
    try:
        results = search_by_scripture_helper(params.reference)
        
        if params.response_format == ResponseFormat.MARKDOWN:
            return format_markdown_results(results, "scripture")
        else:
            return format_json_results(results)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error searching by scripture: {type(e).__name__}: {str(e)}"


class SearchBookInput(BaseModel):
    """Input for searching sermons by book of the Bible."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    book: str = Field(
        ...,
        description="Book of the Bible (e.g., 'Genesis', 'John', 'Romans', 'Ephesians')",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_search_book",
    annotations={
        "title": "Search Sermons by Bible Book",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def search_book(params: SearchBookInput) -> str:
    """Search for sermons that reference any verse from a specific book of the Bible.
    
    Finds all sermons that reference verses from the specified book.
    
    Args:
        params (SearchBookInput): Contains:
            - book (str): Book of the Bible (e.g., 'John', 'Romans')
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Search results containing:
            - filename: Name of the sermon file
            - book_scriptures: All scripture references from this book used in the sermon
            - series: Sermon series name (if applicable)
            - summary: Brief summary of the sermon
            - all_themes: All themes in the sermon
            - filepath: Full path to the document
    """
    try:
        results = search_by_book_helper(params.book)
        
        if params.response_format == ResponseFormat.MARKDOWN:
            return format_markdown_results(results, "book")
        else:
            return format_json_results(results)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error searching by book: {type(e).__name__}: {str(e)}"


class SearchSeriesInput(BaseModel):
    """Input for searching sermons by series."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    series: str = Field(
        ...,
        description="Series name to search for (e.g., 'Easter 2024', 'Advent'). Partial matches supported.",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_search_series",
    annotations={
        "title": "Search Sermons by Series",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def search_series(params: SearchSeriesInput) -> str:
    """Search for all sermons in a specific series.
    
    Returns all sermons that belong to a particular series.
    
    Args:
        params (SearchSeriesInput): Contains:
            - series (str): Series name (partial match supported)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Search results containing:
            - filename: Name of the sermon file
            - series: Series name
            - themes: Themes covered in the sermon
            - summary: Brief summary of the sermon
            - scriptures: Scripture references used
            - filepath: Full path to the document
    """
    try:
        results = search_by_series_helper(params.series)
        
        if not results:
            return f"No series found matching '{params.series}'."
        
        if params.response_format == ResponseFormat.MARKDOWN:
            return format_markdown_results(results, "series")
        else:
            return format_json_results(results)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error searching by series: {type(e).__name__}: {str(e)}"


class GetSeriesInfoInput(BaseModel):
    """Input for getting series information."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    series: str = Field(
        ...,
        description="Series name to get information about (e.g., 'Easter 2024'). Partial matches supported.",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_series_info",
    annotations={
        "title": "Get Series Information",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def get_series_info(params: GetSeriesInfoInput) -> str:
    """Get detailed information about a sermon series.
    
    Returns comprehensive information about a series including all sermons,
    themes covered, and metadata.
    
    Args:
        params (GetSeriesInfoInput): Contains:
            - series (str): Series name (partial match supported)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Series information including:
            - name: Series name
            - count: Number of sermons in the series
            - themes: All themes covered in the series
            - sermons: List of all sermons in the series with summaries
    """
    try:
        series_info = get_series_info_helper(params.series)
        
        if not series_info:
            return f"Series '{params.series}' not found."
        
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [
                f"# Series: {series_info['name']}\n",
                f"**Number of Sermons:** {series_info['count']}\n",
                f"**Themes:** {', '.join(series_info['themes']) if series_info['themes'] else 'None'}\n",
                "\n## Sermons in This Series\n"
            ]
            for sermon in series_info['sermons']:
                output.append(f"### {sermon['filename']}")
                output.append(f"{sermon['summary']}")
                output.append(f"**Path:** `{sermon['filepath']}`\n")
            
            return "\n".join(output)
        else:
            return json.dumps(series_info, indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error getting series info: {type(e).__name__}: {str(e)}"


class ListSeriesInput(BaseModel):
    """Input for listing series."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_list_series",
    annotations={
        "title": "List All Series",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def list_series(params: ListSeriesInput) -> str:
    """List all sermon series in the index.
    
    Returns all available series with sermon counts and themes.
    
    Args:
        params (ListSeriesInput): Contains:
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: List of all series with their details
    """
    try:
        ensure_index_loaded()
        
        series_data = INDEX_DATA.get("series", {})
        
        if not series_data:
            return "No sermon series found in the index."
        
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [f"# All Sermon Series ({len(series_data)} found)\n"]
            for series_name in sorted(series_data.keys()):
                series = series_data[series_name]
                themes = ", ".join(series.get("themes", [])) if series.get("themes") else "None"
                output.append(f"- **{series_name}** ({series['count']} sermon(s))")
                output.append(f"  - Themes: {themes}")
            return "\n".join(output)
        else:
            result = [
                {
                    "name": name,
                    "count": data["count"],
                    "themes": data.get("themes", [])
                }
                for name, data in sorted(series_data.items())
            ]
            return json.dumps(result, indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error listing series: {type(e).__name__}: {str(e)}"


class NaturalLanguageSearchInput(BaseModel):
    """Input for natural language search."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    query: str = Field(
        ...,
        description="Natural language query (e.g., 'sermons about prayer and faith', 'what do I have on suffering?')",
        min_length=1
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_search_natural",
    annotations={
        "title": "Natural Language Search",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": False,
        "openWorldHint": True
    }
)
async def natural_language_search(params: NaturalLanguageSearchInput) -> str:
    """Search sermons using natural language queries with AI interpretation.
    
    Uses Claude AI to interpret the query and determine the best search strategy.
    This tool can understand questions like 'sermons about prayer' or 'what do I have on Romans 8?'
    and automatically choose between theme, scripture, or book searches.
    
    Note: This tool makes API calls to Claude and requires ANTHROPIC_API_KEY environment variable.
    
    Args:
        params (NaturalLanguageSearchInput): Contains:
            - query (str): Natural language question or search request
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Search results with AI interpretation, showing:
            - How the query was interpreted
            - Search strategy used
            - Matching sermons with details
    """
    try:
        ensure_index_loaded()
        
        # Initialize Anthropic client if needed
        global ANTHROPIC_CLIENT
        if ANTHROPIC_CLIENT is None:
            api_key = os.environ.get('ANTHROPIC_API_KEY')
            if not api_key:
                return "Error: ANTHROPIC_API_KEY environment variable not set. Natural language search requires Claude API access."
            ANTHROPIC_CLIENT = anthropic.Anthropic(api_key=api_key)
        
        # Get available data for context
        available_themes = list(set(
            data["theme"] for data in INDEX_DATA["themes"].values()
        ))[:50]
        available_books = list(set(
            ref.split()[0] for ref in INDEX_DATA["scriptures"].keys()
        ))[:30]
        available_series = INDEX_DATA.get("series", {})
        series_names = list(available_series.keys()) if available_series else []
        
        # Ask Claude to interpret the query
        prompt = f"""You are a search assistant for a sermon library. Interpret the user's query and determine the best search strategy.

Available search methods:
1. theme - Search by theological theme
2. scripture - Search by Bible reference
3. book - Search by book of the Bible
4. series - Search by sermon series

Index contains {INDEX_DATA['metadata']['total_documents']} sermons in {INDEX_DATA['metadata'].get('total_series', 0)} series.
Sample themes: {', '.join(available_themes[:20])}
Referenced books: {', '.join(available_books[:20])}
Available series: {', '.join(series_names[:15]) if series_names else 'None'}

User query: "{params.query}"

Respond with JSON only:
{{
  "interpretation": "Brief explanation",
  "search_strategy": "theme|scripture|book|series",
  "search_term": "the term to search for"
}}"""

        message = ANTHROPIC_CLIENT.messages.create(
            model="claude-sonnet-4-20250514",
            max_tokens=500,
            messages=[{"role": "user", "content": prompt}]
        )
        
        response_text = message.content[0].text.strip()
        if response_text.startswith("```"):
            lines = response_text.split('\n')
            response_text = '\n'.join(lines[1:-1])
        if response_text.startswith("```json"):
            response_text = response_text[7:]
        if response_text.endswith("```"):
            response_text = response_text[:-3]
        
        interpretation = json.loads(response_text.strip())
        
        # Execute the search
        strategy = interpretation["search_strategy"]
        term = interpretation["search_term"]
        
        if strategy == "theme":
            results = search_by_theme_helper(term)
        elif strategy == "scripture":
            results = search_by_scripture_helper(term)
        elif strategy == "book":
            results = search_by_book_helper(term)
        elif strategy == "series":
            results = search_by_series_helper(term)
        else:
            return f"Error: Unknown search strategy '{strategy}'"
        
        # Format output
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [
                "# Natural Language Search Results\n",
                f"**Query:** {params.query}\n",
                f"**Interpretation:** {interpretation['interpretation']}\n",
                f"**Search Strategy:** {strategy} search for '{term}'\n",
                f"**Results Found:** {len(results)}\n",
                "---\n"
            ]
            output.append(format_markdown_results(results))
            return "\n".join(output)
        else:
            return json.dumps({
                "query": params.query,
                "interpretation": interpretation,
                "results": results,
                "count": len(results)
            }, indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error in natural language search: {type(e).__name__}: {str(e)}"


class ListInput(BaseModel):
    """Input for listing themes or scriptures."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    limit: Optional[int] = Field(
        default=50,
        description="Maximum number of items to return",
        ge=1,
        le=500
    )
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_list_themes",
    annotations={
        "title": "List All Themes",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def list_themes(params: ListInput) -> str:
    """List all theological themes found in the sermon index.
    
    Returns all unique themes with their occurrence counts, sorted by frequency.
    
    Args:
        params (ListInput): Contains:
            - limit (int): Maximum themes to return (default: 50, max: 500)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: List of themes with counts
    """
    try:
        ensure_index_loaded()
        
        # Sort themes by count
        themes = sorted(
            [(data["theme"], data["count"]) for data in INDEX_DATA["themes"].values()],
            key=lambda x: x[1],
            reverse=True
        )[:params.limit]
        
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [f"# All Themes ({len(themes)} shown)\n"]
            for theme, count in themes:
                output.append(f"- **{theme}**: {count} sermon(s)")
            return "\n".join(output)
        else:
            return json.dumps([{"theme": t, "count": c} for t, c in themes], indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error listing themes: {type(e).__name__}: {str(e)}"


@mcp.tool(
    name="sermon_index_list_scriptures",
    annotations={
        "title": "List All Scriptures",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def list_scriptures(params: ListInput) -> str:
    """List all scripture references found in the sermon index.
    
    Returns all unique scripture references with their occurrence counts, sorted by frequency.
    
    Args:
        params (ListInput): Contains:
            - limit (int): Maximum scriptures to return (default: 50, max: 500)
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: List of scripture references with counts
    """
    try:
        ensure_index_loaded()
        
        # Sort scriptures by count
        scriptures = sorted(
            [(ref, data["count"]) for ref, data in INDEX_DATA["scriptures"].items()],
            key=lambda x: x[1],
            reverse=True
        )[:params.limit]
        
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [f"# All Scripture References ({len(scriptures)} shown)\n"]
            for scripture, count in scriptures:
                output.append(f"- **{scripture}**: {count} sermon(s)")
            return "\n".join(output)
        else:
            return json.dumps([{"scripture": s, "count": c} for s, c in scriptures], indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error listing scriptures: {type(e).__name__}: {str(e)}"


class GetStatisticsInput(BaseModel):
    """Input for getting index statistics."""
    model_config = ConfigDict(str_strip_whitespace=True, validate_assignment=True)
    
    response_format: ResponseFormat = Field(
        default=ResponseFormat.MARKDOWN,
        description="Output format: 'markdown' for human-readable or 'json' for machine-readable"
    )


@mcp.tool(
    name="sermon_index_statistics",
    annotations={
        "title": "Get Index Statistics",
        "readOnlyHint": True,
        "destructiveHint": False,
        "idempotentHint": True,
        "openWorldHint": False
    }
)
async def get_statistics(params: GetStatisticsInput) -> str:
    """Get comprehensive statistics about the sermon index.
    
    Returns overview statistics including totals, top themes, and most cited scriptures.
    
    Args:
        params (GetStatisticsInput): Contains:
            - response_format (ResponseFormat): 'markdown' or 'json'
    
    Returns:
        str: Statistics including:
            - Total documents, themes, and scriptures
            - Last updated timestamp
            - Top 10 most common themes
            - Top 10 most cited scriptures
    """
    try:
        ensure_index_loaded()
        
        top_themes = sorted(
            [(data["theme"], data["count"]) for data in INDEX_DATA["themes"].values()],
            key=lambda x: x[1],
            reverse=True
        )[:10]
        
        most_cited = sorted(
            [(ref, data["count"]) for ref, data in INDEX_DATA["scriptures"].items()],
            key=lambda x: x[1],
            reverse=True
        )[:10]
        
        if params.response_format == ResponseFormat.MARKDOWN:
            output = [
                "# Sermon Index Statistics\n",
                f"**Total Sermons:** {INDEX_DATA['metadata']['total_documents']}",
                f"**Sermon Series:** {INDEX_DATA['metadata'].get('total_series', 0)}",
                f"**Unique Themes:** {INDEX_DATA['metadata']['total_themes']}",
                f"**Unique Scriptures:** {INDEX_DATA['metadata']['total_scriptures']}",
                f"**Last Updated:** {INDEX_DATA.get('last_updated', 'Unknown')}\n",
                "## Top 10 Themes\n"
            ]
            for theme, count in top_themes:
                output.append(f"- **{theme}**: {count} sermon(s)")
            
            output.append("\n## Most Cited Scriptures\n")
            for scripture, count in most_cited:
                output.append(f"- **{scripture}**: {count} sermon(s)")
            
            return "\n".join(output)
        else:
            return json.dumps({
                "total_documents": INDEX_DATA['metadata']['total_documents'],
                "total_series": INDEX_DATA['metadata'].get('total_series', 0),
                "total_themes": INDEX_DATA['metadata']['total_themes'],
                "total_scriptures": INDEX_DATA['metadata']['total_scriptures'],
                "last_updated": INDEX_DATA.get('last_updated'),
                "top_themes": [{"theme": t, "count": c} for t, c in top_themes],
                "most_cited_scriptures": [{"scripture": s, "count": c} for s, c in most_cited]
            }, indent=2)
    
    except ValueError as e:
        return f"Error: {str(e)}\n\nPlease load the index first using 'sermon_index_load' tool."
    except Exception as e:
        return f"Error getting statistics: {type(e).__name__}: {str(e)}"


# ============================================================================
# Server Entry Point
# ============================================================================

if __name__ == "__main__":
    # Run with stdio transport (for Claude Desktop)
    mcp.run()

#!/usr/bin/env python3
"""
Sermon Search Agent
Provides an AI-powered interface for searching and querying the sermon index.
Can be used by other agents or scripts to find relevant sermons.
"""

import json
import sys
from pathlib import Path
from typing import Dict, List, Optional
import anthropic


class SermonSearchAgent:
    def __init__(self, index_file: str = "sermon_index.json"):
        """
        Initialize the search agent.
        
        Args:
            index_file: Path to the sermon index JSON file
        """
        self.index_file = Path(index_file)
        if not self.index_file.exists():
            raise FileNotFoundError(
                f"Index file not found: {index_file}\n"
                "Please run sermon_indexer.py first to create the index."
            )
        
        with open(self.index_file, 'r') as f:
            self.index = json.load(f)
        
        self.client = anthropic.Anthropic()
    
    def get_all_themes(self) -> List[str]:
        """Get list of all themes in the index."""
        return [data["theme"] for data in self.index["themes"].values()]
    
    def get_all_scriptures(self) -> List[str]:
        """Get list of all scripture references in the index."""
        return list(self.index["scriptures"].keys())
    
    def get_all_documents(self) -> List[Dict]:
        """Get list of all indexed documents with summaries."""
        return [
            {
                "filename": doc["filename"],
                "summary": doc["summary"],
                "themes": doc["themes"],
                "scriptures": [s["reference"] for s in doc["scriptures"]]
            }
            for doc in self.index["documents"].values()
        ]
    
    def search_by_theme(self, theme: str) -> List[Dict]:
        """
        Search for sermons containing a specific theme.
        
        Args:
            theme: Theme to search for (case-insensitive, partial match)
        
        Returns:
            List of matching documents with details
        """
        theme_lower = theme.lower()
        results = []
        
        for theme_key, theme_data in self.index["themes"].items():
            if theme_lower in theme_key:
                for doc_key in theme_data["documents"]:
                    doc = self.index["documents"][doc_key]
                    results.append({
                        "filename": doc["filename"],
                        "filepath": doc["filepath"],
                        "matched_theme": theme_data["theme"],
                        "all_themes": doc["themes"],
                        "summary": doc["summary"],
                        "scriptures": [s["reference"] for s in doc["scriptures"]]
                    })
        
        return results
    
    def search_by_scripture(self, reference: str) -> List[Dict]:
        """
        Search for sermons that reference a specific scripture.
        
        Args:
            reference: Scripture reference to search for (partial match)
        
        Returns:
            List of matching documents with context
        """
        ref_lower = reference.lower()
        results = []
        
        for scripture_ref, scripture_data in self.index["scriptures"].items():
            if ref_lower in scripture_ref.lower():
                for doc_usage in scripture_data["documents"]:
                    doc = self.index["documents"][doc_usage["document"]]
                    results.append({
                        "filename": doc["filename"],
                        "filepath": doc["filepath"],
                        "scripture": scripture_ref,
                        "context": doc_usage["context"],
                        "summary": doc["summary"],
                        "all_themes": doc["themes"]
                    })
        
        return results
    
    def search_by_book(self, book: str) -> List[Dict]:
        """
        Search for sermons that reference any verse from a specific book of the Bible.
        
        Args:
            book: Book name (e.g., "John", "Romans", "Genesis")
        
        Returns:
            List of matching documents
        """
        book_lower = book.lower()
        results = []
        seen_docs = set()
        
        for scripture_ref in self.index["scriptures"].keys():
            if scripture_ref.lower().startswith(book_lower):
                for doc_usage in self.index["scriptures"][scripture_ref]["documents"]:
                    doc_key = doc_usage["document"]
                    if doc_key not in seen_docs:
                        seen_docs.add(doc_key)
                        doc = self.index["documents"][doc_key]
                        # Get all scriptures from this book
                        book_scriptures = [
                            s["reference"] for s in doc["scriptures"]
                            if s["reference"].lower().startswith(book_lower)
                        ]
                        results.append({
                            "filename": doc["filename"],
                            "filepath": doc["filepath"],
                            "book_scriptures": book_scriptures,
                            "summary": doc["summary"],
                            "all_themes": doc["themes"]
                        })
        
        return results
    
    def natural_language_search(self, query: str) -> Dict:
        """
        Use Claude to interpret a natural language query and search the index.
        
        Args:
            query: Natural language search query
        
        Returns:
            Dict with interpretation and results
        """
        # Create a summary of available data for Claude
        index_summary = {
            "total_documents": self.index["metadata"]["total_documents"],
            "available_themes": self.get_all_themes()[:50],  # Top 50 themes
            "available_books": list(set(
                ref.split()[0] for ref in self.index["scriptures"].keys()
            ))[:30],  # Top 30 books
            "sample_documents": [
                {
                    "filename": doc["filename"],
                    "summary": doc["summary"],
                    "themes": doc["themes"]
                }
                for doc in list(self.index["documents"].values())[:5]
            ]
        }
        
        prompt = f"""You are a search assistant for a sermon library. Interpret the user's query and determine the best search strategy.

Available search methods:
1. theme - Search by theological theme
2. scripture - Search by Bible reference
3. book - Search by book of the Bible
4. multiple - Combine multiple searches

Index summary:
- Total sermons: {index_summary['total_documents']}
- Available themes: {', '.join(index_summary['available_themes'])}
- Referenced books: {', '.join(index_summary['available_books'])}

User query: "{query}"

Analyze the query and respond with JSON:
{{
  "interpretation": "Brief explanation of what you understood",
  "search_strategy": "theme|scripture|book|multiple",
  "search_params": {{
    "theme": "theme to search" or null,
    "scripture": "scripture reference" or null,
    "book": "book name" or null
  }},
  "explanation": "Why this search strategy was chosen"
}}

Return ONLY the JSON, no other text."""

        try:
            message = self.client.messages.create(
                model="claude-sonnet-4-20250514",
                max_tokens=1000,
                messages=[{"role": "user", "content": prompt}]
            )
            
            response_text = message.content[0].text.strip()
            
            # Clean up response
            if response_text.startswith("```"):
                lines = response_text.split('\n')
                response_text = '\n'.join(lines[1:-1])
            if response_text.startswith("```json"):
                response_text = response_text[7:]
            if response_text.endswith("```"):
                response_text = response_text[:-3]
            
            interpretation = json.loads(response_text.strip())
            
            # Execute the search
            results = []
            params = interpretation["search_params"]
            
            if params.get("theme"):
                results.extend(self.search_by_theme(params["theme"]))
            if params.get("scripture"):
                results.extend(self.search_by_scripture(params["scripture"]))
            if params.get("book"):
                results.extend(self.search_by_book(params["book"]))
            
            # Remove duplicates
            seen = set()
            unique_results = []
            for r in results:
                if r["filename"] not in seen:
                    seen.add(r["filename"])
                    unique_results.append(r)
            
            return {
                "query": query,
                "interpretation": interpretation,
                "results": unique_results,
                "count": len(unique_results)
            }
            
        except Exception as e:
            return {
                "query": query,
                "error": str(e),
                "results": [],
                "count": 0
            }
    
    def get_related_sermons(self, filename: str, limit: int = 5) -> List[Dict]:
        """
        Find sermons related to a given sermon based on shared themes.
        
        Args:
            filename: Name of the sermon file
            limit: Maximum number of related sermons to return
        
        Returns:
            List of related sermons with similarity scores
        """
        # Find the document
        target_doc = None
        for doc in self.index["documents"].values():
            if doc["filename"] == filename:
                target_doc = doc
                break
        
        if not target_doc:
            return []
        
        target_themes = set(t.lower() for t in target_doc["themes"])
        
        # Score other documents by theme overlap
        scored_docs = []
        for doc_key, doc in self.index["documents"].items():
            if doc["filename"] == filename:
                continue
            
            doc_themes = set(t.lower() for t in doc["themes"])
            overlap = len(target_themes & doc_themes)
            
            if overlap > 0:
                scored_docs.append({
                    "filename": doc["filename"],
                    "filepath": doc["filepath"],
                    "summary": doc["summary"],
                    "shared_themes": list(target_themes & doc_themes),
                    "similarity_score": overlap
                })
        
        # Sort by similarity and return top N
        scored_docs.sort(key=lambda x: x["similarity_score"], reverse=True)
        return scored_docs[:limit]


def main():
    """Command-line interface for the search agent."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Search sermon index with AI assistance")
    parser.add_argument("--index-file", default="sermon_index.json",
                       help="Path to index file (default: sermon_index.json)")
    parser.add_argument("--query", help="Natural language search query")
    parser.add_argument("--theme", help="Search by theme")
    parser.add_argument("--scripture", help="Search by scripture reference")
    parser.add_argument("--book", help="Search by book of the Bible")
    parser.add_argument("--related", help="Find sermons related to this filename")
    parser.add_argument("--list-themes", action="store_true", help="List all themes")
    parser.add_argument("--list-scriptures", action="store_true", help="List all scriptures")
    parser.add_argument("--json", action="store_true", help="Output results as JSON")
    
    args = parser.parse_args()
    
    try:
        agent = SermonSearchAgent(args.index_file)
    except FileNotFoundError as e:
        print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)
    
    results = None
    
    if args.list_themes:
        themes = agent.get_all_themes()
        if args.json:
            print(json.dumps(themes, indent=2))
        else:
            print(f"\nAll Themes ({len(themes)}):")
            for theme in sorted(themes):
                print(f"  • {theme}")
    
    elif args.list_scriptures:
        scriptures = agent.get_all_scriptures()
        if args.json:
            print(json.dumps(scriptures, indent=2))
        else:
            print(f"\nAll Scripture References ({len(scriptures)}):")
            for scripture in sorted(scriptures):
                print(f"  • {scripture}")
    
    elif args.query:
        result = agent.natural_language_search(args.query)
        if args.json:
            print(json.dumps(result, indent=2))
        else:
            print(f"\nQuery: {result['query']}")
            print(f"Interpretation: {result['interpretation']['interpretation']}")
            print(f"Strategy: {result['interpretation']['search_strategy']}")
            print(f"\nFound {result['count']} sermons:")
            for r in result['results']:
                print(f"\n• {r['filename']}")
                print(f"  {r['summary']}")
                if 'matched_theme' in r:
                    print(f"  Theme: {r['matched_theme']}")
                if 'scripture' in r:
                    print(f"  Scripture: {r['scripture']}")
    
    elif args.theme:
        results = agent.search_by_theme(args.theme)
    
    elif args.scripture:
        results = agent.search_by_scripture(args.scripture)
    
    elif args.book:
        results = agent.search_by_book(args.book)
    
    elif args.related:
        results = agent.get_related_sermons(args.related)
        if args.json:
            print(json.dumps(results, indent=2))
        else:
            print(f"\nSermons related to '{args.related}':")
            for r in results:
                print(f"\n• {r['filename']} (similarity: {r['similarity_score']})")
                print(f"  Shared themes: {', '.join(r['shared_themes'])}")
                print(f"  {r['summary']}")
        return
    
    else:
        print("Please specify a search option. Use --help for usage information.")
        sys.exit(1)
    
    # Display results for theme/scripture/book searches
    if results is not None:
        if args.json:
            print(json.dumps(results, indent=2))
        else:
            print(f"\nFound {len(results)} sermons:")
            for r in results:
                print(f"\n• {r['filename']}")
                print(f"  {r['summary']}")
                if 'matched_theme' in r:
                    print(f"  Matched theme: {r['matched_theme']}")
                if 'scripture' in r:
                    print(f"  Scripture: {r['scripture']}")
                    print(f"  Context: {r['context']}")


if __name__ == "__main__":
    main()

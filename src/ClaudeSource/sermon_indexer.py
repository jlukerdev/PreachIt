#!/usr/bin/env python3
"""
Sermon Document Indexer
Analyzes Word documents containing sermon outlines to extract themes, scripture references,
and maintain a searchable index.
"""

import os
import json
import hashlib
import subprocess
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Set, Optional
import anthropic


class SermonIndexer:
    def __init__(self, documents_dir: str, index_file: str = "sermon_index.json"):
        """
        Initialize the sermon indexer.
        
        Args:
            documents_dir: Path to directory containing sermon .docx files
            index_file: Path to store the index JSON file
        """
        self.documents_dir = Path(documents_dir)
        self.index_file = Path(index_file)
        self.client = anthropic.Anthropic()  # Uses ANTHROPIC_API_KEY env variable
        self.index = self._load_index()
        
    def _load_index(self) -> Dict:
        """Load existing index or create new one."""
        if self.index_file.exists():
            with open(self.index_file, 'r') as f:
                return json.load(f)
        return {
            "last_updated": None,
            "documents": {},
            "themes": {},
            "scriptures": {},
            "metadata": {
                "total_documents": 0,
                "total_themes": 0,
                "total_scriptures": 0
            }
        }
    
    def _save_index(self):
        """Save index to disk."""
        self.index["last_updated"] = datetime.now().isoformat()
        with open(self.index_file, 'w') as f:
            json.dump(self.index, indent=2, fp=f)
        print(f"\n✓ Index saved to {self.index_file}")
    
    def _get_file_hash(self, filepath: Path) -> str:
        """Calculate MD5 hash of file for change detection."""
        hash_md5 = hashlib.md5()
        with open(filepath, "rb") as f:
            for chunk in iter(lambda: f.read(4096), b""):
                hash_md5.update(chunk)
        return hash_md5.hexdigest()
    
    def _extract_text_from_docx(self, filepath: Path) -> str:
        """Extract text from Word document using pandoc."""
        try:
            result = subprocess.run(
                ['pandoc', '--track-changes=all', str(filepath), '-t', 'plain'],
                capture_output=True,
                text=True,
                check=True
            )
            return result.stdout
        except subprocess.CalledProcessError as e:
            print(f"Error extracting text from {filepath}: {e}")
            return ""
    
    def _analyze_sermon_with_claude(self, text: str, filename: str) -> Dict:
        """
        Use Claude to analyze sermon content and extract themes and scripture references.
        
        Returns a dict with:
            - themes: List of key theological themes
            - scriptures: List of scripture references with context
            - summary: Brief summary of the sermon's main point
        """
        prompt = f"""Analyze this sermon outline and extract the following information:

1. **Key Themes**: Identify 3-7 major theological themes or topics covered (e.g., "grace", "redemption", "faith and works", "prayer", "suffering", etc.)

2. **Scripture References**: List all Bible verses referenced, including:
   - The reference (e.g., "John 3:16", "Romans 8:28-30")
   - Brief context of how it's used (1 sentence)

3. **Summary**: Provide a 2-3 sentence summary of the sermon's main message

Format your response as JSON:
{{
  "themes": ["theme1", "theme2", ...],
  "scriptures": [
    {{"reference": "Book Chapter:Verse", "context": "How it's used in the sermon"}},
    ...
  ],
  "summary": "Brief summary of main message"
}}

SERMON OUTLINE:
{text}

Return ONLY the JSON object, no other text."""

        try:
            message = self.client.messages.create(
                model="claude-sonnet-4-20250514",
                max_tokens=2000,
                messages=[{"role": "user", "content": prompt}]
            )
            
            response_text = message.content[0].text.strip()
            
            # Remove markdown code fences if present
            if response_text.startswith("```"):
                lines = response_text.split('\n')
                response_text = '\n'.join(lines[1:-1])
            if response_text.startswith("```json"):
                response_text = response_text[7:]
            if response_text.endswith("```"):
                response_text = response_text[:-3]
            
            return json.loads(response_text.strip())
            
        except Exception as e:
            print(f"Error analyzing sermon with Claude: {e}")
            return {
                "themes": [],
                "scriptures": [],
                "summary": "Error analyzing document"
            }
    
    def _find_docx_files(self) -> List[Path]:
        """Find all .docx files in the documents directory."""
        if not self.documents_dir.exists():
            raise FileNotFoundError(f"Documents directory not found: {self.documents_dir}")
        
        docx_files = list(self.documents_dir.glob("*.docx"))
        # Filter out temporary files (starting with ~$)
        docx_files = [f for f in docx_files if not f.name.startswith("~$")]
        return docx_files
    
    def _needs_processing(self, filepath: Path) -> bool:
        """Check if document needs to be processed (new or modified)."""
        file_key = str(filepath.relative_to(self.documents_dir))
        current_hash = self._get_file_hash(filepath)
        
        if file_key not in self.index["documents"]:
            return True
        
        return self.index["documents"][file_key].get("hash") != current_hash
    
    def _update_global_indexes(self):
        """Update the global theme and scripture indexes."""
        themes_index = {}
        scriptures_index = {}
        
        for doc_key, doc_data in self.index["documents"].items():
            # Index themes
            for theme in doc_data.get("themes", []):
                theme_lower = theme.lower()
                if theme_lower not in themes_index:
                    themes_index[theme_lower] = {
                        "theme": theme,
                        "count": 0,
                        "documents": []
                    }
                themes_index[theme_lower]["count"] += 1
                themes_index[theme_lower]["documents"].append(doc_key)
            
            # Index scriptures
            for scripture in doc_data.get("scriptures", []):
                ref = scripture["reference"]
                if ref not in scriptures_index:
                    scriptures_index[ref] = {
                        "count": 0,
                        "documents": []
                    }
                scriptures_index[ref]["count"] += 1
                scriptures_index[ref]["documents"].append({
                    "document": doc_key,
                    "context": scripture["context"]
                })
        
        self.index["themes"] = themes_index
        self.index["scriptures"] = scriptures_index
        self.index["metadata"]["total_documents"] = len(self.index["documents"])
        self.index["metadata"]["total_themes"] = len(themes_index)
        self.index["metadata"]["total_scriptures"] = len(scriptures_index)
    
    def index_documents(self, force_reindex: bool = False):
        """
        Index all documents in the directory.
        
        Args:
            force_reindex: If True, reprocess all documents regardless of changes
        """
        docx_files = self._find_docx_files()
        
        if not docx_files:
            print(f"No .docx files found in {self.documents_dir}")
            return
        
        print(f"Found {len(docx_files)} sermon documents")
        
        processed = 0
        skipped = 0
        
        for filepath in docx_files:
            file_key = str(filepath.relative_to(self.documents_dir))
            
            if not force_reindex and not self._needs_processing(filepath):
                print(f"⊘ Skipping {filepath.name} (unchanged)")
                skipped += 1
                continue
            
            print(f"\n▶ Processing {filepath.name}...")
            
            # Extract text
            text = self._extract_text_from_docx(filepath)
            if not text:
                print(f"  Warning: No text extracted from {filepath.name}")
                continue
            
            # Analyze with Claude
            print(f"  Analyzing with Claude...")
            analysis = self._analyze_sermon_with_claude(text, filepath.name)
            
            # Store in index
            self.index["documents"][file_key] = {
                "filename": filepath.name,
                "filepath": str(filepath),
                "hash": self._get_file_hash(filepath),
                "last_modified": datetime.fromtimestamp(filepath.stat().st_mtime).isoformat(),
                "indexed_at": datetime.now().isoformat(),
                "themes": analysis.get("themes", []),
                "scriptures": analysis.get("scriptures", []),
                "summary": analysis.get("summary", "")
            }
            
            print(f"  ✓ Found {len(analysis.get('themes', []))} themes, "
                  f"{len(analysis.get('scriptures', []))} scripture references")
            processed += 1
        
        # Update global indexes
        if processed > 0:
            print(f"\n▶ Updating global indexes...")
            self._update_global_indexes()
            self._save_index()
        
        print(f"\n{'='*60}")
        print(f"Indexing complete!")
        print(f"  Processed: {processed}")
        print(f"  Skipped: {skipped}")
        print(f"  Total documents indexed: {self.index['metadata']['total_documents']}")
        print(f"  Total unique themes: {self.index['metadata']['total_themes']}")
        print(f"  Total unique scriptures: {self.index['metadata']['total_scriptures']}")
        print(f"{'='*60}")
    
    def search_themes(self, query: str) -> List[Dict]:
        """Search for sermons by theme."""
        query_lower = query.lower()
        results = []
        
        for theme_key, theme_data in self.index["themes"].items():
            if query_lower in theme_key:
                for doc_key in theme_data["documents"]:
                    doc = self.index["documents"][doc_key]
                    results.append({
                        "document": doc["filename"],
                        "theme": theme_data["theme"],
                        "summary": doc["summary"]
                    })
        
        return results
    
    def search_scripture(self, reference: str) -> List[Dict]:
        """Search for sermons by scripture reference."""
        results = []
        
        for scripture_ref, scripture_data in self.index["scriptures"].items():
            if reference.lower() in scripture_ref.lower():
                for doc_usage in scripture_data["documents"]:
                    doc = self.index["documents"][doc_usage["document"]]
                    results.append({
                        "document": doc["filename"],
                        "scripture": scripture_ref,
                        "context": doc_usage["context"],
                        "summary": doc["summary"]
                    })
        
        return results
    
    def get_statistics(self) -> Dict:
        """Get index statistics."""
        return {
            "total_documents": self.index["metadata"]["total_documents"],
            "total_themes": self.index["metadata"]["total_themes"],
            "total_scriptures": self.index["metadata"]["total_scriptures"],
            "last_updated": self.index["last_updated"],
            "top_themes": sorted(
                [(data["theme"], data["count"]) for data in self.index["themes"].values()],
                key=lambda x: x[1],
                reverse=True
            )[:10],
            "most_cited_scriptures": sorted(
                [(ref, data["count"]) for ref, data in self.index["scriptures"].items()],
                key=lambda x: x[1],
                reverse=True
            )[:10]
        }


def main():
    """Command-line interface for the sermon indexer."""
    import argparse
    
    parser = argparse.ArgumentParser(description="Index and search sermon documents")
    parser.add_argument("documents_dir", help="Directory containing sermon .docx files")
    parser.add_argument("--index-file", default="sermon_index.json",
                       help="Path to index file (default: sermon_index.json)")
    parser.add_argument("--reindex", action="store_true",
                       help="Force reindex of all documents")
    parser.add_argument("--search-theme", help="Search for sermons by theme")
    parser.add_argument("--search-scripture", help="Search for sermons by scripture")
    parser.add_argument("--stats", action="store_true", help="Show index statistics")
    
    args = parser.parse_args()
    
    indexer = SermonIndexer(args.documents_dir, args.index_file)
    
    if args.search_theme:
        results = indexer.search_themes(args.search_theme)
        print(f"\nFound {len(results)} sermons with theme containing '{args.search_theme}':")
        for r in results:
            print(f"\n• {r['document']}")
            print(f"  Theme: {r['theme']}")
            print(f"  {r['summary']}")
    
    elif args.search_scripture:
        results = indexer.search_scripture(args.search_scripture)
        print(f"\nFound {len(results)} sermons referencing '{args.search_scripture}':")
        for r in results:
            print(f"\n• {r['document']}")
            print(f"  Scripture: {r['scripture']}")
            print(f"  Context: {r['context']}")
            print(f"  {r['summary']}")
    
    elif args.stats:
        stats = indexer.get_statistics()
        print(f"\n{'='*60}")
        print("SERMON INDEX STATISTICS")
        print(f"{'='*60}")
        print(f"Total Documents: {stats['total_documents']}")
        print(f"Total Unique Themes: {stats['total_themes']}")
        print(f"Total Unique Scriptures: {stats['total_scriptures']}")
        print(f"Last Updated: {stats['last_updated']}")
        
        print(f"\nTop 10 Themes:")
        for theme, count in stats['top_themes']:
            print(f"  • {theme}: {count} sermon(s)")
        
        print(f"\nMost Cited Scriptures:")
        for scripture, count in stats['most_cited_scriptures']:
            print(f"  • {scripture}: {count} sermon(s)")
        print(f"{'='*60}")
    
    else:
        # Default: index documents
        indexer.index_documents(force_reindex=args.reindex)


if __name__ == "__main__":
    main()

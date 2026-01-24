# Quick Start Guide - Sermon Indexing System

## 5-Minute Setup

### 1. Install Dependencies

```bash
# Install Python packages
pip install -r requirements.txt

# Install pandoc (choose your OS)
# macOS:
brew install pandoc

# Ubuntu/Debian:
sudo apt-get update && sudo apt-get install pandoc

# Windows: Download from https://pandoc.org/installing.html
```

### 2. Set Your API Key

```bash
export ANTHROPIC_API_KEY='your-api-key-here'
```

**Make it permanent** (add to ~/.bashrc or ~/.zshrc):
```bash
echo 'export ANTHROPIC_API_KEY="your-api-key-here"' >> ~/.bashrc
source ~/.bashrc
```

### 3. Index Your Sermons

```bash
# Make scripts executable
chmod +x sermon_indexer.py sermon_search_agent.py

# Index your sermon documents
./sermon_indexer.py /path/to/your/sermon/documents
```

### 4. Search Your Library

```bash
# Search by theme
./sermon_search_agent.py --theme "grace"

# Search by scripture
./sermon_search_agent.py --scripture "John 3:16"

# Natural language search
./sermon_search_agent.py --query "sermons about faith and prayer"

# View statistics
./sermon_indexer.py /path/to/sermons --stats
```

## Try the Demo

Want to see it in action first? Run the demo:

```bash
# Make demo executable
chmod +x test_demo.py

# Run demonstration
./test_demo.py
```

This will:
1. Create 5 sample sermon documents
2. Index them automatically
3. Show various search examples
4. Demonstrate incremental updates

## Common Commands

```bash
# Index new sermons (only processes new/changed files)
./sermon_indexer.py ~/Sermons

# Force reindex everything
./sermon_indexer.py ~/Sermons --reindex

# Search commands
./sermon_search_agent.py --theme "redemption"
./sermon_search_agent.py --scripture "Romans 8"
./sermon_search_agent.py --book "Ephesians"
./sermon_search_agent.py --query "what do I have on the Holy Spirit?"

# List all themes/scriptures
./sermon_search_agent.py --list-themes
./sermon_search_agent.py --list-scriptures

# Find related sermons
./sermon_search_agent.py --related "Easter_2024.docx"

# Get JSON output (for other scripts)
./sermon_search_agent.py --theme "grace" --json
```

## Troubleshooting

**"Command not found: ./sermon_indexer.py"**
→ Run: `chmod +x sermon_indexer.py sermon_search_agent.py`

**"ANTHROPIC_API_KEY not set"**
→ Run: `export ANTHROPIC_API_KEY='your-key'`

**"pandoc: command not found"**
→ Install pandoc (see step 1)

**"No .docx files found"**
→ Check your path and ensure files end in `.docx`

## Next Steps

1. Index your sermon library
2. Explore search capabilities
3. Integrate with your workflow
4. See README.md for advanced usage

## Using in Your Own Scripts

```python
from sermon_search_agent import SermonSearchAgent

agent = SermonSearchAgent("sermon_index.json")

# Search by theme
results = agent.search_by_theme("prayer")

# Natural language search
results = agent.natural_language_search("sermons about suffering")

# Get all themes
themes = agent.get_all_themes()
```

## File Locations

After running the indexer:
- **Index file**: `sermon_index.json` (in current directory)
- **Your sermons**: Unchanged in their original location
- **Scripts**: Keep these in a dedicated folder

## Tips

✓ Run indexer weekly after adding new sermons
✓ Backup your `sermon_index.json` file
✓ Use descriptive sermon filenames
✓ Keep sermon outlines well-structured

That's it! You're ready to start organizing and searching your sermon library.

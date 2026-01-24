# Sermon Document Indexing System

An AI-powered system for indexing and searching Christian sermon outlines stored as Word documents. This system uses Claude AI to intelligently extract themes, scripture references, and maintain a searchable index that can be queried by other agents or scripts.

## Features

- **Automated Document Processing**: Scans directories for `.docx` files and extracts content
- **AI-Powered Analysis**: Uses Claude to identify theological themes and scripture references
- **Incremental Updates**: Only processes new or modified documents to save time and API costs
- **Searchable Index**: Query by theme, scripture, book of the Bible, or natural language
- **Agent-Friendly**: JSON-based index designed for easy consumption by other AI agents
- **Related Sermon Discovery**: Find sermons with similar themes
- **Statistics and Insights**: View most common themes and frequently cited scriptures

## Prerequisites

1. **Python 3.8+** installed on your system
2. **Anthropic API Key**: Sign up at https://console.anthropic.com
3. **pandoc**: For extracting text from Word documents

### Installing Dependencies

#### macOS (using Homebrew)
```bash
brew install pandoc
pip install anthropic
```

#### Ubuntu/Debian Linux
```bash
sudo apt-get update
sudo apt-get install pandoc
pip install anthropic
```

#### Windows
1. Download and install pandoc from https://pandoc.org/installing.html
2. Install Python packages:
```bash
pip install anthropic
```

## Setup

1. **Set your Anthropic API key as an environment variable:**

```bash
export ANTHROPIC_API_KEY='your-api-key-here'
```

To make this permanent, add it to your `~/.bashrc`, `~/.zshrc`, or equivalent:
```bash
echo 'export ANTHROPIC_API_KEY="your-api-key-here"' >> ~/.bashrc
source ~/.bashrc
```

2. **Make the scripts executable:**

```bash
chmod +x sermon_indexer.py sermon_search_agent.py
```

## Usage

### 1. Initial Indexing

First, index all your sermon documents:

```bash
./sermon_indexer.py /path/to/sermon/documents
```

This will:
- Scan the directory for `.docx` files
- Extract text from each document
- Use Claude AI to analyze themes and scriptures
- Create a `sermon_index.json` file

**Example:**
```bash
./sermon_indexer.py ~/Documents/Sermons
```

**Options:**
- `--index-file PATH`: Specify custom index file location (default: `sermon_index.json`)
- `--reindex`: Force reindex of all documents (useful after major changes)

### 2. Incremental Updates

When you add new sermons to your directory, simply run the indexer again:

```bash
./sermon_indexer.py ~/Documents/Sermons
```

Only new or modified documents will be processed, saving time and API costs.

### 3. View Statistics

See what's in your index:

```bash
./sermon_indexer.py ~/Documents/Sermons --stats
```

Output shows:
- Total number of indexed documents
- Total unique themes identified
- Total unique scripture references
- Top 10 most common themes
- Most frequently cited scriptures

### 4. Search the Index

#### Search by Theme

```bash
./sermon_search_agent.py --theme "grace"
```

#### Search by Scripture Reference

```bash
./sermon_search_agent.py --scripture "John 3:16"
./sermon_search_agent.py --scripture "Romans 8"
```

#### Search by Book of the Bible

```bash
./sermon_search_agent.py --book "Ephesians"
```

#### Natural Language Search (AI-Powered)

The agent can interpret natural language queries:

```bash
./sermon_search_agent.py --query "sermons about prayer and faith"
./sermon_search_agent.py --query "what do I have on the Gospel of John?"
./sermon_search_agent.py --query "find sermons dealing with suffering"
```

#### Find Related Sermons

```bash
./sermon_search_agent.py --related "Easter_2024_Sermon.docx"
```

#### List All Themes or Scriptures

```bash
./sermon_search_agent.py --list-themes
./sermon_search_agent.py --list-scriptures
```

#### JSON Output (for other scripts/agents)

```bash
./sermon_search_agent.py --theme "redemption" --json
```

## Index File Format

The `sermon_index.json` file is structured for easy consumption by AI agents and scripts:

```json
{
  "last_updated": "2025-01-23T10:30:00",
  "metadata": {
    "total_documents": 25,
    "total_themes": 45,
    "total_scriptures": 120
  },
  "documents": {
    "sermon1.docx": {
      "filename": "sermon1.docx",
      "filepath": "/full/path/to/sermon1.docx",
      "hash": "abc123...",
      "themes": ["grace", "salvation", "faith"],
      "scriptures": [
        {
          "reference": "Ephesians 2:8-9",
          "context": "Used to demonstrate salvation by grace through faith"
        }
      ],
      "summary": "This sermon explores the concept of grace..."
    }
  },
  "themes": {
    "grace": {
      "theme": "grace",
      "count": 12,
      "documents": ["sermon1.docx", "sermon5.docx", ...]
    }
  },
  "scriptures": {
    "Ephesians 2:8-9": {
      "count": 5,
      "documents": [
        {
          "document": "sermon1.docx",
          "context": "Used to demonstrate salvation..."
        }
      ]
    }
  }
}
```

## Using the Search Agent in Your Own Scripts

### Python Example

```python
from sermon_search_agent import SermonSearchAgent

# Initialize the agent
agent = SermonSearchAgent("sermon_index.json")

# Search by theme
results = agent.search_by_theme("prayer")
for sermon in results:
    print(f"{sermon['filename']}: {sermon['summary']}")

# Natural language search
result = agent.natural_language_search("sermons about the Holy Spirit")
print(f"Found {result['count']} sermons")
for sermon in result['results']:
    print(f"- {sermon['filename']}")

# Get related sermons
related = agent.get_related_sermons("Easter_2024.docx", limit=3)
for sermon in related:
    print(f"{sermon['filename']} (similarity: {sermon['similarity_score']})")
```

### API Methods

**SermonSearchAgent** provides these methods:

- `get_all_themes()` → List of all themes
- `get_all_scriptures()` → List of all scripture references
- `get_all_documents()` → List of all documents with summaries
- `search_by_theme(theme)` → Search for sermons by theme
- `search_by_scripture(reference)` → Search by scripture reference
- `search_by_book(book)` → Search by book of the Bible
- `natural_language_search(query)` → AI-powered natural language search
- `get_related_sermons(filename, limit)` → Find similar sermons

## Tips for Best Results

1. **Consistent File Naming**: Use descriptive filenames (e.g., `2024-01-15_Grace_Through_Faith.docx`)

2. **Structured Outlines**: The AI works best with well-organized sermon outlines that include:
   - Clear headings
   - Scripture references
   - Main points and sub-points

3. **Regular Updates**: Run the indexer weekly after adding new sermons

4. **Backup Your Index**: Keep a backup of `sermon_index.json` to preserve your work

5. **API Costs**: The initial indexing uses Claude API calls (one per document). Incremental updates only process new/changed documents, minimizing costs.

## Troubleshooting

### "No .docx files found"
- Verify the path to your documents directory
- Ensure files have `.docx` extension (not `.doc`)

### "Error extracting text from document"
- Make sure pandoc is installed: `pandoc --version`
- Check that the Word document isn't corrupted
- Ensure the file isn't password-protected

### "API Error"
- Verify your `ANTHROPIC_API_KEY` environment variable is set
- Check your API key is valid at https://console.anthropic.com
- Ensure you have API credits available

### Permission Denied
- Make scripts executable: `chmod +x sermon_indexer.py sermon_search_agent.py`

## Advanced Usage

### Custom Index Location

```bash
# Index with custom location
./sermon_indexer.py ~/Sermons --index-file ~/sermon_data/my_index.json

# Search using custom index
./sermon_search_agent.py --index-file ~/sermon_data/my_index.json --query "faith"
```

### Multiple Sermon Libraries

You can maintain separate indexes for different sermon collections:

```bash
# Youth sermons
./sermon_indexer.py ~/Sermons/Youth --index-file youth_index.json

# Main service sermons
./sermon_indexer.py ~/Sermons/MainService --index-file main_index.json
```

## System Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                  Sermon Documents (.docx)                    │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│              sermon_indexer.py                               │
│  • Scans directory for documents                             │
│  • Extracts text with pandoc                                 │
│  • Analyzes with Claude AI                                   │
│  • Maintains change detection                                │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│              sermon_index.json                               │
│  • Documents with themes & scriptures                        │
│  • Global theme index                                        │
│  • Global scripture index                                    │
│  • Metadata and statistics                                   │
└─────────────────────────────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────┐
│         sermon_search_agent.py                               │
│  • Theme search                                              │
│  • Scripture search                                          │
│  • Natural language queries (AI-powered)                     │
│  • Related sermon discovery                                  │
│  • JSON API for other agents                                 │
└─────────────────────────────────────────────────────────────┘
```

## License

This project is provided as-is for use in ministry and personal sermon organization.

## Support

For issues or questions:
1. Check the troubleshooting section above
2. Verify all prerequisites are installed
3. Check that your sermon documents are valid `.docx` files
4. Ensure your API key is properly configured

## Future Enhancements

Potential features for future versions:
- Web interface for browsing sermons
- Export to different formats (CSV, Markdown, HTML)
- Integration with sermon management platforms
- Support for PDF sermon outlines
- Sermon series tracking and grouping
- Multi-language support

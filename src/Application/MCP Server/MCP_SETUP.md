# Sermon Index MCP Server Setup Guide

This guide will help you set up the Sermon Index MCP server for use with Claude Desktop.

## What is MCP?

MCP (Model Context Protocol) allows Claude Desktop to interact with external tools and data sources. This MCP server enables Claude to search and query your sermon library directly from the chat interface.

## Prerequisites

1. **Claude Desktop** installed on your computer
2. **Python 3.8+** installed
3. **Sermon index created** using the `sermon_indexer.py` script

## Installation Steps

### 1. Install Python Dependencies

```bash
# Install the MCP SDK
pip install mcp anthropic
```

### 2. Make the Server Executable

```bash
chmod +x sermon_index_mcp.py
```

### 3. Configure Claude Desktop

You need to add the MCP server to Claude Desktop's configuration file.

#### On macOS

Edit `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sermon-index": {
      "command": "python",
      "args": [
        "/full/path/to/sermon_index_mcp.py"
      ],
      "env": {
        "ANTHROPIC_API_KEY": "your-api-key-here"
      }
    }
  }
}
```

#### On Windows

Edit `%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "sermon-index": {
      "command": "python",
      "args": [
        "C:\\full\\path\\to\\sermon_index_mcp.py"
      ],
      "env": {
        "ANTHROPIC_API_KEY": "your-api-key-here"
      }
    }
  }
}
```

**Important:** Replace `/full/path/to/sermon_index_mcp.py` with the actual full path to where you saved the MCP server file.

**Note about API Key:** The natural language search feature requires an Anthropic API key. If you don't plan to use natural language search, you can omit the `env` section.

### 4. Restart Claude Desktop

After editing the config file, completely quit and restart Claude Desktop for the changes to take effect.

## Verifying Installation

After restarting Claude Desktop, you should see a small 🔨 (hammer) icon in the input area, indicating that MCP tools are available. Click it to see the available sermon index tools.

## Available Tools

Once configured, Claude Desktop will have access to these tools:

### Core Search Tools
1. **sermon_index_load** - Load your sermon index file (must be called first)
2. **sermon_index_search_theme** - Search by theological theme
3. **sermon_index_search_scripture** - Search by Bible verse reference
4. **sermon_index_search_book** - Search by book of the Bible
5. **sermon_index_search_natural** - Natural language search (requires API key)

### Series Tools
6. **sermon_index_search_series** - Search sermons by series name
7. **sermon_index_series_info** - Get detailed information about a specific series
8. **sermon_index_list_series** - List all sermon series in the index

### Reference Tools
9. **sermon_index_list_themes** - List all themes in the index
10. **sermon_index_list_scriptures** - List all scripture references
11. **sermon_index_statistics** - View index statistics (includes series count)

## Usage Examples

### In Claude Desktop Chat

**First, load your index:**
> "Can you load my sermon index? It's at ~/Documents/sermon_index.json"

Claude will use the `sermon_index_load` tool automatically.

**Search by theme:**
> "Find all sermons about grace"
> "What sermons do I have on prayer?"

**Search by scripture:**
> "Show me sermons that reference Romans 8:28"
> "Which sermons use John 3:16?"

**Search by book:**
> "What sermons reference the book of Ephesians?"

**Search by series:**
> "Show me all sermons in the Easter 2024 series"
> "What sermons are in the Advent series?"

**Get series information:**
> "Tell me about the Easter series"
> "List all my sermon series"

**Natural language search:**
> "Find sermons dealing with faith and suffering"
> "What do I have on the Holy Spirit?"

**Get statistics:**
> "Show me statistics about my sermon library"
> "What are my most common themes?"
> "How many sermon series do I have?"

## Workflow

1. **Create/Update Index**: Use `sermon_indexer.py` to create or update your index
2. **Start Claude Desktop**: The MCP server starts automatically
3. **Load Index**: Ask Claude to load your index file (only needed once per session)
4. **Search**: Ask Claude to search your sermons naturally

## Troubleshooting

### "MCP server not found" or tools don't appear

1. Check that the path in `claude_desktop_config.json` is correct and absolute
2. Verify the file is executable: `ls -l sermon_index_mcp.py`
3. Test the server manually: `python sermon_index_mcp.py --help`
4. Restart Claude Desktop completely

### "Index not loaded" error

You must first load the index with `sermon_index_load` tool before using other search tools. Ask Claude:
> "Load my sermon index from /path/to/sermon_index.json"

### Natural language search not working

1. Verify `ANTHROPIC_API_KEY` is set in the config file
2. Check that your API key is valid
3. Ensure you have API credits available

### Server crashes or errors

Check the MCP server logs:
- **macOS**: `~/Library/Logs/Claude/mcp-server-sermon-index.log`
- **Windows**: `%APPDATA%\Claude\logs\mcp-server-sermon-index.log`

## Advanced Configuration

### Using a Different Python Interpreter

If you use a virtual environment or specific Python version:

```json
{
  "mcpServers": {
    "sermon-index": {
      "command": "/path/to/venv/bin/python",
      "args": [
        "/full/path/to/sermon_index_mcp.py"
      ]
    }
  }
}
```

### Auto-loading Index on Startup

You can modify the MCP server to auto-load a default index file by editing the `sermon_index_mcp.py` file and adding a default path at the top:

```python
# Near the top of the file
DEFAULT_INDEX_PATH = "/Users/yourname/Documents/sermon_index.json"
```

Then in the server initialization, auto-load if the path exists.

## Updating Your Index

When you add new sermons:

1. Organize sermons into series by placing them in subdirectories (e.g., `sermons/Easter 2024/`, `sermons/Advent 2024/`)
2. Mark each series directory with a `.scan` file (empty text file) so the indexer recognizes it
3. Run `./sermon_indexer.py /path/to/sermons` to update the index
4. In Claude Desktop, reload the index by asking Claude to load it again
5. The new sermons and series will be immediately searchable

### Series Organization

Sermons are automatically grouped into series based on their parent directory. For example:

```
sermons/
├── .scan                          # Root marker file
├── Easter 2024/
│   ├── .scan                      # Series marker file
│   ├── faith_that_moves_mountains.docx
│   └── the_gift_of_grace.docx
├── Advent 2024/
│   ├── .scan
│   ├── the_power_of_prayer.docx
│   └── finding_hope_in_trials.docx
└── General/
    ├── .scan
    └── [other sermons]
```

The indexer scans only directories marked with `.scan` files, and sermons in those directories are automatically associated with their series name.

## Security Notes

- The MCP server runs locally on your computer
- Your sermon data never leaves your machine (except for natural language search which sends queries to Anthropic's API)
- The server has read-only access to your index file
- No destructive operations are possible

## Getting Help

If you encounter issues:

1. Check the troubleshooting section above
2. Verify your Python installation: `python --version`
3. Test the indexer works: `./sermon_indexer.py /path/to/sermons --stats`
4. Check Claude Desktop MCP logs for error messages

## Example Claude Desktop Session

```
You: Can you load my sermon index at ~/Documents/sermon_index.json?

Claude: I'll load your sermon index now.
[Uses sermon_index_load tool]
Successfully loaded! You have 25 sermons organized in 3 series with 45 unique themes.

You: Show me my sermon series.

Claude: Let me list your sermon series.
[Uses sermon_index_list_series tool]
You have 3 sermon series:
1. Easter 2024 - 4 sermons with themes: faith, grace, resurrection, salvation
2. Advent 2024 - 3 sermons with themes: hope, prayer, spiritual growth
3. General - 18 sermons with various themes

You: What sermons do I have about grace?

Claude: Let me search for sermons about grace.
[Uses sermon_index_search_theme tool]
I found 5 sermons about grace:
1. The Gift of Grace (Easter 2024 series) - Summary: Grace is the unmerited favor...
2. Grace and Truth (General series) - Summary: Exploring the balance between...
[etc.]

You: Show me the Easter 2024 series

Claude: Let me get the details of the Easter 2024 series.
[Uses sermon_index_series_info tool]
Easter 2024 Series:
4 sermons with themes: faith, grace, love, resurrection, salvation, victory over death
- Faith That Moves Mountains
- The Gift of Grace
- Love One Another
- The Resurrection Hope

You: Show me the most cited scriptures

Claude: [Uses sermon_index_statistics tool]
Here are your most frequently cited scriptures:
1. Romans 8:28 - 8 sermons
2. John 3:16 - 7 sermons
3. Ephesians 2:8-9 - 6 sermons
[etc.]
```

---

That's it! You now have a powerful sermon search system integrated directly into Claude Desktop.

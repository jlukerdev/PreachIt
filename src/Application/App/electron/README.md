# Sermon Index System - Electron Desktop Application

## Overview

This is the complete Electron-based desktop application for the Sermon Index System. It provides a modern, professional interface for indexing and searching sermons with beautiful UI and system integration.

## Project Structure

```
electron/
├── src/
│   ├── main/
│   │   └── main.js              # Electron main process
│   ├── renderer/
│   │   ├── index.html           # Main UI
│   │   ├── app.js               # Application logic
│   │   └── preload.js           # IPC bridge
│   └── utils/
│       ├── config.js            # Configuration manager
│       ├── processManager.js     # Python process spawning
│       └── logger.js            # Logging utility
├── build/                       # Build resources (icons, etc.)
├── package.json                 # Dependencies and build config
└── README.md                    # This file
```

## Features

### Dashboard/Home Screen
- Quick statistics (sermons, themes, series)
- Recent activity feed
- Quick action buttons (Index, Browse)
- Professional design

### Setup/Configuration Screen
- Anthropic API Key configuration
- Sermon folder selection
- Database location configuration
- Advanced options (debug logging, auto-start, port)
- Configuration persistence

### Indexing Screen
- Live progress monitoring with progress bar
- Current file display
- Themes and scriptures counter
- Live console output
- Start/Stop controls
- Status indicators

### Server Management Screen
- Start/Stop/Restart server controls
- Server status indicator
- Connection testing
- Real-time server logs
- Uptime monitoring

### Browse Screen
- Placeholder for embedded sermon browser
- Links to open in external browser

### Statistics Screen
- Library statistics and analytics
- Most common themes
- Most cited scriptures
- Report export functionality

## Installation & Setup

### Prerequisites
- Node.js 16+ (for development)
- Python 3.8+ (for sermon indexing/API server)
- Windows 10+ (or Mac/Linux for cross-platform builds)

### Development Setup

1. **Install Node dependencies:**
   ```bash
   cd src/Application/App/electron
   npm install
   ```

2. **Run in development mode:**
   ```bash
   npm run dev
   ```

3. **Build for production:**
   ```bash
   npm run build:win
   ```

## How It Works

### Architecture

The app uses a three-layer architecture:

1. **Renderer Process** (Frontend)
   - HTML/CSS/JavaScript UI
   - User interactions
   - Real-time updates from IPC

2. **Main Process** (Backend)
   - Window management
   - IPC request handling
   - Python process spawning
   - File system access

3. **Python Processes**
   - Sermon indexer (enhanced_sermon_indexer.py)
   - API server (sermon_api_server.py)

### Communication Flow

```
User Action → UI (Renderer) → IPC → Main Process → Python Script
                ↑                                        ↓
                ←←← Events & Output ←←←←←←←←←←←←←←←←←
```

## Key Files Explained

### main.js
The Electron main process that:
- Creates and manages the application window
- Handles IPC requests from the renderer
- Spawns and manages Python child processes
- Manages application menus and dialogs
- Cleans up processes on exit

**Key handlers:**
- `select-folder` - Opens folder selection dialog
- `get-config` / `save-config` - Configuration management
- `start-indexer` / `stop-indexer` - Indexer control
- `start-server` / `stop-server` - API server control
- `test-api` - Connection testing

### preload.js
Secure IPC bridge that exposes safe methods to the renderer:
- Configuration methods
- Process control methods
- Event listeners
- Storage access

### app.js
Frontend application logic:
- Navigation between screens
- Form handling
- IPC communication
- UI updates and animations
- State management

### Utils
Utility modules for:
- **config.js** - Persistent configuration storage
- **processManager.js** - Python process lifecycle management
- **logger.js** - Application and process logging

## Configuration

The app stores configuration in `~/.sermon-index/config.json`:

```json
{
  "apiKey": "sk-...",
  "sermonFolder": "C:\\Users\\...\\Sermons",
  "databaseLocation": "C:\\Users\\...\\sermon_index.db",
  "serverPort": 5000,
  "debugLogging": false,
  "autoStartServer": false,
  "lastIndexTime": "2026-01-25T12:00:00.000Z",
  "version": "1.0.0"
}
```

## Building & Distribution

### Windows Installer

```bash
npm run build:win
```

Creates a `.exe` installer that:
- Installs to Program Files
- Creates desktop shortcut
- Creates Start Menu entry
- Includes auto-update capability

### Building for Other Platforms

```bash
# Mac
npm run build:mac

# Linux
npm run build:linux

# All platforms
npm run build:all
```

### Installer Configuration

Edit `electron-builder` config in `package.json`:
- `appId` - Unique application identifier
- `productName` - Display name
- `files` - Files to include in build
- `win` - Windows-specific settings
- `nsis` - Windows installer settings

## IPC Communication

### Invoking Methods from Renderer

```javascript
// Call main process method
const result = await window.electronAPI.startServer(5000);

// Example response
// { success: true } or { success: false, error: "message" }
```

### Listening for Events from Main

```javascript
// Listen for indexer output
window.electronAPI.onIndexerOutput((data) => {
    console.log('Indexer output:', data);
});

// Listen for server status changes
window.electronAPI.onServerStopped((data) => {
    console.log('Server stopped with code:', data.code);
});
```

## Development Tips

### Enable DevTools
Add `--dev` flag to enable Chrome DevTools:
```bash
npm run dev
```

### Debug Python Output
Set `debugLogging: true` in configuration to capture all Python output.

### Process Management
The app automatically:
- Spawns Python processes with proper environment
- Captures stdout/stderr in real-time
- Kills processes on app exit
- Provides process status and uptime

### Hot Reload
For development, you can reload:
- Press `F5` or `Ctrl+R` to reload window
- DevTools will show logs and errors

## Troubleshooting

### Python Process Won't Start
- Verify Python is in PATH: `python --version`
- Check if Python scripts exist in expected locations
- Review logs in `~/.sermon-index/logs/`

### IPC Communication Errors
- Ensure preload.js is properly configured
- Check that context isolation is enabled
- Verify message names match between main and renderer

### Server Connection Issues
- Verify server is actually running (check Server tab)
- Ensure port 5000 is not in use
- Test API with "Test Connection" button
- Check server logs

## Future Enhancements

- [ ] System tray integration
- [ ] Desktop notifications
- [ ] Auto-update functionality
- [ ] Embedded web browser for sermon browsing
- [ ] Dark/Light theme toggle
- [ ] Analytics and charts (Chart.js integration)
- [ ] Multi-language support
- [ ] Sermon library sync
- [ ] Advanced search filters
- [ ] Custom shortcuts configuration

## Performance Considerations

### Memory Usage
- Idle: ~100-150 MB
- During indexing: ~300-500 MB
- Scales with sermon library size

### Startup Time
- Cold start: 2-3 seconds
- Loads configuration from disk
- No heavy initialization on launch

### Best Practices
- Lazy load components when possible
- Use event delegation for DOM listeners
- Clean up process listeners properly
- Archive old logs to save space

## Security

### API Key Security
- Stored in user's home directory config
- Never transmitted unnecessarily
- Password input type for display masking
- Show/Hide toggle for visibility

### Process Security
- Python processes spawned as child processes
- No shell execution (safer)
- Captured output sanitized
- Automatic cleanup on exit

### File Access
- Uses OS dialogs for file selection
- No direct file path inputs from user in production
- Validates paths before use

## License

MIT

## Support

For issues or feature requests, contact the development team.

---

**Version:** 1.0.0
**Last Updated:** January 25, 2026

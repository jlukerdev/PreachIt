# Electron App Quick Start Guide

## Getting Started (5 minutes)

### 1. Install Dependencies

```powershell
cd src/Application/App/electron
npm install
```

This will install:
- **electron** - Desktop framework
- **electron-builder** - Build tool for installers
- **axios** - HTTP client for API calls
- **chart.js** - For future analytics

### 2. Run in Development

```powershell
npm run dev
```

This starts the app with:
- DevTools enabled (F12)
- Hot reload on file changes
- Full debugging capabilities

### 3. Build Windows Installer

```powershell
npm run build:win
```

Creates `SermonIndexSetup.exe` in the `dist/` folder.

## File Structure

```
electron/
├── src/main/main.js           ← Main process (Electron backend)
├── src/renderer/
│   ├── index.html             ← UI structure
│   ├── app.js                 ← Application logic
│   └── preload.js             ← IPC security bridge
├── src/utils/
│   ├── config.js              ← Settings management
│   ├── processManager.js       ← Python process control
│   └── logger.js              ← Logging
├── package.json               ← Dependencies & build config
└── README.md                  ← Full documentation
```

## What Each Component Does

### Main Process (main.js)
- Creates window
- Manages window lifecycle
- Spawns Python processes
- Handles file dialogs
- Manages system menus

### Renderer Process (index.html + app.js)
- Beautiful sidebar navigation
- 6 main screens: Home, Setup, Index, Server, Browse, Stats
- Real-time progress updates
- Live console output

### Preload Script (preload.js)
- Secure IPC channel
- Only exposes safe methods
- Prevents direct Node access from UI

## Screens Explained

### 🏠 Home
Quick view of:
- Statistics boxes (sermons, themes, series)
- Recent activity
- Quick action buttons

### ⚙️ Setup
Configure:
- Anthropic API Key
- Sermon folder location
- Database path
- Advanced options (port, auto-start, debug logging)

### 📚 Index
Start indexing:
- Choose indexing mode (new only or all)
- Real-time progress bar
- Current file display
- Live console output
- Themes/scriptures counter

### 🌐 Server
Manage API server:
- Start/Stop/Restart buttons
- Server status indicator
- Connection testing
- Real-time logs

### 🔍 Browse
Embedded sermon browser:
- Full search functionality
- Theme/scripture browsing
- Series viewer

### 📊 Statistics
View analytics:
- Library statistics
- Most common themes
- Most cited scriptures
- Export reports

## Key Features

✅ **Full System Integration**
- File dialogs for folder selection
- Python process spawning
- Configuration persistence
- Logging to disk

✅ **Beautiful Modern UI**
- Responsive design
- Dark/light colors
- Smooth animations
- Professional layout

✅ **Real-Time Feedback**
- Live progress updates
- Console output streaming
- Server status monitoring
- Error handling

✅ **Professional Polish**
- Menu bar
- Keyboard shortcuts
- Desktop notifications (ready)
- Auto-update capability (ready)

## Development Workflow

1. **Edit UI** → Edit `index.html`
2. **Edit Logic** → Edit `app.js`
3. **Edit Backend** → Edit `main.js`
4. **Edit Utils** → Edit files in `src/utils/`
5. **Save** → Auto-reload (if using npm run dev)

## Common Tasks

### Add New Screen
1. Add HTML section in `index.html`
2. Add nav link in sidebar
3. Add CSS styling
4. Add screen logic in `app.js`
5. Add navigation handler

### Add New Button/Form
1. Add HTML element in appropriate screen
2. Add onclick handler or event listener
3. Implement handler function in `app.js`
4. Call IPC methods if needed from `main.js`

### Connect Python Process
1. Add IPC handler in `main.js`
2. Spawn Python process with `spawn()`
3. Capture stdout/stderr
4. Send updates via `webContents.send()`
5. Call from UI via `window.electronAPI.methodName()`

## Testing

### Manual Testing
1. Run `npm run dev`
2. Try each screen
3. Test folder selection
4. Try starting/stopping server
5. Test form submissions

### Building
```powershell
# Test build
npm run pack

# Create installer
npm run build:win
```

## Troubleshooting

### App won't start
- Ensure Node.js 16+ installed
- Run `npm install` again
- Check if port 5000 is available

### Python process fails
- Verify Python 3.8+ is installed
- Check sermon folder path exists
- Review logs in `~/.sermon-index/logs/`

### IPC not working
- Verify preload.js is loaded
- Check window.electronAPI exists (F12 console)
- Ensure method names match between main.js and preload.js

### Build fails
- Delete `node_modules/` and `dist/`
- Run `npm install` again
- Try `npm run build:win` again

## Next Steps

1. ✅ Basic app structure
2. ⏭️ Integrate with existing Python scripts
3. ⏭️ Add data persistence (SQLite)
4. ⏭️ Implement embedded web browser
5. ⏭️ Add analytics and charts
6. ⏭️ Create installer icon/branding
7. ⏭️ Add auto-update feature
8. ⏭️ Test on Mac/Linux

## Resources

- [Electron Documentation](https://www.electronjs.org/docs)
- [electron-builder Guide](https://www.electron.build/)
- [IPC Documentation](https://www.electronjs.org/docs/api/ipc-main)

---

**Ready to go!** 🚀 Start with `npm run dev` and begin customizing!

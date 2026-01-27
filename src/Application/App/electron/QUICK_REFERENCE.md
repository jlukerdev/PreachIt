# Quick Reference: Dual-Mode Sermon Browser

## Initialization

```javascript
// API Mode (default)
new SermonBrowser('container-id', {
    mode: 'api',
    apiUrl: 'http://localhost:5000'
});

// Integrated Mode
new SermonBrowser('container-id', {
    mode: 'integrated',
    dbPath: 'C:\\path\\to\\sermon_index.db'
});
```

## Runtime Mode Switching

```javascript
// Switch to integrated mode
sermonBrowser.setMode('integrated', 'C:\\path\\to\\database.db');

// Switch to API mode
sermonBrowser.setMode('api');

// Update config (more flexible)
sermonBrowser.updateConfig({
    mode: 'integrated',
    dbPath: 'C:\\path\\to\\database.db'
});
```

## Database API Methods

All available via `window.electronAPI.database`:

```javascript
// Connection management
await window.electronAPI.database.open(dbPath)
await window.electronAPI.database.close()
await window.electronAPI.database.isConnected()
await window.electronAPI.database.health()

// Data retrieval
await window.electronAPI.database.statistics()
await window.electronAPI.database.themes()
await window.electronAPI.database.categories()
await window.electronAPI.database.scriptures()
await window.electronAPI.database.series()

// Searching
await window.electronAPI.database.searchTheme(theme)
await window.electronAPI.database.searchScripture(reference)
await window.electronAPI.database.searchBook(book)
await window.electronAPI.database.searchFulltext(query)

// Details
await window.electronAPI.database.categoryDetails(category)
await window.electronAPI.database.seriesSermons(seriesId)
```

## Response Format

All database methods return:
```javascript
{
    success: true|false,
    data: {...},        // On success
    error: "message"    // On failure
}
```

## Configuration

Add to your config object:
```javascript
config: {
    useIntegratedDatabase: false,  // true = integrated, false = API
    databaseLocation: 'C:\\path\\to\\sermon_index.db',
    serverPort: 5000,
    apiUrl: 'http://localhost:5000'  // Used in API mode
}
```

## UI Integration

HTML:
```html
<input type="checkbox" id="use-integrated-db">
Use integrated database
```

JavaScript:
```javascript
// Load
document.getElementById('use-integrated-db').checked = 
    config.useIntegratedDatabase;

// Save
config.useIntegratedDatabase = 
    document.getElementById('use-integrated-db').checked;
```

## Mode Detection

```javascript
if (sermonBrowser.mode === 'integrated') {
    // Using direct database access
} else {
    // Using Python API server
}
```

## Error Handling

```javascript
try {
    const result = await window.electronAPI.database.statistics();
    if (result.success) {
        console.log('Stats:', result.data);
    } else {
        console.error('Error:', result.error);
    }
} catch (error) {
    console.error('Failed:', error);
}
```

## Common Patterns

### Initialize based on config
```javascript
initSermonBrowser() {
    const mode = config.useIntegratedDatabase ? 'integrated' : 'api';
    const options = config.useIntegratedDatabase 
        ? { mode: 'integrated', dbPath: config.databaseLocation }
        : { mode: 'api', apiUrl: `http://localhost:${config.serverPort}` };
    
    window.sermonBrowser = new SermonBrowser('container-id', options);
}
```

### Check connection before querying
```javascript
async function ensureConnection() {
    if (sermonBrowser.mode === 'integrated') {
        const connected = await window.electronAPI.database.isConnected();
        if (!connected) {
            await window.electronAPI.database.open(config.databaseLocation);
        }
    }
    // API mode: connection checked via HTTP
}
```

### Fallback pattern
```javascript
async function getStatistics() {
    if (sermonBrowser.mode === 'integrated') {
        const result = await window.electronAPI.database.statistics();
        if (!result.success) {
            // Fall back to API
            sermonBrowser.setMode('api');
            return fetch(`${apiUrl}/api/statistics`);
        }
        return result.data;
    } else {
        // Use API
        const response = await fetch(`${apiUrl}/api/statistics`);
        return response.json();
    }
}
```

## Debugging

```javascript
// Check current mode
console.log('Mode:', sermonBrowser.mode);

// Check connection status
console.log('Connected:', sermonBrowser.serverConnected);

// Test database connection
const health = await window.electronAPI.database.health();
console.log('Database health:', health);

// Check IPC availability
console.log('Database API available:', 
    typeof window.electronAPI?.database !== 'undefined');
```

## npm Commands

```bash
# Install dependencies
npm install

# Run development mode
npm run dev

# Build application
npm run build
```

## File Locations

- Database Service: `src/utils/databaseService.js`
- IPC Handlers: `src/main/main.js`
- Preload API: `src/renderer/preload.js`
- Browser Class: `src/renderer/sermon-browser.js`
- App Logic: `src/renderer/app.js`
- UI: `src/renderer/index.html`

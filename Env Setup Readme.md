# Dev Environment Setup

## 1. Python Virtual Environment

From the workspace root (`d:\git\Personal\PreachIt`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1                      # macOS: source .venv/bin/activate
pip install -r src/Application/requirements.txt
pip install -r src/Application/requirements-dev.txt   # for the tests
```

> In development the app runs the indexer on this venv's Python (on the system Python if there is no `.venv`).

---

## 2. Electron App Setup

Navigate to the Electron project and install Node dependencies:

```powershell
cd src/Application/App/electron
.\setup.ps1
```

This runs `npm install` and verifies Node/Python prerequisites are available.

---

## 3. Running & Building

All commands run from `src/Application/App/electron`.

| Task | Command |
|------|---------|
| Run with hot reload and DevTools | `npm run dev` |
| Run without DevTools | `npm start` |
| Run every test suite | `npm test` |
| Bundle Python for a Windows build | `npm run setup-python` |
| Build the Windows installer | `npm run build:win` (after `npm run setup-python`), or `npm run build` |
| Build the macOS installer | `npm run build:mac` |
| Package (no installer) | `npm run pack` |

> `npm run build:win` does **not** bundle Python: it packages whatever is in `python-embedded/`. Run `npm run setup-python` first. It downloads a portable Python 3.13, installs `requirements.txt` into `python-embedded/` and copies the indexer there. The packaged app needs this to run without a system Python. `npm run build` runs the same setup by itself (its `prebuild` step), and so does `npm run build:mac` on macOS. See `src/Application/App/electron/BUILD_INSTRUCTIONS.md`.

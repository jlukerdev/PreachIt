# Dev Environment Setup

## 1. Python Virtual Environment

From the workspace root (`d:\git\Personal\PreachIt`):

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r src/Application/requirements.txt
```

> The venv is used by the indexer script.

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
| Run with DevTools | `npm run dev` |
| Run without DevTools | `npm start` |
| Run prebuild to update embedded python | `npm run prebuild` |
| Build Windows installer | `npm run build:win` |
| Package (no installer) | `npm run pack` |

> `npm run build:win` automatically runs `setup-python.ps1` first, which downloads a portable Python 3.13 embed and installs packages from `requirements.txt` into `python-embedded/`. This is required for the packaged app to function without a system Python.

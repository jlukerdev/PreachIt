#!/bin/bash
# Setup Embedded Python for Electron App (macOS, Apple Silicon)
# Downloads a relocatable CPython build from python-build-standalone
# (python.org has no "embeddable" distribution for macOS).

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

PYTHON_VERSION="3.13.15"
PBS_RELEASE="20260924"
PYTHON_ARCHIVE="cpython-${PYTHON_VERSION}+${PBS_RELEASE}-aarch64-apple-darwin-install_only_stripped.tar.gz"
PYTHON_URL="https://github.com/astral-sh/python-build-standalone/releases/download/${PBS_RELEASE}/${PYTHON_ARCHIVE//+/%2B}"
PYTHON_DIR="$SCRIPT_DIR/python-embedded"
PYTHON_TGZ="$SCRIPT_DIR/python-embedded.tar.gz"
PYTHON_EXE="$PYTHON_DIR/bin/python3"

echo "Setting up embedded Python $PYTHON_VERSION (arm64)..."

if [ -d "$PYTHON_DIR" ]; then
    echo "Python directory already exists. Removing..."
    rm -rf "$PYTHON_DIR"
fi
mkdir -p "$PYTHON_DIR"

echo "Downloading Python..."
curl -fL --retry 3 -o "$PYTHON_TGZ" "$PYTHON_URL"

echo "Extracting Python..."
tar -xzf "$PYTHON_TGZ" -C "$PYTHON_DIR" --strip-components 1
rm -f "$PYTHON_TGZ"

echo "Installing required Python packages..."
REQUIREMENTS_FILE="$SCRIPT_DIR/../../requirements.txt"
"$PYTHON_EXE" -m pip install --upgrade pip --no-warn-script-location
if [ -f "$REQUIREMENTS_FILE" ]; then
    "$PYTHON_EXE" -m pip install -r "$REQUIREMENTS_FILE" --no-warn-script-location
    echo "Installed packages from requirements.txt"
else
    echo "Warning: requirements.txt not found at $REQUIREMENTS_FILE"
    echo "Installing minimal packages..."
    "$PYTHON_EXE" -m pip install anthropic python-docx --no-warn-script-location
fi

# Console-script wrappers in bin/ have absolute shebangs pointing at this build
# machine; the app only runs python3 directly, so drop them.
find "$PYTHON_DIR/bin" -type f ! -name 'python3*' -exec grep -lq '^#!/' {} \; -delete
# Remove symlinks left dangling by the above (they break codesign verification)
find "$PYTHON_DIR/bin" -type l ! -exec test -e {} \; -delete

echo "Copying Python scripts..."
INDEXER_DIR="$SCRIPT_DIR/../../Indexer"
SCRIPTS_DIR="$PYTHON_DIR/scripts"
# Start clean so no stale module or migration from an earlier build survives
rm -rf "$SCRIPTS_DIR"
mkdir -p "$SCRIPTS_DIR"
cp "$INDEXER_DIR"/*.py "$SCRIPTS_DIR"/
# The indexer imports the migrations package and reads shared data files
for folder in migrations data; do
    cp -R "$INDEXER_DIR/$folder" "$SCRIPTS_DIR/$folder"
done
# Bytecode from local runs is machine-specific; the app runs with
# PYTHONDONTWRITEBYTECODE, so ship sources only
find "$SCRIPTS_DIR" -name '__pycache__' -type d -prune -exec rm -rf {} +
find "$SCRIPTS_DIR" -name '*.pyc' -type f -delete

echo ""
echo "✓ Embedded Python setup complete!"
echo "Python executable: $PYTHON_EXE"
"$PYTHON_EXE" --version
"$PYTHON_EXE" -m pip list

echo ""
echo "✓ Ready to build! Run 'npm run build:mac' to create the installer."

# Setup Embedded Python for Electron App
# This script downloads and configures a portable Python distribution

$ErrorActionPreference = "Stop"

$PYTHON_VERSION = "3.13.1"
$PYTHON_URL = "https://www.python.org/ftp/python/$PYTHON_VERSION/python-$PYTHON_VERSION-embed-amd64.zip"
$PYTHON_DIR = "$PSScriptRoot\python-embedded"
$PYTHON_ZIP = "$PSScriptRoot\python-embedded.zip"

Write-Host "Setting up embedded Python $PYTHON_VERSION..." -ForegroundColor Cyan

# Create python-embedded directory if it doesn't exist
if (Test-Path $PYTHON_DIR) {
    Write-Host "Python directory already exists. Removing..." -ForegroundColor Yellow
    Remove-Item -Path $PYTHON_DIR -Recurse -Force
}

New-Item -ItemType Directory -Path $PYTHON_DIR -Force | Out-Null

# Download Python embeddable package
Write-Host "Downloading Python embeddable package..." -ForegroundColor Cyan
Invoke-WebRequest -Uri $PYTHON_URL -OutFile $PYTHON_ZIP

# Extract Python
Write-Host "Extracting Python..." -ForegroundColor Cyan
Expand-Archive -Path $PYTHON_ZIP -DestinationPath $PYTHON_DIR -Force
Remove-Item -Path $PYTHON_ZIP

# Enable site-packages by uncommenting in python313._pth
$pthFile = Get-ChildItem -Path $PYTHON_DIR -Filter "python*._pth" | Select-Object -First 1
if ($pthFile) {
    Write-Host "Configuring site-packages..." -ForegroundColor Cyan
    $content = Get-Content $pthFile.FullName
    $content = $content -replace "#import site", "import site"
    $content | Set-Content $pthFile.FullName
}

# Download get-pip.py
Write-Host "Installing pip..." -ForegroundColor Cyan
$getPipUrl = "https://bootstrap.pypa.io/get-pip.py"
$getPipPath = "$PYTHON_DIR\get-pip.py"
Invoke-WebRequest -Uri $getPipUrl -OutFile $getPipPath

# Install pip
& "$PYTHON_DIR\python.exe" $getPipPath --no-warn-script-location
Remove-Item -Path $getPipPath

# Install required packages
Write-Host "Installing required Python packages..." -ForegroundColor Cyan
$requirementsFile = "$PSScriptRoot\..\..\requirements.txt"

if (Test-Path $requirementsFile) {
    & "$PYTHON_DIR\python.exe" -m pip install -r $requirementsFile --no-warn-script-location
    Write-Host "Installed packages from requirements.txt" -ForegroundColor Green
} else {
    Write-Host "Warning: requirements.txt not found at $requirementsFile" -ForegroundColor Yellow
    Write-Host "Installing minimal packages..." -ForegroundColor Cyan
    & "$PYTHON_DIR\python.exe" -m pip install anthropic python-docx --no-warn-script-location
}

# Copy the Indexer Python files to the embedded directory for easy access
Write-Host "Copying Python scripts..." -ForegroundColor Cyan
$indexerDir = "$PSScriptRoot\..\..\Indexer"
$scriptsDir = "$PYTHON_DIR\scripts"

# Start clean so no stale module or migration from an earlier build survives
if (Test-Path $scriptsDir) {
    Remove-Item -Path $scriptsDir -Recurse -Force
}
New-Item -ItemType Directory -Path $scriptsDir -Force | Out-Null

Copy-Item -Path "$indexerDir\*.py" -Destination $scriptsDir -Force

# The indexer imports the migrations package and reads shared data files
foreach ($folder in @("migrations", "data")) {
    Copy-Item -Path "$indexerDir\$folder" -Destination "$scriptsDir\$folder" -Recurse -Force
}

# Bytecode from local runs is machine-specific; ship sources only
Get-ChildItem -Path $scriptsDir -Recurse -Directory -Filter "__pycache__" | Remove-Item -Recurse -Force
Get-ChildItem -Path $scriptsDir -Recurse -File -Filter "*.pyc" | Remove-Item -Force

Write-Host "`n✓ Embedded Python setup complete!" -ForegroundColor Green
Write-Host "Python location: $PYTHON_DIR" -ForegroundColor Cyan
Write-Host "Python executable: $PYTHON_DIR\python.exe" -ForegroundColor Cyan

# Verify installation
Write-Host "`nVerifying installation..." -ForegroundColor Cyan
& "$PYTHON_DIR\python.exe" --version
& "$PYTHON_DIR\python.exe" -m pip list

Write-Host "`n✓ Ready to build!" -ForegroundColor Green
Write-Host "Run 'npm run build:win' to create the installer." -ForegroundColor Cyan

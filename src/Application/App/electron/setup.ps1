# Setup script for Sermon Index System Electron App (Windows)

Write-Host "Setting up Sermon Index System - Electron App" -ForegroundColor Cyan
Write-Host ""

# Check Node.js
try {
    $nodeVersion = node --version
    Write-Host "Node.js version: $nodeVersion" -ForegroundColor Green
} catch {
    Write-Host "Node.js not found. Please install Node.js 16+ from https://nodejs.org/" -ForegroundColor Red
    exit 1
}

try {
    $npmVersion = npm --version
    Write-Host "npm version: $npmVersion" -ForegroundColor Green
} catch {
    Write-Host "npm not found." -ForegroundColor Red
    exit 1
}

# Check Python
try {
    $pythonVersion = python --version
    Write-Host "$pythonVersion" -ForegroundColor Green
} catch {
    Write-Host "Python not found. Please install Python 3.8+ from https://python.org/" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "Installing npm dependencies..." -ForegroundColor Cyan

npm install

if ($LASTEXITCODE -ne 0) {
    Write-Host "Failed to install dependencies" -ForegroundColor Red
    exit 1
}

Write-Host ""
Write-Host "Installation complete!" -ForegroundColor Green
Write-Host ""
Write-Host "Next steps:" -ForegroundColor Cyan
Write-Host "  1. Development: npm run dev"
Write-Host "  2. Build: npm run setup-python, then npm run build:win"
Write-Host "  3. More info: Get-Content BUILD_INSTRUCTIONS.md"
Write-Host ""
# Write-Host "Happy coding!" -ForegroundColor Green
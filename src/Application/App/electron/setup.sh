#!/bin/bash
# Setup script for Sermon Index System Electron App

echo "🚀 Setting up Sermon Index System - Electron App"
echo ""

# Check Node.js
if ! command -v node &> /dev/null; then
    echo "❌ Node.js not found. Please install Node.js 16+ from https://nodejs.org/"
    exit 1
fi

echo "✅ Node.js version: $(node --version)"
echo "✅ npm version: $(npm --version)"
echo ""

# Check Python
if ! command -v python &> /dev/null; then
    echo "❌ Python not found. Please install Python 3.8+ from https://python.org/"
    exit 1
fi

echo "✅ Python version: $(python --version)"
echo ""

# Install dependencies
echo "📦 Installing npm dependencies..."
npm install

if [ $? -ne 0 ]; then
    echo "❌ Failed to install dependencies"
    exit 1
fi

echo ""
echo "✅ Installation complete!"
echo ""
echo "Next steps:"
echo "  1. Development: npm run dev"
echo "  2. Build: npm run build:mac (macOS)"
echo "  3. More info: cat BUILD_INSTRUCTIONS.md"
echo ""
echo "Happy coding! 🎉"

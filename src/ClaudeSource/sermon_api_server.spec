# -*- mode: python ; coding: utf-8 -*-
"""
PyInstaller spec file for Sermon API Server

Packages the Flask API server as a standalone executable.
"""

import sys
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

block_cipher = None

# Collect Flask templates and static files
datas = []
datas += collect_data_files('flask')
datas += collect_data_files('flask_cors')

# Hidden imports
hiddenimports = [
    'flask',
    'flask_cors',
    'sqlite3',
    'anthropic',
    'json',
    'pathlib',
    'werkzeug',
    'jinja2',
    'click',
    'itsdangerous',
    'markupsafe',
]

# Collect all Flask submodules
hiddenimports += collect_submodules('flask')
hiddenimports += collect_submodules('werkzeug')

a = Analysis(
    ['sermon_api_server.py'],
    pathex=[],
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        'matplotlib',
        'pandas',
        'numpy',
        'PIL',
        'tkinter',
        'PyQt5',
        'PySide2',
    ],
    win_no_prefer_redirects=False,
    win_private_assemblies=False,
    cipher=block_cipher,
    noarchive=False,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=block_cipher)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name='sermon-api-server',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)

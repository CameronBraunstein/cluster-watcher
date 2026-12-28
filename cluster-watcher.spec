# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller recipe for a console-enabled, one-folder Cluster Watcher."""

from pathlib import Path
import sys
import os
import uuid


project_root = Path(SPECPATH or ".").resolve()
sys.path.insert(0, str(project_root))

from clusterwatcher.packaging import standalone_artifact_name


artifact_name = standalone_artifact_name()

analysis = Analysis(
    [str(project_root / "cluster_watcher.py")],
    pathex=[str(project_root)],
    binaries=[],
    # Ship the shared browser renderer; the GPU catalog stays in personal config.
    datas=[
        (str(project_root / "clusterwatcher" / "browser.html"), "clusterwatcher"),
        (str(project_root / "clusterwatcher" / "browser-ui.js"), "clusterwatcher"),
        *((str(project_root / "clusterwatcher" / name), "clusterwatcher")
          for name in ("storage-analysis.html", "storage-analysis.js", "scan_worker.py")),
        (str(project_root / "pyproject.toml"), "."),
    ],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
python_archive = PYZ(analysis.pure)
# Unique per build: installing updates never overwrites a running runtime.
onefile = os.environ.get("CLUSTER_WATCHER_BUILD_ONEFILE") == "1"
runtime_name = ".cluster-watcher-runtime-" + uuid.uuid4().hex

executable = EXE(
    python_archive,
    analysis.scripts,
    *( [analysis.binaries, analysis.datas] if onefile else [] ),
    [],
    name=artifact_name,
    exclude_binaries=not onefile,
    contents_directory=runtime_name,
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)

if not onefile:
    distribution = COLLECT(executable, analysis.binaries, analysis.datas,
                           strip=False, upx=False, name=artifact_name)

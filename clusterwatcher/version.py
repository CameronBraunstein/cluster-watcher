"""Describe the installed version and the provenance of its build."""

from __future__ import annotations

import json
import sys
import tomllib
from importlib import metadata
from pathlib import Path


def _project_version(path: Path) -> str | None:
    """Read the canonical project version from a checkout or frozen bundle."""
    try:
        with path.open("rb") as source:
            value = tomllib.load(source)["project"]["version"]
    except (OSError, KeyError, TypeError, tomllib.TOMLDecodeError):
        return None
    return value if isinstance(value, str) and value else None


def _matches_executable(recorded: object, executable: Path) -> bool:
    """Accept only a non-empty manifest path naming this exact executable."""
    return isinstance(recorded, str) and bool(recorded) and Path(recorded).resolve() == executable


def _installed_origin(executable: Path, version: str) -> str:
    """Identify a standalone installer without trusting an unrelated manifest."""
    command = executable.resolve()
    marker = command.parent / ".cluster-watcher-install"
    try:
        lines = marker.read_text(encoding="utf-8").splitlines()
        entries = dict(line.split("=", 1) for line in lines if "=" in line)
    except OSError:
        entries = {}
    if entries.get("version") == "2" and entries.get("origin") in {"source", "release"}:
        if _matches_executable(entries.get("binary"), command):
            return "development source build" if entries["origin"] == "source" else "release build"

    windows_marker = command.parent / ".cluster-watcher-install.json"
    try:
        record = json.loads(windows_marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        record = {}
    if not isinstance(record, dict):
        record = {}
    if (record.get("version") == 3 and record.get("origin") in {"source", "release"}
            and any(_matches_executable(record.get(key), command) for key in ("binary", "command"))):
        return "development source build" if record["origin"] == "source" else "release build"

    managed_marker = command.parent.parent / "install-manifest.json"
    try:
        managed = json.loads(managed_marker.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        managed = {}
    if not isinstance(managed, dict):
        managed = {}
    if (managed.get("schema_version") == 1 and managed.get("owner") == "CameronBraunstein.cluster-watcher"
            and managed.get("version") == version and _matches_executable(managed.get("executable"), command)):
        return "release build"
    return "standalone build; origin unknown"


def version_text(
    *, frozen: bool | None = None, executable: Path | None = None,
    module_file: Path | None = None, bundle_dir: Path | None = None,
) -> str:
    """Return a human-readable version without requiring a cluster config."""
    frozen = bool(getattr(sys, "frozen", False)) if frozen is None else frozen
    executable = Path(sys.executable) if executable is None else executable
    module_file = Path(__file__) if module_file is None else module_file
    if frozen:
        bundle = Path(getattr(sys, "_MEIPASS", "")) if bundle_dir is None else bundle_dir
        version = _project_version(bundle / "pyproject.toml")
        origin = _installed_origin(executable, version or "")
    else:
        version = _project_version(module_file.parent.parent / "pyproject.toml")
        origin = "development checkout" if version else "Python package"
    if not version:
        try:
            version = metadata.version("cluster-watcher")
        except metadata.PackageNotFoundError:
            version = "unknown"
    return version if origin == "release build" else f"{version} ({origin})"

"""Conservative maintenance of installed, immutable PyInstaller runtimes.

This never inspects or deletes generic /tmp/_MEI directories. Only sibling
runtime directories with our name and project metadata are eligible. If process
inspection is incomplete, retaining an old installation is safer than deleting
libraries that a server or SSH subprocess might still need.
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import shutil
import sys
import time
import tomllib

RUNTIME_NAME = re.compile(r'^\.cluster-watcher-runtime-[a-f0-9]{32}$')


def local_installation(root: Path, mountinfo: Path = Path('/proc/self/mountinfo')) -> bool:
    """Require a known local filesystem before inspecting only local processes.

    Shared home directories may have runtimes in use on another workstation.
    Never infer their safety from this machine's process list.
    """
    try:
        mounts = []
        for line in mountinfo.read_text().splitlines():
            fields, filesystem = line.split(' - ', 1)
            mount = Path(re.sub(r'\\([0-7]{3})', lambda m: chr(int(m[1], 8)), fields.split()[4]))
            if root.resolve().is_relative_to(mount):
                mounts.append((len(mount.parts), filesystem.split()[0]))
        return bool(mounts) and max(mounts)[1] in {'ext2', 'ext3', 'ext4', 'xfs', 'btrfs', 'tmpfs', 'zfs'}
    except (OSError, ValueError, IndexError):
        return False


def referenced_runtimes(proc: Path = Path('/proc')) -> set[str] | None:
    """Return runtime names referenced by this user's processes, or unknown.

    Linux process mappings and inherited environments both matter: SSH masters
    can outlive their caller. Other platforms retain old runtimes automatically.
    """
    if sys.platform != 'linux' or not proc.is_dir():
        return None
    refs: set[str] = set()
    pattern = re.compile(r'\.cluster-watcher-runtime-[a-f0-9]{32}')
    for process in proc.iterdir():
        if not process.name.isdigit() or int(process.name) == os.getpid():
            continue
        try:
            if process.stat().st_uid != os.getuid():
                continue
            for filename in ('maps', 'environ', 'cmdline'):
                refs.update(pattern.findall((process / filename).read_bytes().decode(errors='replace')))
        except FileNotFoundError:
            continue
        except PermissionError:
            return None
        except OSError:
            return None
    return refs


def unused_runtimes(root: Path, refs: set[str] | None, *, now: float | None = None) -> list[Path]:
    """List verified unused runtimes, allowing a ten-minute launch grace period."""
    if refs is None:
        return []
    now = time.time() if now is None else now
    result = []
    for path in root.iterdir():
        if not RUNTIME_NAME.fullmatch(path.name) or path.name in refs or path.is_symlink():
            continue
        try:
            if not path.is_dir() or now - path.stat().st_mtime < 600:
                continue
            metadata = path / 'pyproject.toml'
            if metadata.is_symlink():
                continue
            if tomllib.loads(metadata.read_text())['project']['name'] == 'cluster-watcher':
                result.append(path)
        except (OSError, KeyError, ValueError):
            continue
    return result


def maintain_runtimes(operation: str) -> int:
    """Prune unused older runtimes, or list safe paths for an uninstaller."""
    if not getattr(sys, 'frozen', False):
        return 0
    root = Path(sys.executable).resolve().parent
    if not local_installation(root):
        print('Retained old runtimes: installation filesystem may be shared or unknown.', file=sys.stderr)
        return 0
    refs = referenced_runtimes()
    if refs is None:
        print('Retained old runtimes: process usage could not be verified.', file=sys.stderr)
        return 0
    current = Path(getattr(sys, '_MEIPASS', '')).resolve()
    for path in unused_runtimes(root, refs):
        if operation == 'unused':
            print(path.name)
        elif path.resolve() != current:
            shutil.rmtree(path)
    return 0

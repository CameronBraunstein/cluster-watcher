#!/usr/bin/env python3
"""Archive an onedir build using only portable regular files and directories.

Dereference PyInstaller symlinks so every installer can reject archive links.
The archive is rooted at the executable, without an extra enclosing directory.
"""
import argparse
import os
from pathlib import Path
import re
import tarfile


def package(directory: Path, destination: Path) -> None:
    """Write a portable USTAR archive of a native build directory."""
    with tarfile.open(destination, 'w:gz', format=tarfile.USTAR_FORMAT, dereference=True) as archive:
        paths = []
        for parent, directories, files in os.walk(directory, followlinks=True):
            for name in sorted(directories + files):
                path = Path(parent) / name
                resolved = path.resolve()
                if not resolved.is_relative_to(directory.resolve()):
                    raise ValueError(f'Archive link escapes build: {path}')
                if path.is_dir() and any(resolved == p.resolve() for p in path.parents if p != directory.parent):
                    raise ValueError(f'Archive directory cycle: {path}')
                paths.append(path)
        for path in sorted(paths):
            name = path.relative_to(directory).as_posix()
            if not re.fullmatch(r'[A-Za-z0-9._/-]+', name):
                raise ValueError(f'Unsupported archive path: {name}')
            info = archive.gettarinfo(str(path), arcname=name)
            if not (info.isfile() or info.isdir()):
                raise ValueError(f'Unsupported archive entry: {name}')
            info.uid = info.gid = 0
            info.uname = info.gname = ''
            info.mode = 0o755 if info.isdir() or path.stat().st_mode & 0o111 else 0o644
            if info.isfile():
                with path.open('rb') as source:
                    archive.addfile(info, source)
            else:
                archive.addfile(info)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    package(args.directory, args.destination)

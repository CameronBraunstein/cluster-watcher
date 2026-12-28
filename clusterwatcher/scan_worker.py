"""Read-only Python 3 worker sent over SSH for an explicitly requested disk scan."""

import heapq
import json
import os
import stat
import sys
import threading
import time

# Budget detail by depth so one deep subtree cannot displace the root listing.
PAGE_BUDGET = (1, 128, 512, 512, 256, 128, 64, 32)
PAGE_SIZE = 64


def scan(root, emit):
    """Count allocated blocks once, retaining the largest entries in each saved page."""
    os.chdir(root)
    device = os.stat(".").st_dev
    hardlinks = set()
    ancestors = set()
    budgets = list(PAGE_BUDGET)
    counts = dict(entries=0, skipped=0, bytes=0)
    next_report = time.monotonic() + 1

    def visit(fd, info, depth, page):
        """Descend using directory descriptors without following links during traversal."""
        nonlocal next_report
        largest = []
        children = 0
        next_page = 0.0
        total = info.st_blocks * 512
        counts["bytes"] += total
        ancestors.add(info.st_ino)
        try:
            with os.scandir(fd) as entries:
                for entry in entries:
                    counts["entries"] += 1
                    if time.monotonic() >= next_report:
                        emit(dict(progress=counts.copy()))
                        next_report = time.monotonic() + 1
                    child_page = None
                    try:
                        child = entry.stat(follow_symlinks=False)
                        if child.st_dev != device:
                            continue
                        directory = stat.S_ISDIR(child.st_mode)
                        if directory:
                            if child.st_ino in ancestors:
                                continue
                            sub = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                            try:
                                child = os.fstat(sub)
                                if child.st_dev != device or child.st_ino in ancestors:
                                    continue
                                if page is not None and depth + 1 < len(budgets) and budgets[depth + 1]:
                                    budgets[depth + 1] -= 1
                                    child_page = counts["entries"]
                                size = visit(sub, child, depth + 1, child_page)
                            finally:
                                os.close(sub)
                        else:
                            size = child.st_blocks * 512
                            if child.st_nlink > 1:
                                if child.st_ino in hardlinks:
                                    size = 0
                                hardlinks.add(child.st_ino)
                            counts["bytes"] += size
                    except OSError:
                        counts["skipped"] += 1
                        continue
                    total += size
                    children += 1
                    if page is not None:
                        item = (size, entry.name, directory, child_page)
                        if len(largest) < PAGE_SIZE:
                            heapq.heappush(largest, item)
                        else:
                            heapq.heappushpop(largest, item)
                        if page == 0 and time.monotonic() >= next_page:
                            emit(dict(page=0, total=total, children=children, rows=sorted(largest, reverse=True)))
                            emit(dict(progress=counts.copy()))
                            next_page = time.monotonic() + 1
        except OSError:
            counts["skipped"] += 1
        finally:
            ancestors.remove(info.st_ino)
        if page is not None:
            emit(dict(page=page, total=total, children=children, rows=sorted(largest, reverse=True)))
        return total

    root_fd = os.open(".", os.O_RDONLY | os.O_DIRECTORY)
    try:
        visit(root_fd, os.fstat(root_fd), 0, 0)
    finally:
        os.close(root_fd)
    emit(dict(progress=counts))


def watch_connection():
    """End promptly on a stop byte or SSH-channel EOF, even during a quiet walk."""
    os.read(0, 1)
    os._exit(130)


if __name__ == "__main__":
    threading.Thread(target=watch_connection, daemon=True).start()
    scan(sys.argv[1], lambda record: print(json.dumps(record), flush=True))

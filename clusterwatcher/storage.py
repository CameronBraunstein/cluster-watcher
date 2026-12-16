"""Bounded SSH filesystem checks and an independent cache for dashboard storage.

df reports the filesystem containing the configured path. Optional du scans
report directory disk usage on a separate cadence. Neither measures quotas.
Failures retain the last successful reading independently for each check.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
from datetime import datetime, timezone
import re
import shlex
from pathlib import Path
import subprocess
import sys
import threading
import time

from .models import Machine, StorageTarget
from .ssh import run_remote
from .storage_cache import StorageCache, storage_cache_key
from .storage_quota import collect_quota

_MOUNT_ROOT = "CLUSTER_WATCHER_DIRECTORY_MOUNT_ROOT"


def filesystem_command(target: StorageTarget) -> str:
    """Quote a literal absolute path and bound remote df where timeout exists."""
    command = f"df -Pk -- {shlex.quote(target.path)}"
    return (
        "LC_ALL=C; export LC_ALL; if command -v timeout >/dev/null 2>&1; then "
        f"timeout -k 1 {target.timeout_seconds} {command}; else {command}; fi"
    )


def parse_filesystem(output: str) -> dict[str, object]:
    """Parse POSIX df's 1024-byte units, including spaces in device/mount names.

    Match df utilization: used / (used + user-available). Reserved blocks can
    make that denominator smaller than the filesystem's total size.
    """
    rows = []
    for line in output.splitlines():
        match = re.fullmatch(r"\s*(.+?)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+\d+%\s+(.+?)\s*", line)
        if match:
            rows.append(match)
    if len(rows) != 1:
        raise ValueError("Storage check returned an unrecognized filesystem reading")
    device, total, used, available, mount = rows[0].groups()
    total, used, available = int(total) * 1024, int(used) * 1024, max(0, int(available)) * 1024
    if total <= 0 or used > total or available > total or used + available > total:
        raise ValueError("Storage check returned inconsistent capacity values")
    return {"filesystem": device, "mount": mount, "total_bytes": total,
            "used_bytes": used, "available_bytes": available,
            "used_percent": round(100 * used / (used + available), 2) if used + available else 100.0}


def collect_storage(machine: Machine, target: StorageTarget) -> dict[str, object]:
    """Use existing SSH routing without prompting or retrying past the deadline."""
    endpoint = machine.for_host(target.host) if target.host else machine
    try:
        output = run_remote(endpoint, target.timeout_seconds, filesystem_command(target),
                            process_timeout=target.timeout_seconds, failover=False)
        return {**parse_filesystem(output), "error": None}
    except subprocess.TimeoutExpired:
        return {"error": f"Storage check timed out after {target.timeout_seconds} seconds"}
    except (OSError, RuntimeError, ValueError) as exc:
        return {"error": str(exc).strip()[:500] or "Storage check failed"}


def directory_command(target: StorageTarget) -> str:
    """Bound recursive du remotely; never start an unbounded scan without timeout.

    Auto mode checks the resolved directory with util-linux mountpoint. Only
    exit 32 permits a scan; errors never fall through into expensive du work.
    -s summarizes allocated disk blocks, -k reports KiB, and -x avoids crossing
    filesystems. The configured path is resolved, but links inside are not followed.
    """
    script = f"cd -P -- {shlex.quote(target.path)} || exit 1; "
    if target.directory_usage == "auto":
        script += (
            "if ! command -v mountpoint >/dev/null 2>&1; then "
            "printf '%s\\n' 'Automatic directory checks require remote mountpoint' >&2; exit 1; fi; "
            'mountpoint -q -- "$PWD"; result=$?; case "$result" in '
            f"0) printf '%s\\n' '{_MOUNT_ROOT}'; exit 0;; "
            "32) ;; *) printf '%s\\n' 'Cannot determine whether directory is a mount root' >&2; exit 1;; esac; "
        )
    script += "du -skx -- ."
    command = f"sh -c {shlex.quote(script)}"
    return (
        "LC_ALL=C; export LC_ALL; if command -v timeout >/dev/null 2>&1; then "
        f"timeout -k 1 {target.directory_timeout_seconds} {command}; result=$?; "
        "if [ \"$result\" -eq 124 ] || [ \"$result\" -eq 137 ]; then "
        f"printf '%s\\n' 'Directory check timed out after {target.directory_timeout_seconds} seconds' >&2; fi; "
        "exit \"$result\"; "
        "else printf '%s\\n' 'Directory usage requires remote timeout' >&2; exit 1; fi"
    )


def parse_directory(output: str) -> dict[str, object]:
    """Accept a single successful du summary; reject partial or ambiguous output."""
    if output.strip() == _MOUNT_ROOT:
        return {"status": "skipped", "reason": "mount_root"}
    match = re.fullmatch(r"\s*(\d+)[ \t]+([^\r\n]+)\s*", output)
    if not match:
        raise ValueError("Directory check returned an unrecognized usage reading")
    return {"used_bytes": int(match.group(1)) * 1024}


def collect_directory(machine: Machine, target: StorageTarget) -> dict[str, object]:
    """Measure allocated directory blocks, preserving explicit scan failures."""
    endpoint = machine.for_host(target.host) if target.host else machine
    try:
        output = run_remote(endpoint, min(target.timeout_seconds, target.directory_timeout_seconds), directory_command(target),
                            process_timeout=target.directory_timeout_seconds + 2, failover=False)
        return {**parse_directory(output), "error": None}
    except subprocess.TimeoutExpired:
        return {"error": f"Directory check timed out after {target.directory_timeout_seconds} seconds"}
    except (OSError, RuntimeError, ValueError) as exc:
        return {"error": str(exc).strip()[:500] or "Directory check failed"}


def _update_reading(previous: dict, reading: dict, checked: str) -> dict:
    """Retain the last successful values and timestamp when a check fails."""
    failed = bool(reading.get("error"))
    row = {**previous, **reading, "checked_at": checked,
           "status": "error" if failed else reading.get("status", "ok"),
           "stale": failed and previous["updated_at"] is not None, "cached": False}
    if not failed:
        row["updated_at"] = checked
        if row["status"] == "skipped":
            row.pop("used_bytes", None)
        elif "reason" not in reading:
            row.pop("reason", None)
    return row


class StorageMonitor:
    """Publish each independent storage result without holding scheduler locks."""

    def __init__(self, machines: list[Machine], cache_path: Path | None = None):
        by_name = {machine.name: machine for machine in machines}
        self._targets = {}
        self._audiences = {}
        for machine in machines:
            for target in machine.storage:
                collector = by_name[target.collector] if target.collector else machine
                key = (collector.name, target.host, target.path)
                self._targets.setdefault(key, (collector, target))
                self._audiences[key] = target.clusters or (machine.name,)
        self._lock = threading.Lock()
        self._lane_locks = {"fast": threading.Lock(), "directory": threading.Lock()}
        self._cache = StorageCache(cache_path)
        self._next_due: dict[tuple[tuple[str, str | None, str], str], float] = {}
        self._revision = 0
        self._stop: threading.Event | None = None
        self._rows = {key: {"name": t.name,
                           "path": t.path, "metric": t.metric,
                           "collector": m.name, "clusters": list(self._audiences[key]),
                           "host": t.host or m.submission_host or m.host,
                           "refresh_seconds": t.refresh_seconds, "timeout_seconds": t.timeout_seconds,
                           "status": "loading", "stale": False, "error": None,
                           "updated_at": None, "checked_at": None}
                      for key, (m, t) in self._targets.items()}
        for key, (_, target) in self._targets.items():
            kind = "quota" if target.usage_source == "quota" else "directory"
            if kind == "quota" or target.directory_usage:
                self._rows[key][kind] = {
                    "status": "loading", "error": None, "stale": False,
                    "checked_at": None, "updated_at": None,
                    "refresh_seconds": self._interval(target, kind),
                    "timeout_seconds": target.timeout_seconds if kind == "quota" else target.directory_timeout_seconds}
            self._restore(key)

    @staticmethod
    def _interval(target: StorageTarget, kind: str) -> int:
        """Use the slow cadence only for recursive directory work."""
        return target.directory_refresh_seconds if kind == "directory" else target.refresh_seconds

    def _kinds(self, target: StorageTarget) -> tuple[str, ...]:
        """Quota mode replaces du; it must never silently become a directory size."""
        if target.usage_source == "quota":
            return ("filesystem", "quota")
        return ("filesystem", "directory") if target.directory_usage else ("filesystem",)

    def _restore(self, key: tuple[str, str | None, str]) -> None:
        """Show persisted successes immediately, scheduling only expired entries."""
        machine, target = self._targets[key]
        for kind in self._kinds(target):
            reading = self._cache.get(storage_cache_key(machine, target, kind), kind)
            if reading is None:
                continue
            age = max(0, (datetime.now(timezone.utc) - datetime.fromisoformat(reading["updated_at"])).total_seconds())
            interval = self._interval(target, kind)
            previous = self._rows[key] if kind == "filesystem" else self._rows[key][kind]
            previous.update(reading, cached=True, stale=age >= interval, error=None)
            self._next_due[(key, kind)] = time.monotonic() + max(0, interval - age)

    @property
    def revision(self) -> int:
        """Return a cheap cache invalidator for the HTTP document cache."""
        with self._lock:
            return self._revision

    def snapshot(self) -> dict[str, list[dict[str, object]]]:
        """Return isolated rows grouped by cluster, including initial loading rows."""
        with self._lock:
            result: dict[str, list[dict[str, object]]] = {}
            for key, row in self._rows.items():
                for cluster in self._audiences[key]:
                    result.setdefault(cluster, []).append(deepcopy(row))
            return result

    def refresh_due(self, lane: str | None = None) -> None:
        """Refresh independent fast/slow queues; a directory cannot occupy a df worker.

        The no-argument form waits for both queues, useful for one-shot callers.
        The service runs each lane on its own loop so slow scans cannot hold up
        later filesystem or quota rounds either.
        """
        if lane is None:
            with ThreadPoolExecutor(max_workers=2) as pool:
                list(pool.map(self.refresh_due, ("fast", "directory")))
            return
        if not self._lane_locks[lane].acquire(blocking=False):
            return
        try:
            now = time.monotonic()
            due = [(key, kind) for key, (_, target) in self._targets.items()
                   for kind in self._kinds(target)
                   if (kind == "directory") == (lane == "directory")
                   and now >= self._next_due.get((key, kind), float('-inf'))]
            if not due:
                return
            collectors = {"filesystem": collect_storage, "directory": collect_directory, "quota": collect_quota}
            groups = {}
            for key, kind in due:
                groups.setdefault(key[0], []).append((key, kind))
            with ThreadPoolExecutor(max_workers=min(2 if lane == "directory" else 8, len(groups)),
                                    thread_name_prefix=f"storage-{lane}") as pool:
                futures = [pool.submit(self._collect_group, checks, collectors) for checks in groups.values()]
                for future in as_completed(futures):
                    future.result()
        finally:
            self._lane_locks[lane].release()

    def _collect_group(self, checks: list, collectors: dict) -> None:
        """Check spaces serially on one collector, publishing each before the next.

        The fast and directory lanes stay independent: a long du must not block
        capacity data. Within each lane there is only one operation per cluster.
        """
        for key, kind in checks:
            if self._stop is not None and self._stop.is_set():
                break
            machine, target = self._targets[key]
            try:
                reading = collectors[kind](machine, target)
            except Exception as exc:
                reading = {"error": f"Storage check failed: {str(exc)[:400]}"}
            checked = datetime.now(timezone.utc).isoformat()
            with self._lock:
                if kind == "filesystem":
                    self._rows[key] = _update_reading(self._rows[key], reading, checked)
                    saved = deepcopy(self._rows[key])
                else:
                    self._rows[key][kind] = _update_reading(self._rows[key][kind], reading, checked)
                    saved = deepcopy(self._rows[key][kind])
                self._revision += 1
            self._cache.put(storage_cache_key(machine, target, kind), kind, saved)
            self._next_due[(key, kind)] = time.monotonic() + self._interval(target, kind)

    def run_forever(self, stop: threading.Event) -> None:
        """Poll on a separate daemon; stopping wakes its idle wait immediately."""
        if not self._targets:
            return
        self._stop = stop
        def loop(lane: str) -> None:
            while not stop.is_set():
                try:
                    self.refresh_due(lane)
                except Exception as exc:
                    print(f"Storage {lane} refresh failed: {exc}", file=sys.stderr)
                stop.wait(1)
        threading.Thread(target=loop, args=("directory",), name="storage-directories", daemon=True).start()
        loop("fast")

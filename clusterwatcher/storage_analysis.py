"""Service-owned, in-memory directory scans shared by all dashboard clients."""

import json
from pathlib import Path
import shlex
import subprocess
import threading
from datetime import datetime, timezone

from .scan_worker import PAGE_BUDGET, PAGE_SIZE
from .ssh import active_host, ssh_command


def scan_process(machine, target):
    """Launch a noninteractive worker on the configured storage collector and route."""
    endpoint = machine.for_host(target.host or active_host(machine))
    source = Path(__file__).with_name("scan_worker.py").read_text(encoding="utf-8")
    command = "exec " + shlex.join(["python3", "-u", "-c", source, target.path])
    return subprocess.Popen(ssh_command(endpoint, target.timeout_seconds, command),
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)


class StorageAnalysis:
    """Hold one scan per configured storage space for the lifetime of the service."""

    def __init__(self, targets):
        self.targets = targets
        self.lock = threading.RLock()
        self.runs = {}
        self.closed = False

    def snapshot(self, key, page=0):
        """Return counters and only the requested page, without launching a scan."""
        machine, target = self.targets[key]
        with self.lock:
            run = self.runs.get(key, {})
            return dict(path=target.path, cluster=machine.name, state=run.get("state", "idle"),
                        started=run.get("started"), progress=run.get("progress", {}),
                        error=run.get("error"), page=run.get("pages", {}).get(page))

    def start(self, key):
        """Make concurrent starts idempotent and replace a finished scan on explicit restart."""
        machine, target = self.targets[key]
        with self.lock:
            if self.closed:
                raise ValueError("Service is shutting down")
            if self.runs.get(key, {}).get("state") in ("running", "stopping"):
                return
            run = dict(state="running", pages={}, process=None,
                       started=datetime.now(timezone.utc).isoformat())
            self.runs[key] = run
            threading.Thread(target=self._collect, args=(run, machine, target),
                             name="storage-analysis", daemon=True).start()

    def stop(self, key):
        """Close the worker input channel to interrupt a running scan; keep partial results."""
        with self.lock:
            if key not in self.targets:
                raise KeyError(key)
            run = self.runs.get(key)
            if run and run["state"] == "running":
                run["state"] = "stopping"
                if run["process"]:
                    run["process"].stdin.close()

    def close(self):
        """Release remote workers when their owning backend shuts down."""
        with self.lock:
            self.closed = True
            for key in self.runs:
                self.stop(key)

    def _collect(self, run, machine, target):
        """Stream progress and immutable directory pages without blocking status polling."""
        error = None
        try:
            with scan_process(machine, target) as process:
                with self.lock:
                    run["process"] = process
                    if run["state"] == "stopping":
                        process.stdin.close()
                diagnostic = ""
                try:
                    # A directory page holds at most 64 Linux filenames, even
                    # when every byte requires a JSON Unicode escape.
                    limit = 128 * 1024
                    for line in iter(lambda: process.stdout.readline(limit), b""):
                        if len(line) == limit:
                            raise ValueError("Oversized record from storage scanner")
                        try:
                            record = json.loads(line)
                        except (UnicodeError, ValueError):
                            diagnostic = line.decode(errors="replace").strip()[:500]
                            continue
                        with self.lock:
                            if isinstance(record, dict) and "page" in record:
                                page = record["page"]
                                if (type(page) is not int or page < 0 or not isinstance(record.get("rows"), list)
                                        or len(record["rows"]) > PAGE_SIZE or
                                        (page not in run["pages"] and len(run["pages"]) >= sum(PAGE_BUDGET))):
                                    raise ValueError("Invalid directory page from storage scanner")
                                run["pages"][page] = record
                            elif isinstance(record, dict) and "progress" in record:
                                run["progress"] = record["progress"]
                    if process.wait() or 0 not in run["pages"]:
                        error = diagnostic or "Storage scan ended before the root directory was read."
                finally:
                    with self.lock:
                        run["process"] = None
                    process.stdin.close()
                    if process.poll() is None:
                        process.kill()
        except (OSError, RuntimeError, ValueError) as exc:
            error = str(exc)
        finally:
            with self.lock:
                if run["state"] == "stopping":
                    run["state"] = "stopped"
                elif error:
                    run.update(state="failed", error=error)
                else:
                    run["state"] = "complete"

"""Simulated SSH and local HTTP coverage for interactive storage scans."""

import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from helpers import TimedTestCase
from clusterwatcher.dashboard import StatusStore, make_handler
from clusterwatcher.models import Machine, StorageTarget


class StorageAnalysisTests(TimedTestCase):
    """Exercise scan lifetime separately from individual HTTP connections."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        target = StorageTarget(str(self.root), clusters=("inf", "wks"), collector="inf")
        self.store = StatusStore([Machine("inf", "login", "user", storage=(target,))], 5, False, 15)
        self.addCleanup(self.store.storage.analysis.close)
        self.key = self.store.storage.snapshot()["wks"][0]["analysis_id"]
        self.assertEqual(self.key, self.store.storage.snapshot()["inf"][0]["analysis_id"])
        self.route = "/api/v1/storage-analysis/" + self.key
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.store))
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def request(self, route, post=False, mime="application/json"):
        """Use a new client connection for each operation."""
        req = Request(f"http://127.0.0.1:{self.server.server_port}{route}",
                      data=b"{}" if post else None, headers={"Content-Type": mime})
        with urlopen(req, timeout=2) as res:
            return json.load(res)

    def await_state(self, wanted):
        """Poll the API with a bounded deadline."""
        until = time.monotonic() + 3
        while time.monotonic() < until:
            row = self.request(self.route)
            if row["state"] == wanted:
                return row
            time.sleep(.02)
        self.fail(f"Expected {wanted}: {row}")

    def test_worker_tree_and_reopening(self):
        """Execute the actual remote command locally and drill into its saved tree."""
        sub = self.root / "sub dir"
        sub.mkdir()
        (sub / "big").write_bytes(b"x" * 10000)
        os.link(sub / "big", sub / "other name")
        (self.root / "link").symlink_to(sub, target_is_directory=True)
        for i in range(70):
            (sub / str(i)).touch()
        def local_command(machine, timeout, command):
            self.assertEqual(machine.host, "login")
            return [sys.executable, *shlex.split(command)[2:]]
        with patch("clusterwatcher.storage_analysis.ssh_command", side_effect=local_command) as ssh:
            self.assertEqual(self.request(self.route)["state"], "idle")
            ssh.assert_not_called()
            self.request(self.route + "/start", True)
            result = self.await_state("complete")
            directory, link = result["page"]["rows"]
            self.assertFalse(link[2])
            page = self.request(self.route + "?page=" + str(directory[3]))["page"]
            self.assertEqual(len(page["rows"]), 64)
            self.assertEqual(page["children"], 72)
            self.assertEqual(page["total"], (sub.stat().st_blocks + (sub / "big").stat().st_blocks) * 512)
            self.assertEqual(result["progress"]["skipped"], 0)
            ssh.assert_called_once()

    def test_duplicate_start_and_stop_on_other_connection(self):
        """A scan survives a disconnected client and stops on explicit request."""
        def slow_worker(*args):
            return subprocess.Popen([sys.executable, "-c", "import sys; sys.stdin.buffer.read()"],
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        with patch("clusterwatcher.storage_analysis.scan_process", side_effect=slow_worker) as start:
            self.request(self.route + "/start", True)
            self.request(self.route + "/start", True)
            self.assertEqual(self.request(self.route)["state"], "running")
            self.request(self.route + "/stop", True)
            self.await_state("stopped")
            start.assert_called_once()

    def test_failed_scan_can_restart(self):
        """Keep SSH errors available in the window and permit an explicit retry."""
        with patch("clusterwatcher.storage_analysis.scan_process", side_effect=OSError("SSH unavailable")) as start:
            for attempt in range(2):
                self.request(self.route + "/start", True)
                self.assertEqual(self.await_state("failed")["error"], "SSH unavailable")
                self.assertEqual(start.call_count, attempt + 1)

    def test_rejects_unconfigured_target_and_cross_origin_form(self):
        """Never accept a filesystem path or a form-type mutation from clients."""
        for route, mime, status in [(self.route + "/start", "text/plain", 415),
                                    ("/api/v1/storage-analysis/" + "0" * 64 + "/start", "application/json", 404)]:
            with self.assertRaises(HTTPError) as error:
                self.request(route, True, mime)
            self.assertEqual(error.exception.code, status)

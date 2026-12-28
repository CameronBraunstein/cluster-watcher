"""Local HTTP dashboard and periodic status cache."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
import hashlib
import json
import os
import sys
import threading
import time
import webbrowser
from dataclasses import asdict
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
from pathlib import Path
import re
import socket
import subprocess
from urllib.parse import parse_qs, unquote, urlsplit

from .commands import (
    MAX_COMMAND_TIMEOUT_SECONDS,
    RemoteCommandService,
    SessionUnavailableError,
    UnknownMachineError,
)
from .browser_ui import BROWSER_PAGE, browser_bundle
from .config_editor import ConfigConflictError, ConfigDocumentStore, MAX_CONFIG_BYTES
from .legacy_dashboard import PAGE
from .config import DEFAULT_WAIT_THRESHOLD_MINUTES
from .credentials import SecretPrompt, establish_interactive_sessions
from .job_scripts import JobScriptNotFound
from .jobs import JobLogNotFound, JobService, parse_since
from .models import ClusterStatus, Machine
from .scheduler import collect_status
from .ssh import session_status
from .snapshot import active_job_counts, build_snapshot
from .storage import StorageMonitor
from .storage_cache import default_storage_cache_path
from .wait_probes import (
    WAIT_PROBE_REFRESH_SECONDS,
    WAIT_PROBE_STARTUP_DELAY_SECONDS,
    collect_wait_estimates,
)

class StatusStore:
    """Thread-safe cache periodically populated by scheduler-specific collectors."""

    def __init__(self, machines: list[Machine], timeout: int, include_jobs: bool, refresh_seconds: int, wait_threshold_minutes: tuple[int, ...] = DEFAULT_WAIT_THRESHOLD_MINUTES, jobs_api_enabled: bool = False, command_api_enabled: bool = False, config_path: Path | None = None, *, allow_analysis: bool = True):
        self.machines, self.timeout = machines, timeout
        self.include_jobs, self.refresh_seconds = include_jobs, refresh_seconds
        self.wait_threshold_minutes = wait_threshold_minutes
        self.jobs_api_enabled = jobs_api_enabled
        self.command_api_enabled = command_api_enabled
        self.config_editor = ConfigDocumentStore(config_path) if config_path is not None else None
        self._lock = threading.Lock()
        self._statuses: list[ClusterStatus] = []
        self._wait_estimates: dict[str, dict[str, list[dict[str, object]]]] = {}
        self._wait_estimates_updated_at: dict[str, str] = {}
        self._updated_at: str | None = None
        self._capacity_collected: dict[str, float] = {}
        self._document_cache: dict[str, tuple[bytes, str, object]] = {}
        self.storage = StorageMonitor(machines, default_storage_cache_path(config_path) if config_path else None, allow_analysis=allow_analysis)
        self._service_started_at = datetime.now(timezone.utc).isoformat()
        self.job_service = JobService(machines, timeout, refresh_seconds, self.statuses) if jobs_api_enabled else None
        self.session_service = RemoteCommandService(machines, timeout)
        self.command_service = self.session_service if command_api_enabled else None
        self._session_lock = threading.Lock()
        self._session_cache: tuple[float, dict[str, object]] | None = None

    def refresh(self) -> None:
        """Collect every cluster with one SSH call each (see ``collect_status``).

        Capacity data refreshes every :data:`CAPACITY_REFRESH_SECONDS`; the
        user's jobs (and, with the jobs API, fingerprint-gated accounting)
        refresh every time. Clusters are collected in parallel and published
        as they finish, so one slow controller cannot hold back another
        cluster's result. A failed refresh retains that cluster's last good
        inventory, jobs, and accounting while exposing the current error.
        """
        with self._lock:
            previous = {status.name: status for status in self._statuses}
            if not self.machines:
                self._updated_at = datetime.now(timezone.utc).isoformat()
                return
        now = time.monotonic()
        due = {
            machine.name: now - self._capacity_collected.get(machine.name, float("-inf")) >= CAPACITY_REFRESH_SECONDS
            for machine in self.machines
        }

        def collect(machine: Machine) -> ClusterStatus:
            status = collect_status(
                machine, self.timeout, self.include_jobs,
                previous=previous.get(machine.name), refresh_capacity=due[machine.name],
                include_accounting=self.jobs_api_enabled,
            )
            if status.error and machine.interactive_auth:
                # A local ``ssh -O check``: did the failure come from a closed session?
                status.login_required = not session_status(machine, self.timeout)["session_open"]
            return status

        ordered = [previous.get(machine.name) or ClusterStatus(
            machine.name, machine.host, machine.username, hosts=machine.candidate_hosts,
            submission_host=machine.submission_host,
        ) for machine in self.machines]
        positions = {machine.name: index for index, machine in enumerate(self.machines)}
        with ThreadPoolExecutor(max_workers=max(1, len(self.machines)), thread_name_prefix="collect") as pool:
            futures = {pool.submit(collect, machine): machine for machine in self.machines}
            for future in as_completed(futures):
                machine = futures[future]
                status = future.result()
                old = previous.get(machine.name)
                if status.error and old is not None:
                    retained = deepcopy(old)
                    retained.host = status.host
                    retained.error = status.error
                    retained.direct_host_errors = status.direct_host_errors
                    retained.login_required = status.login_required
                    status = retained
                if status.error or status.resource_error:
                    status.error_since = (
                        old.error_since if old is not None and (old.error or old.resource_error)
                        and old.error_since else datetime.now(timezone.utc).isoformat()
                    )
                    status.last_success_at = old.last_success_at if old is not None else None
                else:
                    status.error_since = None
                    status.last_success_at = datetime.now(timezone.utc).isoformat()
                if due[status.name] and status.error is None:
                    self._capacity_collected[status.name] = now
                with self._lock:
                    status.wait_estimates = self._wait_estimates.get(status.name, status.wait_estimates)
                    status.wait_estimates_updated_at = self._wait_estimates_updated_at.get(
                        status.name, status.wait_estimates_updated_at,
                    )
                    ordered[positions[status.name]] = status
                    snapshot_changed = self._snapshot_source_changed(self._statuses, ordered)
                    status_changed = self._status_source_changed(self._statuses, ordered)
                    self._statuses = list(ordered)
                    self._updated_at = datetime.now(timezone.utc).isoformat()
                    if status_changed:
                        self._document_cache.pop("status", None)
                    if snapshot_changed:
                        self._document_cache.pop("snapshot-full", None)
                        self._document_cache.pop("snapshot-summary", None)

    @staticmethod
    def _snapshot_source_changed(
        previous: list[ClusterStatus], current: list[ClusterStatus],
    ) -> bool:
        """Return whether fields represented by the snapshot API changed."""
        if len(previous) != len(current):
            return True
        fields = (
            "name", "host", "hosts", "partitions", "nodes", "partition_compute",
            "scheduling", "fair_share", "fair_share_updated_at", "condor_priority", "scheduler",
            "resource_error", "error", "error_since", "login_required", "direct_host_errors",
        )
        return any(
            any(getattr(before, field) != getattr(after, field) for field in fields)
            or (before.capacity_updated_at is None) != (after.capacity_updated_at is None)
            or active_job_counts(before) != active_job_counts(after)
            # A job can move partitions or change dependency/hold state while
            # the cluster-wide totals remain unchanged.
            or not StatusStore._stable_public_equal(before.user_jobs, after.user_jobs)
            for before, after in zip(previous, current)
        )

    @staticmethod
    def _stable_public_equal(before: object, after: object) -> bool:
        """Compare API values while ignoring fields clients extrapolate locally."""
        if isinstance(before, dict) and isinstance(after, dict):
            before_keys = set(before) - VOLATILE_FIELDS
            after_keys = set(after) - VOLATILE_FIELDS
            return before_keys == after_keys and all(
                StatusStore._stable_public_equal(before[key], after[key])
                for key in before_keys
            )
        if isinstance(before, list) and isinstance(after, list):
            return len(before) == len(after) and all(
                StatusStore._stable_public_equal(left, right)
                for left, right in zip(before, after)
            )
        return before == after

    @classmethod
    def _status_source_changed(
        cls, previous: list[ClusterStatus], current: list[ClusterStatus],
    ) -> bool:
        """Return whether the browser status document has a stable change."""
        if len(previous) != len(current):
            return True
        ignored = {"accounting", "fair_share_rules", *VOLATILE_FIELDS}
        fields = set(ClusterStatus.__dataclass_fields__) - ignored
        return any(
            (before.capacity_updated_at is None) != (after.capacity_updated_at is None)
            or any(
                not cls._stable_public_equal(
                    getattr(before, field), getattr(after, field),
                )
                for field in fields
            )
            for before, after in zip(previous, current)
        )

    def refresh_wait_estimates(self) -> bool:
        """Refresh slow hypothetical-job probes independently of status polling.

        Clusters remain concurrent so one slow controller does not delay all
        results. A process-wide semaphore in :mod:`wait_probes` bounds their
        combined partition SSH calls, while the startup delay staggers this
        work behind normal status collection.
        """
        with self._lock:
            statuses = list(self._statuses)
        if not statuses:
            return False
        probed = [status for status in statuses if not status.error and status.nodes]
        if probed:
            with ThreadPoolExecutor(max_workers=len(probed), thread_name_prefix="wait-probe") as pool:
                list(pool.map(self._probe_cluster, probed))
        return True

    def _probe_cluster(self, status: ClusterStatus) -> None:
        """Probe one cluster's wait estimates and publish them."""
        machine = next(machine for machine in self.machines if machine.name == status.name)
        if status.scheduler == "condor":
            from .condor import capacity_signals
            estimates = capacity_signals(status.nodes or [])
        else:
            estimates = collect_wait_estimates(machine, status.nodes, self.timeout)
        updated_at = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self._wait_estimates[status.name] = estimates
            self._wait_estimates_updated_at[status.name] = updated_at
            for current in self._statuses:
                if current.name == status.name:
                    current.wait_estimates = estimates
                    current.wait_estimates_updated_at = updated_at
            self._document_cache.pop("status", None)
            self._document_cache.pop("snapshot-full", None)
            self._document_cache.pop("snapshot-summary", None)

    def payload(self) -> dict[str, object]:
        """Return the dashboard's internal status representation."""
        with self._lock:
            clusters = [asdict(status) for status in self._statuses]
            storage = self.storage.snapshot()
            for cluster in clusters:
                cluster["storage"] = storage.get(cluster["name"], [])
                cluster.pop("accounting", None)  # Server-internal sacct cache.
                cluster.pop("fair_share_rules", None)  # Includes other users' account hierarchy.
                if cluster.get("scheduler") == "condor":
                    cluster["user_jobs"] = [
                        {key: value for key, value in job.items() if not key.startswith("_")}
                        for job in cluster.get("user_jobs") or []
                    ]
            return {"clusters": clusters, "updated_at": self._updated_at, "refresh_seconds": self.refresh_seconds, "wait_threshold_minutes": self.wait_threshold_minutes, "jobs_api_enabled": self.jobs_api_enabled, "command_api_enabled": self.command_api_enabled}

    def is_ready(self) -> bool:
        """Check first-refresh readiness without copying cluster node detail."""
        with self._lock:
            return self._updated_at is not None

    def statuses(self) -> list[ClusterStatus]:
        """Return the latest per-cluster objects for the personal-job service."""
        with self._lock:
            return list(self._statuses)

    def snapshot_payload(self) -> dict[str, object]:
        """Return the stable, versioned snapshot intended for API consumers."""
        with self._lock:
            return build_snapshot(
                self._statuses, self._updated_at, self.refresh_seconds,
                self.wait_threshold_minutes,
                storage=self.storage.snapshot(),
            )

    def json_document(
        self, kind: str, *, include_nodes: bool = True,
    ) -> tuple[bytes, str, bool]:
        """Return cached serialized API bytes, ETag, and collection readiness.

        Snapshot documents survive fast personal-job refreshes when none of
        their capacity/fair-share/reachability inputs changed. Status documents
        are invalidated by every refresh because they include personal jobs.
        """
        cache_key = kind if kind == "status" else (
            "snapshot-full" if include_nodes else "snapshot-summary"
        )
        with self._lock:
            marker: object = (self.storage.revision, tuple(
                (status.name, status.error, status.resource_error, status.login_required)
                for status in self._statuses
            ))
            cached = self._document_cache.get(cache_key)
            ready = self._updated_at is not None
            if cached is not None and cached[2] == marker:
                return cached[0], cached[1], ready
            if kind == "status":
                payload: dict[str, object] = {
                    "clusters": [asdict(status) for status in self._statuses],
                    "summary": build_snapshot(
                        self._statuses, self._updated_at, self.refresh_seconds,
                        self.wait_threshold_minutes, include_nodes=False,
                        storage=self.storage.snapshot(),
                    ),
                    "updated_at": self._updated_at,
                    "refresh_seconds": self.refresh_seconds,
                    "wait_threshold_minutes": self.wait_threshold_minutes,
                    "jobs_api_enabled": self.jobs_api_enabled,
                    "command_api_enabled": self.command_api_enabled,
                }
                for cluster, summary in zip(payload["clusters"], payload["summary"]["clusters"]):
                    cluster["storage"] = summary["storage"]
                    cluster.pop("accounting", None)
                    cluster.pop("fair_share_rules", None)
                    if cluster.get("scheduler") == "condor":
                        cluster["user_jobs"] = [
                            {key: value for key, value in job.items() if not key.startswith("_")}
                            for job in cluster.get("user_jobs") or []
                        ]
            elif kind == "snapshot":
                payload = build_snapshot(
                    self._statuses, self._updated_at, self.refresh_seconds,
                    self.wait_threshold_minutes, include_nodes=include_nodes,
                    storage=self.storage.snapshot(),
                )
            else:
                raise ValueError(f"unknown JSON document kind: {kind}")
            body = json.dumps(payload).encode()
            document = (body, stable_etag(payload), marker)
            if ready:
                self._document_cache[cache_key] = document
            return body, document[1], ready

    def sessions_payload(self, max_age_seconds: int = 30) -> dict[str, object]:
        """Return a briefly cached read-only SSH session inventory."""
        with self._session_lock:
            now = time.monotonic()
            if self._session_cache and now - self._session_cache[0] < max_age_seconds:
                return self._session_cache[1]
            payload = self.session_service.sessions()
            self._session_cache = (now, payload)
            return payload

    def service_payload(self) -> dict[str, object]:
        """Return identity metadata for clients attached to this process."""
        return {
            "schema_version": "1.0",
            "pid": os.getpid(),
            "started_at": self._service_started_at,
            "jobs_api_enabled": self.jobs_api_enabled,
        }

    def run_forever(self, stop: threading.Event) -> None:
        while not stop.is_set():
            self.refresh()
            stop.wait(self.refresh_seconds)

    def run_wait_probes_forever(self, stop: threading.Event) -> None:
        """Run controller-intensive test-only queries no more than every ten minutes."""
        if stop.wait(WAIT_PROBE_STARTUP_DELAY_SECONDS):
            return
        while not stop.is_set():
            try:
                refreshed = self.refresh_wait_estimates()
            except Exception as exc:  # Keep this daemon alive after an unexpected collector defect.
                print(f"Wait-probe refresh failed: {exc}", file=sys.stderr)
                stop.wait(60)
                continue
            if refreshed:
                stop.wait(WAIT_PROBE_REFRESH_SECONDS)
            else:
                # Let the normal collector produce its first node snapshot.
                stop.wait(1)


# Partition/node capacity is collected at most this often; the user's own jobs
# are collected on every refresh. Capacity changes slowly but its node detail
# can be over a megabyte per refresh on large clusters.
CAPACITY_REFRESH_SECONDS = 60

# Fields that change on every refresh without anything having happened. They
# are excluded from ETags so clients can skip unchanged responses; clients
# extrapolate them from the response's generated_at instead.
VOLATILE_FIELDS = frozenset({
    # ``since`` is the moving start of the jobs API's default 24-hour window.
    "generated_at", "updated_at", "since", "capacity_updated_at", "elapsed", "elapsed_seconds",
    "time_left", "time_left_seconds", "estimated_wait_seconds", "last_success_at",
})


def stable_etag(payload: object) -> str:
    """Return a strong ETag for ``payload`` that ignores :data:`VOLATILE_FIELDS`."""
    def strip(value: object) -> object:
        if isinstance(value, dict):
            return {key: strip(item) for key, item in value.items() if key not in VOLATILE_FIELDS}
        if isinstance(value, list):
            return [strip(item) for item in value]
        return value
    digest = hashlib.sha256(json.dumps(strip(payload), sort_keys=True, default=str).encode()).hexdigest()
    return f'"{digest[:32]}"'


def make_handler(store: StatusStore, *, public_status: bool = False):
    """Create a handler; public status mode serves only nonsensitive routes."""

    class DashboardHandler(BaseHTTPRequestHandler):
        def _trusted_host(self) -> bool:
            """Reject DNS rebinding requests addressed to a non-loopback host."""
            if public_status and self.command == "GET" and urlsplit(self.path).path in {
                "/", "/assets/sidebar.js", "/api/status", "/api/v1/snapshot", "/api/v1/service",
            }:
                return True
            host = self.headers.get("Host", "")
            if not host or any(char in host for char in "/@\\?#\r\n\t "):
                return False
            try:
                parsed = urlsplit(f"//{host}")
                name = parsed.hostname
                if parsed.port is not None and not 1 <= parsed.port <= 65535:
                    return False
                return name == "localhost" or bool(name and ipaddress.ip_address(name).is_loopback)
            except ValueError:
                return False

        def do_GET(self) -> None:  # noqa: N802
            if not self._trusted_host():
                self._write_response(b"Invalid Host header\n", "text/plain; charset=utf-8", 421, {"Cache-Control": "no-store"})
                return
            parsed_url = urlsplit(self.path)
            path = parsed_url.path
            query = parse_qs(parsed_url.query, keep_blank_values=True)
            extra_headers: dict[str, str] = {}
            if path == "/":
                body, content_type, code = BROWSER_PAGE.encode(), "text/html; charset=utf-8", 200
            elif path == "/assets/sidebar.js":
                body, content_type, code = browser_bundle(), "application/javascript; charset=utf-8", 200
                extra_headers["Cache-Control"] = "no-store"
            elif path in ("/storage-analysis", "/storage-analysis.js") and not public_status:
                asset = "storage-analysis.html" if path == "/storage-analysis" else "storage-analysis.js"
                body = Path(__file__).with_name(asset).read_bytes()
                content_type = "text/html; charset=utf-8" if asset.endswith(".html") else "application/javascript"
                code = 200
                extra_headers.update({"Cache-Control": "no-store", "Content-Security-Policy":
                    "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; base-uri 'none'"})
            elif not public_status and (match := re.fullmatch(r"/api/v1/storage-analysis/([a-f0-9]{64})", path)):
                try:
                    page = int(query.get("page", ["0"])[0])
                    reading = store.storage.analysis.snapshot(match[1], page)
                    body, content_type, code = json.dumps(reading).encode(), "application/json", 200
                except (KeyError, ValueError):
                    body, content_type, code, _ = self._json_error("Unknown storage or invalid page", 404, {})
                extra_headers["Cache-Control"] = "no-store"
            elif path == "/legacy":
                body, content_type, code = PAGE.encode(), "text/html; charset=utf-8", 200
            elif path == "/api/status":
                body, etag, ready = store.json_document("status")
                code = 200 if ready else 503
                if not ready:
                    payload = json.loads(body)
                    payload["error"] = "The first cluster status collection has not completed"
                    body = json.dumps(payload).encode()
                    extra_headers["Retry-After"] = "1"
                else:
                    extra_headers["ETag"] = etag
                content_type = "application/json; charset=utf-8"
                extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/snapshot":
                details = query.get("detail", ["full"])
                if len(details) != 1 or details[0] not in {"full", "summary"}:
                    body, content_type, code, headers = self._json_error(
                        "detail must be full or summary", 400,
                        {"Cache-Control": "no-store"},
                    )
                    extra_headers.update(headers)
                else:
                    body, etag, ready = store.json_document(
                        "snapshot", include_nodes=details[0] == "full",
                    )
                    code = 200 if ready else 503
                    if not ready:
                        snapshot = json.loads(body)
                        snapshot["error"] = "The first cluster status collection has not completed"
                        body = json.dumps(snapshot).encode()
                        extra_headers["Retry-After"] = "1"
                    else:
                        extra_headers["ETag"] = etag
                    content_type = "application/json; charset=utf-8"
                    extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/service":
                body = json.dumps(store.service_payload()).encode()
                content_type, code = "application/json; charset=utf-8", 200
                extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/config" and not public_status and store.config_editor is not None:
                try:
                    content, etag = store.config_editor.read()
                    body = json.dumps({"content": content, "path": str(store.config_editor.path)}).encode()
                    content_type, code = "application/json; charset=utf-8", 200
                    extra_headers.update({"Cache-Control": "no-store", "ETag": etag})
                except (OSError, ValueError) as exc:
                    body, content_type, code, headers = self._json_error(str(exc), 500, {"Cache-Control": "no-store"})
                    extra_headers.update(headers)
            elif path == "/api/v1/jobs":
                body, content_type, code, headers = self._jobs_response(query)
                extra_headers.update(headers)
            elif path == "/api/v1/sessions":
                body, content_type, code, headers = self._sessions_response()
                extra_headers.update(headers)
            elif match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/script", path):
                body, content_type, code, headers = self._job_script_response(
                    unquote(match.group(1)), unquote(match.group(2))
                )
                extra_headers.update(headers)
            elif match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/log", path):
                body, content_type, code, headers = self._job_log_response(
                    unquote(match.group(1)), unquote(match.group(2)), query
                )
                extra_headers.update(headers)
            else:
                body, content_type, code = b"Not found\n", "text/plain; charset=utf-8", 404
            if code == 200 and path in {"/api/status", "/api/v1/snapshot", "/api/v1/jobs"}:
                # Let polling clients skip unchanged data with If-None-Match.
                etag = extra_headers.get("ETag") or stable_etag(json.loads(body))
                extra_headers["ETag"] = etag
                requested = {value.strip() for value in self.headers.get("If-None-Match", "").split(",")}
                if etag in requested:
                    body, code = b"", 304
            self._write_response(body, content_type, code, extra_headers)

        def do_POST(self) -> None:  # noqa: N802
            """Handle service control and the explicitly enabled write APIs."""
            if not self._trusted_host():
                self._write_response(b"Invalid Host header\n", "text/plain; charset=utf-8", 421, {"Cache-Control": "no-store"})
                return
            path = urlsplit(self.path).path
            headers = {"Cache-Control": "no-store"}
            shutdown_requested = False
            if match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/cancel", path):
                body, content_type, code, response_headers = self._cancel_response(
                    unquote(match.group(1)), unquote(match.group(2))
                )
            elif match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/hold", path):
                body, content_type, code, response_headers = self._hold_response(
                    unquote(match.group(1)), unquote(match.group(2))
                )
            elif not public_status and (match := re.fullmatch(r"/api/v1/storage-analysis/([a-f0-9]{64})/(start|stop)", path)):
                body, content_type, code, response_headers = self._analysis_action(match[1], match[2])
            elif path == "/api/v1/commands":
                body, content_type, code, response_headers = self._command_response()
            elif path == "/api/v1/shutdown":
                body, content_type, code, response_headers = self._shutdown_response()
                shutdown_requested = code == 202
            else:
                self._write_response(b"Not found\n", "text/plain; charset=utf-8", 404, headers)
                return
            headers.update(response_headers)
            self._write_response(body, content_type, code, headers)
            if shutdown_requested:
                # ``ThreadingHTTPServer`` handles this request outside the
                # serve_forever thread, as required by BaseServer.shutdown().
                self.server.shutdown()

        def do_PUT(self) -> None:  # noqa: N802
            """Save the selected TOML file after validation and an ETag check."""
            headers = {"Cache-Control": "no-store"}
            if not self._trusted_host() or public_status or store.config_editor is None:
                self._write_response(b"Not found\n", "text/plain; charset=utf-8", 404, headers)
                return
            if urlsplit(self.path).path != "/api/v1/config":
                self._write_response(b"Not found\n", "text/plain; charset=utf-8", 404, headers)
                return
            if self.headers.get_content_type() != "application/json":
                body, content_type, code, headers = self._json_error("Content-Type must be application/json", 415, headers)
            elif not self.headers.get("If-Match"):
                body, content_type, code, headers = self._json_error("If-Match is required", 428, headers)
            else:
                try:
                    size = int(self.headers.get("Content-Length", ""))
                except ValueError:
                    size = 0
                if not 1 <= size <= MAX_CONFIG_BYTES + 1024:
                    body, content_type, code, headers = self._json_error("configuration request is too large or empty", 413, headers)
                else:
                    try:
                        payload = json.loads(self.rfile.read(size))
                        if not isinstance(payload, dict) or set(payload) != {"content"}:
                            raise ValueError("request must contain only content")
                        etag = store.config_editor.save(payload["content"], self.headers["If-Match"])
                        body = json.dumps({"saved": True, "restart_required": True}).encode()
                        content_type, code = "application/json; charset=utf-8", 200
                        headers["ETag"] = etag
                    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
                        code = 409 if isinstance(exc, ConfigConflictError) else 400
                        body, content_type, code, headers = self._json_error(str(exc), code, headers)
                    except OSError as exc:
                        body, content_type, code, headers = self._json_error(str(exc), 500, headers)
            self._write_response(body, content_type, code, headers)

        def _write_response(self, body: bytes, content_type: str, code: int, headers: dict[str, str]) -> None:
            """Write one response, tolerating clients that disconnect early.

            Browsers routinely abandon in-flight refresh requests when a page
            reloads, closes, or supersedes a fetch. In that case the response
            is no longer useful, and logging a thread traceback obscures real
            collector and SSH failures.
            """
            try:
                self.send_response(code)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("X-Content-Type-Options", "nosniff")
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)
            except ConnectionError:
                # The peer has gone away; there is no response left to send.
                return

        def _analysis_action(self, key: str, action: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Accept only a small JSON request for an already-configured storage ID."""
            if self.headers.get_content_type() != "application/json":
                return self._json_error("JSON request required", 415, {})
            try:
                length = int(self.headers.get("Content-Length", ""))
                if not 1 <= length <= 1024:
                    return self._json_error("Expected a small JSON object", 413, {})
                if json.loads(self.rfile.read(length)) != {}:
                    return self._json_error("Expected an empty JSON object", 400, {})
            except (UnicodeError, ValueError):
                return self._json_error("Invalid JSON request", 400, {})
            try:
                if action == "start":
                    store.storage.analysis.start(key)
                else:
                    store.storage.analysis.stop(key)
            except KeyError:
                return self._json_error("Unknown storage", 404, {})
            except ValueError as exc:
                return self._json_error(str(exc), 409, {})
            return b"{}", "application/json", 202, {}

        def _sessions_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Serve cached control-master state to loopback clients only."""
            headers = {"Cache-Control": "no-store"}
            try:
                client_host = str(self.client_address[0]).split("%", 1)[0]
                if not ipaddress.ip_address(client_host).is_loopback:
                    return self._json_error(
                        "SSH session inventory is available only from the local machine",
                        403,
                        headers,
                    )
            except (AttributeError, ValueError):
                return self._json_error("Could not verify the session client's address", 403, headers)
            try:
                payload = store.sessions_payload()
            except ValueError as exc:
                return self._json_error(str(exc), 500, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _shutdown_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate a loopback-only request for graceful service shutdown.

            Requiring JSON prevents ordinary cross-origin HTML forms from
            stopping the local service: an application/json browser request
            requires a CORS preflight, which this server does not approve.
            """
            headers = {"Cache-Control": "no-store"}
            try:
                client_host = str(self.client_address[0]).split("%", 1)[0]
                if not ipaddress.ip_address(client_host).is_loopback:
                    return self._json_error("Service shutdown is available only from the local machine", 403, headers)
            except (AttributeError, ValueError):
                return self._json_error("Could not verify the shutdown client's address", 403, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                content_length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json_error("Content-Length must be supplied", 411, headers)
            if not 1 <= content_length <= 1024:
                return self._json_error("request body must be between 1 and 1024 bytes", 413, headers)
            try:
                request = json.loads(self.rfile.read(content_length))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return self._json_error("request body must be valid JSON", 400, headers)
            if request != {}:
                return self._json_error("request body must be an empty JSON object", 400, headers)
            return json.dumps({"stopping": True}).encode(), "application/json; charset=utf-8", 202, headers

        def _command_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate and execute one bounded command request."""
            headers = {"Cache-Control": "no-store"}
            if store.command_service is None:
                return self._json_error("The command API is disabled; restart with --command-api", 404, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                content_length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json_error("Content-Length must be supplied", 411, headers)
            if not 1 <= content_length <= 131072:
                return self._json_error("request body must be between 1 and 131072 bytes", 413, headers)
            try:
                request = json.loads(self.rfile.read(content_length))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return self._json_error("request body must be valid JSON", 400, headers)
            if not isinstance(request, dict):
                return self._json_error("request body must be a JSON object", 400, headers)
            unknown = set(request) - {"machine", "command", "timeout_seconds"}
            if unknown:
                return self._json_error(f"unknown request field(s): {', '.join(sorted(unknown))}", 400, headers)
            if not isinstance(request.get("machine"), str):
                return self._json_error("machine must be a string", 400, headers)
            command_timeout = request.get("timeout_seconds", 30)
            if (
                isinstance(command_timeout, bool)
                or not isinstance(command_timeout, int)
                or not 1 <= command_timeout <= MAX_COMMAND_TIMEOUT_SECONDS
            ):
                return self._json_error(
                    f"timeout_seconds must be between 1 and {MAX_COMMAND_TIMEOUT_SECONDS}",
                    400,
                    headers,
                )
            try:
                payload = store.command_service.execute(
                    request["machine"], request.get("command"),
                    command_timeout,
                )
            except UnknownMachineError as exc:
                return self._json_error(str(exc), 404, headers)
            except SessionUnavailableError as exc:
                return self._json_error(str(exc), 409, headers)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Remote execution failed: {exc}", 502, headers)
            code = 504 if payload["timed_out"] else 502 if payload["connection_dropped"] else 200
            return json.dumps(payload).encode(), "application/json; charset=utf-8", code, headers

        def _cancel_response(self, cluster: str, job_id: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Cancel one personal job through the jobs API.

            A JSON content type is required even though the body is unused:
            browsers cannot send it cross-origin without a CORS preflight,
            which this server never approves, so web pages cannot cancel jobs.
            """
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                payload = store.job_service.cancel(cluster, job_id)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not cancel job {job_id} on {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _hold_response(self, cluster: str, job_id: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Accept a small JSON hold request; require explicit running-job consent."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json_error("Content-Length must be supplied", 411, headers)
            if not 1 <= length <= 1024:
                return self._json_error("request body must be between 1 and 1024 bytes", 413, headers)
            try:
                request = json.loads(self.rfile.read(length))
                if not isinstance(request, dict) or set(request) - {"stop_running"}:
                    raise ValueError("expected an object containing only stop_running")
                stop_running = request.get("stop_running", False)
                if type(stop_running) is not bool:
                    raise ValueError("stop_running must be a boolean")
                payload = store.job_service.hold(cluster, job_id, stop_running=stop_running)
            except (ValueError, UnicodeDecodeError) as exc:
                return self._json_error(str(exc), 400, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not hold job {job_id} on {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _jobs_response(self, query: dict[str, list[str]]) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate query parameters and serve the versioned jobs document."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            if not store.is_ready():
                headers["Retry-After"] = "1"
                return self._json_error("The first cluster status collection has not completed", 503, headers)
            try:
                state_values = query.get("state", ["both"])
                since_values = query.get("since", [])
                if len(state_values) != 1 or len(since_values) > 1:
                    raise ValueError("state and since may each be supplied at most once")
                payload = store.job_service.query(
                    tuple(query.get("cluster", [])),
                    tuple(query.get("job_id", [])),
                    state_values[0],
                    parse_since(since_values[0]) if since_values else None,
                )
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            headers["ETag"] = stable_etag(payload)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _job_script_response(self, cluster: str, job_id: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Serve the batch script of one personal job."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            try:
                payload = store.job_service.batch_script(cluster, job_id)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except JobScriptNotFound as exc:
                return self._json_error(str(exc), 404, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not query {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _job_log_response(
            self,
            cluster: str,
            job_id: str,
            query: dict[str, list[str]],
        ) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate and serve one explicitly requested bounded log tail."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            try:
                stream_values = query.get("stream", ["err"])
                tail_values = query.get("tail", ["100"])
                before_values = query.get("before", ["0"])
                path_values = query.get("path", [])
                if len(stream_values) != 1 or len(tail_values) != 1 or len(before_values) != 1 or len(path_values) > 1:
                    raise ValueError("stream, tail, before, and path may each be supplied at most once")
                try:
                    tail = int(tail_values[0])
                    before = int(before_values[0])
                except ValueError as exc:
                    raise ValueError("tail and before must be integers") from exc
                payload = store.job_service.log_tail(
                    cluster, job_id, stream_values[0], tail,
                    path_values[0] if path_values else None,
                    before,
                )
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except JobLogNotFound as exc:
                return self._json_error(str(exc), 404, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not query {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        @staticmethod
        def _json_error(message: str, code: int, headers: dict[str, str]) -> tuple[bytes, str, int, dict[str, str]]:
            """Build a consistent JSON error response tuple."""
            return json.dumps({"error": message}).encode(), "application/json; charset=utf-8", code, headers

        def log_message(self, format: str, *args: object) -> None:
            return

    return DashboardHandler


def is_loopback_host(host: str) -> bool:
    """Return whether an HTTP bind host is explicitly loopback-only."""
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def serve(
    machines: list[Machine],
    host: str,
    port: int,
    timeout: int,
    include_jobs: bool,
    refresh_seconds: int,
    open_browser: bool,
    wait_threshold_minutes: tuple[int, ...] = DEFAULT_WAIT_THRESHOLD_MINUTES,
    jobs_api_enabled: bool = False,
    command_api_enabled: bool = False,
    credential_prompt: SecretPrompt | None = None,
    skip_login: bool = False,
    config_path: Path | None = None,
) -> int:
    """Start the dashboard and its collectors, optionally deferring SSH login."""
    if (jobs_api_enabled or command_api_enabled) and not is_loopback_host(host):
        raise ValueError("--jobs-api and --command-api require a loopback --host (127.0.0.1, ::1, or localhost)")
    if not skip_login:
        for machine, error in establish_interactive_sessions(machines, timeout, credential_prompt):
            print(f"Could not establish reusable SSH session for {machine.name}: {error}", file=sys.stderr)
    store = StatusStore(
        machines, timeout, include_jobs, refresh_seconds, wait_threshold_minutes,
        jobs_api_enabled, command_api_enabled, config_path, allow_analysis=is_loopback_host(host),
    )
    stop = threading.Event()
    threading.Thread(target=store.run_forever, args=(stop,), name="cluster-refresh", daemon=True).start()
    threading.Thread(target=store.run_wait_probes_forever, args=(stop,), name="wait-probes", daemon=True).start()
    threading.Thread(target=store.storage.run_forever, args=(stop,), name="storage-refresh", daemon=True).start()
    try:
        server_type = ThreadingHTTPServer
        try:
            if isinstance(ipaddress.ip_address(host.strip("[]")), ipaddress.IPv6Address):
                class IPv6ThreadingHTTPServer(ThreadingHTTPServer):
                    address_family = socket.AF_INET6

                server_type = IPv6ThreadingHTTPServer
        except ValueError:
            pass
        server = server_type(
            (host.strip("[]"), port), make_handler(store, public_status=not is_loopback_host(host)),
        )
    except OSError as exc:
        stop.set()
        print(f"Could not start dashboard: {exc}", file=sys.stderr)
        return 1
    address, actual_port = server.server_address[:2]
    url_host = f"[{address}]" if ":" in address else address
    url = f"http://{url_host}:{actual_port}/"
    print(
        f"Cluster Watcher dashboard: {url}\n"
        f"Availability API: {url}api/v1/snapshot\n"
        f"Personal jobs API: {url + 'api/v1/jobs' if jobs_api_enabled else 'disabled (use --jobs-api)'}\n"
        f"Remote command API: {url + 'api/v1/commands' if command_api_enabled else 'disabled (use --command-api)'}\n"
        f"Refreshing every {refresh_seconds} seconds. Press Ctrl-C to stop."
    )
    if open_browser and not webbrowser.open(url):
        print("Could not open a browser automatically; open the URL above.", file=sys.stderr)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping dashboard.")
    finally:
        stop.set()
        server.shutdown()
        store.storage.analysis.close()
        server.server_close()
    return 0

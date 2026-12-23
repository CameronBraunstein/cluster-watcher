"""Tests for the public cluster availability web-service contract."""

from io import BytesIO
from email.message import Message
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from clusterwatcher.dashboard import PAGE, StatusStore, make_handler
from clusterwatcher.browser_ui import BROWSER_PAGE, browser_bundle
from clusterwatcher.commands import SessionUnavailableError
from clusterwatcher.jobs import JobLogNotFound
from clusterwatcher.models import AccountingSnapshot, ClusterStatus, Machine
from clusterwatcher.snapshot import build_snapshot
from helpers import TimedTestCase


def example_status() -> ClusterStatus:
    """Return a mixed-availability cluster fixture with a wait estimate."""
    return ClusterStatus(
        "cluster_0",
        "slurm.example",
        "alice",
        partitions=[{
            "partition": "gpu-a100", "available": "up", "nodes": "2",
            "cpus": "1/143/0/144", "state": "mix",
            "priority_job_factor": 200, "priority_tier": 2,
        }],
        nodes=[
            {
                "name": "gpu01",
                "partitions": "gpu-a100",
                "state": "MIXED",
                "cpu": {"total": 72, "allocated": 1, "idle": 71},
                "gpu": {"total": 4, "allocated": 1, "idle": 3, "types": {"a100": 4}},
                "next_release": "2026-09-22T10:30:00",
            },
            {
                "name": "gpu02",
                "partitions": "gpu-a100",
                "state": "IDLE+DRAIN",
                "cpu": {"total": 72, "allocated": 0, "idle": 72},
                "gpu": {"total": 4, "allocated": 0, "idle": 4, "types": {"a100": 4}},
                "next_release": None,
            },
        ],
        partition_compute=[
            {
                "name": "gpu-a100",
                "rank": 1,
                "aggregate": False,
                "cpu_threads": 144,
                "best_gpu": {"name": "NVIDIA A100 80 GB", "vram_gb": 80, "tensor_tflops": 312.0},
            }
        ],
        wait_estimates={
            "gpu-a100": [
                {
                    "gpus": 1, "memory_mb": 1024, "walltime_minutes": 60,
                    "walltime_hours": 1, "start_time": "2026-09-22T11:00:00+00:00",
                    "error": None,
                }
            ]
        },
        wait_estimates_updated_at="2026-09-22T09:59:00+00:00",
        scheduling={"scheduler_type": "sched/backfill", "priority_type": "priority/multifactor"},
    )


def request_handler(
    store: StatusStore,
    path: str,
    method: str = "GET",
    body: bytes = b"",
    headers: dict[str, str] | None = None,
    client_host: str = "127.0.0.1",
) -> tuple[dict[str, object], dict[str, object]]:
    """Exercise one HTTP request without opening a network socket."""
    handler = object.__new__(make_handler(store))
    handler.path = path
    handler.wfile = BytesIO()
    handler.rfile = BytesIO(body)
    handler.headers = Message()
    handler.headers["Host"] = "127.0.0.1:8080"
    handler.client_address = (client_host, 12345)
    handler.server = Mock()
    for name, value in (headers or {}).items():
        if name.lower() == "host":
            del handler.headers["Host"]
        handler.headers[name] = value
    response: dict[str, object] = {"headers": {}}
    handler.send_response = lambda code: response.update(status=code)
    handler.send_header = lambda name, value: response["headers"].update({name: value})
    handler.end_headers = lambda: None
    if method == "POST":
        handler.do_POST()
    elif method == "PUT":
        handler.do_PUT()
    else:
        handler.do_GET()
    response["shutdown_calls"] = handler.server.shutdown.call_count
    return response, json.loads(handler.wfile.getvalue())


class SnapshotTests(TimedTestCase):
    """Verify stable API semantics separately from the dashboard payload."""

    def test_browser_root_uses_shared_sidebar_and_serves_bundled_renderer(self):
        """The primary page and its asset must work without Node at runtime."""
        store = StatusStore([], 5, False, 15)
        for path, expected_type, marker in (
            ("/", "text/html", b'id="jobs-frame"'),
            ("/assets/sidebar.js", "application/javascript", b"cluster-watcher-browser-frame"),
            ("/legacy", "text/html", b"node-grid"),
        ):
            with self.subTest(path=path):
                handler = object.__new__(make_handler(store))
                handler.path = path
                handler.headers = Message()
                handler.headers["Host"] = "127.0.0.1:8080"
                handler._write_response = Mock()
                handler.do_GET()
                body, content_type, code, _headers = handler._write_response.call_args.args
                self.assertEqual(code, 200)
                self.assertTrue(content_type.startswith(expected_type))
                self.assertIn(marker, body)
        self.assertIn('src="/assets/sidebar.js"', BROWSER_PAGE)
        self.assertGreater(len(browser_bundle()), 1000)

    def test_browser_configuration_editor_validates_and_detects_conflicts(self):
        """The local editor saves one validated TOML document atomically."""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clusters.toml"
            original = '[[machine]]\nname = "lab"\nhost = "lab.example"\nusername = "alice"\n'
            path.write_text(original)
            store = StatusStore([], 5, False, 15, config_path=path)
            response, payload = request_handler(store, "/api/v1/config")
            self.assertEqual(response["status"], 200)
            self.assertEqual(payload["content"], original)
            etag = response["headers"]["ETag"]

            invalid = json.dumps({"content": "[[machine]]\nname = "}).encode()
            response, payload = request_handler(store, "/api/v1/config", "PUT", invalid,
                {"Content-Type": "application/json", "Content-Length": str(len(invalid)), "If-Match": etag})
            self.assertEqual(response["status"], 400)
            self.assertEqual(path.read_text(), original)

            updated = original.replace("lab.example", "new.example")
            body = json.dumps({"content": updated}).encode()
            headers = {"Content-Type": "application/json", "Content-Length": str(len(body)), "If-Match": etag}
            response, payload = request_handler(store, "/api/v1/config", "PUT", body, headers)
            self.assertEqual(response["status"], 200)
            self.assertTrue(payload["restart_required"])
            self.assertEqual(path.read_text(), updated)
            response, _payload = request_handler(store, "/api/v1/config", "PUT", body, headers)
            self.assertEqual(response["status"], 409)

    def test_browser_configuration_editor_requires_selected_file(self):
        """An API caller cannot edit an unspecified configuration file."""
        store = StatusStore([], 5, False, 15)
        handler = object.__new__(make_handler(store))
        handler.path = "/api/v1/config"
        handler.headers = Message()
        handler.headers["Host"] = "127.0.0.1:8080"
        handler._write_response = Mock()
        handler.do_GET()
        self.assertEqual(handler._write_response.call_args.args[2], 404)

    def test_public_status_does_not_expose_configuration(self):
        """A status-only dashboard must never serve private TOML content."""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clusters.toml"
            path.write_text('[[machine]]\nname="lab"\nhost="lab.example"\nusername="alice"\n')
            store = StatusStore([], 5, False, 15, config_path=path)
            handler = object.__new__(make_handler(store, public_status=True))
            handler.path = "/api/v1/config"
            handler.command = "GET"
            handler.headers = Message()
            handler.headers["Host"] = "127.0.0.1:8080"
            handler._write_response = Mock()
            handler.do_GET()
            self.assertEqual(handler._write_response.call_args.args[2], 404)

    def test_two_hop_route_is_visible_in_compact_and_full_status(self):
        """Clients should know where Slurm runs without losing the login host."""
        status = example_status()
        status.submission_host = "submit.internal"
        store = StatusStore([Machine(
            "cluster_0", "slurm.example", "alice", submission_host="submit.internal",
        )], 5, False, 15)
        store._statuses = [status]

        compact = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15, include_nodes=False)
        full = json.loads(store.json_document("status")[0])

        self.assertEqual(compact["clusters"][0]["host"], "slurm.example")
        self.assertEqual(compact["clusters"][0]["submission_host"], "submit.internal")
        self.assertEqual(full["clusters"][0]["submission_host"], "submit.internal")

    def test_snapshot_counts_dependency_waits_separately(self):
        """A queued dependency does not inflate the ready pending count."""
        status = example_status()
        status.user_jobs = [
            {"state": "RUNNING"},
            {"state": "PENDING", "reason": "Priority"},
            {"state": "PENDING", "dependency": "afterok:123(unfulfilled)"},
            {"state": "CONFIGURING", "reason": "Dependency: afterok:124"},
            {"state": "PENDING", "dependency": "(null)"},
            {"state": "PENDING", "reason": "DependencyNeverSatisfied", "dependency": "afterok:125(failed)"},
            {"state": "PENDING", "dependency": "afterok:126(invalid)"},
        ]
        snapshot = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)
        self.assertEqual(snapshot["clusters"][0]["user_jobs"],
                         {"running": 1, "pending": 2, "depending": 2, "held": 0, "failed_dependency": 2})

    def test_snapshot_counts_all_holds_without_inflating_pending_or_depending(self):
        """User, administrator, system, and Condor holds share one yellow count."""
        status = example_status()
        status.user_jobs = [
            {"state": "PENDING", "reason": "Priority"},
            {"state": "PENDING", "reason": "Dependency", "dependency": "afterok:4"},
            {"state": "PENDING", "reason": "JobHeldUser", "dependency": "afterok:4"},
            {"state": "PENDING", "reason": "JobHeldAdmin"},
            {"state": "PENDING", "reason": "JobHoldMaxRequeue"},
            {"state": "REQUEUE_HOLD", "reason": "Requeued"},
            {"state": "RESV_DEL_HOLD", "reason": "Reservation deleted"},
            {"state": "HELD", "reason": "Missing input", "hold_reason_code": 13},
        ]
        counts = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]["user_jobs"]
        self.assertEqual(counts, {"running": 0, "pending": 1, "depending": 1,
                                  "held": 6, "failed_dependency": 0})

    def test_snapshot_estimates_gpu_hours_by_queue_group(self):
        """Running uses remaining walltime; queued jobs use requested walltime."""
        status = example_status()
        status.user_jobs = [
            {"state": "RUNNING", "gpus": 2, "node_count": 2, "time_left_seconds": 5400},
            {"state": "RUNNING", "gpus": 1, "node_count": 1, "time_left_seconds": 3600},
            {"state": "PENDING", "gpus": 4, "node_count": 1, "time_limit_seconds": 7200},
            {"state": "PENDING", "dependency": "afterok:1", "gpus": 2,
             "node_count": 2, "time_limit_seconds": 1800},
        ]
        cluster = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]
        self.assertEqual(cluster["user_gpu_hours"], {"running": 7.0, "pending": 8.0, "depending": 2.0})
        status.user_jobs[1].pop("time_left_seconds")
        cluster = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]
        self.assertIsNone(cluster["user_gpu_hours"]["running"])

    def test_partition_bars_count_only_reported_partitions_and_requested_lists(self):
        """Partition bars share state rules without duplicating cluster totals."""
        status = example_status()
        status.partitions += [{"partition": "gpu-all"}, {"partition": "gpu-a"}]
        status.user_jobs = [
            {"id": "1", "state": "RUNNING", "partition": "gpu-a100", "gpus": 2,
             "node_count": 1, "time_left_seconds": 3600},
            {"id": "2", "state": "RUNNING", "partition": "gpu-all", "gpus": 4,
             "node_count": 1, "time_left_seconds": 3600},
            {"id": "3", "state": "PENDING", "partition": "gpu-a100, gpu-all*",
             "gpus": 1, "node_count": 1, "time_limit_seconds": 7200},
            {"id": "4", "state": "PENDING", "partition": "gpu-a100", "reason": "Dependency"},
            {"id": "5", "state": "PENDING", "partition": "gpu-a100", "reason": "JobHeldUser"},
            {"id": "6", "state": "PENDING", "partition": "gpu-a100", "reason": "DependencyNeverSatisfied"},
            {"id": "7", "state": "COMPLETED", "partition": "gpu-a100"},
        ]
        for include_nodes in (True, False):
            cluster = build_snapshot([status], None, 15, include_nodes=include_nodes)["clusters"][0]
            parts = {p["name"]: p for p in cluster["partitions"]}
            self.assertEqual(parts["gpu-a100"]["user_jobs"],
                             {"running": 1, "pending": 1, "depending": 1, "held": 1, "failed_dependency": 1})
            self.assertEqual(parts["gpu-all"]["user_jobs"]["running"], 1)
            self.assertEqual(parts["gpu-a100"]["user_gpu_hours"]["running"], 2)
            self.assertEqual(parts["gpu-all"]["user_gpu_hours"]["running"], 4)
            self.assertEqual(parts["gpu-a100"]["user_gpu_hours"]["pending"], 2)
            self.assertEqual(sum(parts["gpu-a"]["user_jobs"].values()), 0)
            self.assertEqual(cluster["user_jobs"]["pending"], 1)
            self.assertEqual(cluster["user_jobs"]["running"], 2)

    def test_personal_capacity_is_bounded_and_survives_compact_snapshots(self):
        """Blue ownership excludes pending jobs and distinguishes shared nodes."""
        status = example_status()
        status.nodes = [
            {"name": "full", "partitions": "gpu-a100,gpu-all", "state": "ALLOCATED",
             "cpu": {"total": 8, "allocated": 8, "idle": 0},
             "gpu": {"total": 4, "allocated": 4, "idle": 0}, "my_usage": {"cpus": 8, "gpus": 4}},
            {"name": "shared", "partitions": "gpu-a100,gpu-all", "state": "MIXED",
             "cpu": {"total": 8, "allocated": 4, "idle": 4},
             "gpu": {"total": 4, "allocated": 2, "idle": 2}, "my_usage": {"cpus": 2, "gpus": 1}},
            {"name": "idle", "partitions": "gpu-a100,gpu-all", "state": "IDLE",
             "cpu": {"total": 8, "allocated": 0, "idle": 8},
             "gpu": {"total": 4, "allocated": 0, "idle": 4}, "my_usage": {"cpus": 99, "gpus": 99}},
        ]
        status.user_jobs = [{"state": "PENDING", "partition": "gpu-a100", "gpus": 500}]
        for compact in (False, True):
            partitions = build_snapshot([status], None, 15, include_nodes=not compact)["clusters"][0]["partitions"]
            for part in partitions:
                self.assertEqual(part["gpus"]["allocated_to_user"], 5)
                self.assertEqual(part["gpus"]["schedulable_idle"], 6)
                self.assertEqual(part["user_nodes"], {"full": 1, "partial": 1})
                self.assertEqual(part["user_node_states"], {"ALLOCATED": 1, "MIXED": 1})

    def test_cpu_only_and_all_gpu_but_partial_cpu_nodes_have_distinct_ownership(self):
        """Owning every GPU alone does not imply owning the whole node."""
        status = example_status()
        status.nodes = [
            {"name": "cpu", "partitions": "gpu-a100", "state": "ALLOCATED",
             "cpu": {"total": 8, "allocated": 8, "idle": 0},
             "gpu": {"total": 0, "allocated": 0, "idle": 0}, "my_usage": {"cpus": 8}},
            {"name": "gpu", "partitions": "gpu-a100", "state": "MIXED",
             "cpu": {"total": 8, "allocated": 8, "idle": 0},
             "gpu": {"total": 4, "allocated": 4, "idle": 0}, "my_usage": {"cpus": 4, "gpus": 4}},
        ]
        part = build_snapshot([status], None, 15)["clusters"][0]["partitions"][0]
        self.assertEqual(part["user_nodes"], {"full": 1, "partial": 1})
        self.assertEqual(part["gpus"]["allocated_to_user"], 4)
        status.nodes[0]["my_usage"]["cpus_confirmed"] = 0
        part = build_snapshot([status], None, 15)["clusters"][0]["partitions"][0]
        self.assertEqual(part["user_nodes"], {"full": 0, "partial": 2})


    def test_slurm_personal_usage_keeps_per_node_gpus_and_conservative_cpu_estimates(self):
        """Uniform per-node GPU requests are not divided by node count again."""
        from clusterwatcher.slurm import user_node_usage
        running = {"state": "RUNNING", "nodes": ["a", "b"], "cpus": 5,
                   "gpus": 4, "gpu_gres_per_node": "gpu:a100:4"}
        pending = {**running, "state": "PENDING", "cpus": 100, "gpus": 100}
        self.assertEqual(user_node_usage([running, pending]),
                         {"a": {"cpus": 2, "gpus": 4}, "b": {"cpus": 2, "gpus": 4}})
        self.assertEqual(user_node_usage([running, running])["a"], {"cpus": 4, "gpus": 8})
        uneven = {**running, "cpus": 16}
        usage = user_node_usage([uneven], {"a": 8, "b": 16})
        self.assertEqual(usage["a"]["cpus_confirmed"], 0)
        self.assertEqual(usage["b"]["cpus_confirmed"], 8)
        complete = user_node_usage([{**running, "cpus": 24}], {"a": 8, "b": 16})
        self.assertEqual(complete["a"]["cpus_confirmed"], 8)
        self.assertEqual(complete["b"]["cpus_confirmed"], 16)
        status = example_status()
        status.nodes = [{"name": name, "partitions": "gpu-a100", "state": "ALLOCATED",
                         "cpu": {"total": total, "allocated": total, "idle": 0},
                         "gpu": {"total": 4, "allocated": 4, "idle": 0}, "my_usage": complete[name]}
                        for name, total in (("a", 8), ("b", 16))]
        part = build_snapshot([status], None, 15)["clusters"][0]["partitions"][0]
        self.assertEqual(part["user_nodes"], {"full": 2, "partial": 0})



    def test_running_gpu_hours_use_accounting_allocation_when_available(self):
        """Allocated TRES wins over a live GRES request that may be per node."""
        from clusterwatcher.models import AccountingSnapshot

        status = example_status()
        status.user_jobs = [{"id": "42", "state": "RUNNING", "gpus": 1,
                             "node_count": 2, "time_left_seconds": 3600}]
        status.accounting = AccountingSnapshot(
            records=[{"job_id": "42", "state": "RUNNING", "gpus": 3}],
            fingerprint="", since="", fetched_at="",
        )
        cluster = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]
        self.assertEqual(cluster["user_gpu_hours"]["running"], 3.0)

    def test_browser_groups_dependency_waits_after_pending(self):
        """The browser shares the three-way queue grouping with the API."""
        self.assertIn("'RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY'", PAGE)
        self.assertIn("DEPENDING:'Depending'", PAGE)
        self.assertIn("if (ACTIVE_JOB_STATES.has(state) && waitsForDependency(job))", PAGE)
        self.assertIn(".job-progress.pending .job-progress-fill { background:#dc2626; }", PAGE)

    def test_browser_failed_and_cancelled_progress_is_paler_blue(self):
        """Finished failures and cancellations use a paler blue than running jobs."""
        self.assertIn(
            ".job-progress.failed_early .job-progress-fill, "
            ".job-progress.failed_timeout .job-progress-fill, "
            ".job-progress.cancelled .job-progress-fill { background:#60a5fa; }",
            PAGE,
        )
        self.assertIn(".job-progress-fill { display:block; height:100%; background:#2563eb;", PAGE)
        self.assertIn(".job-progress.completed .job-progress-fill { background:#16a34a; }", PAGE)
        self.assertIn(".job-progress.other .job-progress-fill { background:#6b7280; }", PAGE)

    def test_disconnected_http_clients_do_not_emit_request_tracebacks(self):
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)

        for error in (BrokenPipeError(), ConnectionResetError()):
            with self.subTest(error=type(error).__name__):
                handler = object.__new__(make_handler(store))
                handler.send_response = Mock()
                handler.send_header = Mock()
                handler.end_headers = Mock()
                handler.wfile = Mock()
                handler.wfile.write.side_effect = error

                handler._write_response(b"payload", "text/plain", 200, {})

                handler.wfile.write.assert_called_once_with(b"payload")

    def test_snapshot_contains_routing_resources_specs_and_waits(self):
        status = example_status()
        status.user_jobs = [
            {"state": "RUNNING"}, {"state": "RUNNING"},
            {"state": "PENDING"}, {"state": "CONFIGURING"},
            {"state": "COMPLETED"},
        ]
        snapshot = build_snapshot(
            [status], "2026-09-22T10:00:00+00:00", 15,
            (10, 45, 90, 180),
        )

        self.assertEqual(snapshot["schema_version"], "1.0")
        self.assertEqual(snapshot["wait_threshold_minutes"], [10, 45, 90, 180])
        self.assertEqual(snapshot["wait_probe_refresh_seconds"], 600)
        cluster = snapshot["clusters"][0]
        self.assertTrue(cluster["reachable"])
        self.assertTrue(cluster["resource_data_complete"])
        self.assertEqual(cluster["scheduling"]["scheduler_type"], "sched/backfill")
        self.assertEqual(cluster["user_jobs"], {"running": 2, "pending": 2, "depending": 0, "held": 0, "failed_dependency": 0})
        self.assertNotIn("username", cluster)
        self.assertEqual(cluster["resources"]["gpus"]["total"], 8)
        self.assertEqual(cluster["resources"]["gpus"]["schedulable_idle"], 3)

        partition = cluster["partitions"][0]
        self.assertEqual(partition["name"], "gpu-a100")
        self.assertTrue(partition["available"])
        self.assertFalse(partition["aggregate"])
        self.assertEqual(partition["priority_job_factor"], 200)
        self.assertEqual(partition["priority_tier"], 2)
        self.assertEqual(partition["gpus"]["allocated"], 1)
        self.assertEqual(partition["gpus"]["idle"], 7)
        self.assertEqual(partition["gpus"]["schedulable_idle"], 3)
        self.assertEqual(partition["gpus"]["unavailable_idle"], 4)
        self.assertEqual(partition["gpus"]["models"][0]["name"], "NVIDIA A100 80 GB")
        self.assertEqual(partition["gpus"]["models"][0]["vram_gb"], 80)
        self.assertEqual(partition["wait_estimates"][0]["walltime_seconds"], 3600)
        self.assertEqual(partition["wait_estimates"][0]["nodes"], 1)
        self.assertEqual(partition["wait_estimates"][0]["memory_mb"], 1024)
        self.assertEqual(partition["wait_estimates"][0]["estimated_wait_seconds"], 3600)
        self.assertEqual(partition["nodes"][1]["gpus"]["schedulable_idle"], 0)

    def test_snapshot_preserves_subhour_partition_probe_runtime(self):
        """Expose a configured 15-minute development-partition probe accurately."""
        status = example_status()
        status.wait_estimates["gpu-a100"][0]["walltime_minutes"] = 15

        snapshot = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)

        self.assertEqual(
            snapshot["clusters"][0]["partitions"][0]["wait_estimates"][0]["walltime_seconds"],
            900,
        )

    def test_snapshot_identifies_pool_and_active_physical_node(self):
        """Expose routing metadata without replacing the compatible host field."""
        status = example_status()
        status.host = "login13.example"
        status.hosts = ("login12.example", "login13.example")

        cluster = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]

        self.assertEqual(cluster["host"], "login13.example")
        self.assertEqual(cluster["hosts"], ["login12.example", "login13.example"])

    def test_snapshot_exposes_only_the_users_fair_share_summary(self):
        status = example_status()
        status.fair_share = {
            "associations": [
                {"account": "lab", "partition": "gpu-a100", "factor": 0.75, "rank": 3, "total": 20},
                {"account": "general", "partition": None, "factor": 0.5, "rank": 10, "total": 20},
            ],
            "visible_associations": 20, "error": None,
        }
        status.fair_share_updated_at = "2026-09-22T10:00:00+00:00"

        cluster = build_snapshot([status], status.fair_share_updated_at, 15)["clusters"][0]

        self.assertEqual(cluster["fair_share"], status.fair_share)
        self.assertEqual(cluster["fair_share_updated_at"], status.fair_share_updated_at)
        self.assertEqual(cluster["partitions"][0]["fair_share"], [status.fair_share["associations"][0]])

    def test_snapshot_includes_access_rule_matches_without_leaking_rule_tree(self):
        status = example_status()
        status.fair_share = {
            "associations": [{
                "account": "gpu_a100_bs_default", "partition": None, "factor": 0.7,
                "rank": 10, "total": 100, "matched_partitions": ["gpu-a100"],
                "mapping_source": "account_qos",
            }],
            "visible_associations": 100, "error": None,
        }
        status.fair_share_rules = {"accounts": {"other_users": "private"}}
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)
        store._statuses = [status]

        snapshot = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)
        dashboard = store.payload()

        self.assertEqual(snapshot["clusters"][0]["partitions"][0]["fair_share"][0]["account"], "gpu_a100_bs_default")
        self.assertNotIn("fair_share_rules", snapshot["clusters"][0])
        self.assertNotIn("fair_share_rules", dashboard["clusters"][0])
        self.assertEqual(dashboard["clusters"][0]["fair_share"]["associations"][0]["matched_partitions"], ["gpu-a100"])

    def test_browser_summary_precedes_partition_details(self):
        """The browser puts matched factor bars on partitions, with no other card."""
        self.assertNotIn("Other fair-share associations", PAGE)
        self.assertNotIn("function fairShareView(cluster)", PAGE)
        self.assertIn("function fairShareFactorBar(entry)", PAGE)
        self.assertIn("scheduler === 'condor' ? condorPoolShareView(condorPriority) : partitionFairShareView(fairShare, name)", PAGE)
        self.assertNotIn("const label = factor.toFixed(6)", PAGE)
        self.assertIn('role="progressbar"', PAGE)
        self.assertIn('class="fair-share-marker"', PAGE)
        self.assertIn('style="left:${(factor * 100).toFixed(2)}%"', PAGE)
        self.assertIn('background:linear-gradient(90deg,#dc2626,#777 50%,#16a34a)', PAGE)
        self.assertIn("${entry.account}: ${rank}/${total}", PAGE)
        self.assertIn("entry.matched_partitions || [entry.partition]", PAGE)

    def test_browser_skips_unchanged_renders_and_materializes_open_partitions(self):
        """A 304 must not rebuild thousands of hidden node and job elements."""
        self.assertIn("if (!notModified) {", PAGE)
        self.assertIn("if (!notModified) recentJobsView", PAGE)
        self.assertIn("partitionBodies.set(disclosureKey, () =>", PAGE)
        self.assertIn("document.addEventListener('toggle'", PAGE)
        self.assertIn("if (details.open) materializePartition(details)", PAGE)

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed to parse browser JavaScript")
    def test_browser_script_has_valid_javascript(self):
        """Catch Python string escapes that break embedded dashboard JavaScript."""
        script = PAGE.split("<script>", 1)[1].split("</script>", 1)[0]
        result = subprocess.run(
            ["node", "--check"], input=script, text=True, capture_output=True,
            check=False, timeout=5,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_snapshot_endpoint_returns_json_contract(self):
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)
        store._statuses = [example_status()]
        store._updated_at = "2026-09-22T10:00:00+00:00"
        response, document = request_handler(store, "/api/v1/snapshot")

        self.assertEqual(response["status"], 200)
        self.assertEqual(response["headers"]["Content-Type"], "application/json; charset=utf-8")
        self.assertEqual(response["headers"]["Cache-Control"], "no-store")
        self.assertEqual(document["schema_version"], "1.0")
        self.assertEqual(document["clusters"][0]["partitions"][0]["gpus"]["total"], 8)

    def test_compact_snapshot_omits_nodes_but_keeps_aggregate_state_details(self):
        """Summary clients avoid per-node duplication without losing tooltips."""
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)
        store._statuses = [example_status()]
        store._updated_at = "2026-09-22T10:00:00+00:00"

        response, document = request_handler(store, "/api/v1/snapshot?detail=summary")
        partition = document["clusters"][0]["partitions"][0]

        self.assertEqual(response["status"], 200)
        self.assertNotIn("nodes", partition)
        self.assertEqual(partition["node_states"], {"IDLE+DRAIN": 1, "MIXED": 1})
        self.assertEqual(partition["gpus"]["unavailable_by_state"], {"IDLE+DRAIN": 4})
        invalid, error = request_handler(store, "/api/v1/snapshot?detail=large")
        self.assertEqual(invalid["status"], 400)
        self.assertIn("full or summary", error["error"])

    def test_snapshot_documents_are_serialized_once_until_source_data_changes(self):
        """Repeated clients reuse bytes and ETags instead of rebuilding JSON."""
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)
        store._statuses = [example_status()]
        store._updated_at = "2026-09-22T10:00:00+00:00"

        with patch("clusterwatcher.dashboard.build_snapshot", wraps=build_snapshot) as build:
            first, _ = request_handler(store, "/api/v1/snapshot?detail=summary")
            second, _ = request_handler(store, "/api/v1/snapshot?detail=summary")
            store._statuses[0].error = "unreachable"
            changed, _ = request_handler(store, "/api/v1/snapshot?detail=summary")

        self.assertEqual((first["status"], second["status"], changed["status"]), (200, 200, 200))
        self.assertEqual(build.call_count, 2)

    def test_down_partition_has_no_schedulable_idle_gpus(self):
        status = example_status()
        status.partitions[0]["available"] = "down"

        partition = build_snapshot([status], "2026-09-22T10:00:00+00:00", 15)["clusters"][0]["partitions"][0]

        self.assertFalse(partition["available"])
        self.assertEqual(partition["gpus"]["idle"], 7)
        self.assertEqual(partition["gpus"]["schedulable_idle"], 0)
        self.assertEqual(partition["gpus"]["models"][0]["gpus"]["schedulable_idle"], 0)

    def test_snapshot_endpoint_is_unavailable_until_first_collection(self):
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15)
        response, snapshot = request_handler(store, "/api/v1/snapshot")

        self.assertEqual(response["status"], 503)
        self.assertEqual(response["headers"]["Retry-After"], "1")
        self.assertIsNone(snapshot["generated_at"])
        self.assertEqual(snapshot["clusters"], [])
        self.assertIn("first cluster status collection", snapshot["error"])

    def test_startup_publishes_each_cluster_before_the_slowest_finishes(self):
        """The first fast cluster is visible while another SSH call waits."""
        machines = [Machine("fast", "fast.example", "alice"), Machine("slow", "slow.example", "alice")]
        store = StatusStore(machines, 5, False, 15)
        release_slow = threading.Event()
        first_published = threading.Event()
        fast = example_status()
        fast.name = "fast"
        fast.capacity_updated_at = "2026-11-11T10:00:00+00:00"
        slow = ClusterStatus("slow", "slow.example", "alice", partitions=[], nodes=[],
                             capacity_updated_at="2026-11-11T10:00:00+00:00")

        def collect(machine, *_args, **_kwargs):
            if machine.name == "slow":
                if not release_slow.wait(3):
                    raise AssertionError("test did not release the slow cluster")
                return slow
            return fast

        def published(_before, _after):
            first_published.set()
            return True

        with patch("clusterwatcher.dashboard.collect_status", side_effect=collect), \
                patch.object(store, "_status_source_changed", side_effect=published):
            worker = threading.Thread(target=store.refresh, daemon=True)
            worker.start()
            try:
                self.assertTrue(first_published.wait(2))
                response, document = request_handler(store, "/api/v1/snapshot?detail=summary")
                self.assertEqual(response["status"], 200)
                self.assertEqual([cluster["name"] for cluster in document["clusters"]], ["fast", "slow"])
                self.assertFalse(document["clusters"][0]["collecting"])
                self.assertTrue(document["clusters"][1]["collecting"])
                self.assertIsNotNone(document["clusters"][0]["last_success_at"])
                self.assertIsNone(document["clusters"][1]["last_success_at"])
                self.assertFalse(document["clusters"][1]["resource_data_complete"])
                self.assertEqual(document["clusters"][0]["partitions"][0]["name"], "gpu-a100")
            finally:
                release_slow.set()
                worker.join(3)
        self.assertFalse(worker.is_alive())
        response, document = request_handler(store, "/api/v1/snapshot?detail=summary")
        self.assertEqual(response["status"], 200)
        self.assertFalse(document["clusters"][1]["collecting"])
        response, dashboard = request_handler(store, "/api/status")
        self.assertEqual(response["status"], 200)
        self.assertIsNotNone(dashboard["clusters"][1]["capacity_updated_at"])

    def test_timeout_retains_last_inventory_and_jobs(self):
        """An SSH timeout marks stale data without deleting jobs or cards."""
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15,
                            jobs_api_enabled=True)
        prior = example_status()
        prior.capacity_updated_at = "2026-11-11T10:00:00+00:00"
        prior.last_success_at = "2026-11-11T10:15:00+00:00"
        prior.user_jobs = [{"id": "42", "state": "RUNNING", "name": "training",
                            "partition": "gpu-a100", "gpus": 1, "node_count": 1}]
        prior.accounting = AccountingSnapshot(records=[], fingerprint="42", since="", fetched_at="")
        store._statuses = [prior]
        store._updated_at = "2026-11-11T10:00:00+00:00"
        failure = ClusterStatus("cluster_0", "slurm.example", "alice", error="SSH timed out after 5 seconds")

        with patch("clusterwatcher.dashboard.collect_status", return_value=failure):
            store.refresh()

        current = store.statuses()[0]
        self.assertEqual(current.error, failure.error)
        self.assertEqual(current.nodes, prior.nodes)
        self.assertEqual(current.user_jobs, prior.user_jobs)
        self.assertEqual(current.accounting, prior.accounting)
        self.assertEqual(current.wait_estimates, prior.wait_estimates)
        self.assertEqual(current.last_success_at, prior.last_success_at)
        self.assertIsNotNone(current.error_since)
        cluster = store.snapshot_payload()["clusters"][0]
        self.assertFalse(cluster["reachable"])
        self.assertFalse(cluster["collecting"])
        self.assertEqual(cluster["last_success_at"], prior.last_success_at)
        self.assertEqual(cluster["error_since"], current.error_since)
        self.assertEqual(cluster["partitions"][0]["name"], "gpu-a100")
        response, jobs = request_handler(store, "/api/v1/jobs")
        self.assertEqual(response["status"], 200)
        self.assertEqual([job["job_id"] for job in jobs["jobs"]], ["42"])

        with patch("clusterwatcher.dashboard.collect_status", return_value=failure):
            store.refresh()
        self.assertEqual(store.statuses()[0].error_since, current.error_since)

        recovered = example_status()
        with patch("clusterwatcher.dashboard.collect_status", return_value=recovered):
            store.refresh()
        self.assertIsNone(store.statuses()[0].error_since)
        self.assertIsNone(store.snapshot_payload()["clusters"][0]["error_since"])

    def test_dashboard_endpoint_retries_until_first_collection(self):
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15)
        response, dashboard = request_handler(store, "/api/status")

        self.assertEqual(response["status"], 503)
        self.assertEqual(response["headers"]["Retry-After"], "1")
        self.assertEqual(response["headers"]["Cache-Control"], "no-store")
        self.assertIsNone(dashboard["updated_at"])
        self.assertEqual(dashboard["clusters"], [])
        self.assertIn("first cluster status collection", dashboard["error"])

        store._statuses = [example_status()]
        store._updated_at = "2026-09-22T10:00:00+00:00"
        response, dashboard = request_handler(store, "/api/status")

        self.assertEqual(response["status"], 200)
        self.assertEqual(dashboard["clusters"][0]["name"], "cluster_0")
        self.assertEqual(dashboard["summary"]["clusters"][0]["name"], "cluster_0")
        self.assertNotIn("nodes", dashboard["summary"]["clusters"][0]["partitions"][0])

    def test_browser_status_embeds_sidebar_job_and_partition_summary(self):
        """Keep browser counts and free-capacity values on the shared snapshot contract."""
        status = example_status()
        status.user_jobs = [
            {"id": "1", "state": "RUNNING", "gpus": 2, "time_limit_seconds": 3600,
             "elapsed_seconds": 600},
            {"id": "2", "state": "PENDING", "reason": "Priority", "gpus": 1,
             "time_limit_seconds": 3600},
            {"id": "3", "state": "PENDING", "dependency": "afterok:1(unfulfilled)",
             "gpus": 1, "time_limit_seconds": 3600},
            {"id": "4", "state": "PENDING", "reason": "DependencyNeverSatisfied",
             "dependency": "afterok:99(failed)", "gpus": 1, "time_limit_seconds": 3600},
        ]
        store = StatusStore([Machine("cluster_0", "slurm.example", "alice")], 5, False, 15)
        store._statuses = [status]
        store._updated_at = "2026-09-22T10:00:00+00:00"

        browser = json.loads(store.json_document("status")[0])
        summary = browser["summary"]["clusters"][0]
        partition = summary["partitions"][0]

        self.assertEqual(summary["user_jobs"], {"running": 1, "pending": 1, "depending": 1, "held": 0, "failed_dependency": 1})
        self.assertEqual(partition["gpus"]["total"], 8)
        self.assertEqual(partition["gpus"]["schedulable_idle"], 3)
        self.assertEqual(partition["node_states"], {"IDLE+DRAIN": 1, "MIXED": 1})
        self.assertNotIn("nodes", partition)

    def test_jobs_endpoint_is_opt_in_and_forwards_repeatable_filters(self):
        disabled = StatusStore([Machine("a", "host", "user")], 5, False, 15)
        response, document = request_handler(disabled, "/api/v1/jobs")
        self.assertEqual(response["status"], 404)
        self.assertIn("--jobs-api", document["error"])

        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        store._statuses = [ClusterStatus("a", "host", "user", user_jobs=[])]
        store._updated_at = "2026-09-23T10:00:00+00:00"
        result = {"schema_version": "1.0", "clusters": [], "jobs": []}
        with patch.object(store.job_service, "query", return_value=result) as query:
            response, document = request_handler(
                store,
                "/api/v1/jobs?cluster=a&job_id=10&job_id=11_2&state=terminal&since=2026-09-22T00%3A00%3A00Z",
            )

        self.assertEqual(response["status"], 200)
        self.assertEqual(document["schema_version"], "1.0")
        args = query.call_args.args
        self.assertEqual(args[:3], (("a",), ("10", "11_2"), "terminal"))
        self.assertEqual(args[3].isoformat(), "2026-09-22T00:00:00+00:00")

    def test_jobs_readiness_avoids_copying_node_detail_and_sets_etag(self):
        """Polling jobs must not serialize the much larger status document."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        store._updated_at = "2026-09-23T10:00:00+00:00"
        with patch.object(store, "payload", side_effect=AssertionError("status copied")), \
                patch.object(store.job_service, "query", return_value={"jobs": []}):
            response, document = request_handler(store, "/api/v1/jobs")

        self.assertEqual(response["status"], 200)
        self.assertEqual(document["jobs"], [])
        self.assertIn("ETag", response["headers"])

    def test_host_header_must_address_loopback_for_get_and_post(self):
        """Reject rebinding Hosts before serving data or command endpoints."""
        store = StatusStore([], 5, False, 15)
        for method in ("do_GET", "do_POST"):
            for host in ("example.com", "localhost.evil.test", "localhost#evil", ""):
                with self.subTest(method=method, host=host):
                    handler = object.__new__(make_handler(store))
                    handler.headers = Message()
                    if host:
                        handler.headers["Host"] = host
                    handler.path = "/api/v1/service"
                    handler._write_response = Mock()
                    getattr(handler, method)()
                    self.assertEqual(handler._write_response.call_args.args[2], 421)
        for host in ("localhost:8080", "127.0.0.1", "[::1]:8080"):
            handler = object.__new__(make_handler(store))
            handler.headers = Message()
            handler.headers["Host"] = host
            self.assertTrue(handler._trusted_host(), host)

        public = object.__new__(make_handler(store, public_status=True))
        public.headers = Message()
        public.headers["Host"] = "dashboard.example.org"
        public.command = "GET"
        public.path = "/api/status"
        self.assertTrue(public._trusted_host())
        public.path = "/api/v1/sessions"
        self.assertFalse(public._trusted_host())

    def test_queued_job_log_endpoint_returns_clear_not_found(self):
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        with patch.object(store.job_service, "log_tail", side_effect=JobLogNotFound("queued job has no log yet")):
            response, document = request_handler(store, "/api/v1/jobs/a/10/log")

        self.assertEqual(response["status"], 404)
        self.assertIn("no log yet", document["error"])

    def test_job_log_endpoint_forwards_stdout_and_tail_selection(self):
        """Allow front ends to request either Slurm output stream explicitly."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        result = {
            "cluster": "a", "job_id": "10", "stream": "out", "path": "/logs/10.out",
            "lines": 1, "truncated": False, "content": "done\n",
        }
        with patch.object(store.job_service, "log_tail", return_value=result) as log_tail:
            response, document = request_handler(store, "/api/v1/jobs/a/10/log?stream=out&tail=2000")

        self.assertEqual(response["status"], 200)
        self.assertEqual(document["stream"], "out")
        log_tail.assert_called_once_with("a", "10", "out", 2000, None, 0)

    def test_job_log_endpoint_forwards_older_page_offset(self):
        """Expose bounded backward pagination without accepting duplicate offsets."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        result = {
            "cluster": "a", "job_id": "10", "stream": "err", "path": "/logs/10.err",
            "lines": 2000, "before": 2000, "more_before": True, "truncated": True, "content": "older\n",
        }
        with patch.object(store.job_service, "log_tail", return_value=result) as log_tail:
            response, document = request_handler(store, "/api/v1/jobs/a/10/log?stream=err&tail=2000&before=2000")

        self.assertEqual(response["status"], 200)
        self.assertTrue(document["more_before"])
        log_tail.assert_called_once_with("a", "10", "err", 2000, None, 2000)

        response, document = request_handler(store, "/api/v1/jobs/a/10/log?before=1&before=2")
        self.assertEqual(response["status"], 400)
        self.assertIn("at most once", document["error"])

    def test_script_endpoint_maps_results_and_missing_scripts(self):
        """Serve a job's batch script and turn a missing one into a clear 404."""
        from clusterwatcher.job_scripts import JobScriptNotFound

        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        result = {"cluster": "a", "job_id": "10", "source": "slurm", "path": None, "content": "#!/bin/bash\n", "truncated": False}
        with patch.object(store.job_service, "batch_script", return_value=result) as batch_script:
            response, document = request_handler(store, "/api/v1/jobs/a/10/script")
        self.assertEqual(response["status"], 200)
        self.assertEqual(document["source"], "slurm")
        batch_script.assert_called_once_with("a", "10")

        with patch.object(store.job_service, "batch_script", side_effect=JobScriptNotFound("no longer exists")):
            response, document = request_handler(store, "/api/v1/jobs/a/10/script")
        self.assertEqual(response["status"], 404)
        self.assertIn("no longer exists", document["error"])

    def test_cancel_endpoint_requires_jobs_api_and_json(self):
        """Refuse simple cross-site form posts and forward valid cancellations."""
        disabled = StatusStore([Machine("a", "host", "user")], 5, False, 15)
        response, _document = request_handler(
            disabled, "/api/v1/jobs/a/10/cancel", "POST", b"{}", {"Content-Type": "application/json"},
        )
        self.assertEqual(response["status"], 404)

        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        with patch.object(store.job_service, "cancel", return_value={"cluster": "a", "job_id": "10"}) as cancel:
            response, _document = request_handler(
                store, "/api/v1/jobs/a/10/cancel", "POST", b"", {"Content-Type": "text/plain"},
            )
            self.assertEqual(response["status"], 415)
            cancel.assert_not_called()

            response, document = request_handler(
                store, "/api/v1/jobs/a/10/cancel", "POST", b"{}", {"Content-Type": "application/json"},
            )
        self.assertEqual(response["status"], 200)
        self.assertEqual(document["job_id"], "10")
        cancel.assert_called_once_with("a", "10")

        with patch.object(store.job_service, "cancel", side_effect=RuntimeError("scancel: Invalid job id")):
            response, document = request_handler(
                store, "/api/v1/jobs/a/10/cancel", "POST", b"{}", {"Content-Type": "application/json"},
            )
        self.assertEqual(response["status"], 502)
        self.assertIn("Invalid job id", document["error"])

    def test_session_inventory_is_read_only_loopback_and_command_api_is_opt_in(self):
        disabled = StatusStore([Machine("a", "host", "user")], 5, False, 15)
        inventory = {"schema_version": "1.0", "generated_at": "now", "machines": []}
        with patch.object(disabled.session_service, "sessions", return_value=inventory) as sessions:
            response, document = request_handler(disabled, "/api/v1/sessions")
            repeated, _ = request_handler(disabled, "/api/v1/sessions")
        self.assertEqual((response["status"], repeated["status"]), (200, 200))
        self.assertEqual(document["schema_version"], "1.0")
        sessions.assert_called_once()

        denied, error = request_handler(disabled, "/api/v1/sessions", client_host="192.0.2.10")
        self.assertEqual(denied["status"], 403)
        self.assertIn("local machine", error["error"])

        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, command_api_enabled=True)
        with patch.object(store.command_service, "sessions", return_value=inventory):
            response, document = request_handler(store, "/api/v1/sessions")
        self.assertEqual(response["status"], 200)
        self.assertEqual(document["schema_version"], "1.0")

        command_disabled, command_error = request_handler(
            disabled, "/api/v1/commands", "POST", b"{}",
            {"Content-Type": "application/json", "Content-Length": "2"},
        )
        self.assertEqual(command_disabled["status"], 404)
        self.assertIn("--command-api", command_error["error"])

    def test_service_endpoint_reports_process_identity_without_optional_apis(self):
        """Attached clients can identify the service even before collection."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15)

        with patch("clusterwatcher.dashboard.os.getpid", return_value=4321):
            response, document = request_handler(store, "/api/v1/service")

        self.assertEqual(response["status"], 200)
        self.assertEqual(response["headers"]["Cache-Control"], "no-store")
        self.assertEqual(document["schema_version"], "1.0")
        self.assertEqual(document["pid"], 4321)
        self.assertEqual(document["started_at"], store._service_started_at)
        self.assertFalse(document["jobs_api_enabled"])

    def test_service_endpoint_advertises_jobs_before_first_collection(self):
        """Tunnels can check jobs support without triggering a job query."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, jobs_api_enabled=True)
        with patch.object(store.job_service, "query", side_effect=AssertionError("must not collect jobs")):
            response, document = request_handler(store, "/api/v1/service")
        self.assertEqual(response["status"], 200)
        self.assertTrue(document["jobs_api_enabled"])

    def test_shutdown_endpoint_is_json_only_and_loopback_only(self):
        """An attached local client can stop the service without exposing a CSRF route."""
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15)

        response, document = request_handler(
            store, "/api/v1/shutdown", "POST", b"{}",
            {"Content-Type": "text/plain", "Content-Length": "2"},
        )
        self.assertEqual(response["status"], 415)
        self.assertEqual(response["shutdown_calls"], 0)
        self.assertIn("application/json", document["error"])

        response, document = request_handler(
            store, "/api/v1/shutdown", "POST", b"{}",
            {"Content-Type": "application/json", "Content-Length": "2"},
            client_host="192.0.2.1",
        )
        self.assertEqual(response["status"], 403)
        self.assertEqual(response["shutdown_calls"], 0)
        self.assertIn("local machine", document["error"])

        response, document = request_handler(
            store, "/api/v1/shutdown", "POST", b"{}",
            {"Content-Type": "application/json", "Content-Length": "2"},
        )
        self.assertEqual(response["status"], 202)
        self.assertEqual(response["shutdown_calls"], 1)
        self.assertEqual(document, {"stopping": True})

    def test_command_endpoint_returns_output_and_session_failures(self):
        store = StatusStore([Machine("a", "host", "user")], 5, False, 15, command_api_enabled=True)
        result = {
            "machine": "a", "exit_code": 0, "stdout": "hello\n", "stderr": "",
            "stdout_truncated": False, "stderr_truncated": False, "timed_out": False,
            "connection_dropped": False, "duration_seconds": 0.1, "session": {"session_open": True},
        }
        body = json.dumps({"machine": "a", "command": "printf hello", "timeout_seconds": 10}).encode()
        request_headers = {"Content-Type": "application/json", "Content-Length": str(len(body))}
        with patch.object(store.command_service, "execute", return_value=result) as execute:
            response, document = request_handler(
                store, "/api/v1/commands", "POST", body, request_headers
            )

        self.assertEqual(response["status"], 200)
        self.assertEqual(document["stdout"], "hello\n")
        execute.assert_called_once_with("a", "printf hello", 10)

        with patch.object(
            store.command_service, "execute",
            side_effect=SessionUnavailableError("SSH session for a is not open"),
        ):
            response, document = request_handler(
                store, "/api/v1/commands", "POST", body, request_headers
            )
        self.assertEqual(response["status"], 409)
        self.assertIn("not open", document["error"])

        unlimited_body = json.dumps({
            "machine": "a", "command": "sleep 600", "timeout_seconds": None,
        }).encode()
        response, document = request_handler(
            store, "/api/v1/commands", "POST", unlimited_body,
            {"Content-Type": "application/json", "Content-Length": str(len(unlimited_body))},
        )
        self.assertEqual(response["status"], 400)
        self.assertIn("between 1 and 300", document["error"])

        excessive_body = json.dumps({
            "machine": "a", "command": "sleep 600", "timeout_seconds": 600,
        }).encode()
        response, document = request_handler(
            store, "/api/v1/commands", "POST", excessive_body,
            {"Content-Type": "application/json", "Content-Length": str(len(excessive_body))},
        )
        self.assertEqual(response["status"], 400)
        self.assertIn("between 1 and 300", document["error"])

        with patch.object(store.command_service, "execute", return_value={**result, "timed_out": True}):
            response, document = request_handler(
                store, "/api/v1/commands", "POST", body, request_headers
            )
        self.assertEqual(response["status"], 504)
        self.assertEqual(document["stdout"], "hello\n")

        with patch.object(store.command_service, "execute", return_value={**result, "connection_dropped": True}):
            response, document = request_handler(
                store, "/api/v1/commands", "POST", body, request_headers
            )
        self.assertEqual(response["status"], 502)


if __name__ == "__main__":
    import unittest

    unittest.main()

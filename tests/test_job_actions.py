"""Hold requests use live ownership/state and never stop unconfirmed running work."""

import json
from unittest.mock import patch

from clusterwatcher.job_actions import hold_job
from clusterwatcher.jobs import JobService
from clusterwatcher.models import Machine
from clusterwatcher.dashboard import StatusStore
from test_snapshot import request_handler
from helpers import TimedTestCase


class HoldJobTests(TimedTestCase):
    """Simulate Slurm and HTCondor without contacting a scheduler."""

    def setUp(self):
        self.machine = Machine("alpha", "host", "alice", scheduler="slurm")

    @patch("clusterwatcher.job_actions.run_remote")
    def test_slurm_queued_and_running_hold(self, remote):
        for state, consent, action in [("PENDING", False, "hold"), ("RUNNING", True, "requeuehold")]:
            with self.subTest(state=state):
                remote.reset_mock()
                remote.side_effect = [f"123_4|alice|{state}\n", ""]
                hold_job(self.machine, "slurm", "123_4", 5, stop_running=consent)
                self.assertIn("--user=alice", remote.call_args_list[0].args[2])
                self.assertEqual(remote.call_args.args[2], f"scontrol {action} 123_4")
                self.assertTrue(all(call.kwargs == {"failover": False} for call in remote.call_args_list))

    @patch("clusterwatcher.job_actions.run_remote")
    def test_slurm_rejects_stale_running_foreign_ambiguous_and_terminal(self, remote):
        for output in ["123|alice|RUNNING", "123|bob|PENDING", "", "123|alice|COMPLETED",
                       "123|alice|PENDING\n124|alice|PENDING", "124|alice|PENDING"]:
            with self.subTest(output=output):
                remote.reset_mock()
                remote.side_effect = None
                remote.return_value = output
                with self.assertRaises(ValueError):
                    hold_job(self.machine, "slurm", "123", 5, stop_running=False)
                remote.assert_called_once()

    @patch("clusterwatcher.job_actions.run_remote")
    def test_condor_scope_and_state_race_protection(self, remote):
        for status, consent in [(1, False), (2, True)]:
            remote.side_effect = [json.dumps([{"ClusterId": 123, "ProcId": 4, "Owner": "alice", "JobStatus": status}]), ""]
            hold_job(self.machine, "condor", "123.4", 5, stop_running=consent)
            command = remote.call_args.args[2]
            self.assertIn("condor_hold -constraint", command)
            self.assertIn('ClusterId == 123 && ProcId == 4 && Owner == "alice"', command)
            self.assertIn("JobStatus == 1", command)
            self.assertEqual("JobStatus == 2" in command, consent)

    @patch("clusterwatcher.job_actions.run_remote")
    def test_condor_rejects_stale_running_and_other_users(self, remote):
        for owner, status, proc in [("alice", 2, 4), ("bob", 1, 4), ("alice", 5, 4), ("alice", 1, 5)]:
            remote.reset_mock()
            remote.return_value = json.dumps([{"ClusterId": 123, "ProcId": proc, "Owner": owner, "JobStatus": status}])
            with self.assertRaises(ValueError):
                hold_job(self.machine, "condor", "123.4", 5, stop_running=False)
            remote.assert_called_once()

    @patch("clusterwatcher.job_actions.run_remote")
    def test_rejects_invalid_identifiers_bulk_condor_and_direct_jobs(self, remote):
        for scheduler, identifier in [("slurm", "1;false"), ("slurm", "1.2"), ("condor", "123"), ("direct", "1")]:
            with self.assertRaises(ValueError):
                hold_job(self.machine, scheduler, identifier, 5, stop_running=True)
        remote.assert_not_called()

    @patch("clusterwatcher.job_actions.hold_job")
    def test_service_clears_cache_only_after_success(self, hold):
        service = JobService([self.machine], 5, 15, lambda: [])
        service._cache[("key",)] = (0, {})
        hold.side_effect = RuntimeError("Permission denied")
        with self.assertRaisesRegex(RuntimeError, "Permission denied"):
            service.hold("alpha", "123", stop_running=True)
        self.assertTrue(service._cache)
        hold.side_effect = None
        result = service.hold("alpha", "123", stop_running=True)
        hold.assert_called_with(self.machine, "slurm", "123", 5, stop_running=True)
        self.assertEqual(result["job_id"], "123")
        self.assertFalse(service._cache)
        with self.assertRaisesRegex(ValueError, "unknown cluster"):
            service.hold("missing", "123")

    def test_endpoint_validates_body_and_reports_scheduler_errors(self):
        store = StatusStore([self.machine], 5, False, 15, jobs_api_enabled=True)
        route = "/api/v1/jobs/alpha/123/hold"

        def request(body, content_type="application/json"):
            return request_handler(store, route, "POST", body, {
                "Content-Type": content_type, "Content-Length": str(len(body)),
            })

        with patch.object(store.job_service, "hold", return_value={"job_id": "123"}) as hold:
            for body in [b"[]", b'{"stop_running":"yes"}', b'{"stop_running":1}', b'{"extra":true}', b"not json"]:
                self.assertEqual(request(body)[0]["status"], 400)
            self.assertEqual(request(b"{}", "text/plain")[0]["status"], 415)
            hold.assert_not_called()
            self.assertEqual(request(b'{"stop_running":true}')[0]["status"], 200)
            hold.assert_called_once_with("alpha", "123", stop_running=True)
        with patch.object(store.job_service, "hold", side_effect=RuntimeError("denied by scheduler")):
            response, body = request(b"{}")
            self.assertEqual(response["status"], 502)
            self.assertIn("denied by scheduler", body["error"])
        disabled = StatusStore([self.machine], 5, False, 15)
        self.assertEqual(request_handler(disabled, route, "POST", b"{}", {"Content-Type": "application/json"})[0]["status"], 404)

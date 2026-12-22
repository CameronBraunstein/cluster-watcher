"""Tests for shared SSH session inspection and bounded remote execution."""

from datetime import datetime, timezone
from io import BytesIO
import shlex
import subprocess
import tempfile
import threading
from pathlib import Path
from unittest.mock import patch

from clusterwatcher.commands import RemoteCommandService, SessionUnavailableError, UnknownMachineError
from clusterwatcher.models import Machine, RemoteCommandResult
from clusterwatcher.ssh import (
    _drain_limited,
    _mark_activity,
    existing_session_ssh_command,
    parse_control_persist,
    run_remote,
    run_remote_command,
    session_status,
)
import clusterwatcher.ssh as ssh_module
from helpers import TimedTestCase


class RemoteCommandTests(TimedTestCase):
    """Verify session discovery and command-service policy without real SSH."""

    def test_control_persist_parser_accepts_openssh_durations(self):
        self.assertEqual(parse_control_persist("8h"), 28800)
        self.assertEqual(parse_control_persist("1h30m5s"), 5405)
        self.assertEqual(parse_control_persist("120"), 120)
        self.assertIsNone(parse_control_persist("yes"))
        with self.assertRaises(ValueError):
            parse_control_persist("tomorrow")

    @patch("clusterwatcher.ssh.subprocess.run")
    def test_session_status_verifies_master_and_reports_pid(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, stdout="", stderr="Master running (pid=4321)\n")
        machine = Machine(
            "alpha", "alpha.example", "alice", control_persist="2h",
            interactive_auth=True, credential_group="site",
        )

        activity = {("alice", "alpha.example", 22): datetime.now(timezone.utc)}
        with tempfile.TemporaryDirectory() as directory, patch(
            "clusterwatcher.ssh.CONTROL_SOCKET_DIRECTORY", Path(directory)
        ), patch.dict("clusterwatcher.ssh._last_activity", activity, clear=True):
            status = session_status(machine)

        self.assertTrue(status["available"])
        self.assertTrue(status["session_open"])
        self.assertEqual(status["interactive_auth"], machine.interactive_auth)
        self.assertEqual(status["credential_group"], "site")
        self.assertEqual(status["pid"], 4321)
        self.assertEqual(status["control_persist_seconds"], 7200)
        self.assertGreaterEqual(status["estimated_remaining_seconds"], 7198)

    @patch("clusterwatcher.ssh.subprocess.run")
    def test_submission_session_authenticates_only_the_login_host(self, run):
        """Session checks describe the route but verify the login master only."""
        run.return_value = subprocess.CompletedProcess([], 0, stdout="", stderr="Master running (pid=12)")
        machine = Machine("atlas", "login.example", "alice", submission_host="submit.internal")

        status = session_status(machine)

        self.assertTrue(status["session_open"])
        self.assertEqual(status["submission_host"], "submit.internal")
        self.assertEqual(run.call_args.args[0][-1], "alice@login.example")
        self.assertNotIn("submit.internal", str(run.call_args.args[0]))

    @patch("clusterwatcher.ssh._read_last_activity", return_value=None)
    @patch("clusterwatcher.ssh.subprocess.run")
    def test_session_status_finds_an_open_secondary_login_node(self, run, _activity):
        run.side_effect = [
            subprocess.CompletedProcess([], 255, stdout="", stderr="No master"),
            subprocess.CompletedProcess([], 0, stdout="", stderr="Master running (pid=99)"),
        ]
        machine = Machine(
            "cluster_a", "login12.example", "alice", interactive_auth=True,
            hosts=("login12.example", "login13.example"),
        )
        with patch.dict("clusterwatcher.ssh._selected_hosts", {}, clear=True):
            status = session_status(machine)

        self.assertTrue(status["session_open"])
        self.assertEqual(status["host"], "login13.example")
        self.assertEqual(status["hosts"], ["login12.example", "login13.example"])

    @patch("clusterwatcher.ssh._mark_activity")
    @patch("clusterwatcher.ssh.subprocess.run")
    def test_read_only_transport_fails_over_and_sticks_to_successful_node(self, run, _activity):
        run.side_effect = [
            subprocess.CompletedProcess([], 255, stdout="", stderr="connection refused"),
            subprocess.CompletedProcess([], 0, stdout="ready\n", stderr=""),
            subprocess.CompletedProcess([], 0, stdout="still ready\n", stderr=""),
        ]
        machine = Machine(
            "cluster_a", "login12.example", "alice",
            hosts=("login12.example", "login13.example"),
        )
        with patch.dict("clusterwatcher.ssh._selected_hosts", {}, clear=True):
            self.assertEqual(run_remote(machine, 5, "sinfo"), "ready\n")
            self.assertEqual(run_remote(machine, 5, "sinfo"), "still ready\n")

        targets = [call.args[0][-2] for call in run.call_args_list]
        self.assertEqual(targets, [
            "alice@login12.example", "alice@login13.example", "alice@login13.example",
        ])

    @patch("clusterwatcher.ssh._mark_activity")
    @patch("clusterwatcher.ssh.subprocess.run")
    def test_non_failover_remote_operation_is_never_replayed(self, run, _activity):
        run.return_value = subprocess.CompletedProcess([], 255, stdout="", stderr="connection lost")
        machine = Machine(
            "cluster_a", "login12.example", "alice",
            hosts=("login12.example", "login13.example"),
        )

        with self.assertRaisesRegex(RuntimeError, "connection lost"):
            run_remote(machine, 5, "scancel 123", failover=False)

        run.assert_called_once()

    def test_limited_pipe_drain_discards_excess_output(self):
        chunks: list[bytes] = []
        state = {"truncated": False}

        _drain_limited(BytesIO(b"abcdefgh"), chunks, state, 5)

        self.assertEqual(b"".join(chunks), b"abcde")
        self.assertTrue(state["truncated"])

    @patch("clusterwatcher.ssh._mark_activity")
    @patch("clusterwatcher.ssh.subprocess.Popen")
    def test_remote_transport_waits_without_deadline_when_timeout_is_none(self, popen, _mark_activity):
        """Keep connection setup bounded while allowing unlimited execution."""
        process = popen.return_value
        process.stdout = BytesIO(b"done\n")
        process.stderr = BytesIO(b"")
        process.wait.return_value = 0
        machine = Machine("alpha", "alpha.example", "alice")

        result = run_remote_command(machine, None, "long-running-command", 1024)

        process.wait.assert_called_once_with(timeout=None)
        command = popen.call_args.args[0]
        self.assertIn("ConnectTimeout=15", command)
        self.assertEqual(result.stdout, "done\n")
        self.assertFalse(result.timed_out)

    def test_command_transport_cannot_fall_back_to_a_new_connection(self):
        machine = Machine("alpha", "alpha.example", "alice", port=2222)

        command = existing_session_ssh_command(machine, 45, "hostname")

        self.assertIn("ControlMaster=no", command)
        self.assertIn("ProxyCommand=false", command)
        self.assertNotIn("ControlMaster=auto", command)
        self.assertEqual(command[-2:], ["alice@alpha.example", "hostname"])
        self.assertEqual(command[command.index("-p") + 1], "2222")

        shell_command = existing_session_ssh_command(machine, 45, allocate_tty=True)
        self.assertIn("-t", shell_command)
        self.assertEqual(shell_command[-1], "alice@alpha.example")

    def test_submission_commands_and_shell_use_the_existing_login_master(self):
        """Exec and shell routes share the login session and reach the target."""
        machine = Machine("atlas", "login.example", "alice", submission_host="submit.internal")
        command = existing_session_ssh_command(machine, 12, "hostname && id")
        self.assertIn("ProxyCommand=false", command)
        self.assertEqual(command[-2], "alice@login.example")
        self.assertEqual(shlex.split(command[-1]), [
            "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=12", "-T",
            "submit.internal", "hostname && id",
        ])
        shell = existing_session_ssh_command(machine, 12, allocate_tty=True)
        self.assertEqual(shell[-2], "alice@login.example")
        self.assertIn("-t", shell[:-2])
        self.assertEqual(shlex.split(shell[-1]), [
            "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=12", "-t", "submit.internal",
        ])

    @patch("clusterwatcher.ssh._mark_activity")
    @patch("clusterwatcher.ssh.subprocess.run")
    def test_status_collection_reaches_submission_host_with_two_hop_budget(self, run, _activity):
        """The regular collector invokes the inner hop and budgets both handshakes."""
        run.return_value = subprocess.CompletedProcess([], 0, stdout="partition data\n", stderr="")
        machine = Machine("atlas", "login.example", "alice", submission_host="submit.internal")

        self.assertEqual(run_remote(machine, 6, "sinfo"), "partition data\n")

        command = run.call_args.args[0]
        self.assertEqual(command[-2], "alice@login.example")
        self.assertEqual(shlex.split(command[-1])[-2:], ["submit.internal", "sinfo"])
        self.assertEqual(run.call_args.kwargs["timeout"], 17)

    @patch("clusterwatcher.ssh.subprocess.run")
    def test_activity_estimate_is_shared_between_processes(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, stdout="", stderr="Master running (pid=1)")
        machine = Machine("alpha", "alpha.example", "alice", control_persist="2h")

        with tempfile.TemporaryDirectory() as directory, patch(
            "clusterwatcher.ssh.CONTROL_SOCKET_DIRECTORY", Path(directory)
        ), patch.dict("clusterwatcher.ssh._last_activity", {}, clear=True):
            _mark_activity(machine)
            ssh_module._last_activity.clear()
            status = session_status(machine)

        self.assertIsNotNone(status["last_activity_at"])
        self.assertGreaterEqual(status["estimated_remaining_seconds"], 7198)

    @patch("clusterwatcher.commands.run_remote_command")
    @patch("clusterwatcher.commands.session_status")
    def test_execute_requires_and_rechecks_existing_session(self, status, run_command):
        status.side_effect = [
            {"session_open": True, "error": None},
            {"session_open": False, "error": "master disappeared"},
        ]
        run_command.return_value = RemoteCommandResult(255, "partial\n", "connection lost", False, False, False, 0.2)
        machine = Machine("alpha", "alpha.example", "alice")
        service = RemoteCommandService([machine], 5)

        result = service.execute("alpha", "printf partial")

        self.assertTrue(result["connection_dropped"])
        self.assertEqual(result["stdout"], "partial\n")
        self.assertEqual(result["exit_code"], 255)
        run_command.assert_called_once_with(machine, 30, "printf partial", 1024 * 1024)

    @patch("clusterwatcher.commands.run_remote_command")
    @patch("clusterwatcher.commands.session_status", return_value={"session_open": True, "error": None})
    def test_execute_accepts_an_unlimited_command_deadline(self, _status, run_command):
        """Represent an unlimited CLI execution deadline as ``None``."""
        run_command.return_value = RemoteCommandResult(0, "done\n", "", False, False, False, 12.0)
        machine = Machine("alpha", "alpha.example", "alice")
        service = RemoteCommandService([machine], 5)

        result = service.execute("alpha", "long-running-command", None)

        self.assertEqual(result["exit_code"], 0)
        run_command.assert_called_once_with(machine, None, "long-running-command", 1024 * 1024)

    @patch("clusterwatcher.commands.run_remote_command")
    @patch("clusterwatcher.commands.session_status", return_value={"session_open": True, "error": None})
    def test_execute_accepts_a_long_finite_deadline(self, _status, run_command):
        """Do not apply the HTTP endpoint's timeout ceiling to local commands."""
        run_command.return_value = RemoteCommandResult(0, "done\n", "", False, False, False, 500.0)
        machine = Machine("alpha", "alpha.example", "alice")
        service = RemoteCommandService([machine], 5)

        result = service.execute("alpha", "sleep 500", 600)

        self.assertEqual(result["exit_code"], 0)
        run_command.assert_called_once_with(machine, 600, "sleep 500", 1024 * 1024)

    @patch("clusterwatcher.commands.run_remote_command")
    @patch("clusterwatcher.commands.session_status", return_value={"session_open": False, "error": "no socket"})
    def test_closed_and_unknown_sessions_fail_clearly(self, _status, run_command):
        service = RemoteCommandService([Machine("alpha", "alpha.example", "alice")], 5)

        with self.assertRaisesRegex(SessionUnavailableError, "not open"):
            service.execute("alpha", "hostname")
        with self.assertRaisesRegex(UnknownMachineError, "unknown machine"):
            service.execute("missing", "hostname")
        run_command.assert_not_called()

    @patch("clusterwatcher.commands.session_status")
    def test_session_inventory_includes_every_configured_machine(self, status):
        status.side_effect = lambda machine, _timeout: {
            "name": machine.name,
            "session_open": machine.name == "open",
        }
        service = RemoteCommandService(
            [Machine("open", "one.example", "alice"), Machine("closed", "two.example", "alice")],
            5,
        )

        payload = service.sessions()

        self.assertEqual(payload["schema_version"], "1.0")
        self.assertEqual([item["name"] for item in payload["machines"]], ["open", "closed"])

    @patch("subprocess.run")
    @patch("clusterwatcher.commands.session_status")
    def test_session_inventory_does_not_infer_maintenance(self, status, run):
        """Return SSH errors unchanged without extra banner probes or blockers."""
        status.return_value = {
            "name": "alpha", "session_open": False,
            "error": "Server is in maintenance. Permission denied.",
        }
        service = RemoteCommandService([
            Machine("alpha", "login.example", "alice", interactive_auth=True),
        ], ssh_timeout=5)
        payload = service.sessions()
        self.assertEqual(payload["machines"], [status.return_value])
        self.assertNotIn("login_blocker", payload["machines"][0])
        run.assert_not_called()

    @patch("clusterwatcher.commands.session_status")
    def test_session_inventory_checks_machines_concurrently(self, status):
        """One slow control-master check must not delay starting the next."""
        barrier = threading.Barrier(2)

        def check(machine, _timeout):
            barrier.wait(timeout=2)
            return {"name": machine.name, "session_open": True}

        status.side_effect = check
        service = RemoteCommandService(
            [Machine("first", "a", "alice"), Machine("second", "b", "alice")], 5,
        )

        self.assertEqual(
            [item["name"] for item in service.sessions()["machines"]],
            ["first", "second"],
        )

    @patch("clusterwatcher.commands.open_remote_shell", return_value=7)
    @patch("clusterwatcher.commands.session_status", return_value={"session_open": True, "error": None})
    def test_shell_reuses_a_verified_session(self, _status, open_shell):
        machine = Machine("alpha", "alpha.example", "alice")
        service = RemoteCommandService([machine], 5)

        self.assertEqual(service.shell("alpha"), 7)

        open_shell.assert_called_once_with(machine, 5)

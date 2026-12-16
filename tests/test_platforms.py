"""Cross-platform packaging and transport policy tests."""

import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest
from unittest.mock import patch

from clusterwatcher.credentials import establish_interactive_sessions
from clusterwatcher.models import Machine
from clusterwatcher.packaging import standalone_artifact_name
from clusterwatcher.platforms import (
    normalized_architecture,
    normalized_system,
    standalone_default_config,
    supports_ssh_multiplexing,
    user_runtime_token,
)
from clusterwatcher.ssh import existing_session_ssh_command, session_status, ssh_command, start_interactive_session
from helpers import TimedTestCase


class PlatformTests(TimedTestCase):
    """Verify host aliases, release metadata, and Windows SSH degradation."""

    def test_public_platform_names_are_stable(self):
        self.assertEqual(normalized_system("Darwin"), "macos")
        self.assertEqual(normalized_system("Windows"), "windows")
        self.assertEqual(normalized_architecture("AMD64"), "x86_64")
        self.assertEqual(normalized_architecture("arm64"), "aarch64")
        self.assertTrue(supports_ssh_multiplexing("Linux"))
        self.assertTrue(supports_ssh_multiplexing("Darwin"))
        self.assertFalse(supports_ssh_multiplexing("Windows"))
        self.assertTrue(user_runtime_token())

    def test_test_case_runs_without_posix_interval_timers(self):
        """Let Windows execute tests even though it has no ``SIGALRM``."""
        case = TimedTestCase()
        result = unittest.TestResult()
        with patch("helpers.hasattr", return_value=False, create=True), \
                patch.object(unittest.TestCase, "run", return_value=result) as base_run:
            self.assertIs(case.run(result), result)
        base_run.assert_called_once_with(result)

    def test_frozen_config_uses_native_user_directories(self):
        with tempfile.TemporaryDirectory() as directory, patch.dict(
            os.environ, {"APPDATA": directory}, clear=False,
        ), patch("clusterwatcher.platforms.normalized_system", return_value="windows"):
            self.assertEqual(
                standalone_default_config(), Path(directory) / "ClusterWatcher" / "clusters.toml",
            )
        with patch("clusterwatcher.platforms.normalized_system", return_value="macos"), \
                patch("clusterwatcher.platforms.Path.home", return_value=Path("/Users/alice")):
            self.assertEqual(
                standalone_default_config(),
                Path("/Users/alice/Library/Application Support/Cluster Watcher/clusters.toml"),
            )

    def test_frozen_config_honors_installer_sidecar(self):
        with tempfile.TemporaryDirectory() as directory:
            executable = Path(directory) / "cluster-watcher.exe"
            executable.touch()
            configured = Path(directory) / "custom config" / "clusters.toml"
            executable.with_name(".cluster-watcher-config").write_text(str(configured), encoding="utf-8")

            self.assertEqual(standalone_default_config(executable), configured)

    def test_release_manifest_covers_every_supported_binary(self):
        root = Path(__file__).parents[1]
        manifest = json.loads((root / "release-platforms.json").read_text(encoding="utf-8"))
        artifacts = {target["artifact"] for target in manifest["targets"]}
        expected = {
            standalone_artifact_name(system, architecture) + ".tar.gz"
            for system, architecture in (
                ("Linux", "x86_64"), ("Linux", "aarch64"),
                ("Darwin", "x86_64"), ("Darwin", "aarch64"),
                ("Windows", "x86_64"), ("Windows", "aarch64"),
            )
        }
        self.assertEqual(artifacts, expected)
        self.assertTrue((root / "install.ps1").is_file())
        self.assertTrue((root / "uninstall.ps1").is_file())

    def test_standalone_ci_selects_the_artifact_architecture(self):
        """Prevent an emulated x64 Python from producing a mislabeled ARM build."""
        root = Path(__file__).parents[1]
        for workflow in ("ci.yml", "release.yml"):
            content = (root / ".github" / "workflows" / workflow).read_text(encoding="utf-8")
            rows = re.findall(r"artifact: (cluster-watcher-[\w.-]+),[^\n]+python_arch: (\w+)", content)
            self.assertEqual(len(rows), 6, workflow)
            for artifact, architecture in rows:
                self.assertIn(f"-{architecture}", artifact)
            self.assertIn("python-arch: ${{ matrix.python_arch }}", content)
        action = (root / ".github" / "actions" / "build-standalone" / "action.yml").read_text(encoding="utf-8")
        self.assertEqual(action.count("UV_PYTHON_ARCH: ${{ inputs.python-arch }}"), 2)
        self.assertIn("sysconfig.get_platform()", action)

    def test_linux_freezing_uses_the_glibc_baseline_instead_of_host_libraries(self):
        """Prevent modern runner libgcc from leaking into glibc 2.17 releases."""
        root = Path(__file__).parents[1]
        action = (root / ".github/actions/build-standalone/action.yml").read_text(encoding="utf-8")
        steps = {
            match[1]: match[2]
            for match in re.finditer(r"    - name: ([^\n]+)\n(.*?)(?=\n    - |\Z)", action, re.S)
        }
        linux = steps["Build on Linux with glibc 2.17"]
        self.assertIn("if: runner.os == 'Linux'", linux)
        self.assertIn('"quay.io/pypa/manylinux2014_${LINUX_ARCH}"', linux)
        self.assertIn("docker run --rm -e ARTIFACT", linux)
        self.assertIn("bash -euo pipefail -c '", linux)
        self.assertIn('/opt/python/cp312-cp312/bin/python -m pip install "uv==0.13.5"', linux)
        self.assertIn("/opt/python/cp312-cp312/bin/uv python install 3.12", linux)
        self.assertIn("--managed-python /tmp/cluster-watcher-build", linux)
        self.assertIn("/tmp/cluster-watcher-build/bin/python -m PyInstaller", linux)
        self.assertIn("--workpath /tmp/cluster-watcher-pyinstaller", linux)
        self.assertIn('"dist/$ARTIFACT/$ARTIFACT" --config clusters.example.toml list', linux)
        self.assertNotIn("/opt/python/cp312-cp312/bin/python -m PyInstaller", linux)
        self.assertIn("if: runner.os == 'macOS'", steps["Build on macOS"])
        self.assertIn("if: runner.os == 'Windows'", steps["Build on Windows"])
        self.assertIn("uses: astral-sh/setup-uv@v6\n      if: runner.os != 'Linux'", action)

    def test_linux_compatibility_smoke_test_has_a_fresh_container(self):
        """Verify artifacts also start without build-time-installed dependencies."""
        root = Path(__file__).parents[1]
        action = (root / ".github/actions/build-standalone/action.yml").read_text(encoding="utf-8")
        smoke = action.split("    - name: Prove Linux compatibility with glibc 2.17\n", 1)[1]
        smoke = smoke.split("\n    - name:", 1)[0]
        self.assertIn("if: runner.os == 'Linux'", smoke)
        self.assertIn("docker run --rm", smoke)
        self.assertIn('"quay.io/pypa/manylinux2014_${{ inputs.linux-arch }}"', smoke)
        self.assertIn('"dist/${{ inputs.artifact }}/${{ inputs.artifact }}" --config clusters.example.toml list', smoke)
        self.assertNotIn("pip install", smoke)
        self.assertNotIn(".build-venv", smoke)

    @unittest.skipUnless(os.name == "posix", "Linux build shell runs on POSIX hosts")
    def test_linux_build_invokes_the_native_container_for_both_architectures(self):
        """Execute the action's outer shell with Docker simulated, without downloads."""
        root = Path(__file__).parents[1]
        action = (root / ".github/actions/build-standalone/action.yml").read_text(encoding="utf-8")
        block = action.split("    - name: Build on Linux with glibc 2.17\n", 1)[1]
        block = block.split("\n    - name:", 1)[0]
        script = textwrap.dedent(block.split("      run: |\n", 1)[1])
        bash = shutil.which("bash")
        self.assertIsNotNone(bash)
        with tempfile.TemporaryDirectory() as directory:
            docker = Path(directory) / "docker"
            capture = "import json,sys; print(json.dumps(sys.argv[1:]))"
            docker.write_text(
                f"#!/bin/sh\nexec {shlex.quote(sys.executable)} -c {shlex.quote(capture)} \"$@\"\n",
                encoding="utf-8",
            )
            docker.chmod(0o755)
            for architecture in ("x86_64", "aarch64"):
                with self.subTest(architecture=architecture):
                    environment = {
                        **os.environ, "PATH": directory + os.pathsep + os.environ.get("PATH", ""),
                        "ARTIFACT": f"cluster-watcher-linux-{architecture}", "LINUX_ARCH": architecture,
                    }
                    result = subprocess.run([bash, "-euo", "pipefail", "-c", script],
                                            env=environment, capture_output=True, text=True, check=False)
                    self.assertEqual(result.returncode, 0, result.stderr)
                    arguments = json.loads(result.stdout)
                    self.assertIn(f"quay.io/pypa/manylinux2014_{architecture}", arguments)
                    self.assertIn(f"{Path.cwd()}:/work", arguments)
                    self.assertIn("ARTIFACT", arguments)
                    container_script = arguments[-1]
                    parsed = subprocess.run([bash, "-n", "-c", container_script],
                                            capture_output=True, text=True, check=False)
                    self.assertEqual(parsed.returncode, 0, parsed.stderr)

    def test_windows_key_transport_uses_direct_noninteractive_ssh(self):
        machine = Machine("cluster", "login.example", "alice", port=2222)
        with patch("clusterwatcher.ssh.SSH_MULTIPLEXING_SUPPORTED", False):
            ordinary = ssh_command(machine, 8, "sinfo")
            existing = existing_session_ssh_command(machine, 8, "hostname")

        self.assertNotIn("ControlMaster=auto", ordinary)
        self.assertNotIn("ControlPath=", " ".join(ordinary))
        self.assertIn("BatchMode=yes", existing)
        self.assertEqual(existing[-2:], ["alice@login.example", "hostname"])

    def test_windows_session_status_probes_direct_authentication(self):
        machine = Machine("cluster", "login.example", "alice")
        with patch("clusterwatcher.ssh.SSH_MULTIPLEXING_SUPPORTED", False), \
                patch("clusterwatcher.ssh.subprocess.run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = ""
            run.return_value.stderr = ""
            status = session_status(machine, 9)

        self.assertTrue(status["session_open"])
        self.assertEqual(status["connection_mode"], "direct")
        self.assertIsNone(status["control_persist_seconds"])
        self.assertIn("BatchMode=yes", run.call_args.args[0])

    def test_windows_interactive_auth_fails_before_requesting_credentials(self):
        machine = Machine("cluster", "login.example", "alice", interactive_auth=True)
        with patch("clusterwatcher.ssh.SSH_MULTIPLEXING_SUPPORTED", False):
            with self.assertRaisesRegex(RuntimeError, "WSL"):
                start_interactive_session(machine, 8)

        with patch("clusterwatcher.credentials.supports_ssh_multiplexing", return_value=False), \
                patch("clusterwatcher.credentials.session_status", return_value={"session_open": False}), \
                patch("clusterwatcher.credentials.getpass.getpass") as prompt:
            errors = establish_interactive_sessions([machine], 8)
        prompt.assert_not_called()
        self.assertEqual(errors[0][0], machine)
        self.assertIn("WSL", str(errors[0][1]))

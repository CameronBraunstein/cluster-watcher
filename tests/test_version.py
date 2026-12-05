"""Version CLI and build-origin regression tests."""

import json
import tempfile
import tomllib
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

from clusterwatcher.cli import main
from clusterwatcher.version import version_text
from helpers import TimedTestCase


class VersionTests(TimedTestCase):
    """Keep source, standalone, and managed installations distinguishable."""

    def test_version_flag_needs_no_configuration(self):
        """Report the checkout version before loading any cluster configuration."""
        root = Path(__file__).parents[1]
        version = tomllib.loads((root / "pyproject.toml").read_text())["project"]["version"]
        for flag in ("-v", "--version"):
            output = StringIO()
            with patch("clusterwatcher.cli.load_config") as load_config, redirect_stdout(output):
                with self.assertRaises(SystemExit) as result:
                    main([flag])
            self.assertEqual(result.exception.code, 0)
            self.assertEqual(output.getvalue().strip(), f"{version} (development checkout)")
            load_config.assert_not_called()

    def test_installer_marks_source_and_release_standalones(self):
        """Trust only an installer manifest pointing at the executable queried."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bundle = root / "bundle"
            bundle.mkdir()
            (bundle / "pyproject.toml").write_text('[project]\nversion = "1.2.3"\n')
            executable = root / "cluster-watcher-linux-x86_64"
            executable.touch()
            marker = root / ".cluster-watcher-install"
            for origin, expected in (("source", "development source build"), ("release", "release build")):
                marker.write_text(f"version=2\norigin={origin}\nbinary={executable}\n")
                displayed = "1.2.3" if origin == "release" else f"1.2.3 ({expected})"
                self.assertEqual(version_text(frozen=True, executable=executable, bundle_dir=bundle), displayed)
            marker.write_text("version=2\norigin=source\nbinary=/unrelated/program\n")
            self.assertIn("origin unknown", version_text(frozen=True, executable=executable, bundle_dir=bundle))

    def test_extension_managed_backend_is_a_release_build(self):
        """Recognize the released VS Code backend through its ownership manifest."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bundle = root / "bundle"
            bundle.mkdir()
            (bundle / "pyproject.toml").write_text('[project]\nversion = "1.2.3"\n')
            executable = root / "managed" / "bin" / "cluster-watcher"
            executable.parent.mkdir(parents=True)
            executable.touch()
            (root / "managed" / "install-manifest.json").write_text(json.dumps({
                "schema_version": 1,
                "owner": "CameronBraunstein.cluster-watcher",
                "version": "1.2.3",
                "executable": str(executable),
            }))
            self.assertEqual(version_text(frozen=True, executable=executable, bundle_dir=bundle),
                             "1.2.3")

    def test_windows_installer_marker_identifies_source_build(self):
        """Use the command-copy path recorded by the Windows installer."""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            bundle = root / "bundle"
            bundle.mkdir()
            (bundle / "pyproject.toml").write_text('[project]\nversion = "1.2.3"\n')
            executable = root / "cluster-watcher.exe"
            executable.touch()
            (root / ".cluster-watcher-install.json").write_text(json.dumps({
                "version": 3, "origin": "source", "binary": str(root / "private.exe"),
                "command": str(executable),
            }))
            self.assertEqual(version_text(frozen=True, executable=executable, bundle_dir=bundle),
                             "1.2.3 (development source build)")

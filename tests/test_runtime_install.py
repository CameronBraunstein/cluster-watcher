"""Exercise immutable runtime packaging, archive safety and upgrade preservation."""
import hashlib
import importlib.util
import io
import os
from pathlib import Path
import shlex
import subprocess
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

from clusterwatcher.packaging import standalone_artifact_name
from clusterwatcher.runtime_install import unused_runtimes, referenced_runtimes, local_installation
from helpers import TimedTestCase

ROOT = Path(__file__).parents[1]
RUNTIME = '.cluster-watcher-runtime-' + 'a' * 32
spec = importlib.util.spec_from_file_location('package_standalone', ROOT / 'scripts/package-standalone.py')
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


class RuntimeInstallTests(TimedTestCase):
    """Use small simulated distributions instead of rebuilding Python in unit tests."""

    def test_cleanup_rejects_shared_or_unknown_installation_filesystems(self):
        with tempfile.TemporaryDirectory() as folder:
            mountinfo = Path(folder) / 'mountinfo'
            mountinfo.write_text('1 0 0:1 / / rw - ext4 /dev/root rw\n'
                                 '2 1 0:2 / /shared rw - nfs server:/home rw\n')
            self.assertTrue(local_installation(Path('/local/bin'), mountinfo))
            self.assertFalse(local_installation(Path('/shared/bin'), mountinfo))
            self.assertFalse(local_installation(Path('/local/bin'), Path(folder) / 'missing'))

    def test_cleanup_keeps_referenced_recent_unknown_and_symlinked_directories(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            names = ['.cluster-watcher-runtime-' + c * 32 for c in 'abcde']
            for name in names:
                path = root / name
                path.mkdir()
                (path / 'pyproject.toml').write_text('[project]\nname="cluster-watcher"\n')
                os.utime(path, (0, 0))
            os.utime(root / names[1], (1000, 1000))
            (root / names[3] / 'pyproject.toml').write_text('[project]\nname="another-app"\n')
            self.assertEqual(unused_runtimes(root, {names[2], names[4]}, now=1100), [root / names[0]])
            self.assertEqual(unused_runtimes(root, None, now=1100), [])

    def test_process_inspection_keeps_mapped_and_inherited_runtime_references(self):
        if os.name == 'nt': self.skipTest('Linux process metadata')
        with tempfile.TemporaryDirectory() as folder, patch('clusterwatcher.runtime_install.sys.platform', 'linux'):
            proc = Path(folder)
            process = proc / '99999999'
            process.mkdir()
            for name in ('maps', 'environ', 'cmdline'):
                (process / name).write_text('/installed/' + RUNTIME + '/libpython.so')
            self.assertEqual(referenced_runtimes(proc), {RUNTIME})

    def test_archive_has_no_symlinks_and_includes_runtime_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle = root / 'bundle'
            runtime = bundle / RUNTIME
            runtime.mkdir(parents=True)
            (bundle / 'cluster-watcher-linux-x86_64').write_text('executable')
            (runtime / 'library').write_text('library')
            if os.name != 'nt':
                (runtime / 'alias').symlink_to('library')
                (runtime / 'version').mkdir()
                (runtime / 'version' / 'module').write_text('framework')
                (runtime / 'current').symlink_to('version', target_is_directory=True)
            target = root / 'bundle.tar.gz'
            packager.package(bundle, target)
            with tarfile.open(target) as archive:
                self.assertTrue(all(item.isfile() or item.isdir() for item in archive))
                self.assertEqual(archive.extractfile(f'{RUNTIME}/library').read(), b'library')
                if os.name != 'nt':
                    self.assertEqual(archive.extractfile(f'{RUNTIME}/alias').read(), b'library')
                    self.assertEqual(archive.extractfile(f'{RUNTIME}/current/module').read(), b'framework')

    @unittest.skipIf(os.name == 'nt', 'POSIX Docker output permissions')
    def test_release_packages_read_only_build_into_runner_temp(self):
        """Execute the release step with a dist directory the runner cannot write."""
        if os.geteuid() == 0:
            self.skipTest('root bypasses the read-only directory permissions')
        workflow = (ROOT / '.github/workflows/release.yml').read_text()
        step = workflow.split('- name: Package immutable runtime and executable', 1)[1]
        command = next(line.strip() for line in step.splitlines()
                       if line.strip().startswith('python scripts/package-standalone.py'))
        artifact = 'cluster-watcher-linux-x86_64'
        command = command.replace('${{ matrix.artifact }}', artifact)
        command = command.replace('python ', shlex.quote(sys.executable) + ' ', 1)
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / 'scripts').mkdir()
            (root / 'scripts/package-standalone.py').write_text(
                (ROOT / 'scripts/package-standalone.py').read_text())
            dist = root / 'dist'
            bundle = dist / artifact
            bundle.mkdir(parents=True)
            (bundle / artifact).write_text('executable')
            temporary = root / 'runner-temp'
            temporary.mkdir()
            dist.chmod(0o555)
            try:
                result = subprocess.run(['bash', '-c', command], cwd=root,
                                        env={**os.environ, 'RUNNER_TEMP': str(temporary)},
                                        capture_output=True, text=True, timeout=5)
                self.assertEqual(result.returncode, 0, result.stderr)
                with tarfile.open(temporary / f'{artifact}.tar.gz') as archive:
                    self.assertEqual(archive.extractfile(artifact).read(), b'executable')
                self.assertFalse((dist / f'{artifact}.tar.gz').exists())
            finally:
                dist.chmod(0o755)

    @unittest.skipIf(os.name == 'nt', 'POSIX symlinks')
    def test_packaging_rejects_directory_cycles_and_escaping_links(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bundle = root / 'bundle'
            bundle.mkdir()
            alias = bundle / 'alias'
            for destination in ('.', '..'):
                alias.symlink_to(destination, target_is_directory=True)
                with self.assertRaises(ValueError):
                    packager.package(bundle, root / 'output.tar.gz')
                alias.unlink()

    @unittest.skipIf(os.name == 'nt', 'POSIX installer')
    def test_archive_install_upgrade_preserves_prior_runtime_and_configuration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            home = root / 'home'; home.mkdir()
            release = root / 'release'; release.mkdir()
            artifact = standalone_artifact_name()
            installer = root / 'install.sh'
            installer.write_text((ROOT / 'install.sh').read_text())
            env = {**os.environ, 'HOME': str(home), 'XDG_BIN_HOME': '', 'XDG_CONFIG_HOME': '',
                   'XDG_STATE_HOME': '', 'CLUSTER_WATCHER_RELEASE_URL': release.as_uri()}
            config = root / 'config'; config.mkdir()
            (config / 'clusters.toml').write_text('personal configuration')
            for marker in ('a', 'b', 'b'):
                runtime_name = '.cluster-watcher-runtime-' + marker * 32
                bundle = root / f'bundle-{marker}'
                runtime = bundle / runtime_name
                runtime.mkdir(parents=True, exist_ok=True)
                (runtime / 'library').write_text(marker)
                executable = bundle / artifact
                executable.write_text(f'#!/bin/sh\ntest -f "$(dirname "$0")/{runtime_name}/library"\n')
                executable.chmod(0o755)
                archive = release / f'{artifact}.tar.gz'
                packager.package(bundle, archive)
                (release / 'SHA256SUMS').write_text(f'{hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}\n')
                result = subprocess.run(['bash', str(installer), '--config-dir', str(config)],
                                        env=env, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual((home / '.local/bin' / runtime_name / 'library').read_text(), marker)
            self.assertEqual((home / '.local/bin' / RUNTIME / 'library').read_text(), 'a')
            self.assertEqual((config / 'clusters.toml').read_text(), 'personal configuration')

    @unittest.skipIf(os.name == 'nt', 'POSIX installer')
    def test_archive_extraction_rejects_traversal_and_links_before_writing(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            for kind in ('traversal', 'symlink'):
                archive = root / f'{kind}.tar.gz'
                with tarfile.open(archive, 'w:gz') as output:
                    item = tarfile.TarInfo('../escaped' if kind == 'traversal' else f'{RUNTIME}/link')
                    if kind == 'symlink':
                        item.type = tarfile.SYMTYPE; item.linkname = '/tmp'
                    else: item.size = 3
                    output.addfile(item, None if kind == 'symlink' else io.BytesIO(b'bad'))
                result = subprocess.run(['bash', '-c', 'CLUSTER_WATCHER_INSTALL_LIB=1 source "$1"; WORK_DIR="$2"; extract_bundle "$3" cluster-watcher-linux-x86_64',
                                         'test', str(ROOT/'install.sh'), str(root), str(archive)], capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse((root / 'bundle').exists())

"""Storage configuration, SSH parsing, independent polling, and API-cache tests."""
from dataclasses import replace
import json
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import threading
from unittest.mock import patch

from helpers import TimedTestCase
from clusterwatcher.config import load_config
from clusterwatcher.dashboard import StatusStore
from clusterwatcher.models import ClusterStatus, Machine, StorageTarget
from clusterwatcher.storage import StorageMonitor, collect_storage, filesystem_command, parse_filesystem, collect_directory, directory_command, parse_directory

TARGET = StorageTarget('/scratch/user/alice', directory_usage=False)
MACHINE = Machine('inf', 'login.example', 'alice', storage=(TARGET,))
DF = 'Filesystem 1024-blocks Used Available Capacity Mounted on\nserver:/scratch 1000 600 300 67% /scratch\n'


class StorageTests(TimedTestCase):
    """Use simulated SSH output; never require credentials or remote disk access."""

    def config(self, extra, machine='name="inf"\nhost="login.example"\nusername="alice"'):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'clusters.toml'
            path.write_text('[[machine]]\n' + machine + '\n' + extra)
            return load_config(path)

    def test_config_loads_defaults_and_hides_hidden_cluster_storage(self):
        entry = '[[storage]]\ncluster="inf"\npath="/scratch/user/alice"\n'
        self.assertEqual(self.config(entry)[0].storage, (replace(TARGET, directory_usage="auto"),))
        machines = self.config('[[machine]]\nname="hidden"\nhost="h"\nusername="u"\nhidden=true\n'
                               '[[storage]]\ncluster="hidden"\npath="/x"\n')
        self.assertEqual(len(machines), 1)
        self.assertEqual(machines[0].storage, ())

    def test_display_name_is_optional_and_exposed_in_snapshot(self):
        """Omitted labels stay absent without changing target identity."""
        entry = '[[storage]]\ncluster="inf"\npath="/scratch/user/alice"\nname="scratch"\n'
        machines = self.config(entry)
        self.assertEqual(machines[0].storage[0].name, 'scratch')
        self.assertEqual(StorageMonitor(machines).snapshot()['inf'][0]['name'], 'scratch')
        self.assertEqual(StorageMonitor([MACHINE]).snapshot()['inf'][0]['name'], None)

    def test_config_rejects_bad_fields_paths_unknown_clusters_and_duplicate_paths(self):
        valid = {'cluster': 'inf', 'path': '/scratch'}
        cases = [{'cluster': 'missing'}, {'path': 'relative'}, {'path': '/line\nbreak'},
                 {'name': ''}, {'name': 7}, {'name': 'bad\nname'}, {'metric': 'quota'}, {'timeout_seconds': True},
                 {'timeout_seconds': 121}, {'refresh_seconds': 1}, {'command': 'anything'},
                 {'host': 'unconfigured'}, {'directory_usage': 1}, {'directory_usage': 'true'}, {'directory_usage': 'AUTO'}, {'usage_source': 'shell'}, {'directory_refresh_seconds': 299},
                 {'directory_timeout_seconds': True}, {'directory_timeout_seconds': 3601}]
        for change in cases:
            with self.subTest(change=change), self.assertRaises(ValueError):
                row = {**valid, **change}
                self.config('[[storage]]\n' + '\n'.join(f'{k}={json.dumps(v)}' for k,v in row.items()))
        entry = '[[storage]]\ncluster="inf"\npath="/scratch"\n'
        with self.assertRaisesRegex(ValueError, 'duplicate storage'):
            self.config(entry + entry.replace('/scratch"', '/scratch/"'))
        with self.assertRaises(ValueError):
            self.config('[storage]\nname="wrong table"')

    def test_direct_multi_host_requires_explicit_member(self):
        machine = 'name="inf"\nhost=["one", "two"]\nusername="alice"\nscheduler="direct"'
        entry = '[[storage]]\ncluster="inf"\npath="/data"\n'
        with self.assertRaisesRegex(ValueError, 'requires host'):
            self.config(entry, machine)
        self.assertEqual(self.config(entry + 'host="two"', machine)[0].storage[0].host, 'two')

    @patch('clusterwatcher.storage.collect_storage', return_value={**parse_filesystem(DF), 'error': None})
    def test_same_path_on_distinct_direct_hosts_remains_distinct(self, collect):
        """Host and path identify a reading without a separate display name."""
        machine = 'name="inf"\nhost=["one", "two"]\nusername="alice"\nscheduler="direct"'
        entry = '[[storage]]\ncluster="inf"\npath="/data"\nhost="{}"\ndirectory_usage=false\n'
        machines = self.config(entry.format('one') + entry.format('two'), machine)
        monitor = StorageMonitor(machines)
        monitor.refresh_due()
        rows = monitor.snapshot()['inf']
        self.assertEqual([row['host'] for row in rows], ['one', 'two'])
        self.assertEqual(collect.call_count, 2)
        self.assertTrue(all(row['name'] is None for row in rows))

    def test_df_reports_available_capacity_not_quota_and_handles_spaces(self):
        reading = parse_filesystem(DF)
        self.assertEqual(reading['total_bytes'], 1024000)
        self.assertEqual(reading['available_bytes'], 307200)
        self.assertEqual(reading['used_percent'], 66.67)  # Reserved blocks excluded, like df.
        spaced = DF.replace('server:/scratch', 'device with spaces').replace(' /scratch\n', ' /mount with spaces\n')
        self.assertEqual(parse_filesystem(spaced)['mount'], '/mount with spaces')
        self.assertEqual(parse_filesystem(DF.replace('600 300 67%', '1000 -1 101%'))['used_percent'], 100)
        self.assertEqual(parse_filesystem(DF.replace('600 300 67%', '0 1000 0%'))['used_percent'], 0)

    def test_df_rejects_missing_ambiguous_and_inconsistent_readings(self):
        for bad in ('', 'Permission denied', DF + DF, DF.replace('1000 600', '0 600'),
                    DF.replace('600 300', '600 900')):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_filesystem(bad)

    @patch('clusterwatcher.storage.run_remote', return_value=DF)
    def test_ssh_uses_literal_path_existing_route_and_a_strict_deadline(self, remote):
        target = replace(TARGET, path="/scratch/a '; $(false)", timeout_seconds=7)
        command = filesystem_command(target)
        self.assertIn(shlex.quote(target.path), command)
        reading = collect_storage(replace(MACHINE, submission_host='submit.example'), target)
        self.assertIsNone(reading['error'])
        self.assertEqual(remote.call_args.kwargs, {'process_timeout': 7, 'failover': False})
        self.assertEqual(remote.call_args.args[0].submission_host, 'submit.example')
        collect_storage(replace(MACHINE, scheduler='direct', hosts=('one', 'two')), replace(target, host='two'))
        self.assertEqual(remote.call_args.args[0].host, 'two')
        self.assertEqual(remote.call_args.args[0].hosts, ())

    def test_remote_errors_are_explicit_and_never_look_like_empty_filesystems(self):
        for error in (subprocess.TimeoutExpired('ssh', 10), RuntimeError('Permission denied'), OSError('ssh missing')):
            with self.subTest(error=error), patch('clusterwatcher.storage.run_remote', side_effect=error):
                reading = collect_storage(MACHINE, TARGET)
                self.assertTrue(reading['error'])
                self.assertNotIn('used_percent', reading)
        with patch('clusterwatcher.storage.run_remote', side_effect=subprocess.TimeoutExpired('secret long command', 10)):
            self.assertEqual(collect_storage(MACHINE, TARGET)['error'], 'Storage check timed out after 10 seconds')

    @patch('clusterwatcher.storage.collect_storage')
    def test_poll_cadence_retains_readings_on_failure_and_recovers(self, collect):
        good = {**parse_filesystem(DF), 'error': None}
        collect.side_effect = [good, {'error': 'Timed out'}, good]
        monitor = StorageMonitor([MACHINE])
        self.assertEqual(monitor.snapshot()['inf'][0]['status'], 'loading')
        with patch('clusterwatcher.storage.time.monotonic', return_value=0):
            monitor.refresh_due()
        first = monitor.snapshot()['inf'][0]
        with patch('clusterwatcher.storage.time.monotonic', return_value=299):
            monitor.refresh_due()
        self.assertEqual(collect.call_count, 1)
        with patch('clusterwatcher.storage.time.monotonic', return_value=300):
            monitor.refresh_due()
        stale = monitor.snapshot()['inf'][0]
        self.assertTrue(stale['stale'])
        self.assertEqual(stale['used_bytes'], first['used_bytes'])
        self.assertEqual(stale['updated_at'], first['updated_at'])
        with patch('clusterwatcher.storage.time.monotonic', return_value=600):
            monitor.refresh_due()
        self.assertFalse(monitor.snapshot()['inf'][0]['stale'])
        self.assertIsNone(monitor.snapshot()['inf'][0]['error'])
        self.assertEqual(monitor.revision, 3)

    @patch('clusterwatcher.storage.collect_storage', return_value={'error': 'Permission denied'})
    def test_first_failure_has_no_capacity_and_cache_is_isolated(self, collect):
        monitor = StorageMonitor([MACHINE]); monitor.refresh_due()
        rows = monitor.snapshot()
        self.assertEqual(rows['inf'][0]['status'], 'error')
        self.assertNotIn('used_bytes', rows['inf'][0])
        rows['inf'][0]['path'] = 'edited'
        self.assertEqual(monitor.snapshot()['inf'][0]['path'], TARGET.path)

    @patch('clusterwatcher.storage.collect_storage', return_value={**parse_filesystem(DF), 'error': None})
    def test_api_exposes_storage_in_both_snapshots_and_invalidates_etags(self, collect):
        store = StatusStore([MACHINE], 10, True, 15)
        store._statuses = [ClusterStatus('inf', 'login.example', 'alice', partitions=[])]
        store._updated_at = '2026-12-16T12:00:00+00:00'
        before = store.json_document('snapshot', include_nodes=False)
        before_status = store.json_document('status')
        store.storage.refresh_due()
        after = store.json_document('snapshot', include_nodes=False)
        self.assertNotEqual(before[1], after[1])
        self.assertNotEqual(before_status[1], store.json_document('status')[1])
        row = json.loads(after[0])['clusters'][0]['storage'][0]
        self.assertEqual(row['used_percent'], 66.67)
        self.assertEqual(row['name'], None)
        self.assertEqual(store.snapshot_payload()['clusters'][0]['storage'][0], row)
        self.assertEqual(store.payload()['clusters'][0]['storage'][0], row)
        self.assertEqual(json.loads(store.json_document('status')[0])['summary']['clusters'][0]['storage'][0], row)

    def test_blocked_storage_check_does_not_block_status_refresh_or_http_reads(self):
        entered, release = threading.Event(), threading.Event()
        def blocked(*_):
            entered.set(); release.wait(2)
            return {**parse_filesystem(DF), 'error': None}
        store = StatusStore([MACHINE], 10, False, 15)
        status = ClusterStatus('inf', 'login.example', 'alice', partitions=[])
        with patch('clusterwatcher.storage.collect_storage', side_effect=blocked), patch('clusterwatcher.dashboard.collect_status', return_value=status):
            thread = threading.Thread(target=store.storage.refresh_due)
            thread.start()
            try:
                self.assertTrue(entered.wait(1))
                store.refresh()
                document, _, ready = store.json_document('snapshot')
                self.assertTrue(ready)
                self.assertEqual(json.loads(document)['clusters'][0]['storage'][0]['status'], 'loading')
                store.storage.refresh_due()  # A concurrent request must not duplicate the check.
            finally:
                release.set(); thread.join(2)
            self.assertFalse(thread.is_alive())
        with patch('clusterwatcher.dashboard.collect_status', return_value=status):
            store.refresh()
        self.assertEqual(store.snapshot_payload()['clusters'][0]['storage'][0]['status'], 'ok')

    def test_slow_target_does_not_hold_back_another_targets_reading(self):
        slow_started, release = threading.Event(), threading.Event()
        monitor = StorageMonitor([MACHINE, replace(MACHINE, name='fast', storage=(replace(TARGET, path='/scratch/fast'),))])
        def collect(_machine, target):
            if target.path == TARGET.path:
                slow_started.set(); release.wait(2)
            return {**parse_filesystem(DF), 'error': None}
        with patch('clusterwatcher.storage.collect_storage', side_effect=collect):
            thread = threading.Thread(target=monitor.refresh_due); thread.start()
            try:
                self.assertTrue(slow_started.wait(1))
                # The public cache must expose fast completion before the round ends.
                for _ in range(100):
                    rows = monitor.snapshot()
                    if rows['fast'][0]['status'] == 'ok': break
                    threading.Event().wait(.005)
                self.assertEqual(rows['fast'][0]['status'], 'ok')
                self.assertEqual(rows['inf'][0]['status'], 'loading')
            finally:
                release.set(); thread.join(2)

    def test_directory_scan_config_preserves_boolean_overrides_and_independent_limits(self):
        entry = '[[storage]]\ncluster="inf"\npath="/scratch"\ndirectory_usage=true\n'
        target = self.config(entry)[0].storage[0]
        self.assertTrue(target.directory_usage)
        self.assertEqual(target.directory_refresh_seconds, 43200)
        self.assertEqual(target.directory_timeout_seconds, 3600)
        self.assertNotIn('directory', StorageMonitor([MACHINE]).snapshot()['inf'][0])
        self.assertEqual(StorageMonitor([replace(MACHINE, storage=(target,))]).snapshot()['inf'][0]['directory']['status'], 'loading')

    def test_directory_parser_accepts_only_one_complete_reading(self):
        self.assertEqual(parse_directory('42\t/scratch/a b\n'), {'used_bytes': 42 * 1024})
        self.assertEqual(parse_directory('0\t/empty\n'), {'used_bytes': 0})
        for bad in ['', '-1\t/scratch', 'Permission denied\n42\t/scratch', '1\t/a\n2\t/b']:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_directory(bad)

    @patch('clusterwatcher.storage.run_remote', return_value='42\t/scratch\n')
    def test_directory_scan_quotes_path_and_requires_remote_timeout(self, remote):
        target = replace(TARGET, path="/scratch/a '; $(false)", directory_usage=True, directory_timeout_seconds=7)
        command = directory_command(target)
        self.assertIn('timeout -k 1 7 sh -c', command)
        script = shlex.split(command.split('timeout -k 1 7 sh -c ', 1)[1])[0]
        self.assertIn('cd -P -- ' + shlex.quote(target.path), script)
        self.assertIn('du -skx -- .', script)
        self.assertIn('Directory usage requires remote timeout', command)
        self.assertIn('exit 1', command)
        result = collect_directory(replace(MACHINE, submission_host='submit.example'), target)
        self.assertEqual(result, {'used_bytes': 42 * 1024, 'error': None})
        self.assertEqual(remote.call_args.kwargs, {'process_timeout': 9, 'failover': False})
        self.assertEqual(remote.call_args.args[0].submission_host, 'submit.example')
        collect_directory(replace(MACHINE, scheduler='direct', hosts=('one', 'two')), replace(target, host='two'))
        self.assertEqual(remote.call_args.args[0].host, 'two')
        for error in [RuntimeError('Permission denied; partial scan'), subprocess.TimeoutExpired('ssh', 7)]:
            remote.side_effect = error
            result = collect_directory(MACHINE, target)
            self.assertTrue(result['error'])
            self.assertNotIn('used_bytes', result)

    @patch('clusterwatcher.storage.collect_directory')
    @patch('clusterwatcher.storage.collect_storage', return_value={**parse_filesystem(DF), 'error': None})
    def test_directory_cache_cadence_failure_recovery_and_etags(self, filesystem, directory):
        directory.side_effect = [{'used_bytes': 1024, 'error': None}, {'error': 'Timed out'}, {'used_bytes': 2048, 'error': None}]
        machine = replace(MACHINE, storage=(replace(TARGET, directory_usage=True),))
        store = StatusStore([machine], 10, True, 15)
        store._statuses = [ClusterStatus('inf', 'login.example', 'alice', partitions=[])]
        def refresh(now):
            with patch('clusterwatcher.storage.time.monotonic', return_value=now):
                store.storage.refresh_due()
            return store.storage.snapshot()['inf'][0]
        before = store.json_document('snapshot')[1]
        first = refresh(0)
        self.assertNotEqual(before, store.json_document('snapshot')[1])
        self.assertEqual(first['directory']['used_bytes'], 1024)
        refresh(300)
        self.assertEqual(directory.call_count, 1)
        self.assertEqual(filesystem.call_count, 2)
        stale = refresh(43200)
        self.assertEqual(stale['status'], 'ok')
        self.assertTrue(stale['directory']['stale'])
        self.assertEqual(stale['directory']['used_bytes'], 1024)
        self.assertEqual(stale['directory']['updated_at'], first['directory']['updated_at'])
        recovered = refresh(86400)
        self.assertFalse(recovered['directory']['stale'])
        self.assertEqual(recovered['directory']['used_bytes'], 2048)
        self.assertEqual(store.snapshot_payload()['clusters'][0]['storage'][0]['directory'], recovered['directory'])

    def test_slow_directory_scan_does_not_delay_filesystem_reading(self):
        entered, release = threading.Event(), threading.Event()
        monitor = StorageMonitor([replace(MACHINE, storage=(replace(TARGET, directory_usage=True),))])
        def scan(*_):
            entered.set(); release.wait(2)
            return {'used_bytes': 1024, 'error': None}
        with patch('clusterwatcher.storage.collect_directory', side_effect=scan), patch('clusterwatcher.storage.collect_storage', return_value={**parse_filesystem(DF), 'error': None}):
            thread = threading.Thread(target=monitor.refresh_due); thread.start()
            try:
                self.assertTrue(entered.wait(1))
                for _ in range(100):
                    row = monitor.snapshot()['inf'][0]
                    if row['status'] == 'ok': break
                    threading.Event().wait(.005)
                self.assertEqual(row['status'], 'ok')
                self.assertEqual(row['directory']['status'], 'loading')
            finally:
                release.set(); thread.join(2)
            self.assertFalse(thread.is_alive())

    def test_auto_directory_config_is_default_and_accepts_explicit_modes(self):
        entry = '[[storage]]\ncluster="inf"\npath="/scratch"\n'
        self.assertEqual(self.config(entry)[0].storage[0].directory_usage, 'auto')
        self.assertEqual(StorageTarget('/scratch').directory_usage, 'auto')
        for value in ['auto', True, False]:
            target = self.config(entry + 'directory_usage=' + json.dumps(value))[0].storage[0]
            self.assertEqual(target.directory_usage, value)

    def test_auto_remote_command_only_scans_verified_subdirectories(self):
        """Exercise the generated shell safely with fake mountpoint/du utilities."""
        timeout = shutil.which('timeout')
        if not timeout:
            self.skipTest('GNU timeout required for shell integration test')
        with tempfile.TemporaryDirectory() as root:
            root = Path(root)
            bin_dir = root / 'bin'; bin_dir.mkdir()
            (bin_dir / 'sh').symlink_to('/bin/sh')
            (bin_dir / 'timeout').symlink_to(timeout)
            path = root / "dir '; $(false)"; path.mkdir()
            alias = root / 'alias'; alias.symlink_to(path, target_is_directory=True)
            marker = root / 'scanned'
            du = bin_dir / 'du'
            du.write_text('#!/bin/sh\nprintf ran > ' + shlex.quote(str(marker)) + "\nprintf '4\t.\n'\n")
            du.chmod(0o700)
            mountpoint = bin_dir / 'mountpoint'
            def run(mode='auto', target=alias):
                result = subprocess.run(['/bin/sh', '-c', directory_command(replace(TARGET, path=str(target), directory_usage=mode))],
                                        env={'PATH': str(bin_dir)}, capture_output=True, text=True, timeout=3)
                return result
            for code in [0, 32, 1]:
                with self.subTest(mountpoint_exit=code):
                    marker.unlink(missing_ok=True)
                    mountpoint.write_text('#!/bin/sh\nexit ' + str(code) + '\n'); mountpoint.chmod(0o700)
                    result = run()
                    self.assertEqual(marker.exists(), code == 32)
                    if code == 0:
                        self.assertEqual(parse_directory(result.stdout), {'status': 'skipped', 'reason': 'mount_root'})
                    elif code == 32:
                        self.assertEqual(result.returncode, 0)
                        self.assertEqual(parse_directory(result.stdout)['used_bytes'], 4096)
                    else:
                        self.assertNotEqual(result.returncode, 0)
            marker.unlink(missing_ok=True)
            mountpoint.unlink()
            result = run()
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('require remote mountpoint', result.stderr)
            self.assertFalse(marker.exists())
            self.assertEqual(run(True).returncode, 0)  # Forced mode bypasses detection.
            self.assertTrue(marker.exists())
            marker.unlink()
            self.assertNotEqual(run(target=root / 'missing').returncode, 0)
            self.assertFalse(marker.exists())

    @patch('clusterwatcher.storage.collect_directory')
    @patch('clusterwatcher.storage.collect_storage', return_value={**parse_filesystem(DF), 'error': None})
    def test_auto_rechecks_mount_roots_and_clears_obsolete_directory_values(self, filesystem, directory):
        directory.side_effect = [{'status': 'skipped', 'reason': 'mount_root', 'error': None},
                                 {'used_bytes': 1024, 'error': None},
                                 {'status': 'skipped', 'reason': 'mount_root', 'error': None}]
        monitor = StorageMonitor([replace(MACHINE, storage=(replace(TARGET, directory_usage='auto'),))])
        rows = []
        for now in [0, 43200, 86400]:
            with patch('clusterwatcher.storage.time.monotonic', return_value=now):
                monitor.refresh_due()
            rows.append(monitor.snapshot()['inf'][0]['directory'])
        self.assertEqual(rows[0]['status'], 'skipped')
        self.assertIsNone(rows[0]['error'])
        self.assertEqual(rows[1]['used_bytes'], 1024)
        self.assertNotIn('reason', rows[1])
        self.assertNotIn('used_bytes', rows[2])
        self.assertFalse(rows[2]['stale'])

    def test_quota_source_is_explicit_and_directory_remains_the_default(self):
        entry = '[[storage]]\ncluster="inf"\npath="/scratch"\n'
        self.assertEqual(self.config(entry)[0].storage[0].usage_source, 'directory')
        self.assertEqual(self.config(entry + 'usage_source="quota"')[0].storage[0].usage_source, 'quota')

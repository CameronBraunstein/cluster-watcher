"""Storage persistence, fast-worker isolation, and scoped quota regressions."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import tempfile
import threading
import time
from unittest.mock import patch

from helpers import TimedTestCase
from clusterwatcher.models import Machine, StorageTarget
from clusterwatcher.storage import StorageMonitor, parse_filesystem
from clusterwatcher.storage_cache import StorageCache, storage_cache_key, default_storage_cache_path
from clusterwatcher.storage_quota import collect_quota, parse_quota, quota_command, quota_capacity

TARGET = StorageTarget('/data/alice', directory_usage=False)
MACHINE = Machine('cluster', 'login.example', 'alice', storage=(TARGET,))
DF = 'Filesystem 1024-blocks Used Available Capacity Mounted on\nserver:/data 1000 600 400 60% /data\n'
GOOD = {**parse_filesystem(DF), 'error': None}
QUOTA = '''CLUSTER_WATCHER_QUOTA_FILESYSTEM
Filesystem
server:/data
CLUSTER_WATCHER_QUOTA_ROWS
Disk quotas for user alice (uid 1000):
Filesystem blocks quota limit grace files quota limit grace
server:/other 999 1000 2000 0 1 0 0 0
server:/data 42 100 200 0 3 0 0 0
CLUSTER_WATCHER_QUOTA_EXIT:0
'''


def saved_reading(age=0, **extra):
    """Produce a successful timestamped sample without depending on wall-clock dates."""
    return {**GOOD, 'status': 'ok', 'stale': False,
            'updated_at': (datetime.now(timezone.utc) - timedelta(seconds=age)).isoformat(), **extra}


class StoragePerformanceTests(TimedTestCase):
    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_restart_shows_fresh_data_without_ssh_and_keeps_private_cache(self, collect):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'storage' / 'readings.json'
            first = StorageMonitor([MACHINE], path)
            first.refresh_due()
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            second = StorageMonitor([MACHINE], path)
            row = second.snapshot()['cluster'][0]
            self.assertEqual(row['used_bytes'], 614400)
            self.assertTrue(row['cached'])
            self.assertFalse(row['stale'])
            self.assertEqual(row['updated_at'], first.snapshot()['cluster'][0]['updated_at'])
            second.refresh_due()
            self.assertEqual(collect.call_count, 1)

    @patch('clusterwatcher.storage.collect_storage', return_value={'error': 'Disconnected'})
    def test_expired_data_is_immediate_then_failure_keeps_last_success_on_disk(self, collect):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'readings.json'
            key = storage_cache_key(MACHINE, TARGET, 'filesystem')
            old = saved_reading(age=3600)
            StorageCache(path).put(key, 'filesystem', old)
            monitor = StorageMonitor([MACHINE], path)
            row = monitor.snapshot()['cluster'][0]
            self.assertTrue(row['cached'])
            self.assertTrue(row['stale'])
            self.assertIsNone(row['error'])
            monitor.refresh_due()
            row = monitor.snapshot()['cluster'][0]
            self.assertEqual(row['error'], 'Disconnected')
            self.assertFalse(row['cached'])
            self.assertEqual(row['updated_at'], old['updated_at'])
            self.assertEqual(StorageCache(path).get(key, 'filesystem')['used_bytes'], old['used_bytes'])

    def test_corrupt_missing_future_and_invalid_cache_records_are_ignored(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'readings.json'
            key = storage_cache_key(MACHINE, TARGET, 'filesystem')
            bad_records = [None, [], {'status': 'ok'}, saved_reading(used_bytes=-1),
                           saved_reading(used_bytes=10 ** 500), saved_reading(total_bytes=0),
                           saved_reading(age=-3600), saved_reading(error='partial'),
                           saved_reading(used_percent=101)]
            for record in bad_records:
                path.write_text(json.dumps({'version': 1, 'records': {key: record}}))
                self.assertIsNone(StorageCache(path).get(key, 'filesystem'))
            for text in ['{', '[]', '{"version":99,"records":{}}', 'x' * 1_048_577]:
                path.write_text(text)
                self.assertIsNone(StorageCache(path).get(key, 'filesystem'))

    def test_cache_identity_includes_account_route_path_mode_and_kind(self):
        original = storage_cache_key(MACHINE, TARGET, 'filesystem')
        for machine, target, kind in [
            (replace(MACHINE, username='bob'), TARGET, 'filesystem'),
            (replace(MACHINE, host='different'), TARGET, 'filesystem'),
            (replace(MACHINE, submission_host='submit'), TARGET, 'filesystem'),
            (replace(MACHINE, port=2222), TARGET, 'filesystem'),
            (MACHINE, replace(TARGET, path='/different'), 'filesystem'),
            (MACHINE, TARGET, 'quota'),
        ]:
            self.assertNotEqual(original, storage_cache_key(machine, target, kind))
        self.assertNotEqual(storage_cache_key(MACHINE, replace(TARGET, directory_usage=True), 'directory'),
                            storage_cache_key(MACHINE, replace(TARGET, directory_usage='auto'), 'directory'))
        self.assertNotEqual(default_storage_cache_path(Path('/one.toml')), default_storage_cache_path(Path('/two.toml')))

    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_cache_write_failure_does_not_break_monitoring(self, collect):
        with tempfile.TemporaryDirectory() as root:
            parent = Path(root) / 'not-a-directory'; parent.write_text('occupied')
            monitor = StorageMonitor([MACHINE], parent / 'cache.json')
            monitor.refresh_due()
            self.assertEqual(monitor.snapshot()['cluster'][0]['status'], 'ok')

    def test_legacy_scans_create_no_work_across_multiple_refresh_rounds(self):
        """Only capacity checks run, independent of old directory settings."""
        targets = tuple(replace(TARGET, path=f'/data/{index}', directory_usage=True) for index in range(12))
        monitor = StorageMonitor([replace(MACHINE, storage=targets)])
        with patch('clusterwatcher.storage.collect_directory') as directory, patch('clusterwatcher.storage.collect_storage', return_value=GOOD) as fast:
            for now, expected in [(0, 12), (299, 12), (301, 24)]:
                with patch('clusterwatcher.storage.time.monotonic', return_value=now):
                    monitor.refresh_due()
                self.assertEqual(fast.call_count, expected)
            directory.assert_not_called()
            self.assertTrue(all('directory' not in row for row in monitor.snapshot()['cluster']))

    def test_quota_parser_matches_exact_filesystem_and_accepts_over_limit_usage(self):
        result = parse_quota(QUOTA, 'alice')
        self.assertEqual(result['scope'], 'user_filesystem')
        self.assertEqual(result['used_bytes'], 42 * 1024)
        self.assertEqual(result['soft_limit_bytes'], 100 * 1024)
        self.assertEqual(result['hard_limit_bytes'], 200 * 1024)
        over = QUOTA.replace('42 100 200', '242* 100 200').replace('EXIT:0', 'EXIT:1')
        self.assertEqual(parse_quota(over, 'alice')['used_bytes'], 242 * 1024)
        for bad in ['', QUOTA.replace('server:/data 42', 'server:/database 42'),
                    QUOTA.replace('42 100 200', '42M 100M 200M'), QUOTA + 'server:/data 1 2 3 0 1 0 0 0\n']:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_quota(bad, 'alice')

    @patch('clusterwatcher.storage_quota.run_remote', return_value=QUOTA)
    def test_quota_collector_uses_bounded_existing_ssh_route(self, remote):
        target = replace(TARGET, path="/data/a '; $(false)", usage_source='quota')
        result = collect_quota(replace(MACHINE, submission_host='submit'), target)
        self.assertIsNone(result['error'])
        self.assertEqual(remote.call_args.args[0].submission_host, 'submit')
        self.assertEqual(remote.call_args.kwargs, {'process_timeout': 12, 'failover': False})
        command = quota_command(MACHINE, target)
        self.assertIn('timeout -k 1 10 sh -c', command)
        self.assertIn('CLUSTER_WATCHER_QUOTA_EXIT', command)
        remote.side_effect = RuntimeError('No quota available')
        self.assertEqual(collect_quota(MACHINE, target), {'error': 'No quota available'})

    @patch('clusterwatcher.storage.collect_directory')
    @patch('clusterwatcher.storage.collect_quota')
    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_retired_auxiliary_readings_are_not_restored_or_refreshed(self, filesystem, quota, directory):
        """Restart keeps df capacity but ignores old directory/quota caches."""
        target = replace(TARGET, directory_usage=True)
        machine = replace(MACHINE, storage=(target,))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'cache.json'
            cache = StorageCache(path)
            cache.put(storage_cache_key(machine, target, 'directory'), 'directory', saved_reading(used_bytes=123))
            cache.put(storage_cache_key(machine, target, 'quota'), 'quota', saved_reading(**parse_quota(QUOTA, 'alice')))
            monitor = StorageMonitor([machine], path); monitor.refresh_due()
            row = monitor.snapshot()['cluster'][0]
            self.assertNotIn('directory', row)
            self.assertNotIn('quota', row)
            restarted = StorageMonitor([machine], path)
            self.assertTrue(restarted.snapshot()['cluster'][0]['cached'])
            restarted.refresh_due()
            filesystem.assert_called_once()
            directory.assert_not_called()
            quota.assert_not_called()


    def test_service_loop_never_starts_directory_work(self):
        """The default background service never starts directory scans."""
        stop = threading.Event()
        target = replace(TARGET, directory_usage=True)
        monitor = StorageMonitor([replace(MACHINE, storage=(target,))])
        def collect(*_):
            stop.set()
            return GOOD
        with patch('clusterwatcher.storage.collect_storage', side_effect=collect) as filesystem, \
             patch('clusterwatcher.storage.collect_directory') as directory, \
             patch('clusterwatcher.storage.collect_quota') as quota:
            monitor.run_forever(stop)
        filesystem.assert_called_once()
        directory.assert_not_called()
        quota.assert_not_called()
        self.assertEqual(monitor.snapshot()['cluster'][0]['status'], 'ok')


    def test_quota_capacity_prefers_soft_limit_and_bounds_overuse(self):
        """The sustainable quota, not shared disk capacity, determines headroom."""
        raw = parse_quota(QUOTA, 'alice')
        normal = quota_capacity(raw)
        self.assertEqual(normal['total_bytes'], 100 * 1024)
        self.assertEqual(normal['available_bytes'], 58 * 1024)
        self.assertEqual(normal['used_percent'], 42)
        hard = quota_capacity({**raw, 'soft_limit_bytes': 0})
        self.assertEqual(hard['total_bytes'], 200 * 1024)
        over = quota_capacity({**raw, 'used_bytes': 242 * 1024})
        self.assertEqual(over['used_bytes'], 242 * 1024)
        self.assertEqual(over['available_bytes'], 0)
        self.assertEqual(over['used_percent'], 100)
        with self.assertRaisesRegex(ValueError, 'No finite user quota'):
            quota_capacity({**raw, 'soft_limit_bytes': 0, 'hard_limit_bytes': 0})

    @patch('clusterwatcher.storage.collect_directory')
    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    @patch('clusterwatcher.storage.collect_quota', return_value={**parse_quota(QUOTA, 'alice'), 'error': None})
    def test_quota_is_primary_capacity_and_keeps_cadence_and_cache(self, quota, filesystem, directory):
        """Opt-in quota checks replace df values, persist, and never scan directories."""
        target = replace(TARGET, usage_source='quota', directory_usage=True)
        machine = replace(MACHINE, storage=(target,))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'cache.json'
            # Even a fresh filesystem cache must not stand in for quota data.
            StorageCache(path).put(storage_cache_key(machine, target, 'filesystem'), 'filesystem', saved_reading())
            monitor = StorageMonitor([machine], path)
            self.assertEqual(monitor.snapshot()['cluster'][0]['status'], 'loading')
            with patch('clusterwatcher.storage.time.monotonic', return_value=0):
                monitor.refresh_due()
            row = monitor.snapshot()['cluster'][0]
            self.assertEqual(row['usage_source'], 'quota')
            self.assertEqual(row['available_bytes'], 58 * 1024)
            self.assertEqual(row['total_bytes'], 100 * 1024)
            restarted = StorageMonitor([machine], path)
            self.assertTrue(restarted.snapshot()['cluster'][0]['cached'])
            restarted.refresh_due()
            with patch('clusterwatcher.storage.time.monotonic', return_value=299):
                monitor.refresh_due()
            quota.assert_called_once()
            quota.return_value = {'error': 'Quota unavailable'}
            with patch('clusterwatcher.storage.time.monotonic', return_value=301):
                monitor.refresh_due()
            row = monitor.snapshot()['cluster'][0]
            self.assertEqual(row['available_bytes'], 58 * 1024)
            self.assertEqual(row['error'], 'Quota unavailable')
            self.assertTrue(row['stale'])
            self.assertEqual(quota.call_count, 2)
            filesystem.assert_not_called()
            directory.assert_not_called()

    @patch('clusterwatcher.storage.collect_storage')
    @patch('clusterwatcher.storage.collect_quota')
    def test_quota_errors_or_unlimited_account_do_not_fall_back_to_filesystem(self, quota, filesystem):
        target = replace(TARGET, usage_source='quota')
        for reading in [{'error': 'No matching quota'},
                        {**parse_quota(QUOTA, 'alice'), 'soft_limit_bytes': 0, 'hard_limit_bytes': 0}]:
            quota.return_value = reading
            monitor = StorageMonitor([replace(MACHINE, storage=(target,))])
            monitor.refresh_due()
            row = monitor.snapshot()['cluster'][0]
            self.assertEqual(row['status'], 'error')
            self.assertNotIn('available_bytes', row)
        filesystem.assert_not_called()

    @patch('clusterwatcher.storage.collect_quota')
    def test_legacy_raw_quota_cache_restores_as_capacity(self, quota):
        """Previously supplemental quota caches can safely supply primary capacity."""
        target = replace(TARGET, usage_source='quota')
        machine = replace(MACHINE, storage=(target,))
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'cache.json'
            raw = {**parse_quota(QUOTA, 'alice'), 'status': 'ok',
                   'updated_at': datetime.now(timezone.utc).isoformat()}
            StorageCache(path).put(storage_cache_key(machine, target, 'quota'), 'quota', raw)
            monitor = StorageMonitor([machine], path)
            row = monitor.snapshot()['cluster'][0]
            self.assertEqual(row['available_bytes'], 58 * 1024)
            self.assertEqual(row['used_percent'], 42)
            self.assertTrue(row['cached'])
            monitor.refresh_due()
            quota.assert_not_called()

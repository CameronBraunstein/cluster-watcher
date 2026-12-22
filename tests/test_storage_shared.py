"""Shared storage routing, serial scans, and long-duration configuration tests."""
from dataclasses import replace
from pathlib import Path
import subprocess
import tempfile
import threading
from unittest.mock import patch

from helpers import TimedTestCase
from clusterwatcher.config import load_config
from clusterwatcher.dashboard import StatusStore
from clusterwatcher.models import ClusterStatus
from clusterwatcher.storage import StorageMonitor, collect_directory, parse_filesystem

MACHINES = '''[[machine]]
name="wks"
host=["workstation-one", "workstation-two"]
username="alice"
scheduler="direct"
[[machine]]
name="inf"
host="submit.example"
username="alice"
scheduler="slurm"
'''
ENTRY = '''[[storage]]
cluster=["wks", "inf"]
path="/shared/data"
'''
GOOD = {**parse_filesystem('Filesystem 1024-blocks Used Available Capacity Mounted on\nserver:/shared 1000 600 400 60% /shared\n'), 'error': None}


class SharedStorageTests(TimedTestCase):
    def config(self, text):
        """Load a temporary real TOML document with no remote calls."""
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / 'clusters.toml'; path.write_text(text)
            return load_config(path)

    @patch('clusterwatcher.storage.collect_directory', return_value={'used_bytes': 123, 'error': None})
    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_non_direct_collector_wins_and_checks_once_for_both_dashboards(self, filesystem, directory):
        machines = self.config(MACHINES + ENTRY)
        self.assertIs(machines[0].storage[0], machines[1].storage[0])
        target = machines[0].storage[0]
        self.assertEqual(target.collector, 'inf')
        self.assertEqual(target.clusters, ('wks', 'inf'))
        monitor = StorageMonitor(machines); monitor.refresh_due()
        filesystem.assert_called_once(); directory.assert_called_once()
        self.assertEqual(filesystem.call_args.args[0].name, 'inf')
        self.assertEqual(directory.call_args.args[0].name, 'inf')
        rows = monitor.snapshot()
        self.assertEqual(rows['wks'], rows['inf'])
        self.assertEqual(rows['wks'][0]['collector'], 'inf')
        rows['wks'][0]['directory']['used_bytes'] = -1
        self.assertEqual(rows['inf'][0]['directory']['used_bytes'], 123)
        self.assertEqual(monitor.snapshot()['wks'][0]['directory']['used_bytes'], 123)

    def test_workstations_can_share_home_without_other_inf_storage(self):
        """Storage lists select each visible cluster independently of membership."""
        loaded = self.config(MACHINES + ENTRY.replace('/shared/data', '/home/alice')
                             + ENTRY.replace('["wks", "inf"]', '"inf"'))
        self.assertEqual([s.path for s in loaded[0].storage], ['/home/alice'])
        self.assertEqual([s.path for s in loaded[1].storage], ['/home/alice', '/shared/data'])
        self.assertEqual(loaded[0].storage[0].collector, 'inf')

    def test_same_scheduler_category_uses_array_order_not_machine_order(self):
        for scheduler_a, scheduler_b in [('slurm', 'condor'), ('direct', 'direct'), ('auto', 'slurm')]:
            with self.subTest(schedulers=(scheduler_a, scheduler_b)):
                machines = f'''[[machine]]
name="a"
host="host-a"
username="alice"
scheduler="{scheduler_a}"
[[machine]]
name="b"
host="host-b"
username="bob"
scheduler="{scheduler_b}"
[[storage]]
cluster=["b", "a"]
path="/shared"
'''
                loaded = self.config(machines)
                self.assertEqual(loaded[0].storage[0].collector, 'b')

    def test_invalid_arrays_and_overlapping_definitions_are_rejected(self):
        for cluster in ['[]', '["inf", "missing"]', '["inf", "inf"]', '["inf", 2]', 'true']:
            with self.subTest(cluster=cluster), self.assertRaises(ValueError):
                self.config(MACHINES + ENTRY.replace('["wks", "inf"]', cluster))
        with self.assertRaisesRegex(ValueError, 'duplicate storage path'):
            self.config(MACHINES + ENTRY + ENTRY.replace('["wks", "inf"]', '"inf"'))

    def test_hidden_clusters_are_never_selected_or_published(self):
        text = MACHINES.replace('host=["workstation-one", "workstation-two"]', 'host="workstation-one"').replace('scheduler="slurm"', 'scheduler="slurm"\nhidden=true')
        loaded = self.config(text + ENTRY)
        self.assertEqual([m.name for m in loaded], ['wks'])
        monitor = StorageMonitor(loaded)
        self.assertEqual(list(monitor.snapshot()), ['wks'])

    @patch('clusterwatcher.storage.collect_storage', return_value={'error': 'offline'})
    def test_collector_failure_is_shared_without_duplicate_fallback_checks(self, collect):
        machines = self.config(MACHINES + ENTRY + 'directory_usage=false\n')
        monitor = StorageMonitor(machines); monitor.refresh_due()
        collect.assert_called_once()
        self.assertEqual(monitor.snapshot()['inf'][0]['error'], 'offline')
        self.assertEqual(monitor.snapshot()['wks'][0]['error'], 'offline')

    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_adding_a_viewer_reuses_existing_collector_cache(self, collect):
        single = self.config(MACHINES + ENTRY.replace('["wks", "inf"]', '"inf"') + 'directory_usage=false\n')
        shared = self.config(MACHINES + ENTRY + 'directory_usage=false\n')
        with tempfile.TemporaryDirectory() as root:
            cache = Path(root) / 'cache.json'
            StorageMonitor(single, cache).refresh_due()
            monitor = StorageMonitor(shared, cache)
            self.assertTrue(monitor.snapshot()['wks'][0]['cached'])
            monitor.refresh_due()
            self.assertEqual(collect.call_count, 1)

    @patch('clusterwatcher.storage.run_remote', return_value='1\t.\n')
    def test_hour_scan_budget_preserves_short_connection_timeout(self, remote):
        machine = self.config(MACHINES + ENTRY)[1]
        target = machine.storage[0]
        self.assertEqual(target.directory_refresh_seconds, 43200)
        self.assertEqual(target.directory_timeout_seconds, 3600)
        collect_directory(machine, target)
        self.assertEqual(remote.call_args.args[1], 10)
        self.assertEqual(remote.call_args.kwargs['process_timeout'], 3602)
        self.assertIn('timeout -k 1 3600', remote.call_args.args[2])
        remote.side_effect = subprocess.TimeoutExpired('ssh', 3602)
        self.assertIn('3600 seconds', collect_directory(machine, target)['error'])

    def test_directories_are_serial_per_collector_but_other_clusters_progress(self):
        base = self.config(MACHINES + ENTRY)[1]
        first = replace(base.storage[0], path='/first', clusters=(), collector=None)
        second = replace(first, path='/second')
        other = replace(first, path='/other')
        machines = [replace(base, storage=(first, second)), replace(base, name='other', storage=(other,))]
        entered, release, other_done, second_started = [threading.Event() for _ in range(4)]
        order = []
        def collect(machine, target):
            order.append((machine.name, target.path))
            if target.path == '/first':
                entered.set(); release.wait(2)
            elif target.path == '/second':
                second_started.set()
            else:
                other_done.set()
            return {'used_bytes': 1, 'error': None}
        monitor = StorageMonitor(machines)
        with patch('clusterwatcher.storage.collect_directory', side_effect=collect):
            thread = threading.Thread(target=monitor.refresh_due, args=('directory',)); thread.start()
            try:
                self.assertTrue(entered.wait(1))
                self.assertTrue(other_done.wait(1))
                self.assertFalse(second_started.is_set())
            finally:
                release.set(); thread.join(2)
            self.assertFalse(thread.is_alive())
        self.assertEqual([path for cluster, path in order if cluster == 'inf'], ['/first', '/second'])
        self.assertTrue(second_started.is_set())

    @patch('clusterwatcher.storage.collect_directory', return_value={'used_bytes': 1, 'error': None})
    def test_twelve_hour_directory_cadence(self, collect):
        monitor = StorageMonitor(self.config(MACHINES + ENTRY))
        for now, expected_calls in [(0, 1), (43199, 1), (43200, 2)]:
            with patch('clusterwatcher.storage.time.monotonic', return_value=now):
                monitor.refresh_due('directory')
            self.assertEqual(collect.call_count, expected_calls)

    @patch('clusterwatcher.storage.collect_directory', return_value={'used_bytes': 123, 'error': None})
    @patch('clusterwatcher.storage.collect_storage', return_value=GOOD)
    def test_api_fans_out_one_reading_under_both_clusters(self, filesystem, directory):
        machines = self.config(MACHINES + ENTRY)
        store = StatusStore(machines, 10, True, 15)
        store._statuses = [ClusterStatus(m.name, m.host, m.username, partitions=[]) for m in machines]
        store.storage.refresh_due()
        clusters = {c['name']: c for c in store.snapshot_payload()['clusters']}
        self.assertEqual(clusters['inf']['storage'], clusters['wks']['storage'])
        self.assertEqual(clusters['wks']['storage'][0]['directory']['used_bytes'], 123)
        self.assertEqual(clusters['wks']['storage'][0]['collector'], 'inf')
        filesystem.assert_called_once(); directory.assert_called_once()

#!/usr/bin/env python3
"""Compare identical onefile/onedir builds with interleaved local CLI workloads.

Does not contact clusters or change installed software. Temporary directories
are isolated per run. Timings are warm-cache wall time, not scheduler latency.
"""
import argparse
import json
import os
from pathlib import Path
import platform
import statistics
import subprocess
import tempfile
import threading
import time


def run(executable: Path, arguments: list[str], measure_space: bool = False) -> tuple[float, int]:
    """Measure one successful invocation, optionally sampling extraction storage."""
    with tempfile.TemporaryDirectory(prefix='cw-benchmark-') as scratch:
        peak = [0]
        stop = threading.Event()
        def sample():
            while not stop.is_set():
                size = 0
                for directory, _, files in os.walk(scratch):
                    for name in files:
                        try: size += (Path(directory) / name).stat().st_size
                        except OSError: pass
                peak[0] = max(peak[0], size)
                stop.wait(0.002)
        worker = threading.Thread(target=sample) if measure_space else None
        if worker: worker.start()
        started = time.perf_counter()
        try:
            subprocess.run([str(executable), *arguments], env={**os.environ, 'TMPDIR': scratch},
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, check=True, timeout=30)
        finally:
            elapsed = time.perf_counter() - started
            stop.set()
            if worker: worker.join()
        if list(Path(scratch).glob('_MEI*')):
            raise RuntimeError('Normal command exit left extraction directories behind')
        return elapsed, peak[0]


def main():
    """Write reproducible raw timings and summary statistics as JSON."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('onefile', type=Path)
    parser.add_argument('onedir', type=Path)
    parser.add_argument('--runs', type=int, default=30)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    binaries = {'onefile': args.onefile.resolve(), 'onedir': args.onedir.resolve()}
    workloads = {'version': ['-v'], 'help': ['--help'],
                 'config-list': ['--config', str(root / 'clusters.example.toml'), 'list']}
    report = {'platform': platform.platform(), 'python': platform.python_version(),
              'runs': args.runs, 'cache': 'warm; three warm-ups per workload/build', 'workloads': {}}
    for name, command in workloads.items():
        samples = {kind: [] for kind in binaries}
        for binary in binaries.values():
            for _ in range(3): run(binary, command)
        for index in range(args.runs):
            order = list(binaries) if index % 2 == 0 else list(reversed(binaries))
            for kind in order: samples[kind].append(run(binaries[kind], command)[0] * 1000)
        summary = {kind: {'median_ms': statistics.median(values),
                          'p95_ms': sorted(values)[int(0.95 * (len(values)-1))], 'samples_ms': values}
                   for kind, values in samples.items()}
        summary['speedup'] = summary['onefile']['median_ms'] / summary['onedir']['median_ms']
        report['workloads'][name] = summary
        print(name, {k: round(v['median_ms'], 2) for k,v in summary.items() if isinstance(v,dict)}, flush=True)
    report['sampled_extraction_peak_bytes'] = {kind: run(binary, workloads['version'], True)[1]
                                               for kind,binary in binaries.items()}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2)+'\n')


if __name__ == '__main__':
    main()

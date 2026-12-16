# Standalone packaging benchmark

Measured on 10 December 2026 on Linux x86-64, Python 3.12. Both binaries were
built from the same checkout using PyInstaller 6.22.3 and the same virtualenv.
The build files were on the workstation's NFS workspace; temporary extraction
used its RAM-backed `/tmp`. Results are warm-cache CLI wall-clock latency,
including process startup and normal cleanup. They do not measure SSH, Slurm,
HTCondor, or dashboard refresh latency.

Thirty timed runs per workload and build, after three warm-ups each. Build order
alternated each iteration. All commands completed successfully. Each invocation
used an isolated temporary directory and was checked for leftover `_MEI` folders.
No system caches were dropped, and the workstation was not reserved exclusively
for this test, so these results are indicative rather than universal guarantees.

| Local workload | Single-file median | One-folder median | Speedup |
|---|---:|---:|---:|
| `version` | 257.7 ms | 87.9 ms | 2.93× |
| `help` | 257.1 ms | 90.2 ms | 2.85× |
| `config-list` | 259.4 ms | 89.9 ms | 2.89× |

A separate sampled invocation observed roughly **52.1 MiB** of temporary extracted
files for single-file mode, and **zero** for one-folder mode. Sampling provides a
lower bound on peak extraction size; it is not a measurement of process RSS.
One-folder mode still needs installed library storage and ordinary process RAM.
The median startup saving was about **170 ms per invocation** (roughly **65%**).

## Reproduce

Build both variants from the same checkout and Python environment:

```bash
CLUSTER_WATCHER_BUILD_ONEFILE=1 .build-venv/bin/python -m PyInstaller \
  --noconfirm --clean --distpath build/packaging-benchmark/onefile \
  --workpath build/packaging-benchmark/work-onefile cluster-watcher.spec
.build-venv/bin/python -m PyInstaller --noconfirm --clean \
  --distpath build/packaging-benchmark/onedir \
  --workpath build/packaging-benchmark/work-onedir cluster-watcher.spec
python3 scripts/benchmark-packaging.py \
  build/packaging-benchmark/onefile/cluster-watcher-linux-x86_64 \
  build/packaging-benchmark/onedir/cluster-watcher-linux-x86_64/cluster-watcher-linux-x86_64 \
  --runs 30 --output build/packaging-benchmark/results.json
```

Create `.build-venv` and install the project's `standalone` build dependency if
needed. Substitute platform-qualified artifact names on other systems. The
JSON output contains every raw timing, median, p95 and sampled extraction size.
The archival measurements for this run are in `packaging-benchmark.json`.

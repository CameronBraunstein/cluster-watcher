"""TOML configuration loading and validation."""

from pathlib import Path
from pathlib import PurePosixPath
from dataclasses import replace
import re
import sys
import tomllib

from .compute import parse_gpu_profiles
from .models import DirectHostHardware, Machine, StorageTarget, TunnelProfile
from .platforms import standalone_default_config
from .ssh import parse_control_persist

DEFAULT_CONFIG = standalone_default_config(Path(sys.executable)) if getattr(sys, "frozen", False) else Path("clusters.toml")
DEFAULT_WAIT_THRESHOLD_MINUTES = (5, 30, 60, 120)


def _load_toml(path: Path) -> dict[str, object]:
    """Load a TOML document while presenting configuration-specific errors."""
    try:
        with path.open("rb") as config_file:
            return tomllib.load(config_file)
    except FileNotFoundError as exc:
        raise ValueError(f"configuration file not found: {path}") from exc
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"invalid TOML in {path}: {exc}") from exc


def _parse_host_profiles(data: dict[str, object]) -> dict[str, dict[str, DirectHostHardware]]:
    """Read declared direct-host hardware, keyed by cluster and SSH host."""
    raw_profiles = data.get("host_profile", [])
    if not isinstance(raw_profiles, list):
        raise ValueError("[[host_profile]] must be an array of tables")
    profiles: dict[str, dict[str, DirectHostHardware]] = {}
    for index, raw in enumerate(raw_profiles, start=1):
        if not isinstance(raw, dict):
            raise ValueError(f"host profile #{index} must be a table")
        cluster = raw.get("cluster")
        host = raw.get("host")
        cpu_threads = raw.get("cpu_threads")
        gpu_count = raw.get("gpu_count")
        gpu_model = raw.get("gpu_model")
        if (
            not isinstance(cluster, str) or not cluster.strip()
            or not isinstance(host, str) or not host.strip()
            or set(raw) - {"cluster", "host", "cpu_threads", "gpu_count", "gpu_model"}
            or (cpu_threads is None and gpu_count is None)
            or (cpu_threads is not None and (
                not isinstance(cpu_threads, int) or isinstance(cpu_threads, bool) or cpu_threads < 1
            ))
            or (gpu_count is not None and (
                not isinstance(gpu_count, int) or isinstance(gpu_count, bool) or gpu_count < 0
            ))
            or (gpu_model is not None and (
                not isinstance(gpu_model, str) or not gpu_model.strip() or gpu_count in (None, 0)
            ))
        ):
            raise ValueError(f"host profile #{index} is incomplete or invalid")
        cluster = cluster.strip()
        host = host.strip()
        if host in profiles.setdefault(cluster, {}):
            raise ValueError(f"duplicate host profile for {cluster!r}/{host!r}")
        profiles[cluster][host] = DirectHostHardware(
            host, cpu_threads, gpu_count, gpu_model.strip() if gpu_model is not None else None,
        )
    return profiles


def _parse_tunnels(data: dict[str, object]) -> list[TunnelProfile]:
    """Validate SSH gateways without treating them as schedulable clusters."""
    raw_tunnels = data.get("tunnel", [])
    if not isinstance(raw_tunnels, list):
        raise ValueError("[[tunnel]] must be an array of tables")
    tunnels: list[TunnelProfile] = []
    names: set[str] = set()
    allowed = {"name", "host", "username", "port", "remote_port", "executable", "config_path", "identity_file"}
    for index, raw in enumerate(raw_tunnels, start=1):
        if not isinstance(raw, dict) or set(raw) - allowed:
            raise ValueError(f"tunnel #{index} has unknown fields or is not a TOML table")
        host, username = (raw.get(key) for key in ("host", "username"))
        name = raw.get("name", host)
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", name):
            raise ValueError(f"tunnel #{index} needs a simple name or valid host")
        if name in names:
            raise ValueError(f"duplicate tunnel name {name!r}")
        names.add(name)
        if not isinstance(host, str) or not host.strip() or host.startswith("-") or any(ch.isspace() or ch in "@\x00" for ch in host):
            raise ValueError(f"tunnel {name!r} has an invalid SSH host")
        if not isinstance(username, str) or not re.fullmatch(r"[A-Za-z0-9_.-]+", username):
            raise ValueError(f"tunnel {name!r} has an invalid username")
        port, remote_port = raw.get("port", 22), raw.get("remote_port", 8080)
        if any(isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 65535 for value in (port, remote_port)):
            raise ValueError(f"tunnel {name!r} ports must be between 1 and 65535")
        executable = raw.get("executable")
        if executable is not None and (not isinstance(executable, str) or not executable.strip() or "\x00" in executable):
            raise ValueError(f"tunnel {name!r} has an invalid executable")
        config_path, identity_file = raw.get("config_path"), raw.get("identity_file")
        if config_path is not None and (not isinstance(config_path, str) or not config_path.startswith("/") or "\x00" in config_path):
            raise ValueError(f"tunnel {name!r} config_path must be an absolute remote path")
        if identity_file is not None and (not isinstance(identity_file, str) or not identity_file.strip() or "\x00" in identity_file):
            raise ValueError(f"tunnel {name!r} has an invalid identity_file")
        tunnels.append(TunnelProfile(name, host.strip(), username, port, remote_port,
                                     executable.strip() if executable is not None else None,
                                     config_path, identity_file))
    return tunnels


def load_tunnels(path: Path) -> list[TunnelProfile]:
    """Read the extension's tunnel choices from the selected TOML file."""
    return _parse_tunnels(_load_toml(path))


def _storage_targets(data: dict[str, object], names: set[str], machines: list[Machine]) -> dict[str, tuple[StorageTarget, ...]]:
    """Share storage definitions and choose one visible checking cluster per entry.

    Prefer the first non-direct scheduler in the storage array, otherwise the
    first cluster. Direct-host overrides apply only to that selected collector.
    Hidden machines are neither polled nor given dashboard readings.
    """
    rows = data.get("storage", [])
    if not isinstance(rows, list):
        raise ValueError("[[storage]] must be an array of tables")
    targets: dict[str, list[StorageTarget]] = {}
    visible = {machine.name: machine for machine in machines}
    allowed = {"cluster", "name", "path", "metric", "host", "refresh_seconds", "timeout_seconds",
               "directory_usage", "directory_refresh_seconds", "directory_timeout_seconds", "usage_source"}
    for row in rows:
        if not isinstance(row, dict) or set(row) - allowed:
            raise ValueError("storage entry has unknown fields or is not a table")
        cluster, remote_path = (row.get(key) for key in ("cluster", "path"))
        clusters = [cluster] if isinstance(cluster, str) else cluster
        if (not isinstance(clusters, list) or not clusters
                or any(not isinstance(name, str) or name not in names for name in clusters)):
            raise ValueError("storage cluster must be a configured name or a nonempty array of configured names")
        if len(set(clusters)) != len(clusters):
            raise ValueError("storage cluster array must not repeat a name")
        if (not isinstance(remote_path, str) or not remote_path.startswith("/")
                or any(ord(c) < 32 for c in remote_path)):
            raise ValueError("storage path must be an absolute remote path without control characters")
        remote_path = str(PurePosixPath(remote_path))
        name = row.get("name")
        if name is not None and (not isinstance(name, str) or not name.strip()
                                 or any(ord(c) < 32 for c in name)):
            raise ValueError("storage name must be nonempty text without control characters")
        if row.get("metric", "filesystem") != "filesystem":
            raise ValueError("storage metric currently supports only filesystem (not quotas)")
        host = row.get("host")
        if host is not None and (not isinstance(host, str) or not host.strip()):
            raise ValueError("storage host must name a configured direct SSH member")
        refresh, timeout = row.get("refresh_seconds", 300), row.get("timeout_seconds", 10)
        directory_usage = row.get("directory_usage", "auto")
        if not isinstance(directory_usage, bool) and directory_usage != "auto":
            raise ValueError('storage directory_usage must be true, false, or "auto"')
        usage_source = row.get("usage_source", "directory")
        if usage_source not in ("directory", "quota"):
            raise ValueError('storage usage_source must be "directory" or "quota"')
        directory_refresh = row.get("directory_refresh_seconds", 43200)
        directory_timeout = row.get("directory_timeout_seconds", 3600)
        for key, value, low, high in (("refresh_seconds", refresh, 30, 86400), ("timeout_seconds", timeout, 1, 120),
                                    ("directory_refresh_seconds", directory_refresh, 300, 86400),
                                    ("directory_timeout_seconds", directory_timeout, 1, 3600)):
            if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
                raise ValueError(f"storage {key} must be an integer between {low} and {high}")
        members = [visible[name] for name in clusters if name in visible]
        if not members:
            continue
        collector = next((machine for machine in members if machine.scheduler != "direct"), members[0])
        if host is not None and (collector.scheduler != "direct" or host not in collector.candidate_hosts):
            raise ValueError(f"storage host for {collector.name!r} must be a configured direct SSH member")
        if collector.scheduler == "direct" and len(collector.candidate_hosts) > 1 and host is None:
            raise ValueError(f"storage for direct cluster {collector.name!r} requires host")
        shared = len(members) > 1
        target = StorageTarget(remote_path, "filesystem", host, refresh, timeout,
                               name.strip() if name else None, directory_usage,
                               directory_refresh, directory_timeout, usage_source,
                               tuple(machine.name for machine in members) if shared else (),
                               collector.name if shared else None)
        for member in members:
            entries = targets.setdefault(member.name, [])
            if any((item.host, item.path) == (host, remote_path) for item in entries):
                raise ValueError(f"duplicate storage path {remote_path!r} in cluster {member.name!r}")
            entries.append(target)
    return {cluster: tuple(entries) for cluster, entries in targets.items()}


def load_config(path: Path) -> list[Machine]:
    """Read, validate, and return visible machines from ``clusters.toml``.

    Entries with ``hidden = true`` remain in the configuration but are omitted
    from every caller, preventing authentication, polling, and display.
    """
    data = _load_toml(path)

    tunnels = _parse_tunnels(data)
    raw_machines = data.get("machine", [])
    if not isinstance(raw_machines, list) or (not raw_machines and not tunnels):
        raise ValueError("configuration needs at least one [[machine]] entry")
    host_profiles = _parse_host_profiles(data)
    machines: list[Machine] = []
    names: set[str] = set()
    for index, raw in enumerate(raw_machines, start=1):
        if not isinstance(raw, dict):
            raise ValueError(f"machine #{index} must be a TOML table")
        missing = [key for key in ("name", "username") if not isinstance(raw.get(key), str) or not raw[key].strip()]
        if missing:
            raise ValueError(f"machine #{index} is missing a non-empty: {', '.join(missing)}")
        name = raw["name"].strip()
        if name in names:
            raise ValueError(f"machine names must be unique (duplicate: {name!r})")
        names.add(name)
        if "hosts" in raw:
            raise ValueError(
                f"machine {name!r} uses obsolete hosts; use host = [\"node1\", \"node2\"]"
            )
        raw_host = raw.get("host")
        if isinstance(raw_host, list):
            if (
                not raw_host
                or any(
                    not isinstance(host, str)
                    or not host.strip()
                    or any(character.isspace() for character in host)
                    or "\x00" in host
                    for host in raw_host
                )
            ):
                raise ValueError(f"machine {name!r} host must be a non-empty string or list of host names")
            hosts = tuple(host.strip() for host in raw_host)
            if len(set(hosts)) != len(hosts):
                raise ValueError(f"machine {name!r} host list must not contain duplicates")
        else:
            if not isinstance(raw_host, str) or not raw_host.strip():
                raise ValueError(f"machine {name!r} host must be a non-empty string or list of host names")
            if any(character.isspace() for character in raw_host) or "\x00" in raw_host:
                raise ValueError(f"machine {name!r} has an invalid host")
            hosts = (raw_host.strip(),)
        if "ssh_alias" in raw:
            raise ValueError(f"machine {name!r} uses obsolete ssh_alias; remove it")
        submission_host = raw.get("submission_host")
        if submission_host is not None and (
            not isinstance(submission_host, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", submission_host)
        ):
            raise ValueError(
                f"machine {name!r} submission_host must be a host name or SSH alias without a username"
            )
        hidden = raw.get("hidden", False)
        if not isinstance(hidden, bool):
            raise ValueError(f"machine {name!r} has an invalid hidden value")
        scheduler = raw.get("scheduler", "auto")
        if not isinstance(scheduler, str) or scheduler not in {"auto", "slurm", "condor", "direct"}:
            raise ValueError(f"machine {name!r} scheduler must be auto, slurm, condor, or direct")
        if scheduler == "direct" and submission_host is not None:
            raise ValueError(f"direct cluster {name!r} cannot set submission_host")
        port = raw.get("port", 22)
        if not isinstance(port, int) or not 1 <= port <= 65535:
            raise ValueError(f"machine {name!r} has an invalid port")
        identity_file = raw.get("identity_file")
        if identity_file is not None and (not isinstance(identity_file, str) or not identity_file.strip()):
            raise ValueError(f"machine {name!r} has an invalid identity_file")
        interactive_auth = raw.get("interactive_auth", False)
        if not isinstance(interactive_auth, bool):
            raise ValueError(f"machine {name!r} has an invalid interactive_auth value")
        if scheduler == "direct" and interactive_auth:
            raise ValueError(
                f"direct cluster {name!r} requires SSH keys or an agent; "
                "interactive_auth is not supported for member hosts"
            )
        if "direct_hosts" in raw:
            raise ValueError(f"machine {name!r} uses obsolete direct_hosts; use [[host_profile]] instead")
        declared_hosts = host_profiles.pop(name, {})
        if declared_hosts and scheduler != "direct":
            raise ValueError(f"host profiles for machine {name!r} require scheduler=direct")
        if any(host not in hosts for host in declared_hosts):
            raise ValueError(f"host profiles for machine {name!r} must name configured hosts")
        ignored_hosts = raw.get("ignored_hosts", [])
        if not isinstance(ignored_hosts, list) or any(
            not isinstance(host, str) or host not in hosts for host in ignored_hosts
        ) or len(set(ignored_hosts)) != len(ignored_hosts):
            raise ValueError(f"machine {name!r} ignored_hosts must list unique configured hosts")
        if "ignored_hosts" in raw and scheduler != "direct":
            raise ValueError(f"machine {name!r} ignored_hosts requires scheduler=direct")
        hosts = tuple(host for host in hosts if host not in ignored_hosts)
        if not hosts:
            raise ValueError(f"machine {name!r} ignored_hosts must leave at least one active host")
        direct_hardware = tuple(declared_hosts[host] for host in hosts if host in declared_hosts)
        control_persist = raw.get("control_persist", "8h")
        if not isinstance(control_persist, str) or not control_persist.strip():
            raise ValueError(f"machine {name!r} has an invalid control_persist value")
        try:
            parse_control_persist(control_persist)
        except ValueError as exc:
            raise ValueError(f"machine {name!r} has an invalid control_persist value") from exc
        credential_group = raw.get("credential_group")
        if credential_group is not None and (not isinstance(credential_group, str) or not credential_group.strip()):
            raise ValueError(f"machine {name!r} has an invalid credential_group")
        if credential_group is not None and not interactive_auth:
            raise ValueError(f"machine {name!r} requires interactive_auth=true when credential_group is set")
        password_keyring = raw.get("password_keyring")
        if password_keyring is not None and (
            not isinstance(password_keyring, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", password_keyring)
        ):
            raise ValueError(f"machine {name!r} password_keyring must be a short entry name (letters, digits, dot, dash, underscore)")
        raw_log_roots = raw.get("job_log_roots", [])
        if not isinstance(raw_log_roots, list) or any(
            not isinstance(root, str) or not root.strip() or "\x00" in root or "\n" in root
            or not PurePosixPath(root.strip()).is_absolute()
            for root in raw_log_roots
        ):
            raise ValueError(f"machine {name!r} job_log_roots must be a list of absolute remote paths")
        job_log_roots = tuple(dict.fromkeys(root.rstrip("/") or "/" for root in map(str.strip, raw_log_roots)))
        default_max_time = raw.get("default_partition_max_time_minutes", 1440)
        if not isinstance(default_max_time, int) or isinstance(default_max_time, bool) or default_max_time < 1:
            raise ValueError(
                f"machine {name!r} default_partition_max_time_minutes must be a positive integer"
            )
        raw_max_times = raw.get("partition_max_time_minutes", {})
        if not isinstance(raw_max_times, dict) or any(
            not isinstance(partition, str)
            or not re.fullmatch(r"[A-Za-z0-9_.-]+", partition)
            or not isinstance(minutes, int)
            or isinstance(minutes, bool)
            or minutes < 1
            for partition, minutes in raw_max_times.items()
        ):
            raise ValueError(
                f"machine {name!r} partition_max_time_minutes must map partition names "
                "to positive integer minutes"
            )
        partition_max_times = tuple(sorted(raw_max_times.items()))
        if not hidden:
            machines.append(
                Machine(
                    name=name,
                    host=hosts[0],
                    username=raw["username"].strip(),
                    port=port,
                    identity_file=identity_file,
                    interactive_auth=interactive_auth,
                    control_persist=control_persist.strip(),
                    credential_group=credential_group.strip() if credential_group is not None else None,
                    job_log_roots=job_log_roots,
                    default_partition_max_time_minutes=default_max_time,
                    partition_max_time_minutes=partition_max_times,
                    hosts=hosts if isinstance(raw_host, list) else (),
                    submission_host=submission_host,
                    scheduler=scheduler,
                    direct_hardware=direct_hardware,
                    password_keyring=password_keyring,
                )
            )
    if names.intersection(tunnel.name for tunnel in tunnels):
        raise ValueError("tunnel names must differ from machine names")
    if not machines and not tunnels:
        raise ValueError("configuration needs at least one machine without hidden=true")
    if host_profiles:
        raise ValueError(f"host profiles refer to unknown cluster {next(iter(host_profiles))!r}")
    storage = _storage_targets(data, names, machines)
    machines = [replace(machine, storage=storage.get(machine.name, ())) for machine in machines]
    group_usernames: dict[str, str] = {}
    group_keyrings: dict[str, str] = {}
    for machine in machines:
        if machine.credential_group is None:
            continue
        prior_username = group_usernames.setdefault(machine.credential_group, machine.username)
        if prior_username != machine.username:
            raise ValueError(
                f"credential group {machine.credential_group!r} must use one username "
                f"(found {prior_username!r} and {machine.username!r})"
            )
        if machine.password_keyring is not None:
            prior_reference = group_keyrings.setdefault(machine.credential_group, machine.password_keyring)
            if prior_reference != machine.password_keyring:
                raise ValueError(f"credential group {machine.credential_group!r} must use one password_keyring")
    # Resolve before filtering login targets, so --only inherits the same
    # reference as a whole-group login. Hidden machines do not supply secrets.
    machines = [replace(machine, password_keyring=group_keyrings.get(
        machine.credential_group, machine.password_keyring,
    )) for machine in machines]
    parse_gpu_profiles(data, path, names)
    return machines


def load_wait_threshold_minutes(path: Path) -> tuple[int, ...]:
    """Return strictly increasing pending-job wait buckets from ``[dashboard]``.

    When omitted, the dashboard uses five minutes, 30 minutes, one hour, and
    two hours. Values are positive minute counts and define the upper bound of
    each displayed ``<`` bucket.
    """
    dashboard = _load_toml(path).get("dashboard", {})
    if not isinstance(dashboard, dict):
        raise ValueError("[dashboard] must be a TOML table")
    raw_thresholds = dashboard.get("wait_threshold_minutes", list(DEFAULT_WAIT_THRESHOLD_MINUTES))
    if not isinstance(raw_thresholds, list) or not raw_thresholds:
        raise ValueError("dashboard.wait_threshold_minutes must be a non-empty list of minutes")
    if any(not isinstance(value, int) or isinstance(value, bool) or value < 1 for value in raw_thresholds):
        raise ValueError("dashboard.wait_threshold_minutes must contain positive integers")
    thresholds = tuple(raw_thresholds)
    if any(left >= right for left, right in zip(thresholds, thresholds[1:])):
        raise ValueError("dashboard.wait_threshold_minutes must be strictly increasing")
    return thresholds

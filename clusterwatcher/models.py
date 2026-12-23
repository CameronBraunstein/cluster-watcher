"""Shared data structures for configuration and collected cluster status."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from typing import Literal


@dataclass(frozen=True)
class DirectHostHardware:
    """Declared hardware on an unmanaged SSH host, not available capacity."""

    host: str
    cpu_threads: int | None = None
    gpu_count: int | None = None
    gpu_model: str | None = None


@dataclass(frozen=True)
class TunnelProfile:
    """One SSH gateway to a loopback Cluster Watcher service on another host.

    An omitted executable lets the extension search standard remote install
    locations and then the remote SSH shell's ``PATH``.
    """

    name: str
    host: str
    username: str
    port: int = 22
    remote_port: int = 8080
    executable: str | None = None
    config_path: str | None = None
    identity_file: str | None = None


@dataclass(frozen=True)
class StorageTarget:
    """One remote filesystem to monitor independently of scheduler polling."""

    path: str
    metric: str = "filesystem"
    host: str | None = None
    refresh_seconds: int = 300
    timeout_seconds: int = 10
    name: str | None = None
    # Legacy scan fields: directory traversal is disabled for dashboard monitoring.
    directory_usage: bool | Literal["auto"] = False
    directory_refresh_seconds: int = 43200
    directory_timeout_seconds: int = 3600
    usage_source: Literal["directory", "quota"] = "directory"
    clusters: tuple[str, ...] = ()
    collector: str | None = None


@dataclass(frozen=True)
class Machine:
    """Connection settings for one scheduler or direct SSH cluster.

    ``host``/``hosts`` are login endpoints. ``submission_host``, when set, is
    reached by an SSH client running on the authenticated login node. For
    ``scheduler='direct'``, ``hosts`` are independent job hosts rather than
    failover login endpoints.
    """

    name: str
    host: str
    username: str
    port: int = 22
    identity_file: str | None = None
    interactive_auth: bool = False
    control_persist: str = "8h"
    credential_group: str | None = None
    job_log_roots: tuple[str, ...] = ()
    default_partition_max_time_minutes: int = 1440
    partition_max_time_minutes: tuple[tuple[str, int], ...] = ()
    hosts: tuple[str, ...] = ()
    submission_host: str | None = None
    scheduler: str = "auto"
    direct_hardware: tuple[DirectHostHardware, ...] = ()
    storage: tuple[StorageTarget, ...] = ()
    password_keyring: str | None = None

    @property
    def candidate_hosts(self) -> tuple[str, ...]:
        """Return configured SSH endpoints: direct members or login failover hosts."""
        return self.hosts or (self.host,)

    def for_host(self, host: str) -> Machine:
        """Return an endpoint-specific copy that cannot fail over implicitly.

        Endpoint copies are used for interactive shells and arbitrary remote
        commands, where retrying on another node could execute user code twice.
        """
        return replace(self, host=host, hosts=())

    def max_time_minutes(self, partition: str) -> int:
        """Return the configured maximum runtime for a Slurm partition."""
        return dict(self.partition_max_time_minutes).get(
            partition,
            self.default_partition_max_time_minutes,
        )


@dataclass(frozen=True)
class RemoteCommandResult:
    """Bounded output and process metadata from one remote SSH command."""

    returncode: int
    stdout: str
    stderr: str
    stdout_truncated: bool
    stderr_truncated: bool
    timed_out: bool
    duration_seconds: float


@dataclass
class AccountingSnapshot:
    """Recent ``sacct`` records fetched during a status refresh.

    ``fingerprint`` is the checksum of the user's queued job IDs and states
    when the records were fetched; while it is unchanged the records are reused
    instead of querying accounting again.
    """

    records: list[dict[str, object]]
    fingerprint: str
    since: str
    fetched_at: str
    fetched_monotonic: float = field(default=0.0, compare=False)


@dataclass
class ClusterStatus:
    name: str
    host: str
    username: str
    partitions: list[dict[str, object]] | None = None
    nodes: list[dict[str, object]] | None = None
    partition_compute: list[dict[str, object]] | None = None
    wait_estimates: dict[str, list[dict[str, object]]] | None = None
    wait_estimates_updated_at: str | None = None
    user_jobs: list[dict[str, object]] | None = None
    scheduling: dict[str, object] | None = None
    fair_share: dict[str, object] | None = None
    fair_share_updated_at: str | None = None
    # Internal, mostly static association/partition access data. Collected once
    # per successful service connection and omitted from public API payloads.
    fair_share_rules: dict[str, object] | None = None
    fair_share_rules_collected_at: str | None = None
    jobs: dict[str, int] | None = None
    resource_error: str | None = None
    error: str | None = None
    # Last complete status refresh; retained when a later attempt fails.
    last_success_at: str | None = None
    # First failed refresh in the current uninterrupted failure period.
    error_since: str | None = None
    # When partitions/nodes were last collected; they refresh less often than jobs.
    capacity_updated_at: str | None = None
    # Checksum of the user's queued job IDs and states (see slurm.accounting_gate_command).
    user_jobs_fingerprint: str | None = None
    # Server-internal; removed from API payloads.
    accounting: AccountingSnapshot | None = None
    # The machine needs an interactive login (password/OTP) and has no open SSH
    # session; set by the service when collection fails (``cluster-watcher login``).
    login_required: bool = False
    # Logical routing metadata. ``host`` remains the physical node used by the
    # most recent successful operation for backwards-compatible clients.
    hosts: tuple[str, ...] = ()
    # Slurm commands run here when the login endpoint is only a gateway.
    submission_host: str | None = None
    scheduler: str = "slurm"
    condor_priority: list[dict[str, object]] | None = None
    direct_hardware: tuple[DirectHostHardware, ...] = ()
    # Independent member failures; other direct hosts may still be reachable.
    direct_host_errors: dict[str, str] = field(default_factory=dict)

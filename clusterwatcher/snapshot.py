"""Stable, versioned JSON snapshots for automated cluster selection."""

from __future__ import annotations

from collections import Counter
from dataclasses import replace
from datetime import datetime
from typing import Any

from .compute import GPUProfile, profile_for
from .config import DEFAULT_WAIT_THRESHOLD_MINUTES
from .fair_share import partition_associations
from .jobs import has_failed_dependency, is_held_job, waits_for_dependency
from .models import ClusterStatus
from .wait_probes import WAIT_PROBE_REFRESH_SECONDS, classify_wait_error


SNAPSHOT_SCHEMA_VERSION = "1.0"
"""Current public snapshot schema; incompatible changes require a new API version."""

_PENDING_JOB_STATES = {
    "PENDING", "CONFIGURING", "REQUEUED", "REQUEUE_FED", "REQUEUE_HOLD", "RESV_DEL_HOLD",
    "RESIZING", "SIGNALING", "STAGE_OUT", "SUSPENDED",
}


def active_job_counts(status: ClusterStatus) -> dict[str, int]:
    """Count active jobs, separating satisfiable and failed dependencies."""
    jobs = status.user_jobs or []
    states = [str(job.get("state", "")).upper() for job in jobs]
    return {
        "running": sum(state == "RUNNING" for state in states),
        "pending": sum(state in _PENDING_JOB_STATES and not is_held_job(job) and not has_failed_dependency(job)
                       and not waits_for_dependency(job)
                       for state, job in zip(states, jobs)),
        "depending": sum(state in _PENDING_JOB_STATES and not is_held_job(job) and not has_failed_dependency(job)
                         and waits_for_dependency(job)
                         for state, job in zip(states, jobs)),
        "held": sum(is_held_job(job) for job in jobs),
        "failed_dependency": sum(state in _PENDING_JOB_STATES and not is_held_job(job) and has_failed_dependency(job)
                                 for state, job in zip(states, jobs)),
    }


def active_gpu_hours(status: ClusterStatus) -> dict[str, float | None]:
    """Estimate remaining running and requested queued GPU hours by state.

    Unknown GPU counts or time limits make that group's estimate unavailable;
    reporting a partial sum would understate the requested resources.
    """
    groups: dict[str, list[dict[str, object]]] = {"running": [], "pending": [], "depending": []}
    for job in status.user_jobs or []:
        state = str(job.get("state", "")).upper()
        if state == "RUNNING":
            groups["running"].append(job)
        elif state in _PENDING_JOB_STATES and not is_held_job(job) and not has_failed_dependency(job):
            groups["depending" if waits_for_dependency(job) else "pending"].append(job)
    accounting_totals = {
        str(record.get("job_id")): int(record["gpus"])
        for record in (status.accounting.records if status.accounting else [])
        if int(record.get("gpus") or 0) > 0 and str(record.get("state", "")).upper() == "RUNNING"
    }
    result: dict[str, float | None] = {}
    for group, jobs in groups.items():
        hours = 0.0
        for job in jobs:
            gpu_per_node = job.get("gpus")
            nodes = job.get("node_count")
            seconds = job.get("time_left_seconds" if group == "running" else "time_limit_seconds")
            allocated_total = accounting_totals.get(str(job.get("id"))) if group == "running" else None
            if ((gpu_per_node is None or nodes is None) and allocated_total is None) or seconds is None:
                hours = None
                break
            gpu_total = allocated_total if allocated_total is not None else max(0, int(gpu_per_node)) * max(1, int(nodes))
            hours += gpu_total * max(0, int(seconds)) / 3600
        result[group] = None if hours is None else round(hours, 2)
    return result


def _partitions(node: dict[str, object]) -> list[str]:
    """Return normalized partition names assigned to a Slurm node."""
    return [
        name.rstrip("*")
        for name in str(node.get("partitions", "")).split(",")
        if name and name != "(null)"
    ]


def partition_job_summary(status: ClusterStatus, name: str) -> dict[str, object]:
    """Summarize personal jobs explicitly reporting this partition or host.

    A queued Slurm job can request several comma-separated partitions; it
    appears in each requested partition, but once in the cluster total. Do
    not infer submission partitions from overlapping node or GPU membership.
    """
    jobs = [job for job in status.user_jobs or [] if name in {
        value.strip().rstrip("*") for value in str(job.get("partition", "")).split(",")
    }]
    scoped = replace(status, user_jobs=jobs)
    return {"user_jobs": active_job_counts(scoped), "user_gpu_hours": active_gpu_hours(scoped)}


def _resource(resource: object) -> dict[str, int]:
    """Normalize an internal CPU/GPU resource mapping to integer counters."""
    if not isinstance(resource, dict):
        return {"total": 0, "allocated": 0, "idle": 0}
    return {
        "total": int(resource.get("total", 0)),
        "allocated": int(resource.get("allocated", 0)),
        "idle": int(resource.get("idle", 0)),
    }


def _node_is_schedulable(state: object) -> bool:
    """Return whether Slurm's node state permits new work in principle."""
    value = str(state).lower()
    unavailable_markers = ("drain", "down", "fail", "maint", "reboot", "power", "reserved", "no_resp")
    return value.startswith(("idle", "mixed")) and not any(marker in value for marker in unavailable_markers)


def _profile_dict(profile: GPUProfile | None) -> dict[str, object]:
    """Serialize catalogued GPU specifications without internal match aliases."""
    return {
        "catalogued": profile is not None,
        "name": profile.name if profile else None,
        "vram_gb": profile.vram_gb if profile else None,
        "fp16_bf16_tensor_tflops": profile.fp16_bf16_tensor_tflops if profile else None,
    }


def _node_gpu_types(cluster: str, partition: str, node: dict[str, object]) -> list[dict[str, object]]:
    """Resolve a node's Slurm GPU types to cluster-scoped hardware profiles."""
    gpu = node.get("gpu")
    resource = _resource(gpu)
    raw_types = gpu.get("types", {}) if isinstance(gpu, dict) else {}
    raw_types = raw_types if isinstance(raw_types, dict) else {}
    memory = gpu.get("memory_gb", {}) if isinstance(gpu, dict) else {}
    fallback = profile_for(cluster, [str(node.get("name", "")), partition, *(str(value) for value in raw_types)])
    records: list[dict[str, object]] = []
    for raw_type, count in raw_types.items():
        profile = profile_for(cluster, [str(raw_type)]) or fallback
        details = _profile_dict(profile)
        if profile is None and isinstance(memory, dict):
            details["name"] = str(raw_type) if raw_type != "generic" else None
            details["vram_gb"] = memory.get(raw_type)
        records.append({"slurm_type": str(raw_type), "count": int(count), **details})
    typed_total = sum(int(record["count"]) for record in records)
    if resource["total"] > typed_total:
        profile = profile_for(cluster, [str(node.get("name", "")), partition]) or fallback
        records.append({"slurm_type": "generic", "count": resource["total"] - typed_total, **_profile_dict(profile)})
    return records


def _wait_seconds(start_time: object, generated_at: str | None) -> int | None:
    """Convert a Slurm start timestamp into a non-negative wait duration."""
    if not isinstance(start_time, str) or not generated_at:
        return None
    try:
        start = datetime.fromisoformat(start_time)
        generated = datetime.fromisoformat(generated_at)
    except ValueError:
        return None
    if start.tzinfo is None:
        generated = generated.astimezone().replace(tzinfo=None) if generated.tzinfo else generated
    elif generated.tzinfo is None:
        generated = generated.astimezone(start.tzinfo)
    else:
        generated = generated.astimezone(start.tzinfo)
    return max(0, round((start - generated).total_seconds()))


def _wait_estimates(status: ClusterStatus, partition: str, generated_at: str | None) -> list[dict[str, object]]:
    """Normalize hypothetical job probes for one partition."""
    raw_estimates = (status.wait_estimates or {}).get(partition, [])
    return [
        {
            "gpus": int(estimate.get("gpus", 0)),
            "nodes": int(estimate.get("nodes", 1)),
            "memory_mb": int(estimate.get("memory_mb", 0)),
            "walltime_seconds": int(
                estimate.get(
                    "walltime_minutes",
                    float(estimate.get("walltime_hours", 0)) * 60,
                )
            ) * 60,
            "expected_start_at": estimate.get("start_time"),
            "estimated_wait_seconds": _wait_seconds(estimate.get("start_time"), generated_at),
            "error": estimate.get("error"),
            "capacity_state": estimate.get("capacity_state"),
            # Additive: denied | minimum | limit | unavailable | timeout | budget | error.
            "error_kind": estimate.get("error_kind") or classify_wait_error(estimate.get("error")),
        }
        for estimate in raw_estimates
    ]


def _model_summaries(cluster: str, partition: str, nodes: list[dict[str, object]], partition_available: bool | None) -> list[dict[str, object]]:
    """Aggregate GPU inventory and availability by resolved hardware model."""
    models: dict[tuple[object, ...], dict[str, Any]] = {}
    for node in nodes:
        types = _node_gpu_types(cluster, partition, node)
        gpu = _resource(node.get("gpu"))
        schedulable = _node_is_schedulable(node.get("state")) and partition_available is not False
        availability_known = len(types) == 1 or gpu["allocated"] == 0 or gpu["idle"] == 0
        for gpu_type in types:
            key = (
                gpu_type["name"] or gpu_type["slurm_type"],
                gpu_type["vram_gb"],
                gpu_type["fp16_bf16_tensor_tflops"],
            )
            model = models.setdefault(
                key,
                {
                    "name": gpu_type["name"] or gpu_type["slurm_type"],
                    "slurm_types": set(),
                    "catalogued": gpu_type["catalogued"],
                    "vram_gb": gpu_type["vram_gb"],
                    "fp16_bf16_tensor_tflops": gpu_type["fp16_bf16_tensor_tflops"],
                    "gpus": {"total": 0, "allocated": 0, "idle": 0, "schedulable_idle": 0},
                    "availability_known": True,
                },
            )
            count = int(gpu_type["count"])
            model["slurm_types"].add(gpu_type["slurm_type"])
            model["gpus"]["total"] += count
            if not availability_known:
                model["availability_known"] = False
            elif len(types) == 1:
                model["gpus"]["allocated"] += gpu["allocated"]
                model["gpus"]["idle"] += gpu["idle"]
                model["gpus"]["schedulable_idle"] += gpu["idle"] if schedulable else 0
            elif gpu["allocated"] == 0:
                model["gpus"]["idle"] += count
                model["gpus"]["schedulable_idle"] += count if schedulable else 0
            else:
                model["gpus"]["allocated"] += count

    result: list[dict[str, object]] = []
    for model in models.values():
        model["slurm_types"] = sorted(model["slurm_types"])
        if not model.pop("availability_known"):
            model["gpus"]["allocated"] = None
            model["gpus"]["idle"] = None
            model["gpus"]["schedulable_idle"] = None
        result.append(model)
    return sorted(result, key=lambda item: (-(item["vram_gb"] or 0), str(item["name"])))


def _node_snapshot(cluster: str, partition: str, node: dict[str, object], partition_available: bool | None) -> dict[str, object]:
    """Serialize one node with current resources and resolved GPU specifications."""
    cpu = _resource(node.get("cpu"))
    gpu = _resource(node.get("gpu"))
    schedulable = _node_is_schedulable(node.get("state")) and partition_available is not False
    schedulable_idle = gpu["idle"] if schedulable else 0
    mine = node.get("my_usage") or {}
    my_cpu = min(max(0, int(mine.get("cpus", 0)), int(mine.get("cpus_confirmed", 0))), cpu["total"], cpu["allocated"])
    my_gpu = min(max(0, int(mine.get("gpus", 0))), gpu["total"], gpu["allocated"])
    used = my_cpu > 0 or my_gpu > 0
    confirmed_cpu = min(my_cpu, max(0, int(mine.get("cpus_confirmed", my_cpu))))
    full = used and confirmed_cpu == cpu["total"] and my_gpu == gpu["total"]
    return {
        "name": str(node.get("name", "")),
        "state": str(node.get("state", "unknown")),
        "cpus": cpu,
        # Ownership refers to reported CPU/GPU allocation, not utilization or
        # proof of exclusive access to memory and other resources.
        "user_usage": {"cpus": my_cpu, "gpus": my_gpu,
                       "node": "full" if full else "partial" if used else None},
        "gpus": {
            **gpu,
            "schedulable_idle": schedulable_idle,
            "unavailable_idle": max(0, gpu["idle"] - schedulable_idle),
            "types": _node_gpu_types(cluster, partition, node),
        },
        "next_resource_release_at": node.get("next_release"),
    }


def _partition_snapshot(
    status: ClusterStatus,
    name: str,
    generated_at: str | None,
    *,
    include_nodes: bool,
) -> dict[str, object]:
    """Build a routing snapshot for one Slurm partition.

    Compact consumers can omit the expensive per-node array while retaining
    all aggregate resource and state counters needed for availability views.
    """
    nodes = [node for node in (status.nodes or []) if name in _partitions(node)]
    compute = next((item for item in (status.partition_compute or []) if item.get("name") == name), {})
    slurm_rows = [row for row in (status.partitions or []) if row.get("partition") == name]
    availability_values = [str(row.get("available", "")).lower() for row in slurm_rows if row.get("available")]
    partition_available = any(value == "up" for value in availability_values) if availability_values else None
    node_details = [_node_snapshot(status.name, name, node, partition_available) for node in nodes]
    gpu_total = sum(int(node["gpus"]["total"]) for node in node_details)
    gpu_allocated = sum(int(node["gpus"]["allocated"]) for node in node_details)
    gpu_idle = sum(int(node["gpus"]["idle"]) for node in node_details)
    schedulable_idle = sum(int(node["gpus"]["schedulable_idle"]) for node in node_details)
    priority_row = next(
        (row for row in slurm_rows if row.get("priority_job_factor") is not None),
        {},
    )
    unavailable_by_state = Counter()
    for node in node_details:
        unavailable = int(node["gpus"]["unavailable_idle"])
        if unavailable:
            unavailable_by_state[str(node["state"])] += unavailable
    result = {
        "name": name,
        **partition_job_summary(status, name),
        "fair_share": partition_associations(status.fair_share, name),
        "rank": compute.get("rank"),
        "aggregate": bool(compute.get("aggregate", False)),
        "available": partition_available,
        "priority_job_factor": priority_row.get("priority_job_factor"),
        "priority_tier": priority_row.get("priority_tier"),
        "reported_nodes": sum(int(row["nodes"]) for row in slurm_rows if str(row.get("nodes", "")).isdigit()),
        "node_states": dict(sorted(Counter(str(node["state"]) for node in node_details).items())),
        # Compact clients need the state of owned nodes to exclude blue
        # allocations from each category in the red segment's tooltip.
        "user_node_states": dict(sorted(Counter(
            str(node["state"]) for node in node_details if node["user_usage"]["node"]
        ).items())),
        "user_nodes": {
            "full": sum(node["user_usage"]["node"] == "full" for node in node_details),
            "partial": sum(node["user_usage"]["node"] == "partial" for node in node_details),
        },
        "cpus": {
            key: sum(int(node["cpus"][key]) for node in node_details)
            for key in ("total", "allocated", "idle")
        },
        "gpus": {
            "total": gpu_total,
            "allocated_to_user": sum(node["user_usage"]["gpus"] for node in node_details),
            "allocated": gpu_allocated,
            "idle": gpu_idle,
            "schedulable_idle": schedulable_idle,
            "unavailable_idle": max(0, gpu_idle - schedulable_idle),
            "unavailable_by_state": dict(sorted(unavailable_by_state.items())),
            "max_per_node": max((int(node["gpus"]["total"]) for node in node_details), default=0),
            "models": _model_summaries(status.name, name, nodes, partition_available),
        },
        "wait_estimates": _wait_estimates(status, name, generated_at),
    }
    if include_nodes:
        result["nodes"] = sorted(node_details, key=lambda node: str(node["name"]))
    return result


def _partition_names(status: ClusterStatus) -> list[str]:
    """Return every known partition, preserving compute rank where available."""
    ordered: list[str] = []
    for compute in status.partition_compute or []:
        name = str(compute.get("name", ""))
        if name and name not in ordered:
            ordered.append(name)
    remaining = {
        str(row.get("partition", ""))
        for row in status.partitions or []
        if row.get("partition")
    }
    for node in status.nodes or []:
        remaining.update(_partitions(node))
    ordered.extend(sorted(remaining - set(ordered)))
    return ordered


def _cluster_resources(status: ClusterStatus) -> dict[str, object]:
    """Summarize unique cluster nodes without double-counting partitions."""
    nodes = status.nodes or []
    gpu_resources = [_resource(node.get("gpu")) for node in nodes]
    cpu_resources = [_resource(node.get("cpu")) for node in nodes]
    partition_availability = {
        str(row.get("partition")): str(row.get("available", "")).lower() == "up"
        for row in status.partitions or []
        if row.get("partition") and row.get("available")
    }
    schedulable_idle = sum(
        gpu["idle"]
        for node, gpu in zip(nodes, gpu_resources)
        if _node_is_schedulable(node.get("state"))
        and any(partition_availability.get(name, True) for name in _partitions(node))
    )
    return {
        "nodes": len(nodes),
        "cpus": {key: sum(cpu[key] for cpu in cpu_resources) for key in ("total", "allocated", "idle")},
        "gpus": {
            "total": sum(gpu["total"] for gpu in gpu_resources),
            "allocated": sum(gpu["allocated"] for gpu in gpu_resources),
            "idle": sum(gpu["idle"] for gpu in gpu_resources),
            "schedulable_idle": schedulable_idle,
            "unavailable_idle": sum(gpu["idle"] for gpu in gpu_resources) - schedulable_idle,
        },
    }


def _direct_members(status: ClusterStatus) -> list[dict[str, object]]:
    """Summarize tmux jobs and declared hardware without claiming free capacity."""
    hardware = {item.host: item for item in status.direct_hardware}

    def declared_hardware(host: str) -> dict[str, object] | None:
        """Attach optional per-device specs from this cluster's GPU catalog."""
        item = hardware.get(host)
        if item is None:
            return None
        profile = profile_for(status.name, [item.gpu_model]) if item.gpu_model else None
        return {
            "cpu_threads": item.cpu_threads,
            "gpu_count": item.gpu_count,
            "gpu_model": item.gpu_model,
            "gpu_profile": _profile_dict(profile) if profile else None,
        }

    return [
        {
            "name": host,
            **partition_job_summary(status, host),
            "reachable": host not in status.direct_host_errors,
            "error": status.direct_host_errors.get(host),
            "running": sum(job.get("state") == "RUNNING" and job.get("partition") == host
                           for job in status.user_jobs or []),
            "completed": sum(job.get("state") == "COMPLETED" and job.get("partition") == host
                             for job in status.user_jobs or []),
            "hardware": declared_hardware(host),
        }
        for host in status.hosts or (status.host,)
    ]


def build_snapshot(
    statuses: list[ClusterStatus], generated_at: str | None, refresh_seconds: int,
    wait_threshold_minutes: tuple[int, ...] = DEFAULT_WAIT_THRESHOLD_MINUTES,
    *,
    include_nodes: bool = True,
    storage: dict[str, list[dict[str, object]]] | None = None,
) -> dict[str, object]:
    """Build the public API document, including configured launch-wait buckets.

    ``include_nodes=False`` creates the compact representation used by summary
    clients such as the VS Code sidebar. Aggregate CPU/GPU/model/state data is
    identical to the full routing document.
    """
    clusters: list[dict[str, object]] = []
    for status in statuses:
        collecting = (
            status.capacity_updated_at is None and status.error is None
            and status.partitions is None and status.nodes is None
        )
        clusters.append(
            {
                "name": status.name,
                "scheduler": status.scheduler,
                "host": status.host,
                "submission_host": status.submission_host,
                "hosts": list(status.hosts or (status.host,)),
                "direct_members": _direct_members(status) if status.scheduler == "direct" else [],
                "storage": (storage or {}).get(status.name, []),
                "reachable": status.error is None,
                "collecting": collecting,
                # Additive field: the session needs ``cluster-watcher login NAME``.
                "login_required": status.login_required,
                "resource_data_complete": not collecting and status.error is None and status.resource_error is None,
                "error": status.error,
                "resource_error": status.resource_error,
                "last_success_at": status.last_success_at,
                "error_since": status.error_since,
                "wait_estimates_updated_at": status.wait_estimates_updated_at,
                "scheduling": status.scheduling or {},
                "user_jobs": active_job_counts(status),
                "user_gpu_hours": active_gpu_hours(status),
                "fair_share": status.fair_share,
                "condor_priority": status.condor_priority,
                "fair_share_updated_at": status.fair_share_updated_at,
                "resources": _cluster_resources(status),
                "partitions": [
                    _partition_snapshot(
                        status, name, generated_at, include_nodes=include_nodes,
                    )
                    for name in _partition_names(status)
                ],
            }
        )
    return {
        "schema_version": SNAPSHOT_SCHEMA_VERSION,
        "generated_at": generated_at,
        "status_refresh_seconds": refresh_seconds,
        "wait_probe_refresh_seconds": WAIT_PROBE_REFRESH_SECONDS,
        "wait_threshold_minutes": list(wait_threshold_minutes),
        "clusters": clusters,
    }

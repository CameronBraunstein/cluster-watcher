"""Fast, explicitly scoped user accounting via the Linux quota utility.

This reports a user's allocations across one filesystem, never the size of an
arbitrary directory. Only an exact match to df's source device is accepted.
"""

import re
import shlex
import subprocess

from .models import Machine, StorageTarget
from .ssh import run_remote

_DEVICE = "CLUSTER_WATCHER_QUOTA_FILESYSTEM"
_ROWS = "CLUSTER_WATCHER_QUOTA_ROWS"


def quota_command(machine: Machine, target: StorageTarget) -> str:
    """Use raw KiB and raw grace fields, bounding both df and quota remotely."""
    script = (
        f"printf '%s\\n' '{_DEVICE}'; df --output=source -- {shlex.quote(target.path)} || exit 1; "
        f"printf '%s\\n' '{_ROWS}'; quota -w -v -p -u -- {shlex.quote(machine.username)} 2>&1; "
        # Nonzero quota exits can mean over-limit; accept only a complete matching row.
        "result=$?; printf '\\nCLUSTER_WATCHER_QUOTA_EXIT:%s\\n' \"$result\""
    )
    return (
        "LC_ALL=C; export LC_ALL; if command -v timeout >/dev/null 2>&1; then "
        f"timeout -k 1 {target.timeout_seconds} sh -c {shlex.quote(script)}; "
        "else printf '%s\\n' 'Quota checks require remote timeout' >&2; exit 1; fi"
    )


def parse_quota(output: str, username: str) -> dict[str, object]:
    """Parse one exact filesystem's numeric block accounting, including overuse."""
    if output.count(_DEVICE) != 1 or output.count(_ROWS) != 1:
        raise ValueError("Quota check returned an unrecognized reading")
    device_section, rows = output.split(_DEVICE, 1)[1].split(_ROWS, 1)
    device_lines = [line.strip() for line in device_section.splitlines() if line.strip()]
    if len(device_lines) != 2 or device_lines[0] != "Filesystem":
        raise ValueError("Quota check could not identify the path's filesystem")
    device = device_lines[1]
    # -w prevents wraps, -p always includes the numeric grace columns.
    pattern = r"^\s*" + re.escape(device) + r"\s+" + r"\s+".join([r"(\d+)\*?"] * 8) + r"\s*$"
    matches = re.findall(pattern, rows, re.MULTILINE)
    if len(matches) != 1:
        raise ValueError(f"No unambiguous user quota reading for filesystem {device}")
    used, soft, hard, *_ = map(int, matches[0])
    return {"scope": "user_filesystem", "username": username, "filesystem": device,
            "used_bytes": used * 1024, "soft_limit_bytes": soft * 1024,
            "hard_limit_bytes": hard * 1024}


def collect_quota(machine: Machine, target: StorageTarget) -> dict[str, object]:
    """Query quota without authentication prompts or fallback to a recursive scan."""
    endpoint = machine.for_host(target.host) if target.host else machine
    try:
        output = run_remote(endpoint, target.timeout_seconds, quota_command(machine, target),
                            process_timeout=target.timeout_seconds + 2, failover=False)
        return {**parse_quota(output, machine.username), "error": None}
    except subprocess.TimeoutExpired:
        return {"error": f"Quota check timed out after {target.timeout_seconds} seconds"}
    except (OSError, RuntimeError, ValueError) as exc:
        return {"error": str(exc).strip()[:500] or "Quota check failed"}


def quota_capacity(reading: dict) -> dict:
    """Map user accounting onto the dashboard's capacity fields.

    Prefer the soft limit: space permitted temporarily during a grace period
    is not sustainable headroom. Use the hard limit only without a soft limit.
    Over-limit usage remains exact, with zero available and a full circle.
    Missing limits must not masquerade as free space on the shared filesystem.
    """
    if reading.get("error"):
        return reading
    total = reading["soft_limit_bytes"] or reading["hard_limit_bytes"]
    if total <= 0:
        raise ValueError("No finite user quota limit is reported for this filesystem")
    used = reading["used_bytes"]
    return {**reading, "total_bytes": total, "available_bytes": max(0, total - used),
            "used_percent": round(min(100, 100 * used / total), 2)}

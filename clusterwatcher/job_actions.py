"""User-scoped scheduler mutations, with fresh checks before stopping a job."""

import json
import re
import shlex

from .models import Machine
from .ssh import run_remote


def hold_job(machine: Machine, scheduler: str, job_id: str, timeout: int, *, stop_running: bool) -> None:
    """Request a hold on one owned job, optionally stopping its execution.

    A queued-job request must never silently become permission to stop a job
    that started since the dashboard refreshed. Read ownership/state afresh,
    and constrain HTCondor's mutation by state as well. Slurm's ordinary hold
    cannot stop a newly running job. Mutations never fail over to another host.
    """
    if type(stop_running) is not bool:
        raise ValueError("stop_running must be a boolean")
    if scheduler == "slurm":
        if not re.fullmatch(r"\d+(?:_\d+)?", job_id):
            raise ValueError("expected one numeric Slurm job or array-task ID")
        output = run_remote(
            machine, timeout,
            f"squeue --noheader --array --jobs={shlex.quote(job_id)} "
            f"--user={shlex.quote(machine.username)} --format='%i|%u|%T'",
            failover=False,
        )
        rows = [line.strip().split("|") for line in output.splitlines() if line.strip()]
        if len(rows) != 1 or len(rows[0]) != 3 or rows[0][:2] != [job_id, machine.username]:
            raise ValueError("Slurm job is absent, ambiguous, or does not belong to the configured user")
        state = rows[0][2].strip().upper()
        _check_hold_state(state, stop_running)
        action = "requeuehold" if state == "RUNNING" else "hold"
        run_remote(machine, timeout, f"scontrol {action} {shlex.quote(job_id)}", failover=False)
    elif scheduler == "condor":
        from .condor import _ads

        if not re.fullmatch(r"\d+\.\d+", job_id):
            raise ValueError("expected one HTCondor ClusterId.ProcId, not a whole job cluster")
        cluster_id, proc_id = map(int, job_id.split("."))
        ads = _ads(run_remote(machine, timeout, f"condor_q -json {job_id}", failover=False))
        if (len(ads) != 1 or ads[0].get("Owner") != machine.username
                or ads[0].get("ClusterId") != cluster_id or ads[0].get("ProcId") != proc_id):
            raise ValueError("HTCondor job is absent or does not belong to the configured user")
        state = {1: "PENDING", 2: "RUNNING"}.get(ads[0].get("JobStatus"), "OTHER")
        _check_hold_state(state, stop_running)
        state_filter = "(JobStatus == 1 || JobStatus == 2)" if stop_running else "JobStatus == 1"
        constraint = (f"ClusterId == {cluster_id} && ProcId == {proc_id} "
                      f"&& Owner == {json.dumps(machine.username)} && {state_filter}")
        run_remote(machine, timeout, f"condor_hold -constraint {shlex.quote(constraint)}", failover=False)
    else:
        raise ValueError("Holding jobs is supported only for Slurm and HTCondor")


def _check_hold_state(state: str, stop_running: bool) -> None:
    """Reject terminal jobs and stale pending-job requests that would stop work."""
    if state not in {"RUNNING", "PENDING"}:
        raise ValueError(f"Job is {state}; only running or queued jobs can be held")
    if state == "RUNNING" and not stop_running:
        raise ValueError("Job is now running. Refresh and confirm Hold again to stop its execution.")

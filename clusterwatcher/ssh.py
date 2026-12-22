"""SSH transport and optional MFA-friendly connection multiplexing."""

from datetime import datetime, timedelta, timezone
from dataclasses import replace
import hashlib
import os
from pathlib import Path
import re
import selectors
import shlex
import socket
import subprocess
import tempfile
import threading
import time
from typing import Callable, Mapping

from .models import Machine, RemoteCommandResult
from .platforms import runtime_directory, supports_ssh_multiplexing, user_runtime_token


CONTROL_SOCKET_DIRECTORY = runtime_directory() / f"cluster-watcher-{user_runtime_token()}" / "ssh"
SSH_MULTIPLEXING_SUPPORTED = supports_ssh_multiplexing()
SERVER_ALIVE_INTERVAL_SECONDS = 30
SERVER_ALIVE_COUNT_MAX = 4
_activity_lock = threading.Lock()
_last_activity: dict[tuple[str, str, int], datetime] = {}
_routing_lock = threading.Lock()
_selected_hosts: dict[tuple[str, str, int, tuple[str, ...]], str] = {}


def _routing_key(machine: Machine) -> tuple[str, str, int, tuple[str, ...]]:
    """Return the process-local key for one logical login-node pool."""
    return machine.name, machine.username, machine.port, machine.candidate_hosts


def _remember_host(machine: Machine, host: str) -> None:
    """Make a successful physical node the sticky first choice for its pool."""
    if host not in machine.candidate_hosts:
        return
    with _routing_lock:
        _selected_hosts[_routing_key(machine)] = host


def active_host(machine: Machine) -> str:
    """Return the sticky physical node, falling back to configuration order."""
    with _routing_lock:
        selected = _selected_hosts.get(_routing_key(machine))
    return selected if selected in machine.candidate_hosts else machine.candidate_hosts[0]


def _route_candidates(machine: Machine) -> list[Machine]:
    """Return endpoint copies with the sticky node first and no duplicates."""
    selected = active_host(machine)
    hosts = (selected, *(host for host in machine.candidate_hosts if host != selected))
    return [machine.for_host(host) for host in hosts]


def control_socket_path() -> Path:
    """Return a user-private OpenSSH control-socket template.

    ``%C`` is expanded by OpenSSH to a hash of the endpoint, keeping sockets
    distinct for each host, port, and remote user. A local runtime directory is
    used because network-mounted home directories may reject OpenSSH's atomic
    hard-link operation while it creates a multiplexing socket.
    """
    directory = CONTROL_SOCKET_DIRECTORY
    try:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory.chmod(0o700)
    except OSError:
        # Containers sometimes expose XDG_RUNTIME_DIR read-only. Keep the
        # fallback user-specific and private rather than disabling multiplexing.
        directory = Path(tempfile.gettempdir()) / f"cluster-watcher-{user_runtime_token()}" / "ssh"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        directory.chmod(0o700)
    return directory / "%C"


def _connection_options(machine: Machine, timeout: int, batch_mode: bool) -> list[str]:
    """Build shared OpenSSH options for a regular or multiplexed connection."""
    command = ["-o", f"BatchMode={'yes' if batch_mode else 'no'}", "-o", f"ConnectTimeout={timeout}"]
    if SSH_MULTIPLEXING_SUPPORTED:
        command.extend([
            "-o", "ControlMaster=auto", "-o", f"ControlPersist={machine.control_persist}",
            "-o", f"ControlPath={control_socket_path()}",
        ])
    command.extend([
        # Keepalives stop firewalls from silently dropping an idle connection
        # and let a broken one fail within about two minutes.
        "-o", f"ServerAliveInterval={SERVER_ALIVE_INTERVAL_SECONDS}",
        "-o", f"ServerAliveCountMax={SERVER_ALIVE_COUNT_MAX}",
    ])
    if machine.port != 22:
        command.extend(["-p", str(machine.port)])
    if machine.identity_file:
        command.extend(["-i", str(Path(machine.identity_file).expanduser())])
    return command


def _submission_command(
    machine: Machine, timeout: int, remote_command: str | None, *, allocate_tty: bool = False,
) -> str | None:
    """Run a command on the submission host through the authenticated login node.

    The inner SSH client runs on the login node. It uses that node's SSH
    configuration and noninteractive authentication; no second password prompt
    can stall a dashboard refresh. POSIX quoting keeps the original command a
    single remote-shell argument, including pipes, spaces, and newlines.
    """
    if machine.submission_host is None:
        return remote_command
    tokens = [
        "ssh", "-o", "BatchMode=yes", "-o", f"ConnectTimeout={timeout}",
        "-t" if allocate_tty else "-T", machine.submission_host,
    ]
    if remote_command is not None:
        tokens.append(remote_command)
    return shlex.join(tokens)


def ssh_command(machine: Machine, timeout: int, remote_command: str) -> list[str]:
    """Build a non-interactive SSH command for a fixed remote command."""
    return [
        "ssh", *_connection_options(machine, timeout, batch_mode=True),
        f"{machine.username}@{machine.host}", _submission_command(machine, timeout, remote_command),
    ]


def existing_session_ssh_command(
    machine: Machine,
    timeout: int,
    remote_command: str | None = None,
    allocate_tty: bool = False,
) -> list[str]:
    """Build a safe command using a master, or direct key authentication.

    ``ProxyCommand=false`` deliberately makes the direct-connection fallback
    fail. OpenSSH ignores it when the configured control socket is available,
    but it prevents a race from unexpectedly starting a new authenticated
    connection after the service has checked the master. Native Windows lacks
    ControlMaster, so its equivalent is a fresh ``BatchMode=yes`` connection.
    """
    if SSH_MULTIPLEXING_SUPPORTED:
        command = [
            "ssh", "-o", "BatchMode=yes", "-o", f"ConnectTimeout={min(timeout, 30)}",
            "-o", "ControlMaster=no", "-o", f"ControlPath={control_socket_path()}",
            "-o", "ProxyCommand=false",
        ]
    else:
        # Native Windows OpenSSH has no ControlMaster. Key/agent-authenticated
        # commands remain non-interactive and make a fresh connection.
        command = ["ssh", *_connection_options(machine, min(timeout, 30), batch_mode=True)]
    if SSH_MULTIPLEXING_SUPPORTED and machine.port != 22:
        command.extend(["-p", str(machine.port)])
    if allocate_tty:
        command.append("-t")
    command.append(f"{machine.username}@{machine.host}")
    routed_command = _submission_command(machine, timeout, remote_command, allocate_tty=allocate_tty)
    if routed_command is not None:
        command.append(routed_command)
    return command


def start_interactive_session(machine: Machine, timeout: int, askpass_environment: Mapping[str, str] | None = None) -> None:
    """Authenticate once and background an SSH master for an explicit login.

    Without ``askpass_environment``, terminal streams are inherited and
    OpenSSH prompts normally. Credential groups instead provide a private
    askpass broker environment whose secrets never appear in this command.
    """
    if not SSH_MULTIPLEXING_SUPPORTED:
        raise RuntimeError(
            "reusable password/OTP sessions require OpenSSH ControlMaster; "
            "use an SSH key/agent or run Cluster Watcher in WSL"
        )
    command = ["ssh", *_connection_options(machine, timeout, batch_mode=False), "-N", "-f", f"{machine.username}@{machine.host}"]
    if machine.password_keyring or machine.credential_group:
        # A stale saved password must not be submitted repeatedly by OpenSSH.
        # The broker can still retry one genuinely requested OTP separately.
        command[1:1] = ["-o", "NumberOfPasswordPrompts=1"]
    run_options: dict[str, object] = {}
    if askpass_environment is not None:
        run_options = {
            "env": {**os.environ, **askpass_environment},
            "stdin": subprocess.DEVNULL,
            "capture_output": True,
        }
    try:
        result = subprocess.run(command, text=True, check=False, **run_options)
    except OSError as exc:
        raise RuntimeError(f"could not start SSH authentication: {exc}") from exc
    if result.returncode:
        detail = result.stderr.strip() if askpass_environment is not None and result.stderr else ""
        raise RuntimeError(detail or f"interactive SSH authentication exited with status {result.returncode}")
    _mark_activity(machine)


NEW_HOST_PROMPT = re.compile(
    r"The authenticity of host '[^\n]*\n.*?key fingerprint is[^\n]*\n.*?"
    r"Are you sure you want to continue connecting \(yes/no(?:/\[fingerprint\])?\)\? ?",
    re.DOTALL,
)


def verify_submission_host(machine: Machine, timeout: int, confirm: Callable[[str, str], str]) -> None:
    """Verify a submission hop through the existing master, allowing only host trust.

    The remote SSH client needs a terminal for its authenticity prompt. Its
    password, keyboard-interactive, and private-key passphrase prompts are
    disabled: this hop must keep using the login node's noninteractive auth.
    Only yes/no trust decisions cross stdin. Polling remains BatchMode=yes.
    """
    if not machine.submission_host:
        return
    try:
        check = subprocess.run(
            existing_session_ssh_command(machine, timeout, "true"),
            stdin=subprocess.DEVNULL, capture_output=True, text=True, check=False,
            timeout=timeout * 2 + 5,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise RuntimeError(f"Submission hop {machine.host} → {machine.submission_host} failed: {exc}") from exc
    if check.returncode == 0:
        return
    detail = (check.stderr or check.stdout).strip()
    if "host key verification failed" not in detail.casefold() or "REMOTE HOST IDENTIFICATION HAS CHANGED" in detail:
        raise RuntimeError(f"Submission hop {machine.host} → {machine.submission_host} failed: {detail}")
    inner = shlex.join([
        "env", "SSH_ASKPASS_REQUIRE=never", "ssh", "-o", "BatchMode=no",
        "-o", "PasswordAuthentication=no", "-o", "KbdInteractiveAuthentication=no",
        "-o", "NumberOfPasswordPrompts=0", "-o", f"ConnectTimeout={timeout}",
        "-T", machine.submission_host, "true",
    ])
    command = existing_session_ssh_command(replace(machine, submission_host=None), timeout, inner)
    command.insert(1, "-tt")
    pending = ""
    deadline = time.monotonic() + timeout * 2 + 5
    try:
        with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
            assert child.stdin is not None and child.stdout is not None
            try:
                with selectors.DefaultSelector() as reader:
                    reader.register(child.stdout, selectors.EVENT_READ)
                    while True:
                        remaining = deadline - time.monotonic()
                        if remaining <= 0:
                            raise RuntimeError("submission-host verification timed out")
                        if not reader.select(min(remaining, 0.2)):
                            continue
                        data = os.read(child.stdout.fileno(), 4096)
                        if not data:
                            break
                        pending = (pending + data.decode("utf-8", errors="replace").replace("\r", ""))[-65536:]
                        match = NEW_HOST_PROMPT.search(pending)
                        if match:
                            started = time.monotonic()
                            response = confirm("host_key", match.group(0) + (
                                f"\n\nSubmission hop: {machine.host} → {machine.submission_host}. "
                                f"OpenSSH will save this key in its configured known-hosts file on {machine.host}."
                            ))
                            deadline += time.monotonic() - started
                            child.stdin.write(b"yes\n" if response == "yes" else b"no\n")
                            child.stdin.flush()
                            pending = pending[match.end():]
                code = child.wait(timeout=max(0.1, deadline - time.monotonic()))
                if code:
                    raise RuntimeError(pending.strip() or f"SSH exited with status {code}")
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()
    except (OSError, subprocess.TimeoutExpired, RuntimeError) as exc:
        raise RuntimeError(
            f"Submission hop {machine.host} → {machine.submission_host} failed: {exc}. "
            "The login-host session remains open. The submission hop must support key/agent or other noninteractive authentication."
        ) from exc


def run_remote(
    machine: Machine, timeout: int, remote_command: str, process_timeout: float | None = None,
    *, failover: bool = True,
) -> str:
    """Run one fixed remote command through the system SSH client.

    ``process_timeout`` bounds the whole call (default: ``timeout`` + 5 s).
    Read-only callers retain the default ``failover=True``. Mutating commands
    must pass ``failover=False`` so an uncertain transport failure cannot
    replay their operation on a second login node.
    """
    result = _run_remote_process(machine, timeout, remote_command, process_timeout, failover=failover)
    return result.stdout


def run_remote_combined(
    machine: Machine,
    timeout: int,
    remote_command: str,
    process_timeout: float | None = None,
) -> str:
    """Run a remote command and return both output streams.

    Command-line tools such as ``srun`` write their own informational messages
    to standard error even when they exit successfully.  Collectors that parse
    those messages must therefore inspect both streams.
    """
    result = _run_remote_process(machine, timeout, remote_command, process_timeout)
    return "\n".join(stream.rstrip("\n") for stream in (result.stdout, result.stderr) if stream)


def _run_remote_process(
    machine: Machine,
    timeout: int,
    remote_command: str,
    process_timeout: float | None = None,
    *,
    failover: bool = True,
) -> subprocess.CompletedProcess[str]:
    """Execute one read-only collector command with login-node failover.

    Only SSH transport failures (exit 255, a connection timeout, or failure to
    start the local client) advance to the next configured node. A nonzero
    remote-command status is never retried because the command did run.
    """
    # Each hop has its own ConnectTimeout. Give the outer process enough time
    # to complete both handshakes when no caller supplied a stricter deadline.
    default_timeout = timeout * (2 if machine.submission_host else 1) + 5
    execution_timeout = default_timeout if process_timeout is None else process_timeout
    failures: list[str] = []
    candidates = _route_candidates(machine) if failover else [machine.for_host(active_host(machine))]
    for endpoint in candidates:
        try:
            result = subprocess.run(
                ssh_command(endpoint, timeout, remote_command),
                text=True,
                capture_output=True,
                timeout=execution_timeout,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired) as exc:
            if len(candidates) == 1:
                raise
            failures.append(f"{endpoint.host}: {exc}")
            continue
        if result.returncode != 255:
            _mark_activity(endpoint)
            _remember_host(machine, endpoint.host)
        if result.returncode == 0:
            return result
        detail = result.stderr.strip() or f"ssh exited with status {result.returncode}"
        if result.returncode != 255:
            raise RuntimeError(detail)
        if len(candidates) == 1:
            raise RuntimeError(detail)
        failures.append(f"{endpoint.host}: {detail}")
    if failures:
        raise RuntimeError("all configured login nodes failed: " + "; ".join(failures))
    raise RuntimeError("no configured login nodes")


def parse_control_persist(value: str) -> int | None:
    """Convert an OpenSSH time value to seconds, or ``None`` for forever."""
    text = value.strip().casefold()
    if text in {"yes", "forever"}:
        return None
    if text == "no":
        return 0
    if text.isdigit():
        return int(text)
    position = 0
    total = 0
    multipliers = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}
    for match in re.finditer(r"(\d+)([smhdw])", text):
        if match.start() != position:
            raise ValueError(f"invalid OpenSSH duration: {value!r}")
        total += int(match.group(1)) * multipliers[match.group(2)]
        position = match.end()
    if position != len(text) or not text:
        raise ValueError(f"invalid OpenSSH duration: {value!r}")
    return total


def _machine_key(machine: Machine) -> tuple[str, str, int]:
    """Return the stable key used for in-memory session activity."""
    return machine.username, machine.host, machine.port


def _activity_path(machine: Machine) -> Path:
    """Return a private cross-process activity timestamp path for a machine."""
    key = "\0".join(map(str, _machine_key(machine))).encode()
    digest = hashlib.sha256(key).hexdigest()
    return control_socket_path().parent / f"activity-{digest}"


def _mark_activity(machine: Machine) -> None:
    """Record when a multiplexed channel most recently became idle.

    The private timestamp file lets separate Cluster Watcher CLI processes use
    the estimate maintained by the dashboard process. Failure to persist this
    advisory metadata must not turn a successful SSH operation into a failure.
    """
    observed_at = datetime.now(timezone.utc)
    with _activity_lock:
        _last_activity[_machine_key(machine)] = observed_at
    try:
        path = _activity_path(machine)
        path.write_text(observed_at.isoformat(), encoding="utf-8")
        path.chmod(0o600)
    except OSError:
        pass


def _read_last_activity(machine: Machine) -> datetime | None:
    """Return the newest in-memory or cross-process activity observation."""
    with _activity_lock:
        in_memory = _last_activity.get(_machine_key(machine))
    try:
        persisted = datetime.fromisoformat(_activity_path(machine).read_text(encoding="utf-8").strip())
        if persisted.tzinfo is None:
            persisted = persisted.replace(tzinfo=timezone.utc)
    except (OSError, ValueError):
        persisted = None
    candidates = [value for value in (in_memory, persisted) if value is not None]
    return max(candidates) if candidates else None


def control_check_command(machine: Machine) -> list[str]:
    """Build a non-interactive SSH availability check for this platform."""
    if not SSH_MULTIPLEXING_SUPPORTED:
        return ssh_command(machine, 5, "true")
    command = ["ssh", "-o", f"ControlPath={control_socket_path()}", "-O", "check"]
    if machine.port != 22:
        command.extend(["-p", str(machine.port)])
    command.append(f"{machine.username}@{machine.host}")
    return command


def _endpoint_session_status(machine: Machine, timeout: int) -> dict[str, object]:
    """Return verified SSH availability for exactly one physical endpoint.

    OpenSSH reports whether the master is running but not its idle deadline.
    The remaining value is therefore an estimate based on activity observed by
    Cluster Watcher processes; it is ``None`` when no observation is available
    or persistence is unlimited. Native Windows instead probes a direct
    non-interactive key/agent connection and reports ``connection_mode=direct``.
    """
    persist_seconds = parse_control_persist(machine.control_persist) if SSH_MULTIPLEXING_SUPPORTED else None
    try:
        result = subprocess.run(
            control_check_command(machine) if SSH_MULTIPLEXING_SUPPORTED else ssh_command(machine, timeout, "true"),
            text=True, capture_output=True,
            timeout=max(1, min(timeout, 5)), check=False,
        )
        message = (result.stdout or result.stderr).strip()
        session_open = result.returncode == 0
    except (OSError, subprocess.TimeoutExpired) as exc:
        message = str(exc)
        session_open = False
    pid_match = re.search(r"pid=(\d+)", message)
    last_activity = _read_last_activity(machine)
    remaining: int | None = None
    if session_open and persist_seconds is not None and last_activity is not None:
        deadline = last_activity + timedelta(seconds=persist_seconds)
        remaining = max(0, int((deadline - datetime.now(timezone.utc)).total_seconds()))
    return {
        "name": machine.name,
        "host": machine.host,
        "username": machine.username,
        "interactive_auth": machine.interactive_auth,
        "credential_group": machine.credential_group,
        "submission_host": machine.submission_host,
        "available": session_open,
        "session_open": session_open,
        "pid": int(pid_match.group(1)) if SSH_MULTIPLEXING_SUPPORTED and pid_match else None,
        "connection_mode": "multiplexed" if SSH_MULTIPLEXING_SUPPORTED else "direct",
        "control_persist_seconds": persist_seconds,
        "estimated_remaining_seconds": remaining,
        "last_activity_at": last_activity.isoformat() if last_activity else None,
        "error": None if session_open else (
            message or (
                "No open SSH control master" if SSH_MULTIPLEXING_SUPPORTED
                else "No non-interactive SSH connection; configure an SSH key or agent"
            )
        ),
    }


def session_status(machine: Machine, timeout: int = 5) -> dict[str, object]:
    """Return availability for a logical machine across all login nodes.

    An already-open control master wins and becomes the sticky endpoint. If no
    candidate is open, the configured order is retained and errors identify
    the physical nodes that were checked. This checks the login session only;
    a configured submission host is checked when a command actually runs.
    """
    failures: list[str] = []
    first: dict[str, object] | None = None
    candidates = _route_candidates(machine)
    for endpoint in candidates:
        status = _endpoint_session_status(endpoint, timeout)
        first = first or status
        if status["session_open"]:
            _remember_host(machine, endpoint.host)
            status.update({
                "hosts": list(machine.candidate_hosts),
            })
            return status
        failures.append(f"{endpoint.host}: {status['error']}")
    assert first is not None
    first.update({
        "host": active_host(machine),
        "hosts": list(machine.candidate_hosts),
        "error": failures[0].split(": ", 1)[1] if len(failures) == 1 else "; ".join(failures),
    })
    return first


def select_login_machine(machine: Machine, timeout: int = 5) -> Machine:
    """Choose a reachable physical node before requesting interactive secrets.

    Existing sessions are preferred. Otherwise each candidate's configured
    SSH TCP port is probed in sticky/configuration order; this does not invoke
    authentication and therefore cannot consume an OTP or modify SSH config.
    """
    if len(machine.candidate_hosts) == 1:
        return machine.for_host(machine.host)
    status = session_status(machine, timeout)
    if status["session_open"]:
        return machine.for_host(str(status["host"]))
    failures: list[str] = []
    for endpoint in _route_candidates(machine):
        try:
            connection = socket.create_connection(
                (endpoint.host, endpoint.port), timeout=max(1, min(timeout, 5)),
            )
        except OSError as exc:
            failures.append(f"{endpoint.host}: {exc}")
            continue
        connection.close()
        _remember_host(machine, endpoint.host)
        return endpoint
    raise RuntimeError("no configured login node is reachable: " + "; ".join(failures))


def _drain_limited(stream: object, chunks: list[bytes], state: dict[str, bool], limit: int) -> None:
    """Drain a child-process pipe while retaining at most ``limit`` bytes."""
    while data := stream.read(65536):  # type: ignore[attr-defined]
        retained = sum(map(len, chunks))
        if retained < limit:
            chunks.append(data[:limit - retained])
        if retained + len(data) > limit:
            state["truncated"] = True


def run_remote_command(machine: Machine, timeout: int | None, remote_command: str, output_limit: int) -> RemoteCommandResult:
    """Execute through an existing master with bounded output and optional time limit."""
    started = time.monotonic()
    connection_timeout = min(timeout, 15) if timeout is not None else 15
    process = subprocess.Popen(
        existing_session_ssh_command(machine, connection_timeout, remote_command),
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
    )
    stdout_chunks: list[bytes] = []
    stderr_chunks: list[bytes] = []
    stdout_state = {"truncated": False}
    stderr_state = {"truncated": False}
    readers = [
        threading.Thread(target=_drain_limited, args=(process.stdout, stdout_chunks, stdout_state, output_limit), daemon=True),
        threading.Thread(target=_drain_limited, args=(process.stderr, stderr_chunks, stderr_state, output_limit), daemon=True),
    ]
    for reader in readers:
        reader.start()
    timed_out = False
    try:
        returncode = process.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        process.kill()
        returncode = process.wait()
    for reader in readers:
        reader.join()
    if returncode != 255:
        _mark_activity(machine)
    return RemoteCommandResult(
        returncode=returncode,
        stdout=b"".join(stdout_chunks).decode(errors="replace"),
        stderr=b"".join(stderr_chunks).decode(errors="replace"),
        stdout_truncated=stdout_state["truncated"],
        stderr_truncated=stderr_state["truncated"],
        timed_out=timed_out,
        duration_seconds=round(time.monotonic() - started, 3),
    )


def open_remote_shell(machine: Machine, timeout: int) -> int:
    """Attach the current terminal to a shell on an existing SSH master."""
    try:
        result = subprocess.run(
            existing_session_ssh_command(machine, timeout, allocate_tty=True),
            check=False,
        )
    except KeyboardInterrupt:
        return 130
    if result.returncode != 255:
        _mark_activity(machine)
    return result.returncode

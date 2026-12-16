"""Small, private, best-effort disk cache for successful storage readings."""

from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
import threading

from .models import Machine, StorageTarget
from .platforms import normalized_system

MAX_CACHE_BYTES = 1_048_576


def default_storage_cache_path(config_path: Path) -> Path:
    """Keep caches separate per configuration, using the platform cache location."""
    if normalized_system() == "windows":
        root = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
    elif normalized_system() == "macos":
        root = Path.home() / "Library" / "Caches"
    else:
        root = Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache"))
    token = hashlib.sha256(str(config_path.expanduser().resolve()).encode()).hexdigest()[:24]
    return root / "cluster-watcher" / "storage" / f"{token}.json"


def storage_cache_key(machine: Machine, target: StorageTarget, kind: str) -> str:
    """Bind cached bytes to the account, connection route, path, and measurement."""
    identity = [machine.name, machine.username, list(machine.candidate_hosts), machine.port,
                machine.submission_host, str(machine.identity_file), target.host, target.path,
                target.directory_usage if kind == "directory" else None, kind]
    return hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()


def _validated(record: object, kind: str) -> dict | None:
    """Reject corrupt, future-dated, partial, or incompatible cached readings."""
    if not isinstance(record, dict) or record.get("error") or record.get("status") not in ("ok", "skipped"):
        return None
    try:
        timestamp = datetime.fromisoformat(record["updated_at"])
        if timestamp.tzinfo is None or timestamp > datetime.now(timezone.utc):
            return None
    except (KeyError, ValueError, TypeError):
        return None
    def number(key: str) -> bool:
        value = record.get(key)
        return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= 1e30 and math.isfinite(value)
    if record["status"] == "skipped":
        if kind != "directory" or record.get("reason") != "mount_root":
            return None
    elif not number("used_bytes"):
        return None
    elif kind == "filesystem" and (
        not all(number(key) for key in ("total_bytes", "available_bytes", "used_percent"))
        or record["total_bytes"] <= 0 or record["used_percent"] > 100
        or record["used_bytes"] + record["available_bytes"] > record["total_bytes"]
    ):
        return None
    elif kind == "quota" and (
        record.get("scope") != "user_filesystem"
        or not all(number(key) for key in ("soft_limit_bytes", "hard_limit_bytes"))
    ):
        return None
    fields = {"status", "reason", "updated_at", "checked_at", "used_bytes", "total_bytes",
              "available_bytes", "used_percent", "filesystem", "mount", "scope", "username",
              "soft_limit_bytes", "hard_limit_bytes"}
    return {key: deepcopy(value) for key, value in record.items() if key in fields}


class StorageCache:
    """Atomically store last successes; cache failures never break monitoring."""

    def __init__(self, path: Path | None):
        self.path = path
        self._lock = threading.Lock()
        self._records = {}
        if path is not None:
            try:
                with path.open("rb") as file:
                    payload = file.read(MAX_CACHE_BYTES + 1)
                if len(payload) <= MAX_CACHE_BYTES:
                    data = json.loads(payload)
                    if data.get("version") == 1 and isinstance(data.get("records"), dict):
                        self._records = data["records"]
            except (OSError, ValueError, AttributeError):
                pass

    def get(self, key: str, kind: str) -> dict | None:
        """Return only a validated independent copy of a previous success."""
        with self._lock:
            return _validated(self._records.get(key), kind)

    def put(self, key: str, kind: str, reading: dict) -> None:
        """Save a success privately; retain the old record on collection failure."""
        if self.path is None:
            return
        record = _validated(reading, kind)
        if record is None:
            return
        with self._lock:
            self._records[key] = record
            # Bound old entries after config edits and never grow the cache indefinitely.
            records = sorted(self._records.items(), key=lambda item: str(item[1].get("updated_at", ""))
                             if isinstance(item[1], dict) else "", reverse=True)[:512]
            self._records = dict(records)
            payload = json.dumps({"version": 1, "records": self._records}).encode()
            if len(payload) > MAX_CACHE_BYTES:
                return
            temporary = None
            try:
                self.path.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                with tempfile.NamedTemporaryFile(dir=self.path.parent, prefix=".storage-", delete=False) as file:
                    temporary = Path(file.name)
                    file.write(payload)
                os.chmod(temporary, 0o600)
                os.replace(temporary, self.path)
                temporary = None
            except OSError:
                pass
            finally:
                if temporary is not None:
                    try:
                        temporary.unlink(missing_ok=True)
                    except OSError:
                        pass

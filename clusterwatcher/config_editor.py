"""Local, atomic editing of the configuration used by a running dashboard."""

import hashlib
import os
from pathlib import Path
import stat
import tempfile
import threading

from .config import load_config, load_wait_threshold_minutes


MAX_CONFIG_BYTES = 1_048_576


class ConfigConflictError(ValueError):
    """The file changed after the browser loaded it."""


class ConfigDocumentStore:
    """Validate complete TOML documents and replace them without partial writes."""

    def __init__(self, path: Path) -> None:
        self.path = path.expanduser().resolve()
        self._lock = threading.Lock()

    @staticmethod
    def _etag(content: bytes) -> str:
        """Return a strong validator for one exact on-disk document."""
        return f'"{hashlib.sha256(content).hexdigest()}"'

    def read(self) -> tuple[str, str]:
        """Return UTF-8 TOML and its current validator."""
        with self._lock:
            content = self.path.read_bytes()
            if len(content) > MAX_CONFIG_BYTES:
                raise ValueError("configuration is too large for browser editing")
            return content.decode("utf-8"), self._etag(content)

    def save(self, text: str, expected_etag: str) -> str:
        """Save valid TOML only if its on-disk version is still the one read."""
        if not isinstance(text, str):
            raise ValueError("content must be a string")
        content = text.encode("utf-8")
        if len(content) > MAX_CONFIG_BYTES:
            raise ValueError("configuration is too large for browser editing")
        with self._lock:
            current = self.path.read_bytes()
            if not expected_etag or expected_etag != self._etag(current):
                raise ConfigConflictError("configuration changed on disk; reload it before saving")
            mode = stat.S_IMODE(self.path.stat().st_mode)
            temporary: str | None = None
            try:
                with tempfile.NamedTemporaryFile(dir=self.path.parent, prefix=f".{self.path.name}.", delete=False) as file:
                    temporary = file.name
                    file.write(content)
                    file.flush()
                    os.fsync(file.fileno())
                os.chmod(temporary, mode)
                load_config(Path(temporary))
                load_wait_threshold_minutes(Path(temporary))
                os.replace(temporary, self.path)
                temporary = None
            finally:
                if temporary is not None:
                    Path(temporary).unlink(missing_ok=True)
            return self._etag(content)

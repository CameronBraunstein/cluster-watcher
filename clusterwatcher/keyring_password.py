"""Validated password references and terminal setup for the desktop keyring."""

import getpass
import re
import sys
import threading
import warnings

from .libsecret import MAX_PASSWORD_BYTES, SecretServiceError, operate
from .models import Machine


LOOKUP_TIMEOUT_SECONDS = 60
KeyringPasswordError = SecretServiceError


def infer_username(reference: str, machines: list[Machine]) -> str:
    """Resolve one username from matching groups or keyring references.

    The entry name itself is never rewritten. Include all matches rather than
    choosing the first: unrelated groups can use the same entry name with
    different usernames, in which case an explicit override is required.
    """
    usernames = {machine.username for machine in machines
                 if machine.credential_group == reference or machine.password_keyring == reference}
    if not usernames:
        raise ValueError(
            f"no credential group or password_keyring matches {reference!r}; specify --username"
        )
    if len(usernames) != 1:
        raise ValueError(f"multiple usernames match keyring entry {reference!r}; specify --username")
    return next(iter(usernames))


def _validate_identity(reference: str, username: str) -> None:
    """Reject empty/broad lookups and strings that would be truncated by C."""
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", reference):
        raise KeyringPasswordError("Keyring entry name must use letters, digits, dot, dash, or underscore")
    if not username or any(character in username for character in ("\x00", "\r", "\n")):
        raise KeyringPasswordError("Keyring username must be nonempty and contain no control line separators")


def _validate_password(password: str) -> str:
    """Preserve whitespace while rejecting unusable or excessively large values."""
    if not password or len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise KeyringPasswordError("Keyring password is empty or exceeds the supported size")
    if any(character in password for character in ("\x00", "\r", "\n")):
        raise KeyringPasswordError("Keyring password must be a single line without NUL characters")
    return password


def lookup_password(reference: str, username: str, cancel: threading.Event) -> str:
    """Read the current saved password only when SSH asks for one.

    The login broker may share it within one group, but no secret is cached
    between login operations. No command, Python binding, or helper binary is
    launched; the system libsecret runtime talks directly to Secret Service.
    """
    _validate_identity(reference, username)
    result = operate("lookup", reference, username, cancel, LOOKUP_TIMEOUT_SECONDS)
    return _validate_password(result)


def lookup_login_password(machine: Machine, cancel: threading.Event) -> str | None:
    """Use an explicit entry, or try the credential-group name opportunistically.

    Explicit references remain mandatory. An absent/unavailable implicit entry
    preserves interactive login, including on hosts without Secret Service.
    Never swallow cancellation or turn a rejected SSH password into a fallback:
    this function only retrieves a password, before SSH authenticates with it.
    """
    reference = machine.password_keyring or machine.credential_group
    if reference is None:
        return None
    try:
        return lookup_password(reference, machine.username, cancel)
    except KeyringPasswordError:
        if machine.password_keyring or cancel.is_set():
            raise
        return None


def store_password(reference: str, username: str, password: str) -> None:
    """Create or replace a password in the default persistent collection."""
    _validate_identity(reference, username)
    _validate_password(password)
    operate("store", reference, username, threading.Event(), LOOKUP_TIMEOUT_SECONDS, password)


def clear_password(reference: str, username: str) -> bool:
    """Remove unlocked entries matching the exact application/user/reference."""
    _validate_identity(reference, username)
    return bool(operate("clear", reference, username, threading.Event(), LOOKUP_TIMEOUT_SECONDS))


def manage_password(operation: str, reference: str, username: str) -> int:
    """Manage entries without requiring a cluster config or exposing a secret.

    There is intentionally no print/get command and no password argument.
    Abort if getpass cannot disable echo; never fall back to visible input.
    """
    password = confirmation = ""
    try:
        _validate_identity(reference, username)
        if operation == "store":
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                password = getpass.getpass(f"Cluster password for {username} ({reference}): ")
                confirmation = getpass.getpass("Confirm password: ")
            if password != confirmation:
                raise KeyringPasswordError("Passwords do not match; the keyring was not changed")
            store_password(reference, username, password)
            print(f"Saved keyring entry {reference!r} for {username}. No configuration was changed.")
        else:
            removed = clear_password(reference, username)
            print("Removed matching keyring entry." if removed else
                  "No unlocked matching entry was removed; it may be absent or locked.")
        return 0
    except getpass.GetPassWarning:
        print("cluster-watcher: secure password input requires a terminal", file=sys.stderr)
        return 1
    except (EOFError, KeyboardInterrupt):
        print("\nKeyring operation cancelled.", file=sys.stderr)
        return 130
    except KeyringPasswordError as exc:
        print(f"cluster-watcher: {exc}", file=sys.stderr)
        return 1
    finally:
        password = confirmation = ""

"""Small ctypes binding to the system libsecret and its GLib dependencies.

No executable, PyGObject, development headers, or third-party Python package
is needed. Signatures follow libsecret's public C API (0.19 or newer). Native
values, errors, attribute tables, and cancellables are released on every exit path.
"""

from contextlib import contextmanager
import ctypes as C
import sys
import threading
import time


MAX_PASSWORD_BYTES = 16_384
_LIBRARY_NAME = "libsecret-1.so.0"


class SecretServiceError(RuntimeError):
    """A secret-free error suitable for displaying in a login dialog."""


def load_library():
    """Bind the nonvariadic APIs and GLib functions used to pass attributes."""
    if not sys.platform.startswith("linux"):
        raise SecretServiceError("password_keyring currently requires Linux Secret Service")
    try:
        library = C.CDLL(_LIBRARY_NAME)
        pointer = C.c_void_p
        error = C.POINTER(pointer)
        signatures = {
            "secret_password_lookupv_binary_sync": ([pointer, pointer, pointer, error], pointer),
            "secret_password_storev_sync": ([pointer, pointer, C.c_char_p, C.c_char_p, pointer, pointer, error], C.c_int),
            "secret_password_clearv_sync": ([pointer, pointer, pointer, error], C.c_int),
            "g_hash_table_new": ([pointer, pointer], pointer),
            "g_hash_table_insert": ([pointer, C.c_char_p, C.c_char_p], C.c_int),
            "g_hash_table_unref": ([pointer], None),
            "g_str_hash": ([pointer], C.c_uint),
            "g_str_equal": ([pointer, pointer], C.c_int),
            "secret_value_get": ([pointer, C.POINTER(C.c_size_t)], pointer),
            "secret_value_unref": ([pointer], None),
            "g_cancellable_new": ([], pointer),
            "g_cancellable_cancel": ([pointer], None),
            "g_object_unref": ([pointer], None),
            "g_error_free": ([pointer], None),
        }
        for name, (arguments, result) in signatures.items():
            function = getattr(library, name)
            function.argtypes = arguments
            function.restype = result
        return library
    except (OSError, AttributeError):
        raise SecretServiceError(
            "System libsecret (0.19 or newer) could not be loaded; a working Linux "
            "libsecret-1 runtime and Secret Service keyring are required (no libsecret-tools needed)"
        ) from None


@contextmanager
def cancellable_operation(library, cancel: threading.Event, timeout: float):
    """Cancel a native synchronous call on deadline or broker shutdown.

    The monitor never accesses secret data. Joining it before releasing the
    GCancellable prevents cancellation from racing with native object disposal.
    """
    if cancel.is_set():
        raise SecretServiceError("Keyring operation cancelled")
    cancellable = library.g_cancellable_new()
    if not cancellable:
        raise SecretServiceError("Could not initialize keyring cancellation")
    done = threading.Event()
    timed_out = threading.Event()
    deadline = time.monotonic() + timeout

    def monitor():
        """Watch a Python cancellation token without blocking the native call."""
        while not done.is_set():
            if cancel.is_set() or time.monotonic() >= deadline:
                if not cancel.is_set():
                    timed_out.set()
                library.g_cancellable_cancel(cancellable)
                return
            done.wait(min(0.05, max(0, deadline - time.monotonic())))

    watcher = threading.Thread(target=monitor, name="keyring-cancellation", daemon=True)
    try:
        watcher.start()
        yield cancellable
        if cancel.is_set():
            raise SecretServiceError("Keyring operation cancelled")
        if timed_out.is_set():
            raise SecretServiceError("Keyring operation timed out; unlock your desktop keyring and retry")
    finally:
        done.set()
        if watcher.ident is not None:
            watcher.join()
        library.g_object_unref(cancellable)


def operate(operation: str, reference: str, username: str, cancel: threading.Event,
            timeout: float, password: str | None = None) -> str | bool:
    """Lookup, store, or remove one explicitly identified keyring password.

    Like secret-tool, use a NULL schema and exactly three attributes so saving
    updates legacy entries rather than creating schema-specific duplicates.
    All three original attributes are required; neither another
    user's entry nor an unrelated password is selected. Native error messages
    are deliberately not surfaced because a provider may include secret data.
    """
    if cancel.is_set():
        raise SecretServiceError("Keyring operation cancelled")
    if operation not in {"lookup", "store", "clear"}:
        raise ValueError("unsupported keyring operation")
    library = load_library()
    # Keep these bytes alive until the table is released; GLib borrows them.
    pairs = ((b"application", b"cluster-watcher"),
             (b"username", username.encode("utf-8")), (b"credential", reference.encode("utf-8")))
    attributes = library.g_hash_table_new(C.cast(library.g_str_hash, C.c_void_p),
                                          C.cast(library.g_str_equal, C.c_void_p))
    if not attributes:
        raise SecretServiceError("Could not initialize keyring attributes")
    error = C.c_void_p()
    value = None
    secret_buffer = None
    try:
        for key, data in pairs:
            library.g_hash_table_insert(attributes, key, data)
        with cancellable_operation(library, cancel, timeout) as cancellable:
            if operation == "lookup":
                value = library.secret_password_lookupv_binary_sync(None, attributes, cancellable, C.byref(error))
                result = bool(value)
            elif operation == "store":
                if password is None:
                    raise ValueError("password is required for storage")
                secret_buffer = C.create_string_buffer(password.encode("utf-8"))
                result = library.secret_password_storev_sync(
                    None, attributes, b"default", f"Cluster Watcher: {reference}".encode("utf-8"),
                    C.cast(secret_buffer, C.c_void_p), cancellable, C.byref(error),
                )
            else:
                result = library.secret_password_clearv_sync(None, attributes, cancellable, C.byref(error))
        if error.value:
            raise SecretServiceError(
                "Keyring operation failed; check that your desktop Secret Service is running "
                "and unlock its default keyring"
            )
        if operation == "clear":
            return bool(result)
        if not result:
            raise SecretServiceError(
                "Keyring password unavailable; unlock your keyring and check the "
                "application=cluster-watcher, username, and credential attributes"
            )
        if operation == "store":
            return True
        size = C.c_size_t()
        data = library.secret_value_get(value, C.byref(size))
        if not data or not 0 < size.value <= MAX_PASSWORD_BYTES:
            raise SecretServiceError("Keyring password is empty or exceeds the supported size")
        try:
            return C.string_at(data, size.value).decode("utf-8")
        except UnicodeDecodeError:
            raise SecretServiceError("Keyring password must be UTF-8 text") from None
    finally:
        if secret_buffer is not None:
            C.memset(secret_buffer, 0, C.sizeof(secret_buffer))
        if value:
            library.secret_value_unref(value)
        if error.value:
            library.g_error_free(error)
        library.g_hash_table_unref(attributes)

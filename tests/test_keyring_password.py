"""Saved-password tests with simulated libsecret and real askpass pipes."""

from dataclasses import replace
from contextlib import redirect_stdout, redirect_stderr
import ctypes as C
from io import StringIO
import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from unittest import skipUnless
from unittest.mock import Mock, patch

from clusterwatcher.config import load_config
from clusterwatcher.credentials import (
    ASKPASS_PROGRAM, CredentialBroker, establish_interactive_sessions,
    establish_login_sessions, login_targets,
)
from clusterwatcher.keyring_password import (
    KeyringPasswordError, lookup_password, lookup_login_password, store_password, clear_password, manage_password,
)
from clusterwatcher.libsecret import load_library
from clusterwatcher.cli import main
from clusterwatcher.models import Machine
from clusterwatcher.setup_wizard import render_config
from clusterwatcher.ssh import start_interactive_session
from helpers import TimedTestCase


MACHINE = Machine("alpha", "login.example", "alice", interactive_auth=True, password_keyring="site")


class KeyringConfigTests(TimedTestCase):
    """References survive config loading without looking up any secrets."""

    def load(self, machines):
        """Validate a minimal temporary TOML with the normal config loader."""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clusters.toml"
            path.write_text(render_config(machines))
            return load_config(path)

    def test_reference_inherits_across_group_even_with_only_selection(self):
        rows = [dict(name=name, host=name, username="alice", interactive_auth=True,
                     credential_group="site") for name in ("a", "b")]
        rows[0]["password_keyring"] = "mpcdf"
        with patch("clusterwatcher.keyring_password.lookup_password") as lookup:
            machines = self.load(rows)
        lookup.assert_not_called()
        self.assertEqual([m.password_keyring for m in machines], ["mpcdf", "mpcdf"])
        self.assertEqual(login_targets(machines, ["b"], False)[0].password_keyring, "mpcdf")
        self.assertEqual(machines[0].for_host("alternate").password_keyring, "mpcdf")

    def test_group_rejects_conflicting_references(self):
        rows = [dict(name=name, host=name, username="alice", interactive_auth=True,
                     credential_group="site", password_keyring=name) for name in ("a", "b")]
        with self.assertRaisesRegex(ValueError, "must use one password_keyring"):
            self.load(rows)

    def test_password_only_reference_does_not_require_mfa(self):
        machine = self.load([dict(name="a", host="h", username="u", password_keyring="account")])[0]
        self.assertFalse(machine.interactive_auth)
        self.assertEqual(machine.password_keyring, "account")

    def test_invalid_reference_types_and_names(self):
        for value in (True, 123, [], {}, "", "space name", "a/b", "a" * 129):
            with self.subTest(value=value), tempfile.TemporaryDirectory() as directory:
                path = Path(directory) / "clusters.toml"
                encoded = json.dumps(value) if not isinstance(value, dict) else "{}"
                path.write_text('[[machine]]\nname="a"\nhost="h"\nusername="u"\npassword_keyring=' + encoded)
                with self.assertRaisesRegex(ValueError, "password_keyring"):
                    load_config(path)


class NativeKeyringTests(TimedTestCase):
    """Simulate the C API, checking ownership, bounds, cancellation, and scope."""

    def setUp(self):
        self.native = Mock()
        self.native.g_hash_table_new.return_value = 10
        self.native.g_str_hash = C.c_void_p(1)
        self.native.g_str_equal = C.c_void_p(2)
        self.native.g_cancellable_new.return_value = 20
        self.native.secret_password_lookupv_binary_sync.return_value = 30
        self.native.secret_password_storev_sync.return_value = 1
        self.native.secret_password_clearv_sync.return_value = 1
        self.cancel = threading.Event()
        self.data = b" dummy password "
        self.buffers = []

        def get_value(value, length):
            self.assertEqual(value, 30)
            length._obj.value = len(self.data)
            buffer = C.create_string_buffer(self.data)
            self.buffers.append(buffer)
            return C.addressof(buffer)

        self.native.secret_value_get.side_effect = get_value
        patcher = patch("clusterwatcher.libsecret.load_library", return_value=self.native)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_exact_attributes_and_old_schema_compatibility(self):
        self.assertEqual(lookup_password("site", "alice", self.cancel), " dummy password ")
        args = self.native.secret_password_lookupv_binary_sync.call_args.args
        self.assertEqual(args[:3], (None, 10, 20))
        self.assertEqual([call.args for call in self.native.g_hash_table_insert.call_args_list],
                         [(10, b"application", b"cluster-watcher"), (10, b"username", b"alice"), (10, b"credential", b"site")])
        self.native.secret_value_unref.assert_called_once_with(30)
        self.native.g_hash_table_unref.assert_called_once_with(10)
        self.native.g_object_unref.assert_called_once_with(20)

    def test_rotation_is_read_on_each_lookup(self):
        for password in (b"old-test-password", b"new-test-password"):
            self.data = password
            self.assertEqual(lookup_password("site", "alice", self.cancel), password.decode())
        self.assertEqual(self.native.secret_password_lookupv_binary_sync.call_count, 2)

    def test_missing_library_is_actionable(self):
        """Simulate a missing Linux library independently of the test host OS."""
        with patch("clusterwatcher.libsecret.sys.platform", "linux"), \
             patch("clusterwatcher.libsecret.C.CDLL", side_effect=OSError("sensitive detail")):
            with self.assertRaisesRegex(KeyringPasswordError, "System libsecret") as caught:
                load_library()
        self.assertNotIn("sensitive detail", str(caught.exception))

    def test_unavailable_platform_is_explicit(self):
        """Unsupported systems fail before trying to load a Linux library."""
        for platform in ("darwin", "win32"):
            with self.subTest(platform=platform), \
                 patch("clusterwatcher.libsecret.sys.platform", platform), \
                 patch("clusterwatcher.libsecret.C.CDLL") as library:
                with self.assertRaisesRegex(KeyringPasswordError, "requires Linux"):
                    load_library()
                library.assert_not_called()

    def test_empty_oversized_multiline_and_invalid_utf8_values_are_rejected(self):
        for value in (b"", b"x" * 17000, b"secret\nsecond", b"secret\x00", b"\xff"):
            with self.subTest(value_length=len(value)):
                self.data = value
                self.native.secret_value_unref.reset_mock()
                with self.assertRaises(KeyringPasswordError) as caught:
                    lookup_password("site", "alice", self.cancel)
                self.assertNotIn("secret\nsecond", str(caught.exception))
                self.native.secret_value_unref.assert_called_once_with(30)

    def test_absent_entry_is_not_a_blank_password(self):
        self.native.secret_password_lookupv_binary_sync.return_value = None
        with self.assertRaisesRegex(KeyringPasswordError, "unavailable"):
            lookup_password("site", "alice", self.cancel)
        self.native.secret_value_unref.assert_not_called()

    def test_native_error_is_freed_without_exposing_provider_message(self):
        def fail(schema, attributes, cancellable, error):
            error._obj.value = 99
            return None
        self.native.secret_password_lookupv_binary_sync.side_effect = fail
        with self.assertRaisesRegex(KeyringPasswordError, "Secret Service is running"):
            lookup_password("site", "alice", self.cancel)
        self.assertEqual(self.native.g_error_free.call_args.args[0].value, 99)
        self.native.g_hash_table_unref.assert_called_once()

    def test_timeout_cancels_native_request_and_releases_resources(self):
        cancelled = threading.Event()
        self.native.g_cancellable_cancel.side_effect = lambda _: cancelled.set()
        self.native.secret_password_lookupv_binary_sync.side_effect = lambda *_: cancelled.wait(2) and None
        with patch("clusterwatcher.keyring_password.LOOKUP_TIMEOUT_SECONDS", 0.05):
            with self.assertRaisesRegex(KeyringPasswordError, "timed out"):
                lookup_password("site", "alice", self.cancel)
        self.native.g_cancellable_cancel.assert_called_once_with(20)
        self.native.g_object_unref.assert_called_once_with(20)
        self.native.g_hash_table_unref.assert_called_once_with(10)

    def test_cancellation_interrupts_native_request(self):
        cancelled = threading.Event()
        self.native.g_cancellable_cancel.side_effect = lambda _: cancelled.set()
        self.native.secret_password_lookupv_binary_sync.side_effect = lambda *_: cancelled.wait(2) and None
        timer = threading.Timer(0.05, self.cancel.set)
        timer.start()
        self.addCleanup(timer.cancel)
        with self.assertRaisesRegex(KeyringPasswordError, "cancelled"):
            lookup_password("site", "alice", self.cancel)

    def test_precancelled_lookup_does_not_load_library(self):
        self.cancel.set()
        with self.assertRaisesRegex(KeyringPasswordError, "cancelled"):
            lookup_password("site", "alice", self.cancel)
        self.native.g_hash_table_new.assert_not_called()

    def test_store_preserves_password_and_uses_default_collection(self):
        seen = []

        def save(schema, attributes, collection, label, password, cancellable, error):
            seen.append(C.string_at(password))
            self.assertEqual(collection, b"default")
            self.assertEqual(label, b"Cluster Watcher: site")
            self.assertIsNone(schema)
            self.assertEqual(attributes, 10)
            return 1

        self.native.secret_password_storev_sync.side_effect = save
        store_password("site", "alice", " test password ")
        self.assertEqual(seen, [b" test password "])
        self.native.g_hash_table_unref.assert_called_once()

    def test_clear_is_scoped_and_reports_no_unlocked_match(self):
        self.assertTrue(clear_password("site", "alice"))
        args = self.native.secret_password_clearv_sync.call_args.args
        self.assertEqual(args[:3], (None, 10, 20))
        self.assertEqual([call.args for call in self.native.g_hash_table_insert.call_args_list],
                         [(10, b"application", b"cluster-watcher"), (10, b"username", b"alice"), (10, b"credential", b"site")])
        self.native.secret_password_clearv_sync.return_value = 0
        self.assertFalse(clear_password("site", "alice"))

    def test_invalid_store_does_not_call_library(self):
        for value in ("", "line\nbreak", "nul\x00", "x" * 17000):
            with self.assertRaises(KeyringPasswordError):
                store_password("site", "alice", value)
        for user in ("", "user\x00suffix"):
            with self.assertRaises(KeyringPasswordError):
                clear_password("site", user)
        self.native.g_hash_table_new.assert_not_called()


class KeyringCliTests(TimedTestCase):
    """Setup requires hidden input; no command or result can expose passwords."""

    @patch("clusterwatcher.keyring_password.manage_password", return_value=0)
    def test_group_username_is_default_before_a_keyring_reference_is_set(self, manage):
        machines = [replace(MACHINE, name=name, credential_group="site", password_keyring=None)
                    for name in ("a", "b")]
        with patch("clusterwatcher.cli.load_config", return_value=machines):
            self.assertEqual(main(["keyring", "store", "site"]), 0)
        manage.assert_called_once_with("store", "site", "alice")

    @patch("clusterwatcher.keyring_password.manage_password", return_value=0)
    def test_custom_keyring_reference_and_clear_also_infer_username(self, manage):
        for operation in ("store", "clear"):
            with patch("clusterwatcher.cli.load_config", return_value=[MACHINE]):
                self.assertEqual(main(["keyring", operation, "site"]), 0)
            self.assertEqual(manage.call_args.args, (operation, "site", "alice"))

    @patch("clusterwatcher.keyring_password.manage_password")
    def test_unknown_and_conflicting_matches_fail_before_prompting(self, manage):
        for machines in ([], [replace(MACHINE, password_keyring="other")],
                         [MACHINE, replace(MACHINE, name="b", username="bob")],
                         [replace(MACHINE, credential_group="site", password_keyring="different"),
                          replace(MACHINE, name="b", username="bob")]):
            with self.subTest(machines=machines), \
                 patch("clusterwatcher.cli.load_config", return_value=machines), \
                 redirect_stderr(StringIO()) as errors, self.assertRaises(SystemExit) as caught:
                main(["keyring", "store", "site"])
            self.assertEqual(caught.exception.code, 2)
            self.assertIn("--username", errors.getvalue())
        manage.assert_not_called()

    @patch("clusterwatcher.keyring_password.manage_password")
    def test_missing_config_explains_explicit_override(self, manage):
        with patch("clusterwatcher.cli.load_config", side_effect=ValueError("configuration file not found")), \
             redirect_stderr(StringIO()) as errors, self.assertRaises(SystemExit):
            main(["keyring", "store", "site"])
        self.assertIn("--username", errors.getvalue())
        manage.assert_not_called()

    @patch("clusterwatcher.keyring_password.manage_password", return_value=0)
    def test_explicit_config_and_inherited_group_reference(self, manage):
        rows = [dict(name=name, host=name, username="alice", interactive_auth=True,
                     credential_group="group") for name in ("a", "b")]
        rows[0]["password_keyring"] = "entry"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "clusters.toml"
            path.write_text(render_config(rows))
            self.assertEqual(main(["--config", str(path), "keyring", "store", "entry"]), 0)
        manage.assert_called_once_with("store", "entry", "alice")

    @patch("clusterwatcher.cli.load_config", side_effect=AssertionError("config not required"))
    @patch("clusterwatcher.keyring_password.store_password")
    @patch("clusterwatcher.keyring_password.getpass.getpass", side_effect=["test-secret", "test-secret"])
    def test_store_needs_no_config_and_does_not_print_password(self, prompt, store, _config):
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["keyring", "store", "site", "--username", "alice"]), 0)
        store.assert_called_once_with("site", "alice", "test-secret")
        self.assertNotIn("test-secret", output.getvalue())
        self.assertEqual(prompt.call_count, 2)

    @patch("clusterwatcher.keyring_password.store_password")
    @patch("clusterwatcher.keyring_password.getpass.getpass", side_effect=["first", "different"])
    def test_mismatch_does_not_modify_keyring(self, _prompt, store):
        with redirect_stderr(StringIO()):
            self.assertEqual(manage_password("store", "site", "alice"), 1)
        store.assert_not_called()

    @patch("clusterwatcher.keyring_password.store_password")
    @patch("clusterwatcher.keyring_password.getpass.getpass", side_effect=getpass.GetPassWarning("no tty"))
    def test_no_terminal_does_not_fall_back_to_echo(self, _prompt, store):
        with redirect_stderr(StringIO()):
            self.assertEqual(manage_password("store", "site", "alice"), 1)
        store.assert_not_called()

    @patch("clusterwatcher.keyring_password.getpass.getpass", side_effect=KeyboardInterrupt)
    def test_cancel_is_reported_without_traceback(self, _prompt):
        with redirect_stderr(StringIO()):
            self.assertEqual(manage_password("store", "site", "alice"), 130)

    @patch("clusterwatcher.keyring_password.clear_password", return_value=False)
    def test_clear_reports_locked_or_absent_entry_without_claiming_deletion(self, clear):
        output = StringIO()
        with redirect_stdout(output):
            self.assertEqual(main(["keyring", "clear", "site", "--username", "alice"]), 0)
        clear.assert_called_once_with("site", "alice")
        self.assertIn("absent or locked", output.getvalue())

    def test_no_get_or_password_argument_exists(self):
        for args in (["keyring", "get", "site", "--username", "alice"],
                     ["keyring", "store", "site", "--username", "alice", "--password", "dummy"]):
            with redirect_stderr(StringIO()), self.assertRaises(SystemExit) as caught:
                main(args)
            self.assertEqual(caught.exception.code, 2)


@skipUnless(os.name == "posix", "askpass requires Unix sockets")
class KeyringLoginTests(TimedTestCase):
    """Exercise the shared CLI/GUI login path without remote machines."""

    def setUp(self):
        for target, value in (("session_status", {"session_open": False}),
                              ("verify_submission_host", None),
                              ("lookup_password", "test-password")):
            module = "keyring_password" if target == "lookup_password" else "credentials"
            patcher = patch(f"clusterwatcher.{module}.{target}", return_value=value)
            setattr(self, target, patcher.start())
            self.addCleanup(patcher.stop)

    def response(self, environment, challenge):
        """Use the real private socket transport for a fake SSH challenge."""
        result = subprocess.run([sys.executable, str(ASKPASS_PROGRAM), challenge],
                                env={**os.environ, **environment}, capture_output=True,
                                text=True, timeout=2, check=True)
        return result.stdout

    def test_group_name_is_used_without_an_explicit_reference(self):
        """Automatic startup uses the group entry only when SSH asks for a password."""
        group = [replace(MACHINE, name=name, credential_group="site", password_keyring=None)
                 for name in ("a", "b")]
        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "test-password")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            self.assertEqual(establish_interactive_sessions(group, 5, lambda *_: self.fail("unexpected prompt")), [])
        self.lookup_password.assert_called_once()
        self.assertEqual(self.lookup_password.call_args.args[:2], ("site", "alice"))

    def test_implicit_entry_unavailable_falls_back_to_one_shared_prompt(self):
        """Missing entries/providers do not make group login require a keyring."""
        self.lookup_password.side_effect = KeyringPasswordError("No available entry")
        group = [replace(MACHINE, name=name, credential_group="site", password_keyring=None)
                 for name in ("a", "b")]
        requests = []
        def prompt(kind, message):
            requests.append(kind)
            return "manual-password" if kind == "password" else "123456"
        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "manual-password")
            self.assertEqual(self.response(environment, "OTP:"), "123456")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            self.assertEqual(establish_login_sessions(group, 5, prompt), [])
        self.assertEqual(requests, ["password", "otp", "otp"])
        self.lookup_password.assert_called_once()

    def test_explicit_reference_overrides_group_name(self):
        """An explicit entry is not replaced by the implicit group name."""
        machine = replace(MACHINE, credential_group="different-group")
        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "test-password")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            self.assertEqual(establish_login_sessions([machine], 5), [])
        self.assertEqual(self.lookup_password.call_args.args[:2], ("site", "alice"))

    def test_group_key_or_existing_session_does_not_read_keyring(self):
        machine = replace(MACHINE, credential_group="site", password_keyring=None)
        self.session_status.return_value = {"session_open": True}
        self.assertEqual(establish_login_sessions([machine], 5), [])
        self.session_status.return_value = {"session_open": False}
        with patch("clusterwatcher.credentials.start_interactive_session"):
            self.assertEqual(establish_interactive_sessions([machine], 5), [])
        self.lookup_password.assert_not_called()

    def test_ungrouped_machine_without_reference_does_not_read_keyring(self):
        self.assertIsNone(lookup_login_password(replace(MACHINE, password_keyring=None), threading.Event()))
        self.lookup_password.assert_not_called()

    def test_implicit_lookup_cancellation_is_not_a_prompt_fallback(self):
        machine = replace(MACHINE, credential_group="site", password_keyring=None)
        cancel = threading.Event()
        cancel.set()
        self.lookup_password.side_effect = KeyringPasswordError("Keyring operation cancelled")
        with self.assertRaisesRegex(KeyringPasswordError, "cancelled"):
            lookup_login_password(machine, cancel)

    def test_rejected_implicit_password_does_not_fall_back_to_prompt(self):
        machine = replace(MACHINE, credential_group="site", password_keyring=None)
        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "test-password")
            raise RuntimeError("Permission denied")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate) as start:
            errors = establish_login_sessions([machine], 5, lambda *_: self.fail("unexpected prompt"))
        start.assert_called_once()
        self.assertIn("update the password_keyring entry", str(errors[0][1]))

    def test_password_only_startup_never_prompts_for_otp(self):
        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "test-password")
            self.assertNotIn("test-password", environment.values())
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            errors = establish_interactive_sessions([MACHINE], 5, lambda *_: self.fail("unexpected prompt"))
        self.assertEqual(errors, [])
        self.lookup_password.assert_called_once()

    def test_mfa_shares_password_but_prompts_for_each_otp(self):
        group = [replace(MACHINE, name=name, credential_group="site") for name in ("a", "b")]
        requests = []

        def prompt(kind, message):
            requests.append(kind)
            return str(len(requests))

        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "test-password")
            self.assertEqual(self.response(environment, "One-time password:"), str(len(requests)))
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            self.assertEqual(establish_interactive_sessions(group, 5, prompt), [])
        self.assertEqual(requests, ["otp", "otp"])
        self.lookup_password.assert_called_once()

    def test_existing_master_and_key_login_do_not_read_keyring(self):
        self.session_status.return_value = {"session_open": True}
        self.assertEqual(establish_login_sessions([MACHINE], 5), [])
        self.session_status.return_value = {"session_open": False}
        with patch("clusterwatcher.credentials.start_interactive_session"):
            self.assertEqual(establish_login_sessions([MACHINE], 5), [])
        self.lookup_password.assert_not_called()

    def test_lookup_failure_is_reported_without_prompt_fallback_or_retry(self):
        self.lookup_password.side_effect = KeyringPasswordError("Unlock the desktop keyring")

        def authenticate(machine, timeout, environment):
            self.assertEqual(self.response(environment, "Password:"), "")
            self.assertEqual(self.response(environment, "Password:"), "")
            raise RuntimeError("Permission denied")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate) as start:
            errors = establish_login_sessions([MACHINE], 5, lambda *_: self.fail("unexpected prompt"))
        self.assertEqual(str(errors[0][1]), "Unlock the desktop keyring")
        self.lookup_password.assert_called_once()
        start.assert_called_once()

    def test_new_login_reads_rotated_password(self):
        self.lookup_password.side_effect = ["old", "new"]
        seen = []

        def authenticate(machine, timeout, environment):
            seen.append(self.response(environment, "Password:"))
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            for _ in range(2):
                self.assertEqual(establish_login_sessions([MACHINE], 5), [])
        self.assertEqual(seen, ["old", "new"])

    def test_rejected_password_is_not_retried_and_has_rotation_hint(self):
        def authenticate(machine, timeout, environment):
            self.response(environment, "Password:")
            raise RuntimeError("Permission denied")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate) as start:
            errors = establish_login_sessions([MACHINE], 5)
        start.assert_called_once()
        self.assertIn("update the password_keyring entry", str(errors[0][1]))

    def test_otp_retry_keeps_keyring_password_and_requests_fresh_code(self):
        requests = []
        attempts = []

        def prompt(kind, message):
            requests.append(kind)
            return str(len(requests))

        def authenticate(machine, timeout, environment):
            attempts.append(1)
            self.assertEqual(self.response(environment, "Password:"), "test-password")
            self.response(environment, "OTP:")
            if len(attempts) == 1:
                raise RuntimeError("Permission denied")
        with patch("clusterwatcher.credentials.start_interactive_session", side_effect=authenticate):
            self.assertEqual(establish_login_sessions([MACHINE], 5, prompt), [])
        self.assertEqual(requests, ["otp", "otp"])
        self.lookup_password.assert_called_once()

    def test_host_trust_and_key_passphrase_do_not_use_password_source(self):
        broker = CredentialBroker("", credential_prompt=lambda kind, prompt: "passphrase")
        self.assertEqual(broker._response("Accept host key?"), "")
        self.assertEqual(broker._response("Enter passphrase for key '/test':"), "passphrase")
        self.lookup_password.assert_not_called()

    @patch("clusterwatcher.ssh._mark_activity")
    @patch("clusterwatcher.ssh._connection_options", return_value=[])
    @patch("clusterwatcher.ssh.subprocess.run")
    def test_saved_password_limits_ssh_password_attempts(self, run, _options, _activity):
        run.return_value.returncode = 0
        start_interactive_session(MACHINE, 5, {"SSH_ASKPASS": "/helper"})
        self.assertIn("NumberOfPasswordPrompts=1", run.call_args.args[0])
        implicit = replace(MACHINE, credential_group="site", password_keyring=None)
        start_interactive_session(implicit, 5, {"SSH_ASKPASS": "/helper"})
        self.assertIn("NumberOfPasswordPrompts=1", run.call_args.args[0])

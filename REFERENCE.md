# Cluster Watcher reference

This is the detailed configuration, API, implementation, and release reference.
Start with the shorter [README](README.md) for screenshots and everyday use.

See your Slurm jobs and the GPU capacity of several clusters in one place: in
the VS Code sidebar, a browser tab, or the terminal. Cluster Watcher reuses one
authenticated SSH session per cluster, so you type your password and one-time
code once instead of on every query.

If your infrastructure as a local SLURM system only, I also recommend trying my collegue Dmitrios Duka's extension: https://marketplace.visualstudio.com/items?itemName=DhimitriosDuka.slurm-cluster-manager

<p align="center">
  <img src="docs/images/vscode-my-jobs.png" alt="My Jobs view: running, pending, completed, and failed job cards with progress bars; one expanded card shows its job ID, resources, lifecycle times, and actions" width="300">
  &nbsp;
  <img src="docs/images/vscode-cluster-status.png" alt="Cluster Status view: compact partition cards with account-aware launchability blocks, GPU and CPU specifications, and physical availability" width="300">
</p>
<p align="center"><sub>The VS Code sidebar, shown with toy clusters and jobs.</sub></p>

- **All your jobs in one list.** Running, pending, and recently finished jobs
  from every cluster, with live progress, wait estimates, dependency links,
  logs, batch scripts, and a confirm-first **End** button.
- **Where to run next.** For each partition: free GPUs, GPU model, VRAM,
  TFLOPS/s, and account-aware launch estimates for 1 to 64 GPUs.
- **Log in once.** Password and OTP are requested once per session. The
  dashboard, terminal commands, VS Code, and your own scripts all share the
  same OpenSSH connection.
- **Scriptable.** Versioned JSON APIs on `127.0.0.1` for scripts and coding
  agents.
- **Safe by default.** No dependencies and read-only out of the box. It never
  submits jobs; cancelling jobs and running remote commands are separate
  opt-ins.

## Quick start

```bash
# 1. Install (Linux/macOS; see Install for Windows and other options)
curl -fsSL https://raw.githubusercontent.com/CameronBraunstein/cluster-watcher/master/install.sh | bash -s -- --add-to-path

# 2. Describe your clusters once
cluster-watcher setup

# 3. Start the service: opens the web dashboard and feeds VS Code
cluster-watcher serve --jobs-api
```

In VS Code, install the extension, open its Cluster Watcher view, and turn on
the service instead of step 3; see [VS Code sidebar](#vs-code-sidebar).

## Contents

- [Install](#install)
- [Configure](#configure)
- [Use it](#use-it):
  [VS Code sidebar](#vs-code-sidebar) ·
  [Web dashboard](#web-dashboard) ·
  [Terminal boards](#terminal-boards) ·
  [Shared SSH sessions](#shared-ssh-sessions)
- [Reading the numbers](#reading-the-numbers):
  [availability](#gpu-availability) ·
  [job progress](#job-progress-and-dependencies) ·
  [priority](#priority-gauges) ·
  [wait estimates](#estimated-queue-waits) ·
  [GPU catalog](#gpu-catalog-and-compute-ranking)
- [APIs for scripts and agents](#apis-for-scripts-and-agents)
- [Under the hood](#under-the-hood)
- [Development](#development)
- [License](#license)

---

## Install

### Prebuilt executable (recommended)

**Linux and macOS** need `bash`, `tar`, `curl` (or `wget`), standard shell utilities,
and OpenSSH; Python is not required. The installer downloads the standalone archive for your OS and CPU
from the latest
[GitHub Release](https://github.com/CameronBraunstein/cluster-watcher/releases),
verifies its SHA-256 checksum, and installs `cluster-watcher` in
`~/.local/bin`:

```bash
curl -fsSL https://raw.githubusercontent.com/CameronBraunstein/cluster-watcher/master/install.sh | bash -s -- --add-to-path
```

Pin a release with `--version v0.1.0`. From a clone, `./install.sh` does the
same, and `./install.sh --from-source` builds the executable locally with
PyInstaller instead (Python 3.11+).

**Windows** 10 build 1809 or newer (ARM64 requires Windows 11):

```powershell
$installer = Join-Path $env:TEMP "cluster-watcher-install.ps1"
Invoke-WebRequest https://raw.githubusercontent.com/CameronBraunstein/cluster-watcher/master/install.ps1 -OutFile $installer
& $installer -AddToPath
cluster-watcher setup
```

> [!NOTE]
> Native Windows supports clusters that use SSH keys or `ssh-agent`. Windows'
> OpenSSH lacks the `ControlMaster` connection sharing needed to keep
> password/OTP sessions open, so use Cluster Watcher (and the VS Code
> extension) inside WSL for those clusters. The Windows OpenSSH Client
> optional feature must be installed.

**Supported platforms.** Release binaries cover Linux glibc 2.17+ and macOS
12+ on x86-64 and ARM64, Windows 10 1809+ on x86-64, and Windows 11+ on ARM64.
Alpine/musl Linux is not prebuilt; install from source there. Exact targets
are listed in [`release-platforms.json`](release-platforms.json) and attached
to each release as `PLATFORMS.json`.

### Other ways to install

| Method | Command |
| --- | --- |
| Python 3.11+ (no dependencies) | `pipx install git+https://github.com/CameronBraunstein/cluster-watcher` |
| Editable checkout for development | `python3 -m pip install --editable .` |
| VS Code extension | Install the release's `.vsix` with **Extensions: Install from VSIX…** (or from the Marketplace). It can download its own matching backend; see [VS Code sidebar](#vs-code-sidebar). |

If the shell cannot find `cluster-watcher` after a user-level Python install,
add the user scripts directory to `PATH` or activate the virtual environment.
From a checkout, `python3 cluster_watcher.py …` and `python3 -m clusterwatcher …`
also work. Python module names use underscores, while every command, package,
and standalone artifact is named `cluster-watcher`.

<details>
<summary><b>What the installers do</b> (files, PATH, managed profiles, aliases)</summary>

By default `install.sh` downloads `cluster-watcher-<os>-<architecture>.tar.gz` and
`SHA256SUMS` from the GitHub Release (`--version TAG`, default latest) and
refuses to install on a missing entry or checksum mismatch. It also works when
piped into `bash`, since it then needs no checkout. `CLUSTER_WATCHER_REPO`
selects another `owner/repo`, and `CLUSTER_WATCHER_RELEASE_URL` another
download base URL (including `file://` for offline mirrors). With
`--from-source` it checks for Python 3.11+ and the project files and builds in
a disposable virtual environment, so it does not install packages into your
normal Python environment.

Either way it checks for OpenSSH and writable, safe destinations, refuses to
run as root, and atomically installs a platform-qualified executable plus one
stable command shim in `~/.local/bin`:

```text
cluster-watcher-linux-x86_64
cluster-watcher
.cluster-watcher-runtime-<build-id>/
```

The immutable runtime directory holds the bundled interpreter and libraries.
Keep it beside the executable. Commands reuse it without unpacking into `/tmp`;
updates preserve older runtimes while they may still be in use. See
[standalone packaging and updates](README.md#standalone-packaging-and-updates)
for cleanup behavior and benchmarks. Older single-file releases remain supported.

The `cluster-watcher` shim passes the native per-user `clusters.toml`
automatically and selects the correct platform executable, so the command
works from any directory. On first installation, a personal `clusters.toml`
beside `install.sh` is copied there with user-only permissions; without one,
the installer asks you to run `cluster-watcher setup`. Later runs preserve
that copy. The installer refuses symbolic-link destinations and unrelated
existing commands. `--force` moves conflicting command files to a timestamped
backup before replacing them; it never overwrites the installed
configuration. Reinstalling over the earlier underscore-named prototype
migrates its managed files to a recovery backup rather than deleting them.

`--add-to-path` authorizes the installer to add `~/.local/bin` to the
appropriate Bash, Zsh, or POSIX shell profile. It verifies the persistent
profile even if `PATH` already contains that directory, backs up an existing
profile, and appends a marked entry so newly opened terminals inherit the
command. Omit the option to edit your shell setup yourself. Custom
destinations are available through `--bin-dir`, `--config-dir`, and
`--state-dir`; run `./install.sh --help` for details.

Some managed systems prohibit direct edits to `.bashrc` or `.zshrc` and source
a user-owned private file instead. When the standard profile references
`.bashrc_private`, `.zshrc_private`, or `.profile_private`, the installer
writes there, using a recognizable managed block:

```bash
# >>> cluster-watcher initialize >>>
# !! Contents within this block are managed by 'cluster-watcher install.sh' !!
export PATH='/home/example/.local/bin':"$PATH"
# <<< cluster-watcher initialize <<<
```

The uninstaller removes this exact block (and the older two-line
`# Added by Cluster Watcher install.sh` format), but not a block whose
contents were changed manually.

`install.ps1` is the Windows equivalent. It verifies the same `SHA256SUMS`,
installs the architecture-qualified executable and a stable
`cluster-watcher.exe` under `%LOCALAPPDATA%\Programs\ClusterWatcher`,
preserves configuration, and changes only the current user's PATH when
`-AddToPath` is given. `-Version`, `-FromSource`, `-Force`, `-BinDir`,
`-ConfigDir`, and `-StateDir` mirror the Unix options. A private sidecar
beside the executable keeps a custom `-ConfigDir` effective from any working
directory.

Without installing, you can instead add an interactive-shell alias to a
user-owned profile, using absolute paths to a checkout:

```bash
alias cluster-watcher='/absolute/path/to/cluster-watcher/dist/cluster-watcher-linux-x86_64/cluster-watcher-linux-x86_64 --config /absolute/path/to/cluster-watcher/clusters.toml'
```

Unlike the installer's command shim, an alias is generally unavailable to
non-interactive scripts.

</details>

### Uninstall

```bash
./uninstall.sh                 # keeps your configuration
./uninstall.sh --purge-config  # backs up and removes clusters.toml (plus any legacy gpu_profiles.toml)
```

On Windows, run `uninstall.ps1` (add `-PurgeConfig` or `-KeepPath` as
needed). It is also attached to every release:

```powershell
$uninstaller = Join-Path $env:TEMP "cluster-watcher-uninstall.ps1"
Invoke-WebRequest https://raw.githubusercontent.com/CameronBraunstein/cluster-watcher/master/uninstall.ps1 -OutFile $uninstaller
& $uninstaller
```

<details>
<summary><b>Uninstaller details</b></summary>

The uninstaller reads the installer's private manifest and removes only the
managed shim and platform executable. Removal is recoverable: files move to a
timestamped directory under `~/.local/state/cluster-watcher/` (or the Windows
state directory). If `--add-to-path` added a marked PATH block, it removes
that exact block and backs up the profile; pass `--keep-path` to retain it.
When custom directories were used, pass the same `--bin-dir`, `--config-dir`,
and `--state-dir` values. It refuses unknown manifests, symbolic links, root
execution, and paths outside the recorded installation, stopping instead of
guessing what to delete.

</details>

---

## Configure

Run the guided setup once:

```bash
cluster-watcher setup     # alias: set-up
```

It asks for each machine's name, host, optional submission host, username, scheduler, port, optional identity
file, whether it prompts for a password/OTP (and its shared credential group),
and log directories. It then optionally asks for each machine's GPU/APU models,
matching aliases, per-device VRAM, and dense FP16/BF16 Tensor throughput. It
validates the result and writes the single config file with mode `0600`; an
existing file is replaced only after confirmation and kept as
`clusters.toml.bak`.

The wizard validates configuration but does not check or install `tmux`.
Starting a persistent service from VS Code requires `tmux` on the extension
host's `PATH`; see the [extension requirements and installation commands](vscode/README.md#requirements).

To change it later, run `cluster-watcher config`. It opens the file in
`$VISUAL`, `$EDITOR`, or a native fallback (`nano`/`vim`/`vi`, or Notepad/VS
Code on Windows), validates it when the editor exits, and offers to reopen an
invalid file. You can also copy
[`clusters.example.toml`](clusters.example.toml) and edit it by hand.

**Where the file lives.** Commands read `clusters.toml` from the current
directory unless `--config PATH` is given. Installed and bundled executables
default to the per-user configuration directory: XDG on Linux,
`~/Library/Application Support/Cluster Watcher` on macOS, and
`%APPDATA%\ClusterWatcher` on Windows. `clusters.toml` and its `.bak` are
git-ignored, so personal hosts and usernames are never committed.

A minimal machine needs a unique `name`, its SSH `host`, and your `username`
(`cluster-watcher list` shows what is configured):

```toml
[[machine]]
name = "cluster-a"
host = "login.cluster-a.example.org"
username = "alice"
```

> [!IMPORTANT]
> Never put passwords in this file. Use SSH keys, an SSH agent, your normal
> `~/.ssh/config`, or the password/OTP prompts described below.

### Optional settings

| Setting | Purpose |
| --- | --- |
| `host` | One SSH host string, or an ordered array of physical login nodes for automatic selection and failover. |
| `submission_host` | Optional host name or SSH alias reached **from** the login node; scheduler queries and remote commands run there. |
| `scheduler = "auto"` | Detect `sinfo` or `condor_q` on the final submission host once per process. Set `"slurm"` or `"condor"` explicitly when both clients are installed. |
| `port`, `identity_file` | Standard SSH options. |
| `hidden = true` | Keep the entry but ignore the machine everywhere: no login, polling, listing, dashboard, or API. At least one machine must stay visible. |
| `default_partition_max_time_minutes`, `[machine.partition_max_time_minutes]` | Cap wait-probe runtimes (see [Estimated queue waits](#estimated-queue-waits)). |
| `job_log_roots` | Absolute remote directories that explicit log `path` requests must stay inside. |
| `interactive_auth`, `credential_group`, `control_persist` | Password + OTP logins and session lifetime (below). |
| `password_keyring` | Explicit Linux Secret Service entry override, inherited by credential-group peers. When omitted, try `credential_group` as the entry name and prompt normally if unavailable. See [keyring setup](README.md#save-a-cluster-password-in-your-desktop-keyring-linux). |
| `[dashboard] wait_threshold_minutes` | Pending-job labels and launchability-strip color thresholds in the browser and VS Code (see [Estimated queue waits](#estimated-queue-waits)). |

Wait probes use the smaller of their requested runtime and the partition
maximum. This example defaults to 24 hours and caps a `gpudev` development
partition at 15 minutes:

```toml
[[machine]]
name = "cluster-b"
host = "login.cluster-b.example.org"
username = "alice"
default_partition_max_time_minutes = 1440

[machine.partition_max_time_minutes]
gpudev = 15
```

### Multiple login nodes

Set `host` to an array instead of a string when several physical login nodes
serve the same cluster:

```toml
[[machine]]
name = "cluster_a"
host = [
    "login12.example.org",
    "login13.example.org",
]
username = "alice"
interactive_auth = true
control_persist = "8h"
```

This is native Cluster Watcher routing: its routing code does not parse,
generate, or modify `~/.ssh/config`. The normal SSH client may still apply an
existing SSH config. An
already-open session is reused first. Otherwise interactive login selects the
first node whose configured SSH port is reachable. Read-only status, job, log,
and wait-probe calls try the sticky successful node first and fail over on an
SSH transport failure. Remote `exec`, `shell`, job submission, and cancellation
are not replayed on another node, because repeating arbitrary or mutating
commands could execute them twice. Cluster Status shows the physical login
node used by the current session.

`job_log_roots` only limits caller-supplied `path` values for the personal log
API; logs found through Slurm do not need it. Paths are canonicalized on the
cluster before checking, so `..` and symlinks cannot escape a root:

```toml
job_log_roots = ["/home/alice/jobs", "/scratch/alice"]
```

### Two-hop SSH to a submission host

Set `submission_host` when the SSH host used for authentication is separate
from the node where scheduler commands must run:

```toml
[[machine]]
name = "cluster-a"
host = "login.cluster-a.example.org"
username = "alice"
interactive_auth = true
control_persist = "8h"
submission_host = "submit.cluster-a.internal"
```

`host` is still the login endpoint. Cluster Watcher opens and reuses its SSH
control session there, then runs a noninteractive `ssh` command **on the login
node** to `submission_host`. This covers status collection, job history, wait
probes, logs, `cluster-watcher exec`, and `cluster-watcher shell`. The setup
wizard can record this field, and `cluster-watcher sessions` and the VS Code
session dialog display the route. With multiple login nodes, the same
submission host is reached from whichever login node is active.

The login node must be able to SSH to the submission host without another
password or OTP. This might use host-based authentication, a key on the login
node, or an SSH alias in that node's `~/.ssh/config`. Cluster Watcher does not
copy credentials to the login node or enable agent forwarding. Before polling,
run `cluster-watcher login cluster-a --only` or use **Log in** in VS Code to
verify both hops and approve unknown host keys. The submission-host prompt
identifies the login node where its key is stored. If that hop requires another
secret, Cluster Watcher reports the SSH error; it will not prompt during refresh.
On hosts that disallow terminal allocation, perform the trust setup manually
or have the administrator provision the submission host's known-hosts entry.
The **open** session indicator checks the reusable login-node connection;
reachability of the submission host is reported by the actual scheduler query.

For HTCondor, `condor_status -json` supplies physical slot capacity and GPU
model names, `condor_q -json` supplies live jobs, `condor_history -json` supplies
recent terminal jobs, and `condor_userprio` may supply submitter priority and
pool share. Display groups such as **pool: H200** divide physical hosts by
advertised GPU model; **pool** aggregates all hosts. These are not Slurm
partitions, and the same host appears in its model group and in pool. Free
resources from partitionable slots and assigned resources from dynamic slots
are combined without counting `TotalSlotGPUs` twice. `GPUs_GlobalMemoryMb` can
provide per-device VRAM; TFLOPS still requires a `[[profile]]` catalog entry.
HTCondor does not offer a generic equivalent of the Slurm wait probe. The
FREE/BUSY/MULTI cells report current single-host GPU capacity by model, not an
expected start time. A job's `JobSubmitFile` ClassAd may name a readable
current `.sub` file; it is not an immutable copy of the submission.

This differs from OpenSSH `ProxyJump`: ProxyJump tunnels a connection from the
local SSH client through a jump host, so the destination still authenticates
the local client. The two-hop route here uses the SSH client and credentials
available on the login node. An existing `ProxyJump` in local OpenSSH config
can still be used for the first hop if needed.

### Password + OTP clusters

For a host that requires a password plus a one-time code, enable interactive
authentication on that machine:

```toml
[[machine]]
name = "cluster-b"
host = "login.cluster-b.example.org"
username = "alice"
interactive_auth = true
control_persist = "8h"
credential_group = "site-b"
```

Machines in the same `credential_group` share a password. When SSH asks for
one, `serve` first tries the same-named keyring entry for the configured username;
if unavailable, it prompts **once** for the group. OTPs are requested separately
for each machine only when SSH asks. Group members must use the same `username` and set
`interactive_auth = true`. A machine without `credential_group` keeps the
normal OpenSSH terminal prompts when run from a terminal. VS Code uses its
login dialogs for both grouped and ungrouped interactive machines.

An explicit `password_keyring` overrides the group-name default (or enables
a saved password for an ungrouped machine). Lookup is lazy: SSH keys and open
sessions do not read the keyring, and OTPs remain interactive. The reference is shared by the credential group; group
members cannot specify conflicting references. Each new login operation reads
the current password so rotation does not require changing TOML. A missing or
locked explicit entry fails with an actionable error, without a password-prompt
fallback or trying the group name. The implicit group lookup is optional and
falls back to manual entry when the keyring or saved password is unavailable.
A retrieved password rejected by SSH does not trigger a manual fallback.
The backend uses system libsecret directly, without secret-tool or Python GI bindings.
Use `cluster-watcher keyring store ENTRY --username USER` to save/rotate and
`cluster-watcher keyring clear ENTRY --username USER` to remove unlocked matching
entries. Omit `--username` to infer it from matching `credential_group` or
`password_keyring` entries in the selected config. Ambiguous or absent matches
require an explicit username. With `--username`, no config file is needed.
These commands never print a password.
See the [README setup and rotation instructions](README.md#save-a-cluster-password-in-your-desktop-keyring-linux).

Explicit `cluster-watcher login CLUSTER --only` and the VS Code **Log in** action
also support password-only and key/agent clusters without `interactive_auth`.
They request passwords, OTPs, and private-key passphrases only when SSH asks;
an available key or agent requires no credential dialog. Automatic terminal
startup still uses the `interactive_auth` setting described above.

For a new host, the explicit login workflow forwards OpenSSH's authenticity
prompt, including its hostname and key fingerprint. VS Code shows **Trust
this SSH host?** with **Trust Host** and cancel choices; terminal credential
groups show the same fingerprint and require an explicit `yes`. Compare the
fingerprint with a value supplied by the cluster administrator before
approving. OpenSSH writes an approved key to its configured known-hosts file
on the machine running the login workflow (the extension host in VS Code).
Each unknown host needs its own approval, even within a credential group.
Cancelling declines that connection.

Cluster Watcher does not change `StrictHostKeyChecking` or replace stored
keys. Changed-key errors must be investigated separately. If SSH policy sets
`StrictHostKeyChecking=yes`, provision the host key first; SSH will reject an
unknown key without offering a prompt. Explicit login also verifies a configured
submission hop through the existing login session, allowing its first-time
host confirmation. The hop's key is saved on the login node, and the prompt
identifies that location. Only yes/no decisions are forwarded; password, OTP,
and private-key passphrase prompts are disabled on this hop. The login node
must permit an SSH terminal for this explicit check. Routine queries remain
noninteractive. An open login session is retained and reused if the hop fails.

`control_persist` (for example `30m`, `8h`, or `1h30m`) sets how long an idle
shared connection stays open. Every machine, including key-based ones, uses
OpenSSH multiplexing; key-based machines open their shared connection on the
first query.

<details>
<summary><b>How credentials are handled</b></summary>

Cluster Watcher's copy of the password lives only in process memory while its
group starts. A saved entry (selected by `password_keyring` or the credential-group name) is stored
separately by the user's Secret Service provider. Each OTP is
held only while its machine authenticates and is cleared before the next one
is requested. Neither is written to configuration, temporary files,
command-line arguments, or environment variables. A small askpass helper
fetches the value through a user-private Unix socket. Recognized new-host
prompts receive only the user's trust decision; unrecognized prompts receive
nothing. The in-memory broker shuts down and drops its references
after startup.

If a host rejects authentication (for example, because the OTP expired before
OpenSSH finished), Cluster Watcher asks for a fresh OTP and retries once.
Already-open connections stay up. A second rejection is reported and startup
continues with the next cluster.

Control sockets live in a user-private runtime directory (`$XDG_RUNTIME_DIR`,
or `/tmp`), not your home directory, which also works on home filesystems that
do not support OpenSSH's atomic socket creation. For long-lived unattended
use, prefer an institution-approved SSH key or certificate when available.

</details>

---

## Use it

Most views are fed by one background service:

```bash
cluster-watcher serve --jobs-api
```

| Flag | Effect |
| --- | --- |
| *(none)* | Capacity snapshot, web dashboard at `http://127.0.0.1:8080/`, and the snapshot API. |
| `--jobs-api` | Adds your jobs (last 24 hours), log tails, batch scripts, cancellation, and the jobs API. Required by the VS Code **My Jobs** view. |
| `--skip-login` | Start the dashboard without interactive SSH prompts; open closed sessions with `cluster-watcher login` or the VS Code **Log in** buttons. Useful for detached startup. |
| `--command-api` | Adds the SSH session and remote-command API. Allows arbitrary remote code execution; enable deliberately. |
| `--port N`, `--no-browser` | Change the port or skip opening a browser (useful on a headless login node). |
| `--refresh SECONDS` | Refresh interval for your jobs and the page (default 15 s). Avoid lowering it much: `sinfo` loads the Slurm controller. |
| `--jobs` | Add a job-state summary to the dashboard without the jobs API. |

### VS Code sidebar

The extension adds a Cluster Watcher icon to the Activity Bar with two views:
**Cluster Status** above **My Jobs**.
It is a thin client for the service above and has no SSH or Slurm code of its
own.

**Getting started.** If no service is found, **My Jobs** and **Cluster Status**
switch to collapsed, compact offline placeholders. Expand **Cluster Status** to
use its always-visible server toggle; **Start Server** beside the off switch
explains its action. **My Jobs** points to that control instead of duplicating
it. **Run setup wizard** remains in the Command Palette. Below the cluster
cards, a thin gray divider precedes the server toggle and URL, followed by
**view sessions** and **configure clusters** on one line, separated by `|`.
**configure clusters** opens that file. Configuration and settings
commands remain
available from VS Code's Command Palette.
The placeholders disappear when the service responds, and the live job and
cluster views return. On Linux and macOS, **Start Server** launches
`serve --jobs-api --skip-login --no-browser` in a detached `tmux` session on
the VS Code extension host. The service keeps running when that VS Code window
closes or reloads. The extension then offers masked password and OTP prompts
for closed SSH sessions, without opening a terminal. Secrets travel only over
the login helper's private stdin and are never placed in arguments,
environment variables, logs, or configuration. `tmux` must be installed on the
extension host; neither the backend installer nor the setup wizard installs
it. Missing `tmux` is detected when the extension tries to start the service.
See [tmux startup troubleshooting](vscode/README.md#tmux-is-required) for
installation, Remote SSH/WSL placement, and a manual-service alternative.
If a service is already listening at
`clusterWatcher.backendUrl` (default
`http://127.0.0.1:8080/`), the extension attaches to it instead of starting
another. On first use without a `cluster-watcher` command, it offers **Install
and Add to PATH**, **Use Only in VS Code**, or **Choose Existing Executable**.
In an unpackaged Linux or macOS development checkout without release metadata,
the first choice downloads the latest release through `install.sh` and checks
its `SHA256SUMS`; a source-build fallback is also available.
As soon as the service becomes reachable, any obsolete offline state in
**My Jobs**, **Cluster Status**, or the status-bar item switches to **Loading**.
While the backend performs its first cluster collection, the sidebar retries
its temporary HTTP 503 responses every second instead of waiting for the
normal refresh interval. The job and cluster views show data independently as
soon as each endpoint is ready.
When the jobs endpoint responds first, **Cluster Status** immediately shows
collapsed cluster names and their Running/Pending/Depending bars while partition
details are still loading. The bars remain clickable; selecting a segment opens
**My Jobs** at that cluster's group, with a loading message until job cards
arrive. The later cluster snapshot fills in the details without changing which
clusters you opened. GPU-hour hover estimates appear when the detailed snapshot
is available.
If the jobs response arrives before Cluster Status opens, its per-cluster
overview stays visible when the service connection is subsequently confirmed;
the later connection event does not put an already populated view back into
**Loading**. The bottom status-bar totals come from the same jobs response,
not a separate saved total.

The tmux session is named `cluster-watcher-<12-character hash>` for the local
service URL. To inspect it, run `tmux list-sessions` and then
`tmux attach -t <session-name>` on the extension host; detach with
**Ctrl+B**, then **D**. **Stop service** asks the backend to shut down and
closes the tmux session. Closing VS Code does not stop the tmux session;
rebooting the host does. A host policy that kills user processes at logout
can also end tmux. SSH sessions can still close independently because
of network loss, remote policy, or their configured `control_persist` idle
limit. Use **Log in** to reopen one without restarting the service.

If the named tmux session exists but its HTTP service is unreachable, **Start
Server** offers **Restart Stale Session**. Confirming terminates only that
named session and starts a fresh service; cancelling leaves it untouched. If
the service becomes reachable while the prompt is open, the extension attaches
without terminating the session. Cluster Status shows an SSH-session inspection
error only when the HTTP service itself is reachable.

For a terminal-only setup, run `tmux new -s cluster-watcher`, then run
`cluster-watcher serve --jobs-api --no-browser` inside that session and
detach with **Ctrl+B**, then **D**. VS Code will attach to it when opened.

#### My Jobs

Jobs are grouped into **Running**, **Pending**, **Depending**,
**Failed Dependency**, **Completed**, **Failed (Early)**, **Failed (Timeout)**,
**Cancelled**, and a
collapsed **Archive**. **Pending** contains jobs without a dependency;
**Depending** contains queued jobs waiting for another job. An impossible
dependency remains in **Failed Dependency**. The **Running**, **Pending**, and
**Depending** sections order jobs by cluster name, then show the newest
submission first within each cluster. Job names do not determine this order.
The lists omit separate cluster labels; expand a card to see its cluster and
Slurm partition. If that is an aggregate partition, it remains the job's
partition after launch; its allocated nodes may also belong to narrower
partitions, so there is no unique narrower partition to report.
Each job is a card:

- **Collapsed:** the job name and a progress bar with run/allotted time or
  `<duration> estimated wait`. Long names end in an ellipsis; hover the
  **title** for `<cluster> <job ID> <full name>`. In every group except
  **Running**, **Pending**, **Depending**, and **Archive**, an archive-box icon
  appears
  immediately left of the progress bar, so you can archive a job without
  expanding its card.

  <img src="docs/images/vscode-title-hover.png" alt="Hovering a collapsed card's title shows the cluster, job ID, and full job name" width="300">

- **Expanded:** the job-ID badge appears to the right of the progress bar
  (click it to copy), followed by cluster, partition, and resources;
  submit/launch/limit/end times; any dependencies; and actions: **.err**,
  **.out**, **script**, plus **End** (with confirmation) for running and
  pending or depending jobs. **Running**, **Pending**, and **Depending** retain
  Archive among expanded actions; archived jobs have **Restore** there.

Click a dependency's job ID to jump to that card. Logs open as read-only
documents holding the newest 2,000 lines; **Load 2,000 Older Lines** in the
editor title bar pages backward. **script** shows Slurm's exact copy while the
job is queued or running; after it ends, it shows the current file named on
the `sbatch` command line, with a warning that it may have changed. Archives
are stored in VS Code's global state, and open/closed groups and cards survive
refreshes. Archiving or restoring a job keeps the viewport anchored to a nearby
unchanged job card rather than jumping to the top of **My Jobs**.

#### Cluster Status

Each cluster starts collapsed and can be opened to show permanently expanded,
compact partition cards ordered by compute rank. The divider below the last
cluster sits closer when that cluster is collapsed. Each partition card shows the fair-share factor
of every user/account association that Slurm explicitly ties to the partition
*or* whose account and QOS pass that partition's access rules. **FairShare:**
appears beside a compact bar above the **GPUs:** and **Nodes:** availability bars.
It has the same thickness as those availability bars and uses the pending-job
priority scale from red through neutral to green; a marker identifies the
factor's position from 0–1. The decimal value is not shown. Each matched
association gets a marker on the same bar. Hover an individual marker to
highlight it and see `account_name: rank/total` on one line, with the rank
measured among all visible associations on that cluster. Hover boxes fit their
text and stay within the sidebar; long account names wrap when needed. The overall bar has no hover tooltip. Higher factors are more favorable; rank 1 has
the highest factor and ties share a rank. This is not a rank
within that partition's pending queue or a start-time promise: age, QOS,
reservations, resource fit, and site submission policy also affect scheduling.
Slurm uses the association of the account a job is submitted under (the default
account if none is specified), with an optional partition-specific association.
It does not combine the displayed factors across accounts for one job or
automatically select the highest marker. For example, if `account_a` has factor
0.8 and `account_b` has factor 0.3, a job submitted under `account_b` uses that
association's 0.3, rather than 0.8 or their average. Site submission policies
can assign or override accounts. FairShare displays every matching association
without attempting to infer a submission account or running startup dry runs.
For a pending job,
`scontrol show job JOB_ID` shows its account and QOS, and `sprio -j JOB_ID -l`
shows its priority components when the multifactor priority plugin is enabled.
A higher fair-share factor alone does not guarantee an earlier start. See
[Slurm accounting](https://slurm.schedmd.com/accounting.html) and
[multifactor priority](https://slurm.schedmd.com/priority_multifactor.html).

On the first successful connection after the server starts, Cluster Watcher
collects `scontrol show partition` access rules, `sacctmgr show assoc` user
QOS, and account ancestry once per cluster and caches them until the service
restarts. Failed rule queries are retried after ten minutes. Some sites hide
account rows from `sacctmgr`; in that case, a
user-scoped `sshare --users` query supplies the indented parent-account tree.
Inherited access is resolved through that tree, never by matching an
account-name prefix. For example, an unscoped
`gpu_v100_bs_default` association may appear on `gpu-v100` when that account
descends from its `AllowAccounts=gpu_v100` parent and its QOS is allowed there.
The matching is conservative: unknown ancestry/QOS or restricted Unix groups
leave the association unmatched. The interface omits unmatched associations;
they remain in the snapshot API. A partition without a confirmed match shows
an unavailable track instead of an account marker; mapping errors remain in
the API and accessible labels. If an administrator changes access rules,
restart the service to recollect them. Fair-share *factors* change over time,
so `sshare` is still queried at most once every ten minutes (five-second
limit). The browser dashboard follows the same rule.

A partition card shows the partition name and
[launchability strip](#estimated-queue-waits), followed by the best GPU's model,
VRAM, TFLOPS/s, CPU-thread total, and aligned **GPUs:** and **Nodes:**
availability bars whose fractions end in **Free**. Hover a launch block for its exact estimate, the GPU model for its full
name, the VRAM amount
for its label, or the thread count for its CPU-thread label. Hover **GPUs:**
for the GPU resource breakdown (idle, allocated, reserved, drained, and other
unavailable categories), or **Nodes:** for the partition's node-state
breakdown. Partition cards do not collapse and do not
repeat the launch estimates in a graph. A narrow card moves the complete
launchability strip flush left below the partition name instead of compressing
both onto one unreadable line.

The availability labels begin flush with the card's left edge and share one
compact column, so both bars start at the same position. A small gap separates
each bar from its fraction; trailing **Free** labels do not use a separate
alignment column. The bars stretch with the sidebar and give up width to longer
fractions when needed. Each card reserves the same count width for both bars,
so their right edges line up in a roomy sidebar. On a tight sidebar, a longer
fraction takes space from only its own bar. At very narrow widths, an
abbreviated fraction reveals its complete value on hover.

If a cluster's interactive SSH session closes, its summary replaces the
job-ratio bar with **Log in**. A cluster in a
`credential_group` also shows **Log into all machines on `<group>`**. The first
action targets only that cluster; the second reuses the shared password for
all closed group members. Password/OTP requests appear as masked VS Code input
boxes.

Each cluster's always-visible summary line includes an active-job ratio bar:
running jobs fill it in blue, independent pending jobs in red, and
dependency-held jobs in dark maroon. Each segment's hover text shows its job
count on the first line and estimated GPU-hours on the second, with no
separator or approximation symbol. Running uses each job's GPU allocation times its
remaining Slurm time limit; Pending and Depending use requested GPUs times the
requested time limit. The estimate is unavailable when a job in that group
lacks a GPU count or time limit. These are upper-limit resource estimates,
not predictions of actual runtime or queue wait. GPU counts from live Slurm
GRES requests are multiplied by the requested node count when an allocated
GPU total is not available from accounting. The segment gains a
white outline on hover. The bar matches the thin job progress bars
and stays empty when no active jobs exist.

If one cluster's refresh times out, a yellow warning triangle appears beside
its summary bar. Hover it for the error and **Latest update: HH:MM:SS date**
in local time; the timestamp is the last complete update for that cluster.
The last successfully collected
partition cards and job counts remain visible while the service retries;
they are stale until that cluster responds again. **My Jobs** also keeps its
last known jobs and accounting for that cluster. A cluster with no earlier
result shows the warning without invented capacity or job counts.
On startup, clusters appear in configuration order with **Loading…** markers;
each completed cluster becomes usable immediately while others are still
being queried. The sidebar checks once per second until all initial cluster
queries have responded, then returns to its configured refresh interval.

In an expanded **My Jobs** card, the GPU/APU number is the total for the job.
An APU profile makes the card say **APU** and provides its model name even
when Slurm exposes only a generic GPU GRES count, as on Viper's MI300A nodes.
Hover the count for the model, or a count for each model on a mixed-model job.
The count and **GPU**/**APU** label stay on one line. Cluster, partition,
nodes, accelerators, and CPUs may wrap as separate fields in a narrow sidebar;
their slash or dot separator appears only when adjacent fields share a line.
Models come from typed Slurm GRES/TRES or the allocated nodes' inventory.
An untyped request on a node with multiple GPU types, or a completed job whose
untyped allocation spans different node models, cannot be resolved reliably
and shows **GPU model unavailable** (or **APU model unavailable** for an APU).
Click the cluster name to jump to its heading in **Cluster Status** without
changing whether that cluster is expanded; click the partition name to jump to that
partition's card, which briefly gets a blue highlight. The metadata line has
no general hover tooltip.
Submitted, Launched, Ended, and Limit each occupy one compact line. The label
has no colon; day/month followed by local time sits against the card's right edge.
The year is omitted here even when the configured date format includes one.
Long dependency details may wrap onto additional lines.

Click a colored segment to open **My Jobs** at that cluster's jobs in the
matching **Running**, **Pending**, or **Depending** group. A collapsed group
opens automatically. Archived jobs remain in **Archive** and are not shown
in the active group.

The VS Code status bar retains the active-job counts. Its hover text shows
only the last refresh time and a link prompt for **My Jobs**. **My Jobs** shows
**Last update** below **Archive**. **Cluster Status** shows **Last update**
above **view sessions | configure clusters**.

The **configure clusters** link at the end of Cluster Status opens the selected
`clusters.toml`; if it is missing, the extension offers the setup wizard. Each
summary shows only the cluster name and job-ratio bar. Thin gray lines
separate cluster groups. The active login node is available in the session dialog.
Cluster disclosures use the browser's same native marker as the My Jobs groups,
so their triangles have exactly the same size.
Below the divider, the service toggle remains available while cluster data is
loading or the backend is offline. The dashboard URL appears when it is running.

#### Integrated service and SSH status

The service control lives in the **Cluster Status** footer. Its compact line
puts a small start/stop toggle on the left and preserves the linked local
dashboard URL at the sidebar's minimum width. Both tmux and independently
started services show only the dashboard URL, without a redundant status label.
Hovering the URL shows the service process ID and start time. The green/on
toggle says **Stop service** on hover; the gray/off toggle says **Start service**
and has **Start Server** beside it.

Cluster Status shows reusable SSH-session state; there is no separate Server
Status view. **view sessions** and **configure clusters** share one line with a
`|` separator. **view sessions** opens the **SSH Sessions** popup, a
selectable dialog inside Cluster Status that spans nearly the full view width, with one scrollbar and an **×** close
button close to the upper-left edge. Each entry shows `name: username@node`
followed by `🕒 HH:MM left` on the next line (hours and minutes). Popup text uses the gray **My Jobs** update color at a slightly larger size,
with a larger **×** close control. Cluster and login names share one line as
`name: username@node`, without extra indentation. Long account names wrap
within the login address instead of moving the whole address below the colon. Cluster Status partition
cards and My Jobs cards have square corners. Black side borders and
inner padding give the text breathing room. While the popup is open, the
background scrollbar is hidden and the sole visible scrollbar scrolls sessions.
Sessions follow the machine order in `clusters.toml`. Gray lines separate the
popup heading and each session. The popup height fits
its content and stays centered, with minimal space below the last session and a viewport height
limit for scrolling long lists. Cluster headings and their gray dividers use
compact spacing.
A logged-out interactive cluster shows
the scoped login actions described above instead. Its **Refresh** action checks
the capacity snapshot, service process, and SSH-session inventory together.
Stopping an attached service
requires confirmation and warns that other connected clients will be
disconnected. The managed process stops with the extension host; its OpenSSH
masters can remain reusable for their configured
`ControlPersist` period. Start `cluster-watcher serve` separately when the HTTP
service itself must outlive VS Code, and do not use **Stop service** from an
attached sidebar when it should remain available.

#### Refreshing, notifications, and settings

Each view heading has its own **Refresh** button, and **Cluster Watcher:
Refresh Sidebar** refreshes both. A `Last update` line under each heading
shows when data last changed. Unchanged refreshes cost almost nothing (the
service answers `304 Not Modified`), and progress bars and waits keep counting
locally in the meantime. Cluster Status requests the compact snapshot summary,
which retains aggregate availability and wait data without transferring the
per-node arrays used by routing clients.

| Setting | Default | Effect |
| --- | --- | --- |
| `clusterWatcher.backendUrl` | `http://127.0.0.1:8080/` | Service to attach to. Never point it at an untrusted or public service. |
| `clusterWatcher.autoStart` | `false` | Start the managed background service when VS Code opens (off so masked MFA prompts never appear unexpectedly). |
| `clusterWatcher.configPath` | — | Use a configuration file other than the default. |
| `clusterWatcher.notifications` | `all` | Notify when a job completes, fails, or is cancelled (`all`, `failures`, `off`). |
| `clusterWatcher.statusBar` | `true` | Show `N running · M pending`, plus `· D depending` when needed (or **offline**), in the status bar. |
| `clusterWatcher.dateFormat` | `DD.MM.YYYY` | Date tokens `YYYY`, `YY`, `MM`, `DD`; times are 24-hour local `HH:mm`. |
| `clusterWatcher.executable` | — | Legacy fallback; choose executables with **Manage Backend Installation**. |

See [`vscode/README.md`](vscode/README.md) for every view detail.

<details>
<summary><b>Backend installation, Remote SSH, and WSL</b></summary>

Managed installation downloads the native backend for the extension host's
OS and architecture. The download is pinned to the extension's exact version,
size-bounded, and checked against a SHA-256 digest embedded in the VSIX
before it is smoke-tested and atomically installed. Unsupported architectures,
macOS/Windows versions, and Linux glibc versions are rejected before
download. Every managed or selected executable is checked with `--help`
before use; a broken choice shows a **Manage Backend** button.

**Cluster Watcher: Manage Backend Installation** switches between the managed
and an existing executable, adds or removes the managed directory from the
user PATH, repairs/updates it, or uninstalls it. **Use Only in VS Code** adds
the managed directory to new integrated terminals without changing PATH;
**Install and Add to PATH** also makes `cluster-watcher` available to system
terminals. Only the exact Unix profile block or Windows user-PATH entry
recorded in the ownership manifest is removed later. Uninstalling keeps your
configuration, and uninstalling the extension does not silently remove a
backend you exposed to normal terminals.

Managed backends live under `~/.local/share/cluster-watcher/vscode-backend`
(Linux), `~/Library/Application Support/Cluster Watcher/vscode-backend`
(macOS), or `%LOCALAPPDATA%\Programs\ClusterWatcher\vscode-backend`
(Windows). This is per extension host: local, WSL, Remote SSH, and container
hosts each choose separately. Workspace Trust is required because the
extension downloads and runs a native program and opens SSH sessions.

The extension is a workspace extension: under Remote SSH it runs on the remote
development host, together with the executable and its shared SSH sessions.
Sessions on your laptop are separate. The executable it launches uses the same
user-private OpenSSH `ControlPath` (derived from local user, remote user,
host, and port) as a separately started one, so each recognizes sessions the
other created, as long as both run on the same machine, as the same user, with
the same `clusters.toml`.

The Activity Bar icon (three server boxes under a magnifying glass) was made
for this project and is dedicated under CC0-1.0; see
[`vscode/media/LICENSE.txt`](vscode/media/LICENSE.txt).

</details>

### Web dashboard

`cluster-watcher serve` opens `http://127.0.0.1:8080/`. It shows:

- **My jobs** (with `--jobs-api`): collapsible **Running**, **Pending**,
  **Depending**, **Failed Dependency**, **Completed**, **Failed (Early)**,
  **Failed (Timeout)**, and **Cancelled** groups covering the last 24 hours.
  Each card shows name, ID, progress, and a
  completion/start estimate; hover the title for the full name. Expand a card
  for location, state, resources, lifecycle times, and **Archive**, **Open
  .err**, **Open .out** (a bounded 100-line tail). Sort controls order cards by
  name, location, state, progress, resources, or time. Archives live in the
  browser's local storage for this origin. The default web order uses state
  and then cluster/job ID within each group. Use the **Sort** controls to
  order by name, submission time, or another column.
- **Cluster capacity:** collapsed cluster headings with blue Running, red
  Pending, and maroon Depending segments. Click a segment to reveal that
  cluster's jobs. Expanded clusters contain compact partition summaries with
  per-device specs, fair-share markers, free GPU and free node bars, and
  launch-wait squares. Expand a partition for the individual nodes; each node
  shows GPUs as large cells above CPUs as small cells. Blue outlines mark
  resources used by your running jobs.
- A small countdown clock beside the title shows the time until the next
  refresh, or `Refreshing…` while one is in flight.

Open/closed sections survive automatic refreshes while the page stays open.
On startup the page retries every second and shows each cluster as its result
arrives. A slow cluster does not hold back the others. If a later refresh
times out, its last known partition and job information remains visible with
a yellow warning triangle; hover the triangle for the error. Such data is
stale until that cluster responds again.

> [!WARNING]
> The service binds to `127.0.0.1` and has no authentication or TLS. To view
> it from another machine, use an SSH tunnel
> (`ssh -L 8080:127.0.0.1:8080 user@login-node`). `--host 0.0.0.0` exposes
> cluster names, hosts, nodes, and utilization and must be protected by a
> firewall or an authenticated HTTPS proxy; `--jobs-api` and `--command-api`
> refuse to start on a non-loopback host.

### Terminal boards

```bash
cluster-watcher status            # capacity board, once
cluster-watcher status 15         # refresh every 15 s
cluster-watcher status cluster-a  # only some clusters
cluster-watcher jobs              # your jobs board
cluster-watcher jobs 15
```

`status` prints one table per cluster, preceded by a personal job mix and
followed by each partition's free-node and mapped fair-share lines. With toy
data the main table looks like this
(colors omitted):

```text
## alpha ##
PARTITION  GPU NAME          VRAM   TFLOPS/S  GPU AVAILABILITY  WAIT TIME · JOB UP TO 1 HOUR · GPU COUNT  CPU THREADS
                                                                1    2    4    8    16   32    64
──────────────────────────────────────────────────────────────────────────────────────────────────────────────
gpu-large  NVIDIA H100 80G…  80G    989       [░███████] 6/64   now  2m   25m  3h   14h  2.5d  n/a  1024
gpu-small  NVIDIA A100-SXM…  40G    312       [░░░█████] 19/48  now  now  5m   40m  6h   n/a   —    768
debug      NVIDIA GeForce …  24G    71        [░░░░░░░░] 8/8    now  now  now  1m   —    —     —    64
WAIT N/A gpu-large [64 GPU]: Requested node configuration is not available
WAIT N/A gpu-small [32 GPU]: Requested node configuration is not available
```

`jobs` lists running, pending, depending, completed, failed, and cancelled
jobs from the last 24 hours, grouped under `### RUNNING ###`-style headings,
with ID, name,
cluster, partition, resources, progress, and submit/launch/end times (local
timezone). Active groups sort first by cluster, then newest submission time.
**Pending** means no dependency is holding the job; **Depending**
means the job is held by one; impossible dependencies use
`### FAILED_DEPENDENCY ###`. Running bars are blue (elapsed vs. limit);
pending bars are red and advance toward Slurm's estimated start, or say why
there is no estimate.

With an interval, both boards run full-screen like `top`: arrow keys, Page
Up/Down, Home, and End scroll; `q` or `Ctrl-C` exits and restores your
terminal. Redirected output stays plain (no colors or cursor codes, also when
`NO_COLOR` is set), and narrow terminals switch to a two-line layout. `status`
also accepts `--jobs` (legacy `squeue` summary), `--json`, and `--dry-run`
(one-shot only). Both commands reuse open shared sessions and only prompt for
clusters whose session is missing.

<details>
<summary><b>Terminal board details</b></summary>

Columns size themselves to their content instead of stretching across a wide
terminal. Launch time is shown for running, completed, and failed jobs; end
time for completed and failed jobs; other states show `—`. Job arrays appear
one task per row with canonical `ARRAY_JOB_ID_TASK_ID` IDs, and pending rows
keep the node, GPU, and CPU counts requested in `squeue`. Slurm times are
collected in UTC and shown in the local timezone.

Live mode uses an alternate screen, so old boards do not pile up in
scrollback, and scroll keys are consumed without echo and kept across
refreshes. This also works in integrated terminals that report `TERM=dumb`.

In live `status`, partitions are probed concurrently, each with a ten-second
budget and a ten-second per-probe limit; shapes the budget did not reach show
`?`. Successful estimates are cached for ten minutes and failures retried
after 30 seconds, while capacity refreshes at the requested interval. Failed
clusters are reported independently, so other clusters still show results.
Use `--help` on either command for interval and SSH-timeout options.

</details>

### Shared SSH sessions

`serve` keeps one authenticated OpenSSH connection open per cluster. For a
multi-node machine, that connection belongs to the currently selected physical
login node and later processes discover it by checking the configured pool.
Another terminal on the same machine, as the same user, can use it without
typing the password or OTP again:

```bash
cluster-watcher sessions                          # which sessions are open, and for how long
cluster-watcher exec cluster-b -- nvidia-smi -L   # run one command
cluster-watcher exec --timeout 600 cluster-b -- bash -lc 'cd ~/project && python3 train.py --help'
cluster-watcher shell cluster-b                   # interactive shell
```

These commands do not need `--command-api`. `exec` relays stdout/stderr and
exits with the remote status. It has no time limit unless you give
`--timeout SECONDS` (status 124 on expiry) and keeps at most 1 MiB per output
stream. Neither `exec` nor `shell` logs in or silently reconnects: an unknown
machine or closed session fails with a clear message.

`sessions` shows each machine's estimated remaining idle lifetime
(`sessions --json` returns the same document as `/api/v1/sessions`). OpenSSH
does not expose its exact expiry, and activity from unrelated SSH clients is
invisible, so the value may be `unknown` or approximate. A session may outlive
`serve` until its `control_persist` idle period expires.

#### Log in again after a session closes

A login node can close a session (restart, network interruption, session
limit), after which refreshes fail with errors like `Permission denied
(gssapi-with-mic,password)`. Reopen it without restarting `serve`:

```bash
cluster-watcher login cluster-b   # this machine and its credential group
cluster-watcher login cluster-b --only  # only this machine
cluster-watcher login             # every configured machine
```

Open login sessions are reused; configured submission hops are still checked.
A named machine brings the rest of its `credential_group`, so a requested
password is shared and each requested OTP is separate. Password-only and
key/agent logins also work, with no unnecessary OTP prompt; `--only` suppresses
group expansion. The running
service picks up the session on its next
refresh. The service detects closed sessions itself (`ssh -O check`) and
reports `login_required: true`, so the web dashboard and VS Code offer the
login. Sessions send keepalives every 30 s (`ServerAliveInterval=30`,
`ServerAliveCountMax=4`), so idle sessions survive firewalls and broken ones
are noticed within about two minutes.

---

## Reading the numbers

### GPU availability

The **GPUs:** bar shows **schedulable idle** GPUs in green, then everything
else in red, followed by `schedulable idle / total`. Its tooltip accounts for
the GPUs behind each color as idle, allocated, reserved, drained, down, or
another applicable unavailable category. An unallocated GPU on a
drained, down, maintenance, rebooting, powered-off, reserved, failed, or
unresponsive node is deliberately **not** counted as available. Hover the bar
in a graphical view for this GPU-level breakdown; zero counts are omitted.

The **Nodes:** bar directly below it counts only fully idle, schedulable
nodes in green. Mixed nodes can contribute free GPUs to the GPU bar but remain
red in the node bar. Its fraction is `fully idle / total nodes`, and its
tooltip gives the node-state breakdown (idle, mixed, full, reserved, drained,
down, …).

GPU requests are recognized in both Slurm's `gpu:TYPE:COUNT` GRES form and the
`gres/gpu:COUNT` form. When Slurm leaves `Gres`/`GresUsed` empty, collection
falls back to `CfgTRES`/`AllocTRES`, and a generic GPU total is never added to
its model-specific breakdown. AMD MI300A APUs count as GPUs, as Slurm schedules
each as one `gres/gpu`.

### Job progress and dependencies

| Job | Progress shows |
| --- | --- |
| Running | Elapsed vs. full time limit (Slurm `%M` and `%l`, with `%L` as fallback), from the real start of the allocation. Advances locally between refreshes. Unlimited limits are shown as text. |
| Pending, with an estimate | A red bar from submission toward Slurm's expected start, labelled `<duration> estimated wait`. |
| Pending, no estimate | **no estimate available** (no empty bar), or the priority gauge when one exists. |
| Pending on a dependency | `dependency:<type> <job ID>`; click the ID to jump to its card. |
| Completed / failed | Recorded runtime vs. the time limit kept in accounting. A zero duration shows `<1m`. |

Expected starts come from `squeue --me --start` (backfill's current
projection). They are not reservations: priorities, new jobs, reservations,
or jobs ending early can move them, and clusters without backfill may not
provide one.

In an expanded card, each dependency ID is followed by a clock (waiting), a
green check (satisfied), or a red ✕ (failed); hover it for details. Slurm
usually drops satisfied IDs from its dependency field, so checks appear only
while the ID is still known. A job whose overall dependency can never be met
moves to **Failed Dependency**. Slurm's `TIMEOUT` state goes to **Failed
(Timeout)**; every other failure state goes to **Failed (Early)**.

The web dashboard rounds pending estimates into buckets (`< 5 minutes`,
`< 30 minutes`, `< 1 hour`, `< 2 hours`, then the nearest hour). Change the
boundaries with positive, strictly increasing minute values:

```toml
[dashboard]
wait_threshold_minutes = [5, 30, 60, 120]
```

Hovering a web-dashboard node card shows whether its GPUs are free now or the
earliest visible running-job end time, as a hint, not a guaranteed start.

### Priority gauges

Pending jobs get a number-free gauge when a global queue rank is available, or
when at least two of your visible pending jobs on that cluster have numeric
Slurm priorities. Hovering a bar gives the following two-line readout:

```text
Global priority <rank> / <all pending>
Your priority <rank> / <your pending>
```

Rank 1 has the highest Slurm score. Tied scores share a rank. The
global population is every pending array task visible through `squeue` on that
cluster; the user population contains only your visible pending jobs there. If
the cluster denies the queue-wide query, the first value says **unavailable**.
The bar's marker visualizes the global rank, with rank 1 at the green end. If
the global rank is unavailable, it falls back to the rank among your pending
jobs. The hover always identifies both scopes. The **Priority** text immediately
to the left of each bar has a short hover explaining that lower rank numbers
are considered sooner, although scheduling policy and resource fit can change
the start order.

A better rank usually means earlier consideration than lower-ranked,
resource-compatible jobs. It is not a guaranteed launch order, probability,
or start-time forecast: QOS and scheduling tiers, reservations, resource fit,
and backfill can all change which job starts. The gauge normally sits in the
expanded card; without a start estimate it replaces that message in the
collapsed summary. Opening the card moves the gauge into the expanded details.
Partitions deliberately do not show `PriorityJobFactor`, because that policy
component is not a meaningful measure of availability to the user.

The previously displayed large number was Slurm's raw `Priority` value. It is
a weighted scheduling score whose ingredients and scale are configured by each
cluster; common factors include job age, fair-share, QOS, partition, and job
size. Higher scores are generally considered first within the same scheduling
tier when a job fits the available resources. A value such as `4,884,753` has
no useful standalone meaning, cannot be compared across clusters, and changes
as the queue and its age/fair-share components evolve. Cluster Watcher therefore
shows both the cluster-wide and user-specific ranks while retaining the
scheduling caveats above. The global histogram is computed remotely and joins
the existing batched SSH refresh, so the complete queue is not transferred to
the local machine and no extra SSH login is opened.

### Estimated queue waits

Cluster Watcher asks Slurm when a hypothetical job **would** start, using
`sbatch --test-only`; nothing is submitted or run. For each GPU partition it
probes 1, 2, 4, … up to 64 GPUs. Browser partition headings and the always-open
VS Code partition cards show those shapes as labeled blocks, colored by the
estimated wait for a one-hour job (or the partition's shorter maximum runtime):
dark green below the first threshold, green below the second, yellow below the
third, orange below
the fourth, and red above it. The defaults are 5, 30, 60, and 120 minutes and
come from `dashboard.wait_threshold_minutes`. Black `×` blocks are rejected by
account/QOS policy, gray blocks are unavailable or unprobed, and striped `—`
blocks exceed the partition's total GPU capacity. Hover any block for the
exact runtime, estimated wait, or Slurm error. Successful wait tooltips end at
“estimated wait”; the terminal retains the corresponding `WAIT TIME` columns.

`now` means immediate placement, and `—` means the partition has fewer GPUs
than requested. Estimates reflect **your** account, QOS, fair-share, and the
current queue. They are Slurm's projection, not a reservation. Probes refresh
every ten minutes, independently of the normal refresh, so check
`wait_estimates_updated_at` in the API.

#### Why a wait has no estimate

| Label | `error_kind` | Meaning |
|---|---|---|
| `DENY` | `denied` | Your account may not use the partition. |
| `min` | `minimum` | Below the partition's minimum GPU request (`QOSMinGRES`); larger requests may work. |
| `limit` | `limit` | Over a QOS, association, per-node GPU, or time limit for your account. |
| `n/a` | `unavailable` | No node can run it now, for example because all are drained or powered down. |
| `ERR` | `timeout`, `error` | A real failure: Slurm did not answer within 60 seconds, or another error. |
| `?` | `budget` | Not probed: the partition's time budget ran out first. |
| `…` | — | The cluster's first round of probes has not finished yet. |

Only `ERR` is worth investigating; the others describe your account's policy
or the cluster's state. Hover a wait to see Slurm's message. The terminal
lists them under the table as `WAIT DENIED`, `WAIT MIN`, `WAIT LIMIT`,
`WAIT N/A`, or `WAIT ERROR` lines.

<details>
<summary><b>How probes are shaped and scheduled</b></summary>

Batch-mode probing matters on sites that limit every `srun` allocation to
short interactive walltimes, even in test-only mode. Shapes use 1-hour,
12-hour, and 24-hour walltimes, because backfill's expected start depends on
duration, each capped by the partition's configured maximum (duplicate capped
durations are probed once). Requests larger than one node are probed only for
the shortest walltime.

Each probe requests the fewest highest-capacity nodes that can provide the GPU
total (64 GPUs on eight-GPU nodes becomes an eight-node job), one task per
node (`--ntasks-per-node=1`; with a single task Slurm would silently shrink a
multi-node request), and 1024 MiB of host memory per GPU as an explicit
per-node `--mem` (some site filters do not accept `--mem-per-gpu`). The
memory is returned as `memory_mb`. GPUs are requested with `--gres=gpu:N`; if
a submission filter says that requested no GPUs, the probe is retried with
job-wide `--gpus=N` in the same SSH call. A "More than N gpus per node"
refusal is a policy limit and is not retried. `QOSMinGRES` failures are not
copied to larger GPU counts, since a larger request may satisfy them.

All shapes of a partition run in order in one SSH call. Clusters remain
concurrent, but a process-wide pool permits at most four partition SSH batches
at once across all clusters. The first round waits 30 seconds so login and the
normal capacity collection settle before controller-intensive probes begin.
Each `sbatch --test-only` may take up to 60 seconds, and a partition starts no
further probes after 240 seconds. Successful messages are parsed from both
stdout and stderr, and every scheduled refresh retries every probe. Slurm
start times without a UTC offset are interpreted in the service host's local
timezone.

</details>

### GPU catalog and compute ranking

GPU model, VRAM, and TFLOPS/s come from optional `[[profile]]` entries in the
same `clusters.toml` as your machines. See
[`clusters.example.toml`](clusters.example.toml), or add profiles through
`cluster-watcher setup`. Without profiles, no GPU details are shown and
partitions are ranked by GPU count. Normalized aliases and repeated label
matches are cached for the selected configuration, avoiding repeated regular
expression scans while thousands of nodes are summarized. Malformed profiles
or unknown cluster names are reported during configuration validation. There
is no second config file.
If upgrading from an earlier version, append the `[[profile]]` sections from
your old `gpu_profiles.toml` to `clusters.toml`; the old file is no longer read.
Keep a backup until you verify the display. The installer no longer copies the
old catalog.

Every `[[profile]]` needs a `cluster` equal to a `[[machine]].name`, because
partition and GRES labels are local to a cluster (an `a100` label never
borrows another cluster's profile). Profiles store per-GPU VRAM and dense
FP16/BF16 Tensor/Matrix throughput without sparsity. Aliases match GRES types,
partition names, and node names, so generic partitions can be identified from
node-name prefixes. Set `device_type = "apu"` for an APU profile; the default
is `"gpu"`. Existing MI300A profiles and profiles with an exact `apu` alias
are recognized as APUs even without this new field. The setup wizard asks for
GPU or APU when creating a profile.

Partitions are ranked by their best single GPU: VRAM, then throughput, then
CPU threads. `*-all` partitions fully covered by specific partitions are
listed last as aggregates; do not add their totals to the others. In the web
dashboard, node cards inside a partition are ordered by idle GPUs, then idle
CPUs.

---

## APIs for scripts and agents

All endpoints are served by `cluster-watcher serve` on `127.0.0.1:8080` and
return JSON.

| Endpoint | Needs | Purpose |
| --- | --- | --- |
| `GET /api/v1/service` | — | Local service process ID and start time. |
| `GET /api/v1/snapshot` | — | Capacity, hardware, and wait estimates; add `?detail=summary` to omit per-node arrays. |
| `GET /api/v1/jobs` | `--jobs-api` | Your active and recent jobs. |
| `GET /api/v1/jobs/{cluster}/{job_id}/log` | `--jobs-api` | Bounded, pageable log tail. |
| `GET /api/v1/jobs/{cluster}/{job_id}/script` | `--jobs-api` | The job's batch script. |
| `POST /api/v1/jobs/{cluster}/{job_id}/cancel` | `--jobs-api` | Cancel one of your jobs. |
| `POST /api/v1/jobs/{cluster}/{job_id}/hold` | `--jobs-api` | Hold one owned Slurm or HTCondor job; JSON `{"stop_running": true}` explicitly permits interrupting a running job. |
| `POST /api/v1/shutdown` | — | Gracefully stop the local service. Loopback JSON requests only. |
| `GET /api/v1/sessions` | — | Loopback-only open SSH sessions and their estimated lifetime. |
| `POST /api/v1/commands` | `--command-api` | Run a command over an existing session. |

[`AGENT_CAPABILITIES.md`](AGENT_CAPABILITIES.md) is a copy-ready guide for
coding agents. It separates observation from cancellation and remote
execution and covers discovery, log paging, session reuse, and scheduling
uncertainty. Paste it into another project's `AGENTS.md` to use Cluster
Watcher as that project's cluster source.

`/api/status` is the web page's internal, unversioned payload; scripts should
use the versioned endpoints. Incompatible changes get a new URL version.

### Snapshot

```bash
curl --fail --silent http://127.0.0.1:8080/api/v1/snapshot | python3 -m json.tool
```

```python
import json
from urllib.request import urlopen

with urlopen("http://127.0.0.1:8080/api/v1/snapshot") as response:
    snapshot = json.load(response)

for cluster in snapshot["clusters"]:
    for partition in cluster["partitions"]:
        print(cluster["name"], partition["name"], partition["gpus"]["schedulable_idle"])
```

It returns `200`, or `503` with `Retry-After: 1` before the first collection
finishes. Responses are `Cache-Control: no-store`. Usernames and personal job
details are excluded. Treat the snapshot as infrastructure data: it contains
cluster names, hosts, node names, capacities, and utilization.

Use `/api/v1/snapshot?detail=summary` when individual node names and resources
are unnecessary. It preserves cluster and partition totals, model summaries,
node-state and unavailable-GPU state counts, fair share, and wait estimates,
but omits each partition's `nodes` array. The VS Code sidebar uses this much
smaller representation; the default remains the full routing document for
compatibility.

<details>
<summary><b>Snapshot schema</b></summary>

| Top-level field | Meaning |
| --- | --- |
| `schema_version` | Contract version, currently `1.0`. |
| `generated_at` | ISO 8601 time of the underlying status collection. |
| `status_refresh_seconds` | Normal node/partition refresh interval. |
| `wait_probe_refresh_seconds` | Slower `sbatch --test-only` refresh interval. |
| `wait_threshold_minutes` | Configured launch-wait boundaries used to color browser and VS Code blocks. |
| `clusters` | All configured clusters, including unreachable ones. |

Each cluster has its `name` and `host`, `reachable`, `collecting`,
`resource_data_complete`, `last_success_at`, collection errors, unique cluster-wide resource
totals, `wait_estimates_updated_at`, and every known partition. `user_jobs`
contains current `running`, independent `pending`, and dependency-held
`depending` counts for compact status clients.
`last_success_at` is the ISO timestamp of the last complete status refresh for
that cluster and remains unchanged after a failed attempt; it is `null` before
any complete result.
`scheduling`
holds `scheduler_type`, `priority_type`, `priority_weight_partition`, and
`priority_flags` when Slurm exposes them (otherwise it is empty). `error` means
the cluster could not be queried; previously collected data remains in the
document on a later failure, so check `reachable` before treating it as
current. `collecting` is `true` for a cluster awaiting its first result.
`resource_error` means partitions were read
but node/GPU detail failed. `login_required` is `true` when an
`interactive_auth` cluster's shared session has closed (fix it with
`cluster-watcher login NAME`).

| Partition field | Meaning |
| --- | --- |
| `name`, `rank`, `available` | Slurm name, compute rank, and whether the partition is administratively up (`null` if unreported). |
| `priority_job_factor`, `priority_tier` | Partition contribution to multifactor priority and its scheduling/preemption tier; `null` when unavailable. |
| `aggregate` | `true` when the partition reuses nodes of specific partitions; do not add its totals to theirs. |
| `reported_nodes`, `node_states` | Slurm node count and state distribution. |
| `cpus` | Total, allocated, and idle CPU threads. |
| `gpus` | Total, allocated, idle, schedulable-idle, unavailable-idle, maximum per node, and model inventory. |
| `wait_estimates` | Per shape: GPU and node counts, `memory_mb`, `walltime_seconds`, `expected_start_at`, `estimated_wait_seconds`, `error`, and `error_kind`. |
| `nodes` | Per-node state, resources, GPU types/specifications, and earliest visible release time. |

`gpus.idle` means physically unallocated; `gpus.schedulable_idle` excludes
GPUs on unusable nodes and is the safer routing signal, and
`gpus.unavailable_idle` is the difference. Model entries include Slurm type
names, catalog status, VRAM, dense FP16/BF16 throughput, and availability; a
`null` availability means a mixed-type node's allocations could not be
attributed to types. If Slurm cannot evaluate a wait probe, its time fields
are `null` and `error` explains why.

```json
{
  "schema_version": "1.0",
  "generated_at": "2026-09-22T10:00:00+00:00",
  "status_refresh_seconds": 15,
  "wait_probe_refresh_seconds": 600,
  "clusters": [
    {
      "name": "cluster-a",
      "host": "slurm-submit.example",
      "reachable": true,
      "resource_data_complete": true,
      "user_jobs": {"running": 2, "pending": 1, "depending": 0},
      "error": null,
      "resource_error": null,
      "wait_estimates_updated_at": "2026-09-22T09:59:00+00:00",
      "resources": {
        "nodes": 8,
        "gpus": {"total": 64, "allocated": 56, "idle": 8, "schedulable_idle": 8, "unavailable_idle": 0}
      },
      "partitions": [
        {
          "name": "gpu-h100",
          "rank": 1,
          "aggregate": false,
          "available": true,
          "gpus": {
            "total": 64,
            "allocated": 56,
            "idle": 8,
            "schedulable_idle": 8,
            "unavailable_idle": 0,
            "max_per_node": 8,
            "models": [{"name": "NVIDIA H100 80 GB", "vram_gb": 80, "fp16_bf16_tensor_tflops": 989.0}]
          },
          "wait_estimates": [
            {"gpus": 1, "memory_mb": 1024, "walltime_seconds": 3600, "expected_start_at": "2026-09-22T10:30:00", "estimated_wait_seconds": 1800, "error": null, "error_kind": null}
          ]
        }
      ]
    }
  ]
}
```

</details>

### Personal jobs

Requires `serve --jobs-api` (which also enables job collection; `--jobs` is
not needed). It refuses to start with a non-loopback `--host`; accepted
values include `127.0.0.1`, `::1`, and `localhost`.

```bash
curl --get --fail --silent \
  --data-urlencode 'cluster=cluster-a' \
  --data-urlencode 'job_id=1000101' \
  --data-urlencode 'job_id=1000102_3' \
  http://127.0.0.1:8080/api/v1/jobs | python3 -m json.tool
```

| Parameter | Meaning |
| --- | --- |
| `cluster` | Exact configured cluster name; repeat for several. |
| `job_id` | Numeric or `JOB_ARRAY_TASK` ID; repeat for several. A parent array ID also matches its tasks. |
| `state` | `active`, `terminal`, or `both` (default). |
| `since` | ISO 8601 accounting lower bound; default 24 hours ago. A timestamp without an offset is UTC. |

The response has `schema_version`, `generated_at`, the applied `since` and
`state`, per-cluster `reachable`/`accounting_available`/`error`, and a flat
`jobs` array. Each job has `cluster`, `job_id`, `array_task_id`, `name`,
normalized `state`, `exit_code`, `submit_at`, `start_at`, `end_at`,
`elapsed_seconds`, `partition`, `nodes`, `expected_start_at`, and `reason`.
`accelerator_type` is `gpu`, `apu`, or `mixed`; `gpu_models` lists resolved
model names and counts. `gpu_total` gives the whole-job count for live jobs,
while accounting's `gpus` count is already a whole-job allocation. A configured
APU profile can supply a model when Slurm reports only generic GPU GRES.
Active jobs also have Slurm's numeric `priority` (when available) and
`dependency` (for example `afterok:1000100(unfulfilled)`, or `null`). Pending
jobs additionally expose `global_priority_rank` and `global_priority_total`
when the cluster permits the queue-wide priority query. Tied raw scores share
the same competition rank.

<details>
<summary><b>Job record details and example</b></summary>

Array tasks are separate records with canonical `ARRAY_JOB_ID_TASK_ID` IDs in
both live and accounting data. Slurm annotations such as `CANCELLED by 12345`
are normalized to `CANCELLED`, while `exit_code` is preserved. Timestamps are
UTC with an explicit `Z`; the terminal and browser convert them to local time.
The `DependencyNeverSatisfied` reason is kept so clients can tell an
impossible dependency from an ordinary wait.

Results are cached for at least the normal refresh interval, and live
`squeue` data is merged with `sacct` so jobs that have left the queue are
retained. Several `job_id`s are one batched `sacct` query per cluster. If
accounting is unavailable, active jobs are still returned,
`accounting_available` is `false`, and requested unresolved IDs come back as
`UNKNOWN`. One failed cluster does not hide results from the others.

```json
{
  "schema_version": "1.0",
  "generated_at": "2026-09-23T12:00:00+00:00",
  "since": "2026-09-22T12:00:00+00:00",
  "state": "both",
  "clusters": [
    {"name": "cluster-a", "reachable": true, "accounting_available": true, "error": null}
  ],
  "jobs": [
    {
      "cluster": "cluster-a",
      "job_id": "1000101",
      "array_task_id": null,
      "name": "train_model",
      "state": "COMPLETED",
      "exit_code": "0:0",
      "submit_at": "2026-09-22T16:33:15Z",
      "start_at": "2026-09-22T16:33:19Z",
      "end_at": "2026-09-23T16:33:19Z",
      "elapsed_seconds": 86400,
      "partition": "gpu-l40",
      "nodes": ["gpu-node14"],
      "expected_start_at": null,
      "reason": null
    }
  ]
}
```

</details>

#### Log tail

```bash
curl --get --fail --silent \
  --data-urlencode 'stream=err' \
  --data-urlencode 'tail=200' \
  http://127.0.0.1:8080/api/v1/jobs/cluster-a/1000101/log | python3 -m json.tool
```

Parameters: `stream=out|err` (default `err`), `tail=N` (default 100, maximum
2000), `before=N` (skip that many newest lines to page backward), and
optional `path=/absolute/remote/path`, which must lie under the cluster's
`job_log_roots`. Explicit paths are resolved, checked against those roots,
and read in one SSH call. Live jobs use `scontrol show job`; completed jobs
reuse cached `sacct` records when available, then fall back to a bounded
24-hour accounting lookup. For array jobs, `%j` in a log pattern uses Slurm's
raw allocation ID, while `%A` and `%a` use the array master and task IDs.
Older pages use a bounded tail from EOF and a page-sized POSIX `awk` buffer
to skip the newest lines, including when the file is shorter than the requested
offset. Log commands support GNU/Linux and macOS/BSD utilities without GNU-only
`realpath -e` or negative `head` counts. Symlink targets and configured roots
are canonicalized and checked before explicit-path reads. The response has `cluster`, `job_id`, `stream`,
resolved `path`, line count, `before`, `more_before`, `truncated` (an alias),
and `content`. A queued job or missing file returns `404`, unsafe parameters
`400`, and remote failures `502`.

The jobs endpoint checks first-refresh readiness without copying the full node
inventory. Independent job queries and per-cluster accounting calls can run in
parallel; identical concurrent queries share one result. Job names containing
`|` remain visible in live and accounting views. Slurm node ranges with a
suffix or multiple bracket groups are expanded for per-node usage and release
times. A failed personal-job refresh retains the most recent capacity snapshot.
The session inventory checks configured machines concurrently.

When bound to loopback, the HTTP service accepts only loopback `Host` headers
(`localhost`, `127.0.0.1`, or `::1`) and rejects other names before serving any
route. An HTTP proxy must preserve a loopback Host header. If explicitly bound
to a public address without the jobs or command API, the public status routes
remain available; session and write routes still require a loopback Host.

#### Batch script

`GET /api/v1/jobs/{cluster}/{job_id}/script` returns `cluster`, `job_id`,
`source`, `path`, `content` (at most 1 MiB), and `truncated`. It tries, in
order:

1. `scontrol write batch_script`: the exact script while the job is queued or
   running (`source: "slurm"`, `path: null`);
2. `sacct --batch-script`: the exact script, on sites that store it
   (`AccountingStoreFlags=job_script`; `source: "accounting"`);
3. the file named on the job's recorded `sbatch` command line, resolved
   against its working directory (`source: "file"`). This is the file as it is
   **now**, which may differ from what was submitted.

Jobs submitted with `--wrap` or from stdin, and deleted files, return `404`.

#### Cancel

`POST /api/v1/jobs/{cluster}/{job_id}/cancel` with `Content-Type:
application/json` (any body, such as `{}`) runs
`scancel --user=<configured username> -- <job_id>`, so only your own jobs can
be signalled. The mandatory JSON content type forces a CORS preflight that the
server never approves, so web pages cannot cancel jobs through it. It returns
`cluster`, `job_id`, and `cancelled_at`; `400` for an invalid ID or cluster,
`415` without the JSON content type, and `502` if `scancel` fails.

### Sessions and remote commands

> [!CAUTION]
> `--command-api` allows **arbitrary code execution** as your remote user. It
> is off by default, loopback-only, and has no token or TLS mode. Use it only
> from the same machine or through an SSH tunnel.

```bash
cluster-watcher serve --command-api            # can be combined with --jobs-api
curl --fail --silent http://127.0.0.1:8080/api/v1/sessions | python3 -m json.tool
curl --fail-with-body --silent -H 'Content-Type: application/json' \
  --data '{"machine":"cluster-a","command":"hostname; nvidia-smi -L","timeout_seconds":30}' \
  http://127.0.0.1:8080/api/v1/commands | python3 -m json.tool
```

`/api/v1/sessions` is read-only, available without `--command-api`, restricted
to loopback clients, and cached for 30 seconds. It lists every visible machine
with `name`, active physical `host`, configured `hosts`, `username`,
`interactive_auth`, `credential_group`,
`available` (a live connection verified with `ssh -O check`),
`session_open`, `pid`, `control_persist_seconds`, `last_activity_at`,
`estimated_remaining_seconds` (approximate, or `null`), and `error`. It never
logs in.

`/api/v1/commands` takes `machine`, `command` (non-interactive shell text up
to 64 KiB; no TTY or stdin), and optional `timeout_seconds` (default 30,
1–300). Commands to one machine run one at a time. It returns `exit_code`,
`stdout`, `stderr` (each kept up to 1 MiB, with `*_truncated` flags),
`timed_out`, `duration_seconds`, `started_at`, `finished_at`,
`connection_dropped`, and the session state afterwards. It never logs in.

| HTTP status | Meaning |
| --- | --- |
| `200` | The command completed; `exit_code` may still be nonzero. |
| `400` | Invalid JSON, command, machine, timeout, or field. |
| `404` | API disabled, unknown endpoint, or unknown machine. |
| `409` | The machine has no open SSH session. |
| `411` / `413` / `415` | Missing length, request too large, or not JSON. |
| `502` | SSH failed or the connection dropped; partial output when available. |
| `504` | Timed out; partial output when available. |

---

## Under the hood

### How refreshes are kept cheap

Slurm queries take milliseconds, but each SSH call costs one to two seconds,
even over a shared connection, because the cluster starts your login shell
every time. So the service:

1. **Makes one SSH call per cluster per refresh.** All commands run as one
   `sh` script (`clusterwatcher/remote_batch.py`) whose output is split back
   per command with random-token markers, so one failure stays isolated.
   Clusters run in parallel. On four clusters a refresh dropped from about 38 s
   to 2.5–4.3 s. A batch may take up to twice `--timeout` plus 5 s before the
   cluster is reported as not responding. Wait probes are batched the same way,
   one call per partition every ten minutes.
2. **Refreshes capacity every 60 s and your jobs every `--refresh`.**
   Partition and node detail (`sinfo`, `scontrol show node -d`, which exceeds
   1 MB on large clusters, scheduler/priority configuration, and running-job
   end times) changes slowly; your `squeue --me` runs every refresh. Capacity
   keeps its own `capacity_updated_at`.
3. **Queries accounting only when your queue changes.** The same call
   fingerprints your sorted `squeue --me` IDs and states with `cksum` (never
   times). `sacct` runs only when the fingerprint changes, and at least every
   5 minutes. The jobs API serves these records for its default 24-hour
   window, so polling clients add no `sacct` queries; explicit `job_id`s or
   another `since` query `sacct` directly.
4. **Caches serialized API documents and answers unchanged data with
   `304 Not Modified`.** `/api/status`, `/api/v1/snapshot`, and `/api/v1/jobs`
   send an `ETag` that ignores moving
   fields (`generated_at`, `updated_at`, the default `since`,
   `capacity_updated_at`, elapsed/remaining times, `estimated_wait_seconds`).
   Clients extrapolate those values from `generated_at`, so times stay
   current in the browser and VS Code without new data. Snapshot bytes and
   ETags are reused across personal-job-only refreshes, avoiding repeated
   rebuild, parse, and hash passes over the full document.
5. **Avoids unchanged browser DOM work.** A `304` updates freshness text
   without recreating cluster and job cards. Collapsed partitions keep a
   lightweight summary and create individual node cards only while opened.
6. **Reuses the service for session inventory.** The loopback-only sessions
   endpoint caches control-master checks briefly, so VS Code does not launch a
   fresh standalone executable every polling interval.

Browsers may drop in-flight requests on reload; the server treats the
resulting broken pipe as a normal disconnect. Normal refreshes, wait probes,
jobs, logs, and commands all share the same SSH transport and do not call one
another over HTTP.

### Capability map

<details>
<summary><b>Show diagram</b></summary>

```mermaid
flowchart TB
    subgraph setup["Install and configuration"]
        Distribution["PyInstaller binary, Python package,<br/>installer/uninstaller, and VSIX"]
        ClusterConfig["setup / config / list<br/>clusters.toml: hosts, users, MFA,<br/>log roots, limits, and GPU profiles"]
        GPUProfiles["optional [[profile]] entries<br/>cluster-scoped GPU/APU names,<br/>per-device VRAM, and Tensor FLOPS"]
        Distribution --> ClusterConfig
        ClusterConfig --> GPUProfiles
    end

    subgraph transport["Authentication and shared transport"]
        Authentication["SSH key/agent, or password once per group<br/>plus one OTP per host at session startup"]
        Masters["User-private OpenSSH control masters<br/>shared by CLI, service, and VS Code"]
        Slurm["Configured Slurm clusters<br/>sinfo · scontrol · squeue · sacct<br/>sbatch --test-only · scancel"]
        Authentication --> Masters
        Masters <--> Slurm
    end

    ClusterConfig --> Authentication

    subgraph core["Collection and interpretation"]
        Capacity["Partition and per-node capacity<br/>CPU/GPU allocation and node state"]
        PersonalJobs["Personal live jobs plus<br/>24-hour accounting history"]
        WaitProbes["Advisory wait probes<br/>GPU counts, node shapes, and walltimes"]
        RemoteExecution["Existing-session command transport<br/>bounded output and optional timeout"]
    end

    Slurm --> Capacity
    Slurm --> PersonalJobs
    Slurm --> WaitProbes
    Masters --> RemoteExecution
    GPUProfiles --> Capacity

    subgraph human["Human interfaces"]
        Terminal["Terminal<br/>status N · jobs N · sessions<br/>exec · shell"]
        Browser["Browser dashboard<br/>capacity, jobs, countdown,<br/>archive, logs, and cancellation"]
        VSCode["VS Code sidebar<br/>jobs, partitions, service/session status,<br/>background login, logs, and cancellation"]
        LocalState["UI-local state<br/>archives and open/closed sections"]
        LocalState --- Browser
        LocalState --- VSCode
    end

    subgraph automation["Versioned loopback interfaces for agents and tools"]
        SnapshotAPI["GET /api/v1/snapshot<br/>capacity, hardware, and wait estimates"]
        JobsAPI["GET /api/v1/jobs<br/>GET .../log with bounded paging"]
        SessionAPI["GET /api/v1/sessions<br/>POST /api/v1/commands"]
    end

    Capacity --> Terminal
    Capacity --> Browser
    Capacity --> VSCode
    Capacity --> SnapshotAPI
    WaitProbes --> Terminal
    WaitProbes --> Browser
    WaitProbes --> VSCode
    WaitProbes --> SnapshotAPI
    PersonalJobs --> Terminal
    PersonalJobs --> Browser
    PersonalJobs --> VSCode
    PersonalJobs --> JobsAPI
    RemoteExecution --> Terminal
    RemoteExecution --> SessionAPI

    subgraph explicit["Explicitly authorized actions"]
        Cancel["Cancel one of the configured user's jobs<br/>POST .../cancel or End Job"]
        Command["Run arbitrary remote commands<br/>CLI exec/shell or command API"]
        NoSubmit["No dedicated submission endpoint<br/>sbatch is possible only through an<br/>explicitly authorized remote command"]
    end

    JobsAPI -. "--jobs-api" .-> Cancel
    Browser -. "confirmation" .-> Cancel
    VSCode -. "confirmation" .-> Cancel
    SessionAPI -. "--command-api" .-> Command
    Terminal -. "existing session" .-> Command
    Command -.-> NoSubmit
    Cancel --> Slurm
    Command --> Slurm

    classDef config fill:#f3f4f6,stroke:#4b5563,color:#111827;
    classDef observe fill:#dcfce7,stroke:#15803d,color:#052e16;
    classDef interface fill:#dbeafe,stroke:#2563eb,color:#172554;
    classDef gated fill:#fef3c7,stroke:#d97706,color:#451a03;
    classDef mutate fill:#fee2e2,stroke:#dc2626,color:#450a0a;
    class Distribution,ClusterConfig,GPUProfiles,Authentication,Masters config;
    class Capacity,PersonalJobs,WaitProbes,SnapshotAPI,JobsAPI observe;
    class Terminal,Browser,VSCode,LocalState interface;
    class RemoteExecution,SessionAPI,NoSubmit gated;
    class Cancel,Command mutate;
```

Green boxes are observational data, blue boxes are human-facing views, amber
boxes are security-gated capabilities, and red boxes can change remote state.
The personal jobs and command HTTP interfaces are opt-in and loopback-only.
Archives and open/closed choices belong to the browser or VS Code; they never
modify Slurm jobs.

</details>

---

## Development

### Code layout

| Path | Responsibility |
| --- | --- |
| `clusterwatcher/config.py` | Validate configuration. |
| `clusterwatcher/models.py` | Shared data types. |
| `clusterwatcher/ssh.py`, `credentials.py`, `askpass.py` | SSH transport, control masters, and ephemeral MFA handling. |
| `clusterwatcher/remote_batch.py` | One-call-per-cluster command batching. |
| `clusterwatcher/slurm.py`, `wait_probes.py`, `compute.py` | Query and parse Slurm, wait probes, and GPU ranking. |
| `clusterwatcher/jobs.py`, `job_scripts.py` | Cached personal jobs, safe log tails, and batch-script lookup. |
| `clusterwatcher/commands.py` | Remote-command policy and session inventory. |
| `clusterwatcher/snapshot.py` | Public snapshot API contract. |
| `clusterwatcher/dashboard.py` | Web page and JSON service. |
| `clusterwatcher/terminal_*.py` | Terminal boards and their refresh loops. |
| `clusterwatcher/setup_wizard.py`, `cli.py` | `setup`/`config` and command-line orchestration. |
| `cluster_watcher.py` | Minimal executable entry point. |
| `vscode/` | VS Code extension (a thin client of the loopback APIs). `renderers.js` draws the views and `launchability.js` classifies standard GPU-job waits. |

### Tests

```bash
python3 -m unittest discover -s tests -v   # Python suite (no cluster needed)
cd vscode && npm test                      # extension unit tests (Node.js 20+)
```

Each Python test has a five-second watchdog on POSIX, so a stuck test fails
instead of hanging. (Windows lacks the needed timer signals, so its platform
tests rely on the CI job deadline.) CLI tests use the tracked
`tests/clusters.test.toml` fixture; neither local tests nor CI need your
personal `clusters.toml`.

The extension integration test downloads VS Code into `vscode/.vscode-test/`
and checks that the extension activates, registers every command, and opens
both views without a service. Headless Linux needs Xvfb:

```bash
cd vscode
npm install
xvfb-run -a npm run test:integration   # or plain `npm run test:integration` on a desktop
```

### Run the extension from source

Open `vscode/` as the workspace and press `F5` to start an Extension
Development Host. There:

1. Make sure `cluster-watcher` is on `PATH` (or select an executable), and set
   `clusterWatcher.configPath` if needed.
   On Linux, the extension checks the prebuilt backend's glibc requirement
   using Node's runtime report, then `getconf GNU_LIBC_VERSION` if that report
   omits it. If the host is incompatible or its glibc version cannot be
   verified, install from this checkout with
   `./install.sh --from-source --add-to-path` and use **Choose Existing
   Executable** in **Manage Backend Installation**. Select the installed
   executable by absolute path if VS Code has not picked up the new `PATH`.
   In a Linux or macOS development checkout, select **Download Latest Release
   (No PATH Change)** or **Download Latest Release and Add to PATH** from the
   first-use prompt or **Manage Backend Installation**. The checkout's
   `install.sh` downloads the latest release, verifies `SHA256SUMS`, and the
   extension selects the installed executable. **Build from Source** remains
   available in the same menus if the prebuilt release cannot run (Python
   3.11+ and build dependencies required). Neither development option needs
   `backend-manifest.json`; packaged releases still require it for pinned,
   exact-version downloads. The latest release can lag a development checkout.
   Development installs are standalone commands; use `./uninstall.sh` to
   remove one, rather than the extension's managed-backend uninstall action.
2. Open the Cluster Watcher view and turn on the service;
   complete MFA in the masked VS Code prompts and check that both views
   refresh. Confirm **Cluster Status** reports the persistent tmux service and
   SSH sessions without opening a terminal. Install `tmux` on the extension
   host first.
   The extension checks `cluster-watcher capabilities` before starting a
   terminal-free login. If it reports that the executable is too old, rebuild
   and install the backend from the same checkout with
   `./install.sh --from-source --add-to-path`, then reload the Extension
   Development Host.
3. Expand/collapse a job group, job card, and cluster; confirm partition cards
   remain compact and fully visible; archive and restore a job; open
   `.err`/`.out` and use **Load 2,000 Older Lines**.
4. Start `cluster-watcher serve --jobs-api --no-browser` separately, reload
   the host, and confirm that no second service starts.

### Package and publish the extension

```bash
cd vscode
npm install
npm test
cp /path/to/release/backend-manifest.json .
npm run package
code --install-extension cluster-watcher-0.1.0.vsix
```

A VSIX does not bundle all six native programs. It contains exact-version
URLs, sizes, and SHA-256 digests, and downloads only the one the host needs.
Without `vscode/backend-manifest.json`, an unpackaged development checkout
can download the latest release, build from source, or use an existing
executable. `npm run package` and `npm run publish` still refuse to build a
release without the manifest.

<details>
<summary><b>Marketplace publishing</b></summary>

The extension is `CameronBraunstein.cluster-watcher`. The publisher and
`name` form its permanent ID; changing either creates a different extension,
and local installs would start with an empty archive.

Publishing is part of the tag-triggered release workflow. It waits for the
GitHub Release, takes the `vsix` built earlier in that run, and gives that
exact file to `vsce` (`--skip-duplicate` makes reruns safe). One-time setup of
the passwordless Microsoft Entra identity:

1. Create a user-assigned managed identity in Azure and record its client ID
   and tenant ID. Publishing itself does not require subscription Reader access.
2. Add a federated credential for this repository, scoped to the protected
   `release` environment, using the Azure portal's GitHub Actions scenario
   (issuer, subject, and `api://AzureADTokenExchange` audience).
3. Add `AZURE_CLIENT_ID` and `AZURE_TENANT_ID` as
   `release` environment secrets. Protect the environment with required
   reviewers; if deployment refs are restricted, allow `master` for the setup
   workflow and version tags for releases.
4. Run **Marketplace identity setup** from the Actions page, copy the
   `Marketplace publisher member ID` from its summary, and add it as a
   Contributor of publisher `CameronBraunstein` on the
   [Marketplace management page](https://marketplace.visualstudio.com/manage/publishers/).

GitHub OIDC then issues a short-lived token per run, so no Marketplace PAT is
stored. Both workflows use Azure Login with `allow-no-subscriptions: true` and
no subscription selection: Marketplace access is granted by publisher membership,
not an Azure subscription role. An existing `AZURE_SUBSCRIPTION_ID` secret is
unused and can be removed. The emergency local `npm run publish` runs
`scripts/check-publish.js`, which refuses stale, missing, or incomplete
release metadata. See the
[VS Code publishing guide](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
and [GitHub's Azure OIDC guide](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure).

</details>

### Build a standalone executable

```bash
python3 -m pip install --editable '.[standalone]'
python3 -m PyInstaller --noconfirm --clean cluster-watcher.spec
./dist/cluster-watcher-linux-x86_64/cluster-watcher-linux-x86_64 --config ./clusters.toml serve --jobs-api
```

Executables are named `cluster-watcher-<os>-<architecture>` (`.exe` on
Windows), for example `cluster-watcher-macos-aarch64`, inside a same-named build
directory. Release archives add `.tar.gz` and include the runtime directory.
Build an archive with `python3 scripts/package-standalone.py dist/NAME dist/NAME.tar.gz`.
PyInstaller is not a
cross-compiler, so CI builds each target natively. Linux release builds run
entirely inside the matching `manylinux2014` container using a `uv`-managed
CPython 3.12 interpreter and a container-local build environment. The image's
static Python bootstraps `uv`; the managed interpreter provides the shared
`libpython` required by PyInstaller. This keeps both Python
and libraries collected by PyInstaller on the glibc 2.17 baseline; using an
older interpreter on a newer host alone is insufficient. A second, fresh
container smoke-tests the executable without the build environment. macOS
and Windows use a managed Python interpreter via `uv`. A local build outside
these containers inherits its Python and system-library requirements.
The target still needs `ssh`. Passwords and
OTPs are never embedded: a frozen build re-enters itself as the OpenSSH
askpass client. Bundled builds read optional `[[profile]]` entries from the
same `clusters.toml` used for machine connections.

### Continuous integration and releases

[`ci.yml`](.github/workflows/ci.yml) runs on pushes to `master` and pull
requests: the Python suite on 3.11–3.13 (Linux, plus macOS and native-Windows
policy coverage), the extension unit and integration tests, and six
standalone builds (Linux, macOS, Windows × x86-64, ARM64) using the shared
[`build-standalone`](.github/actions/build-standalone/action.yml) action.
Linux artifacts are built and smoke-tested in glibc 2.17 containers; the final
smoke test uses a fresh container so build-installed dependencies cannot mask
missing runtime libraries.
Each build selects a managed Python interpreter for the target architecture;
the Windows ARM64 build checks the interpreter is native before freezing it.

To release, add notes under **Unreleased** in `vscode/CHANGELOG.md`, commit
your changes, and run the release script from a clean default branch with
GitHub CLI authenticated:

```bash
scripts/release.sh patch
# Or choose minor, major, or an explicit X.Y.Z version.
```

The script runs local tests, updates the Python and extension versions and
dates the changelog, commits and pushes, and waits for CI on that exact commit
before pushing an annotated version tag. It then waits for the Release
workflow, including Marketplace publishing. `--yes` accepts its push/tag
prompts for an already authorized release; `--dry-run` previews the bump
without committing or publishing. If CI fails before tagging, fix and commit
the issue, then resume with the same explicit version.

[`release.yml`](.github/workflows/release.yml) checks the tag against both
versions, builds and smoke-tests all six executables, runs the extension
tests, packages the VSIX, attests provenance, and creates a GitHub Release
with the binaries, `install.sh`, `uninstall.sh`, `install.ps1`,
`uninstall.ps1`, `clusters.example.toml`, `PLATFORMS.json`, and `SHA256SUMS`.
It then publishes the same VSIX to the Marketplace.

Optional signing secrets: `MACOS_CERTIFICATE_P12`,
`MACOS_CERTIFICATE_PASSWORD`, and `MACOS_SIGNING_IDENTITY` sign macOS
binaries, and `APPLE_ID`, `APPLE_TEAM_ID`, and `APPLE_APP_PASSWORD` also
notarize them. `WINDOWS_CERTIFICATE_PFX` and `WINDOWS_CERTIFICATE_PASSWORD`
sign and timestamp Windows executables. Certificates are base64-encoded
PKCS#12/PFX. Without them, builds are checksum-verified but unsigned.

---

## License

Cluster Watcher is free software under the GNU General Public License version
3 or (at your option) any later version; see [`LICENSE`](LICENSE). The
Activity Bar and Marketplace icons are dedicated to the public domain under
CC0-1.0 ([`vscode/media/LICENSE.txt`](vscode/media/LICENSE.txt)).

<sub>Screenshots use invented cluster, partition, and job names.</sub>

### Holding personal jobs

`POST /api/v1/jobs/{cluster}/{job_id}/hold` requires `Content-Type: application/json` and a JSON object of at most 1024 bytes. `stop_running` defaults to `false` and must be a boolean. The server checks current ownership and state before mutation. Slurm uses `hold` for pending jobs and `requeuehold` for running jobs; HTCondor uses an owner-, ID- and state-scoped `condor_hold` constraint. Only individual HTCondor `ClusterId.ProcId` identifiers are accepted. Running jobs require explicit `stop_running: true`; this stops execution, not a checkpoint-preserving pause. Direct SSH jobs are unsupported. The response includes `cluster`, `job_id`, `scheduler` and `hold_requested_at`; scheduler state changes appear on a subsequent refresh. Invalid requests return 400, disabled jobs API 404, non-JSON requests 415, and scheduler/SSH failures 502.

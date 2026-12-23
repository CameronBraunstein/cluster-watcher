# Cluster Watcher

**See your Slurm and HTCondor jobs and find usable GPU capacity across several clusters without checking each one separately.**

When you work across multiple clusters, the same questions recur: *Which jobs are running? Why is one still pending? Which machines have free GPUs?* Cluster Watcher brings the answers into a VS Code sidebar, a desktop application, a browser dashboard, and terminal boards. They use your configured SSH connections; on systems with password and one-time-code login, reusable sessions avoid prompting on every refresh.

Cluster Watcher observes jobs and capacity. It does not submit jobs or choose a partition for you. Slurm waits and start times are estimates, not reservations. HTCondor does not provide an equivalent generic start-time prediction for hypothetical jobs.

<p align="center">
  <img src="docs/images/vscode-my-jobs.png" alt="Current VS Code My Jobs view: Running, Pending, Depending, and Completed cards with progress and actions" width="300">
  &nbsp;&nbsp;
  <img src="docs/images/vscode-cluster-status.png" alt="Current VS Code Cluster Status view: job mix, partition waits, FairShare, free GPUs and nodes, and service controls" width="300">
</p>
<p align="center"><sub>Current VS Code sidebar, rendered with example clusters and jobs.</sub></p>

## Get started

### 1. Install

On Linux or macOS, the installer downloads and verifies a standalone archive. Python is not required:

```bash
curl -fsSL https://raw.githubusercontent.com/CameronBraunstein/cluster-watcher/master/install.sh | bash -s -- --add-to-path
```

Open a new terminal after installation. On Windows, use the [PowerShell installer](#other-install-options). The [release page](https://github.com/CameronBraunstein/cluster-watcher/releases) lists supported operating systems and architectures.

The Linux/macOS installer builds or downloads into a temporary
`cluster-watcher-install.*` directory and removes it on success, failure, or a
normal interrupt. A forced termination or machine crash can leave an older
directory behind. If no installation is running, inspect your own matching
directories in `${TMPDIR:-/tmp}` and remove stale ones; the installed command
and `clusters.toml` are stored elsewhere.

### 2. Describe your clusters

```bash
cluster-watcher setup
```

The wizard asks for each cluster's name, SSH host, username, and scheduler. It can also record GPU or APU profiles, login groups, and Slurm partition time limits. It writes **one** private `clusters.toml` file. To review or change it later, run `cluster-watcher config`. The wizard validates configuration; it does not check or install `tmux`, which the VS Code extension needs to start a persistent service.

A minimal entry looks like this:

```toml
[[machine]]
name = "atlas"
host = "login.atlas.example.org"
username = "alex"
# scheduler = "auto"  # Or "slurm" / "condor".
```

Do not put passwords or one-time codes in the TOML file. Cluster Watcher uses SSH keys, your existing SSH setup, or interactive prompts. See [Authentication and shared sessions](#authentication-and-shared-sessions).

### 3. Choose a view

| View | Start it | Best for |
| --- | --- | --- |
| VS Code | Install the Cluster Watcher extension, open its Activity Bar view, and turn on the service. | Jobs, logs, partition cards, and SSH sessions alongside your code. |
| Browser | `cluster-watcher serve --jobs-api` | The same compact job and cluster cards as the VS Code sidebar, with full-width Cluster Status above My Jobs. |
| Desktop | Open **Cluster Watcher** from your application menu after installing the desktop package. | The shared dashboard in its own pinnable window, with local service, SSH login, and tunnel controls. |
| Terminal | `cluster-watcher jobs` and `cluster-watcher status` | Fast readouts, including from an SSH terminal. |

The VS Code extension can install a matching backend on first use. A development checkout works with `python3 cluster_watcher.py <command>` or `python3 -m clusterwatcher <command>`.

If you install a source build manually with `./install.sh --from-source --add-to-path`, install it on the **VS Code extension host**. In a local window, that is your workstation; in a Remote SSH window, it is the remote workspace machine. Run `ls -l ~/.local/bin/cluster-watcher` and `~/.local/bin/cluster-watcher -v` in a terminal on that host to verify the install. The extension host may have an older `PATH` than a newly opened shell.

The current development extension checks the standard standalone install path even when it is absent from the extension's `PATH`. If an older **managed backend** is selected, it offers **Use Installed Command**; the backend selection is never silently replaced. The already published extension may lack this shortcut. On that version, open **Command Palette → Cluster Watcher: Manage Backend Installation → Choose Existing Executable**, and select `~/.local/bin/cluster-watcher` (or the `Installed command` path printed by the installer) on the extension host. This selection persists. New sidebar features added after that release still require a newer extension build.

**Before starting the service from VS Code, install `tmux` on the machine running the extension.** With Remote SSH, this is the remote development host; with WSL, it is the WSL distribution. The backend installer does not install `tmux`.

```bash
# Ubuntu / Debian, on the extension host:
sudo apt-get update
sudo apt-get install tmux
tmux -V
```

On macOS with Homebrew, use `brew install tmux`. Then select **Cluster Watcher: Start Service & SSH Sessions** in VS Code. If you see **tmux is required**, follow the [extension troubleshooting steps](vscode/README.md#tmux-is-required). Running `cluster-watcher serve --jobs-api` directly in a terminal does not require `tmux`; keep that terminal open while using the service.

### Desktop application (Electron)

The desktop application uses the **same dashboard HTML, cards, styles, and browser interaction code** as the other graphical views. Its native host reuses the VS Code service controller for tmux startup, password/OTP prompts, cancellation, and tunnels. It adds a window, application menu, icon, and local preferences. Linux is the initial tested packaging target.

<p align="center"><img src="docs/images/desktop.png" alt="Electron desktop dashboard rendering sample cluster capacity and a running job with the shared VS Code card layout" width="850"></p>

Install the standalone `cluster-watcher` backend using the instructions above, and install `tmux` if you want to start a local service from the application. The desktop package includes Electron, so end users do not need Node.js or Python. The backend remains a separate install, allowing the desktop app, terminal command, and VS Code extension to share the same service and SSH sessions. The desktop can also attach to an already-running loopback service without launching a backend process.

To run from this checkout, use **Node.js 22.12 or newer**:

```bash
cd desktop
npm ci
npm start
```

If `npm` reports `EBADENGINE`, check `node --version`: Node 18 and 20 cannot build this desktop app. The desktop directory enforces the supported engine version instead of continuing with an incompatible toolchain. If you already use `nvm`, run `nvm install` and `nvm use` inside `desktop` (its `.nvmrc` selects Node 22), then rerun `npm ci`. Alternatively, without replacing your system Node, use `npx --yes --package=node@22 --package=npm@10 npm ci` and `npx --yes --package=node@22 --package=npm@10 npm run package:linux` inside `desktop`.

Do not run `npm audit fix --force` as an installation step: it currently proposes downgrading `electron-builder` across major versions. The committed lockfile pins a patched `tar` through an override, checked with archive regression tests and the Linux package build. At the latest check, 11 moderate findings remain in the packaging dependency tree (`glob`/`minimatch` and their dependents); they need a coordinated upstream/toolchain update. These are build-time dependencies, but that does not make their advisories irrelevant. Use `npm audit` to inspect current findings; security updates should be tested and committed with the lockfile rather than applied independently by each installer.

The application attaches to `http://127.0.0.1:8080/` by default. Turn on **local server** to start a persistent tmux service and log in using the normal password/OTP dialogs. Stopping the service cancels pending login prompts. Closing the application leaves the tmux service and established SSH masters running. Reopening attaches to that service; it does not start a duplicate.

The **Application** menu can choose a local backend executable, select `clusters.toml`, create a configuration from the example, reload configuration, or change the loopback server address. The backend's default config path is used until you select a file. You can also create your config with `cluster-watcher init`. **configure clusters** opens the shared TOML editor when connected, or the local file in your system editor while offline. After editing externally, use **Application → Reload configuration**; restart a running backend to apply changes to its monitored clusters.

Configured `[[tunnel]]` entries appear below the local toggle, just as in VS Code. A tunnel starts a local SSH forward and attaches to or starts the remote service. It does not start a local monitoring server. A local server that was already running stays running. The app runs on the machine where you launch it, so its backend path and SSH keys must be available on that machine.

Desktop archives and disclosure state persist independently from VS Code and your browser, and are separated by service/tunnel so similarly named clusters cannot share archived jobs accidentally. Logs and scripts open in the shared viewer dialog. The app never saves passwords or OTPs. Desktop preferences are stored separately from cluster configuration, under Electron's application-data directory (`~/.config/cluster-watcher-desktop/settings.json` on a typical Linux desktop).

Build installable Linux packages from the repository root:

```bash
cd desktop
npm ci
npm run package:linux
```

This writes a `.deb` and an `.AppImage` to `desktop/dist/` **on the machine where you ran the build**. These generated files are ignored by Git: cloning or pulling the repository on another machine does not download the installers. The build does not publish or install anything. On Debian/Ubuntu, install the `.deb` to register the application and icon:

```bash
# From the repository root, for an x86-64 build:
sudo apt install ./desktop/dist/cluster-watcher-desktop-*-linux-amd64.deb
```

To install on another machine, either build there with the commands above or copy the generated `.deb` there first. For example, run the following on the destination machine, substituting your build host and checkout path:

```bash
scp USER@BUILD_HOST:/absolute/path/to/cluster_watcher/desktop/dist/cluster-watcher-desktop-0.2.5-linux-amd64.deb .
dpkg-deb --field ./cluster-watcher-desktop-0.2.5-linux-amd64.deb Package Version Architecture
sudo apt install "$PWD/cluster-watcher-desktop-0.2.5-linux-amd64.deb"
```

If `apt` reports **Unsupported file … given on commandline**, first use `ls -l` on that exact path. A missing installer or an incorrect working directory can cause this message. The package above is for x86-64/amd64 machines; build for your destination architecture when it differs.

Open **Cluster Watcher** from the applications menu, then use your desktop's **Pin** or **Add to Favorites** action. The `.deb` supplies the desktop entry and icon. The portable AppImage can be launched directly after `chmod +x`; menu registration for an AppImage depends on your desktop's AppImage integration. Uninstall the Debian package with `sudo apt remove cluster-watcher-desktop`; the backend and personal configuration are separate. Desktop packages are currently unsigned development builds, not automatically published releases.

To verify desktop changes:

```bash
cd desktop
npm test
npm run test:smoke
# On a headless Linux CI host, after npm run build:
xvfb-run -a node_modules/.bin/electron --no-sandbox test/smoke.cjs
```

The smoke test uses a simulated local service, opens a real Electron window, checks the shared cards, archives, tunnel switching, credential cancellation, and renderer isolation, and confirms that closing the window preserves the service. The `--no-sandbox` flag above is for the isolated CI test environment; normal application launch keeps Electron's sandbox enabled. CI builds the Linux artifacts for download without publishing them. The release script keeps the desktop version aligned with the backend and extension; desktop artifacts are currently distributed separately from the published VSIX.

### Connect to a service through SSH

While disconnected, the local toggle is labelled **local server** and its tooltip says **Start local server**. A tunnel toggle says **Tunnel to <hostname>** on hover. Its disconnected hostname label wraps onto additional lines on narrow views instead of being truncated with ellipses. Once connected, each row shows only its toggle and dashboard URL; the URL tooltip starts with **local server** or **tunnel to <hostname>**, followed by process details. The URL moves to the next line when the row is too narrow. The controls omit the generic offline message and the divider above them. Switching the local service off cancels its pending login process, dismisses password/OTP prompts, and discards queued credential requests.

The extension needs a **local backend on the extension host** to read tunnel profiles, even when all monitoring happens remotely. Its saved backend selection and `clusterWatcher.executable` refer to that local machine. The `executable` inside a `[[tunnel]]` entry refers to the remote machine. If you see `spawn ... ENOENT`, the local executable or its launcher is missing; use **Manage Backend Installation → Choose Existing Executable** to select a command that runs on the extension host. Startup validates this choice before reading tunnels, recovers a missing path from the standard local install location when available, and saves the recovered selection. Simultaneous startup actions share one recovery prompt.

Once the local file is loaded, **Server Status** shows **local server** and a toggle for each tunnel. If a toggle is missing, check `clusterWatcher.configPath` and run `cluster-watcher tunnels --json` on the extension host with the same configuration. A profile-reading error appears in Server Status. The local server does not need to be running to switch on a tunnel.

Use the same hostname that succeeds with `ssh -o BatchMode=yes user@host true`; a short hostname and its full domain name can resolve differently or have different saved host-key entries. Tunnel startup checks the lightweight service endpoint before attaching. New servers advertise whether the jobs API is enabled there, without collecting jobs. With an older server, a timeout or initial-loading response from the jobs check keeps the tunnel open while the sidebar loads and retries. A confirmed disabled jobs API still asks you to restart the remote service with `--jobs-api`; other HTTP failures report the endpoint and status instead of a generic abort message.

Add one or more tunnel profiles to the **local** `clusters.toml` to monitor a Cluster Watcher service on another machine. The remote machine needs `cluster-watcher` and `tmux` installed, plus its own `clusters.toml` for the clusters it monitors. A tunnel profile can be the only entry in the local file.

```toml
[[tunnel]]
host = "login.lab.example.org"
username = "alex"
# name = "lab"            # Defaults to host
# port = 22                 # SSH port
# remote_port = 8080        # Remote Cluster Watcher HTTP port
# executable = "/home/alex/.local/bin/cluster-watcher"  # Optional remote command/path
# config_path = "/home/alex/.config/cluster-watcher/clusters.toml"
# identity_file = "~/.ssh/id_ed25519"  # Key on the machine running the extension
```

When `name` is omitted, the host becomes the toggle label. When `executable` is omitted, remote startup checks `$XDG_BIN_HOME/cluster-watcher`, then `$HOME/.local/bin/cluster-watcher`, then the remote SSH shell's `PATH`. Set `executable` explicitly for a custom install location or to select a different installed version. If a compatible service is already listening on the remote port, the extension attaches to it without launching an executable.

The VS Code Cluster Status footer shows a toggle for each tunnel below **local server**. Select one to use that remote service for **My Jobs**, **Cluster Status**, logs, scripts, and dashboard links. The other toggles are hidden until you turn the tunnel off. The extension first tries to attach to a service already listening on the remote loopback port. If none responds, it starts `cluster-watcher serve --jobs-api --no-browser --skip-login` in remote `tmux`, then opens a local SSH port forward. Turning the tunnel off closes only the forward; the remote service stays in `tmux`. A tunnel creates a local SSH forwarding process, not a local Cluster Watcher server. The local service also remains running if it was already started; switch it off before connecting if you do not need it.

The extension's SSH connection is noninteractive. Set up an SSH key, agent, or reusable OpenSSH master for the tunnel host first, and verify `ssh alex@login.lab.example.org true` succeeds without a prompt **from the machine running the extension**. Configure remote cluster authentication on the remote host separately. Tunnel profiles never contain passwords or one-time codes. The forwarded HTTP endpoint binds only to local and remote loopback addresses. If the SSH connection drops, the sidebar returns to the local service and shows the connection error. Run `cluster-watcher tunnels --json` to check the parsed tunnel profiles.


## What you can see

### Your jobs

VS Code creates a separate native notification for **each** job that completes,
fails, or is cancelled, including when several finish in the same refresh.
Each alert names the job and cluster and offers **Open .out** and **Open .err**.
There are no combined completion counts, batching delays, or waits for earlier
alerts to be dismissed. VS Code controls how many pop-ups are visible at once;
additional notifications remain accessible in its notification center.

Each job alert also offers **Close all alerts**. This explicitly runs
VS Code's global **Notifications: Clear All Notifications** command: it closes
dismissible notifications throughout the current window, including other
extensions and entries in the notification center. Active progress notifications
remain. Future job completions still notify normally. The standard × closes only its own
notification.

The `clusterWatcher.notifications` setting supports `all`, `failures`, and `off`.
The first successful jobs refresh after starting/reloading the extension
(including the Extension Development Host) or switching servers establishes a
silent baseline: existing completed jobs are not replayed. Notifications need an
observed running/pending-to-finished transition. If no pop-ups appear, check that
the setting is `all` in that window, VS Code's Do Not Disturb mode is off, and
Cluster Watcher notifications are not muted in the notification center.

In the browser and desktop app, messages arriving while the information pop-up
is open are combined in that same scrollable pop-up. Repeated identical messages
are shown once, and closing it clears the batch.

**My Jobs** separates Running, Pending, Depending, and Held Jobs. Pending jobs are eligible to wait in the scheduler; Depending jobs await a dependency. Held Jobs contains jobs held by the user, an administrator, or a system policy, between Depending and Completed. Held cards show the scheduler's reason when available and do not show a start estimate. Failed dependencies, completed jobs, failures, and cancellations have their own sections. Within every status section, jobs are ordered by cluster, then partition, then newest submission time. Cluster and partition names use natural alphabetical ordering (for example gpu2 before gpu10).

In an expanded dependency row, **⏳** means a prerequisite is still outstanding, **✓** means satisfied, and a plain red **✕** means it cannot be satisfied. The icon hover explains the referenced job. An empty cluster job bar says **No jobs running nor queued** on hover.

Running cards show elapsed time against a time limit when the scheduler supplies one. Pending cards show a start estimate when Slurm supplies one. Expand a card to see its copyable job ID before the cluster, partition or Condor pool, requested resources, submission and launch times, and available scheduler details. The compact card keeps the job ID out of the progress row. In VS Code, cards can open their `.out` and `.err` files; Slurm cards can also open a submitted script when recoverable. Cancellation asks for confirmation. Running, Pending and Depending Slurm/HTCondor cards also offer a muted-yellow **Hold** button immediately before **End**. Hold asks for confirmation: queued jobs stay queued until released; holding a running job **stops its current execution** and may lose unsaved progress. Slurm uses `scontrol requeuehold` for running jobs and `scontrol hold` for queued jobs; HTCondor uses `condor_hold`. After release, jobs must be scheduled again and need application checkpoints to recover progress. The server checks live ownership and state, and rejects an unconfirmed stop if a queued job has started since the last refresh. Direct SSH jobs, archived cards and disconnected jobs do not offer Hold. Successful holds appear in Held Jobs on the next scheduler refresh. Release them through `cluster-watcher exec CLUSTER -- scontrol release JOB_ID` (Slurm) or `cluster-watcher exec CLUSTER -- condor_release CLUSTER.PROC` (HTCondor). Archive hides a card from the main list and can be undone.

If a cluster disconnects, My Jobs keeps its last known cards and places a yellow ⚠ beside jobs from that cluster. Hover over it for the connection error and latest successful update. Other clusters continue to refresh. If the local jobs API itself becomes unreachable, all previously loaded cards remain visible with warnings. These cards show **last known state** and frozen progress, which may have changed; The graphical views hide Hold and End until the cluster reconnects. Warnings clear when fresh data arrives. Before the first successful load, there are no previous cards to retain.

<p align="center"><img src="docs/images/vscode-title-hover.png" alt="VS Code job card showing the full job name on hover" width="390"></p>

The browser and VS Code use the same job-card renderer, including collapsible groups and cards, archive and restore controls, progress bars, and cluster links. Browser log and script buttons open a dialog; VS Code opens editor tabs. The browser archive remains in that browser's local storage, while VS Code keeps its archive in VS Code state. These archives do not synchronize.

Dashboard hover descriptions use a shared 100 ms delay, including job names, IDs, progress, buttons and cluster bars. New controls with a `title` or `data-fast-tooltip` automatically follow the same behavior; keyboard focus also shows descriptions, and Escape dismisses them. This applies to the VS Code dashboard, browser and desktop app; native application menus and VS Code’s own toolbar tooltips keep their host timing.

My Jobs and partition cards use the same responsive grid: narrow views show one card per row, while wider views fit more cards across. Opening a job card keeps neighboring cards at their own height. Job action text stays within a restrained 8–10 pixel range: more readable on narrow cards without growing excessively on wide ones. Buttons have up to 16-pixel icons and 6-pixel gaps when space permits. On narrow cards, gaps stay at least 1 pixel while horizontal button padding can drop to zero, icons shrink, and the action row uses a little of the card’s inner padding to keep all six labels on one row. All action buttons share the same height, with the Archive icon centered vertically. At exceptionally narrow widths, longer labels truncate with their full action available on hover; Archive, Hold and End remain visible. Job IDs and log/script buttons use neutral gray backgrounds, Archive/Restore uses muted blue, Hold uses muted yellow, and End uses dark red consistently in all graphical views. Job section labels have a small gap above their cards. The state groups retain their sorting and collapse independently. In the browser and desktop application, Cluster Status always spans the full width above My Jobs.

The browser uses the VS Code dark sidebar colors. Its sections grow or shrink with their contents, and the page scrolls normally. It polls every 15 seconds but skips rebuilding a section when its data is unchanged. If a cluster disconnects, its last known job cards remain visible with a warning until a fresh response arrives. Failed and cancelled jobs come from the personal jobs API's recent-history window (the preceding 24 hours by default); archived jobs remain in the browser archive after they leave that window.

### Cluster and partition status

Each cluster has a thin job bar, ordered left to right: **light gray** for Failed Dependency, **yellow** for Held Jobs, **dark maroon** for Depending, **red** for Pending, and **blue** for Running. Held jobs do not contribute to the runnable pending or depending segments. The gray segment counts jobs whose dependencies Slurm reports as impossible. Each visible color stays at least 5 pixels wide, even for a very small share. All colors fill the same 6-pixel track height, with native button styling disabled to keep their edges aligned. Click any segment in VS Code or the browser to jump to that cluster's jobs in the corresponding group; all matching cards receive the same blue border fade as opening or closing a card (0.9 seconds). Slurm partitions and HTCondor's GPU-model display groups then show:

In the VS Code Cluster Status view, all job bars start after the widest cluster name and stretch across the remaining sidebar width. Only a row with a warning icon shortens its bar on the right to make room for that icon. At the minimum sidebar width, a long name is clipped before the bar is squeezed below its minimum size; hover over it to see the full name. A yellow ⚠ marks a communication or refresh failure that began within the last three minutes; a red **!** means the failure has lasted longer. Hover over either icon for the error and the latest successful update. The last known cluster cards remain visible while the service retries. Once the cluster refreshes successfully, the warning clears.

- GPU or APU model, per-device VRAM, FP16/BF16 Tensor throughput, and total CPU threads.
- Slurm **FairShare** for mapped account associations, or HTCondor **pool share** and effective user priority when the negotiator reports them.
- GPU and node availability bars start at the card’s left content edge, followed by **X/Y GPUs free** and **X/Y nodes free**. GPU counts describe schedulable free devices; node counts describe fully idle nodes. Fair-share bars start at the same left edge, with **Fairshare** after the bar (or **Pool share** for HTCondor). The GPU and node count text uses the same muted color as Fairshare; bar colors are unchanged. The bars stretch with the card, and long labels wrap in narrow views.
- Slurm wait estimates for one-hour jobs requesting 1, 2, 4, 8, 16, 32, or 64 GPUs, when the site permits a probe. The configured partition wall-time cap applies to development partitions. HTCondor shows **FREE** when one host advertises enough free GPUs, **BUSY** when that GPU count fits a host but none is currently free, and **MULTI** when no single host has enough GPUs. These are capacity observations, not start-time estimates; matchmaking, access rules, and other users still apply.

Each partition card has its own clickable job-status bar beside the partition
name. It uses the same colors, job counts, GPU-hour hover details, and 0.9-second
card highlight as the cluster bar, but clicking targets only that partition's
jobs in My Jobs. Direct SSH host cards work the same way. Counts follow the
job's reported partition (or direct host), not inferred GPU-model membership:
aggregate submissions stay under the aggregate partition. A pending job listing
several partitions appears in each requested partition and only once in the
cluster total. HTCondor jobs reported under `pool` appear there rather than
being assigned speculatively to GPU-model groups.

GPU-request wait squares sit below the partition specifications and above Fairshare, GPUs free, and Nodes free. A separator divides the
last cluster from the server toggle and URL. These layouts are shared by VS Code,
the browser, and the desktop app.

GPU availability bars run left to right: **red** for other allocations or unavailable capacity, **blue** for GPUs allocated to your running jobs, and **green** for free GPUs. Node bars use the same order, with **blue** for nodes whose entire reported CPU and GPU capacity is allocated to you and **light blue** for nodes you use partially. Hover text includes your allocation counts; the free fraction remains unchanged. This measures scheduler allocations, not hardware utilization or exclusive ownership of memory. CPU-only nodes use their CPU capacity for the full/partial distinction.

Ownership is aggregated from per-node Slurm allocations or HTCondor slot owners, including usage visible through aggregate/overlapping partitions. It follows the capacity snapshot and is bounded by the reported allocated resources. Pending jobs do not color capacity blue; direct SSH hosts still have unknown availability. Slurm CPU placement is estimated from total CPUs and assigned nodes. A node is marked fully yours only when CPU totals cannot fit on the other assigned nodes without filling this one; ambiguous or uneven allocations can therefore appear partial. GPU requests from [squeue's per-node TRES field](https://slurm.schedmd.com/squeue.html) are counted on each assigned node rather than divided again. Running-job progress is blue in the browser and VS Code; failed (early or timeout) and cancelled jobs use a paler blue to distinguish them. Pending uses red and completed uses green.

**Keyboard navigation:** in Cluster Status, use **Tab** and **Shift+Tab** to reach
job-bar buttons, warning icons, and partition cards (including direct SSH host
cards). A focused warning shows the same explanation as hovering; **Escape**
dismisses it. Warnings and cards have visible keyboard-focus outlines. Cards
remain expanded and do not act as buttons. Cards inside a collapsed cluster are
skipped; focus the cluster heading and press **Enter** or **Space** to expand it.
This behavior is shared by VS Code, the browser, and the desktop application.

The browser now uses the same compact cluster groups and partition cards as the VS Code sidebar. It refreshes jobs and capacity independently every 15 seconds and remembers which groups and cards you have expanded. The former node-level dashboard is still available at `/legacy` on the same local server. A partition or cluster may be reachable while a particular wait probe is denied; the interface labels that result rather than turning it into a fake wait time.

**Configure clusters** in the browser opens the `clusters.toml` file selected when the service started. The editor validates the complete TOML file before saving and refuses to overwrite a file changed in another editor since it was opened. **Reload from disk** discards your unsaved browser edits. After saving, restart Cluster Watcher to apply the new configuration. The editor is available only on the local, loopback-bound dashboard; do not put passwords or one-time codes in this file.

<p align="center"><img src="docs/images/web-dashboard.png" alt="Browser dashboard using the same compact job and partition cards as the VS Code sidebar" width="920"></p>
<p align="center"><sub>Browser layout using the shared sidebar renderer and example data.</sub></p>

### Storage monitoring

Add one `[[storage]]` entry per remote path to `clusters.toml`. Each entry appears
as a compact row beneath its cluster's job bar, including when that cluster
is collapsed: a circular usage indicator followed by **scratch 59 TB left**. Storage names align with the cluster names; the circles are centered in the
same left-hand column as the cluster dropdown triangles, whether expanded or collapsed. Wrapped text keeps that alignment, and unnamed storage aligns
its capacity text in the same position. It shows only the configured name and available filesystem space, without decimals.
The remaining amount uses `df`’s available bytes (excluding reserved space),
not total capacity minus used space, and is not your remaining personal quota.
If `name` is omitted, no name or path basename is displayed; only the capacity
text accompanies the circle.
The circle fills clockwise from twelve o’clock with relative occupancy; its
filled sector uses the original storage-bar gradient: green (`#16a34a`) at 0%,
yellow (`#eab308`) at 75%, and red (`#dc2626`) at 100%, smoothly interpolated
between those stops. Hover over the row, or focus it with **Tab**, for the
path, used/available/total capacity, last successful check, and any error.

```toml
[[storage]]
cluster = ["inf", "wks"]               # One reading displayed under both clusters
name = "scratch"                       # Optional; omit for capacity text only
path = "/scratch/inf0/user/cbraunst"     # Absolute path on the remote machine
metric = "filesystem"                  # Currently the only supported metric
# refresh_seconds = 300                # Optional; 30–86400 seconds
# timeout_seconds = 10                 # Optional; 1–120 seconds
# usage_source = "directory"           # Default; "quota" uses Linux user accounting instead
# directory_usage = "auto"             # Default; true forces scans, false disables them
# directory_refresh_seconds = 43200    # Default: 12 hours; range 300–86400 seconds
# directory_timeout_seconds = 3600     # Default: 1 hour; range 1–3600 seconds
```

`cluster` accepts one name or a nonempty array of unique configured names.
A shared entry is collected and cached **once**, then shown under every listed
cluster. The collector is the first visible cluster in the array whose
`scheduler` is not `"direct"`; if all are direct, it is the first visible cluster.
Thus `["wks", "inf"]` still checks through INF when WKS is direct and INF is not.
When both qualify equally, array order wins, independent of `[[machine]]` order.
Hidden clusters are excluded. The selected collector is fixed; a connection
failure is shared across the displays rather than launching duplicate checks
through another cluster. For a selected direct cluster with multiple hosts,
`host` must identify its member to use. It is not required merely because a
viewing cluster has multiple hosts. Shared rows expose `collector` and `clusters`
in the API; hover text identifies the checking cluster. Declare an overlapping
path only once per displayed cluster.

This measures the **shared filesystem containing the path**, not the size of
that directory and not a user/project quota. Two paths on the same filesystem
therefore show the same capacity. Utilization follows `df`: used divided by
used plus user-available space; blocks reserved from ordinary users are excluded
from that percentage. Sizes use decimal units (1,000 bytes per KB), automatically choosing KB, MB,
GB, TB, PB, or EB from the total capacity. Displayed capacities are rounded to whole numbers; underlying
API capacities remain exact byte counts.
Entries are identified by cluster, optional host, and path; `name` is only a display label.

Checks reuse noninteractive SSH connections, follow `submission_host` when
configured, and run separately from jobs and capacity polling. A configured
login-node failover uses the current selected endpoint for each bounded check.
For a direct SSH cluster with several machines, add `host = "member-host"` to
select one of its configured hosts. No scheduler job is launched.
Directory scanning defaults to automatic mount-root detection. The remote host
needs `df` with `-Pk` and `--` support (standard
on Linux); GNU `timeout` also bounds the remote command when available.

**Directory usage versus filesystem usage:** `df -h .` describes the entire
filesystem containing the directory, including other users' files and filesystem
overhead. It does not measure that directory. Automatic mode also runs
`du -skx` for subdirectories, after resolving the configured path. Directory and quota readings remain in the hover text; the visible row always
shows only the filesystem space left, for example **scratch 59 TB left**.
The circle always represents filesystem utilization. These are disk-space
measurements, not RAM or a personal storage quota. `df -h` normally uses binary
units, whereas this dashboard uses decimal units, so its numbers can differ too.

Directory scans measure allocated blocks, not apparent file sizes. They include
hidden files and stay on the selected filesystem (`-x`). The configured path
may be a symlink; it is resolved before checking. Symlinks inside the directory
are not followed.
Deleted-but-open files, snapshots, metadata, sparse files, permissions, and changes
during scanning can cause further differences from `df`. An incomplete scan is
reported as an error rather than displaying its partial total.

`directory_usage` is optional and accepts three modes:

- **`"auto"` (default):** check the resolved remote path using util-linux
  `mountpoint`; skip scans for mount roots and scan subdirectories.
- **`true`:** always scan, including mount roots.
- **`false`:** disable directory checks entirely.

Auto detection is a heuristic to avoid rescanning whole mounted shares, not a
promise that `df` and `du` would match. The check runs on the directory refresh
schedule, so mount changes are detected without restarting. Skipped scans do
not show an error; the hover text explains the decision. If `mountpoint` is
missing or the path cannot be checked, no scan starts and a warning explains why.

For a filesystem with working Linux user accounting, set `usage_source = "quota"`
to replace recursive scans with the fast `quota -w -v -p -u <username>` query.
This mode adds **user usage**, soft/hard limits, and scope to the tooltip.
It matches the quota record to the exact filesystem reported by `df` for the
configured path. It counts that user's files **across the filesystem**, not just
this directory, and never changes the circle's filesystem-wide meaning. Zero
quota limits are shown as “none.” If the command is missing, unsupported, or
returns no matching record, a warning appears; it does not fall back to `du`.
Quota checks use `refresh_seconds` and `timeout_seconds` (plus two seconds of
local SSH grace). `directory_usage` and the directory-specific settings are
ignored in quota mode. GPFS-specific `mmlsquota`, group quotas, and project quotas
are not currently supported by this adapter.

There is no general instant directory-size counter. `du -s` and
`du --max-depth=0` still traverse the tree; they only summarize the output.
User accounting can avoid that traversal, but has a different scope.

Because recursive scans can be expensive on shared storage, results are
cached for 12 hours by default. Detection and scanning share a one-hour remote timeout
(with a two-second local SSH grace period). SSH connection establishment still
uses the shorter `timeout_seconds` budget, so a failed connection does not wait
for an hour. The remote host must provide GNU
`timeout`; without it, the scan is skipped with an error. Directory and filesystem
checks run independently and publish as each finishes. Directory timeouts retain
the previous directory reading with a warning and its own update time, without
marking a fresh filesystem reading as stale. The UI shows **Directory loading…**
or **Directory unavailable** if no directory reading exists yet.

**Fast startup and independent polling:** successful filesystem, directory, and
quota readings are saved locally and restored on restart. Fresh cached values
retain their timestamps and are reused until their normal refresh is due.
Expired values appear immediately, labeled as cached in the tooltip, while
refresh runs in the background. Failed checks never replace the last successful
value on disk. A first-ever directory scan still needs to finish successfully
before there is anything to restore; this does not increase scan timeouts.

On Linux the cache is under `$XDG_CACHE_HOME/cluster-watcher/storage/`, or
`~/.cache/cluster-watcher/storage/` by default (macOS: `~/Library/Caches/cluster-watcher/storage/`;
Windows: `%LOCALAPPDATA%/cluster-watcher/storage/`). Each configuration has its own
cache file, written atomically with private permissions. Readings are keyed by
cluster, account, connection route, path, and measurement type, so changing
hosts or users does not reuse unrelated data. Corrupt/unwritable caches are
ignored. The cache stores capacity metadata and timestamps, not directory
listings or file contents; it can safely be deleted to force fresh checks.

Filesystem and quota checks have a separate pool of up to eight workers.
Recursive checks have their own loop, with at most two checking clusters active
at once. **Spaces on the same checking cluster are scanned sequentially**, in
configuration order, and each reading is published as soon as it finishes.
The fast queue also processes its spaces sequentially per checking cluster.
The two queues remain independent: a long `du` cannot delay inexpensive `df` or
quota updates. Directory scans are due 12 hours after their previous completion;
filesystem/quota readings retain their five-minute default cadence.
Results are published individually. Jobs and scheduler polling remain independent.

Without a cached reading, storage starts with a striped unknown indicator, its name, and **Loading…**. Failed checks
show **Unavailable** until a reading succeeds; later failures retain the previous capacity and indicator with a warning and its last
successful update time. Storage failures do not remove jobs or partition data.
Checks normally repeat every five minutes and have a ten-second SSH/process
deadline per target. Refreshing the page reads the cache; it does not force a
new remote check. Restart the backend after editing storage configuration.

The VS Code extension, browser, and desktop app share this display. Storage rows
are also exposed as `clusters[].storage` in both full and summary
`/api/v1/snapshot` responses and in `/api/status`. Paths are included in those
responses; use the usual loopback service or SSH tunnel for private monitoring.
Depending on the selected source, each storage row contains `directory` or
`quota`, with `used_bytes` and its own status, error, stale/cached flags, and
check/update timestamps. Quota readings include `scope = "user_filesystem"`,
`username`, `filesystem`, `soft_limit_bytes`, and `hard_limit_bytes`.

### What the numbers mean

| Signal | Interpretation |
| --- | --- |
| Free GPUs | Devices reported idle **and schedulable**. For HTCondor, free GPUs are the resources advertised by partitionable or unclaimed static slots; dynamic slots account for assigned GPUs. |
| Free Nodes | Nodes reported fully idle on a usable partition. A mixed node may still have free GPUs. |
| FairShare | Slurm: a factor from 0 to 1 for a mapped account association. Higher factors generally help; a lower displayed rank number is better among visible associations. |
| Pool share | HTCondor: the negotiator's estimated share for your submitter, assuming jobs can match the pool. Lower **effective priority** values get precedence. This is different from a Slurm FairShare factor. |
| Pending priority | A relative queue rank, not a probability of starting soon. QOS, reservations, age, backfill, and resource fit also matter. |
| Wait estimate | Slurm's current prediction or test-only result for a specified request. It can change and does not guarantee a start time. HTCondor instead reports current single-host fit as FREE, BUSY, or MULTI. |
| GPU hours | GPU count multiplied by remaining time for Running jobs, or requested time limit for Pending and Depending jobs. It is an upper-limit resource measure. |

Free capacity is only one part of scheduling. A job can remain pending even when some devices are green because its node count, memory, account, QOS, or requested wall time cannot fit the available shape. [The detailed reference](REFERENCE.md#reading-the-numbers) explains the estimates and failure labels.

## Use it from the terminal

```bash
cluster-watcher -v               # installed version and build origin
cluster-watcher jobs             # recent personal jobs, once
cluster-watcher jobs 15          # refresh every 15 seconds
cluster-watcher status           # capacity, fair share, and wait probes
cluster-watcher status 15        # live capacity board
cluster-watcher status atlas     # one configured cluster
cluster-watcher sessions         # reusable SSH-session state
```

`cluster-watcher -v` (or `--version`) works without a `clusters.toml` file. A release installation prints only its number, such as `0.2.5`. A binary installed with `install.sh --from-source` prints, for example, `0.2.5 (development source build)`; running Python directly from the checkout says `development checkout`. A standalone binary without installer metadata says its origin is unknown. Reinstall an older binary to add this flag; the previous binaries cannot report a version retroactively.

The live boards use the terminal's alternate screen: old frames are replaced, scroll keys navigate the board, and `q` exits. Redirected output stays plain. `jobs` groups active jobs by cluster and submission time; `status` shows one table per cluster, followed by free-node and mapped fair-share lines for each partition.

<p align="center"><img src="docs/images/terminal-jobs.png" alt="Terminal jobs board with Running, Pending, Depending, and Completed groups" width="1120"></p>
<p align="center"><sub>Personal jobs board, with example data.</sub></p>

<p align="center"><img src="docs/images/terminal-status.png" alt="Terminal status board with per-cluster job mix, GPU capacity, waits, free nodes, and fair share" width="1120"></p>
<p align="center"><sub>Capacity board, with example data.</sub></p>

Run `cluster-watcher jobs -h` or `cluster-watcher status -h` for selection, timeout, JSON, and refresh options. Terminal `status` gathers personal job and fair-share information as well as physical capacity, so its first collection can take longer than a capacity-only SSH command. The browser and extension keep a running service and refresh in the background.

### Run a script on an SSH host without a scheduler

Use a `direct` cluster for machines with SSH and tmux but no Slurm or HTCondor. Each value in `host` is an independent machine, not a failover login address. The same username, port, and SSH identity apply to each host. Configure SSH keys or an agent for noninteractive login; `interactive_auth` is not supported for direct members.

```toml
[[machine]]
name = "lab"
scheduler = "direct"
host = ["gpu-a.example.org", "gpu-b.example.org"]
username = "alex"

[[host_profile]]
cluster = "lab"
host = "gpu-a.example.org"
gpu_count = 1
gpu_model = "NVIDIA GeForce RTX 4090"
cpu_threads = 28

[[host_profile]]
cluster = "lab"
host = "gpu-b.example.org"
gpu_count = 1
gpu_model = "NVIDIA GeForce RTX 4090"
cpu_threads = 28

[[profile]]
cluster = "lab"
name = "NVIDIA GeForce RTX 4090"
aliases = ["rtx 4090", "rtx4090"]
vram_gb = 24
fp16_bf16_tensor_tflops = 165.2
```

To temporarily exclude a workstation, add `ignored_hosts = ["gpu-b.example.org"]`
inside its `[[machine]]` table. This optional setting is for direct clusters:
ignored hosts are skipped for monitoring, SSH operations, and submission, and
their hardware cards are hidden. Keep their `host` and `[[host_profile]]` entries
so removing them from `ignored_hosts` enables them again. At least one host must
remain enabled. Restart the service after changing configuration.

If one workstation fails to respond, the other members still update and the
cluster keeps its job bar with a yellow caution icon. The hover text identifies
failed members. Previously collected jobs from those hosts remain visible with
a refresh warning until reconnection; they are not counted as newly completed.
Only a failure of every enabled member makes the cluster unavailable.
Storage membership is independent: to show only home storage on WKS, include
`"wks"` only in the home `[[storage]]` entry's `cluster` list; keep other spaces
assigned to their own clusters (for example `cluster = "inf"`).

An optional `[[host_profile]]` entry declares hardware for one host in a
`scheduler = "direct"` cluster. Add another entry for each host you want to
describe; hosts with the same GPU model share one cluster-scoped `[[profile]]`.
Use
`gpu_count` (zero or greater), `gpu_model` (when GPUs are present), and
`cpu_threads` (logical CPUs). Cluster Status shows these specs beside the host
in the terminal, browser, and VS Code sidebar. They are **static descriptions**:
Cluster Watcher does not infer how many are free or reserve them when a direct
job starts. Omit any value you cannot verify. For example, `nvidia-smi` can
report GPU models, while `nproc --all` reports logical CPU count; a PCI device
listing can identify a GPU model even when its driver is unavailable.
The matching `[[profile]]` supplies per-GPU VRAM and theoretical throughput
for the same compact spec line used by scheduled partitions. The RTX 4090
example uses NVIDIA's published 24 GB and dense BF16 Tensor throughput with
FP32 accumulation; actual application speed varies.
See the [NVIDIA Ada GPU architecture whitepaper](https://images.nvidia.com/aem-dam/Solutions/geforce/ada/nvidia-ada-gpu-architecture.pdf).

Direct host cards use the same GPU and node bar layout as scheduled partition
cards. Their bars are gray and show `?/N Free`: `N` is the declared hardware
count, while the free count is unknown. The card shows the number of tracked
running direct jobs, but those jobs do not reserve the declared hardware.

Put the script in a directory that already exists on the selected remote host, then run:

```bash
cluster-watcher submit lab gpu-a.example.org /home/alex/experiments train.sh
```

The script runs once in a detached remote tmux session named `cw-<job-id>`. Cluster Watcher prints the numeric job ID, session name, and log paths. It records the job on that host, so `cluster-watcher jobs`, the browser, and VS Code My Jobs can show its running or finished state after the submit command exits. Cluster Status lists each direct host and its running job count. GPU availability, wait times, and free CPU capacity are **unknown** because there is no scheduler or reservation system. CPU/GPU counts parsed from the script are descriptive requests only; they do not reserve or limit hardware. Direct jobs currently cannot be ended from the dashboard.

The script may use Slurm-style `#SBATCH` header lines for `--job-name`, `--output`, and `--error`; `-J`, `-o`, and `-e` are accepted too. Relative log paths are resolved under the supplied remote directory. `%j` expands to Cluster Watcher's job ID, `%x` to the job name, `%N` to the chosen host's short name, `%u` to the configured username, and `%%` to a literal percent sign. Without `--output`, output and errors share `slurm-%j.out`, following [Slurm's default](https://slurm.schedmd.com/sbatch.html). Cluster Watcher opens the recorded `.out` and `.err` files from the original host; it does not upload the script. `--cpus-per-task`, `--ntasks`, `--gpus`, and `--gres=gpu:...` are read for display only. Other allocation directives, including `--time`, are not enforced. `--nodes` must be 1, and arrays and dependencies are rejected. The script is run with Bash, so commands that require `srun` or another Slurm service will need to be adapted.

## Configure and authenticate

The installer and extension use a per-user config directory: `~/.config/cluster-watcher/clusters.toml` on a typical Linux desktop, the application-support directory on macOS, or `%APPDATA%\ClusterWatcher\clusters.toml` on Windows. A source checkout uses a local `clusters.toml` by default. `--config PATH` overrides either choice. Use `cluster-watcher config` to open the file actually selected.

For password plus one-time-code clusters, mark the machine for interactive authentication in the wizard or TOML:

```toml
[[machine]]
name = "atlas"
host = "login.atlas.example.org"
username = "alex"
interactive_auth = true
credential_group = "research-centre"
control_persist = "8h"
```

`cluster-watcher login` opens reusable SSH control sessions; `cluster-watcher sessions` shows their state. Cluster Status offers per-cluster **Log in** controls. **Log into all machines on <group>** appears only when at least two machines in that credential group are confirmed logged out; it disappears when only one remains. This applies to VS Code, the browser, and the desktop app. The extension's service runs in tmux, so closing one VS Code window does not stop it. Sessions survive while their SSH masters remain alive; a machine reboot or expired site authentication still requires a new login. VS Code Remote SSH runs the extension and backend on the remote development host, so laptop and remote-host sessions are separate.

Use **Log in** or `cluster-watcher login CLUSTER --only` for first-time setup, including password-only and key/agent clusters with no `interactive_auth` setting. Explicit login requests passwords, OTPs, or key passphrases only when SSH asks for them. A first-time connection shows **Trust this SSH host?** with OpenSSH's hostname and fingerprint; compare it with your administrator's published value before choosing **Trust Host**. OpenSSH saves the login host's key on the extension host. For a configured `submission_host`, login then checks that hop over the same connection and can request separate approval; its key is saved on the login node. Cancelling declines that connection, and an already-open login session is reused on retry. Terminal login supports the same confirmations. Existing SSH policies apply: changed keys need investigation, and `StrictHostKeyChecking=yes` requires keys to be provisioned beforehand.

SSH login errors are shown as reported by SSH. Cluster Watcher does not infer maintenance or disable login buttons from banner wording: messages vary by site, and exit code `255` does not distinguish maintenance from authentication or connection failures. Consult your cluster's status page or administrator for the cause; a saved password does not prove that authentication succeeded.

### Save a cluster password in your desktop keyring (Linux)

A `credential_group` automatically doubles as the default keyring entry name: `credential_group = "mpcdf"` looks for the saved `mpcdf` password for your configured username. **No `password_keyring` field is needed.** If the entry or keyring is unavailable, Cluster Watcher prompts for the password normally. Set `password_keyring` only to override the entry name or use a saved password without a credential group; an explicit reference takes precedence and is required to resolve successfully. Password-only logins need no cluster-password dialog; MFA logins still ask for the OTP **only when SSH requests it**. Keys/agents and existing SSH sessions take precedence and need no keyring lookup. This works through the shared backend used by terminal login, VS Code, and the desktop app. The browser continues to use its existing session/login controls; the HTTP API never returns a password.

1. Use the existing **system libsecret runtime (0.19 or newer)** and a running, unlocked Secret Service provider such as GNOME Keyring on the machine that performs SSH login. Cluster Watcher calls `libsecret-1.so.0` directly through Python's built-in `ctypes`. No `secret-tool`, `libsecret-tools`, PyGObject, development headers, or extra Python package is required. The standalone binary uses the same adapter. If libsecret and the keyring are already installed, you need no sudo or additional installation.

   The keyring must be accessible on your user's desktop D-Bus session. It may unlock at desktop sign-in or show its own unlock dialog. This initial adapter supports Linux Secret Service; it does not yet support macOS Keychain or Windows Credential Manager. If the runtime is missing, ask your administrator to provide it; Cluster Watcher reports that explicitly and never falls back to plaintext storage.

2. With the updated backend installed, save your password in a terminal:

   ```bash
   cluster-watcher keyring store mpcdf
   ```

   Enter your **cluster password**, not an OTP, twice at the hidden prompts. `mpcdf` is an entry name you choose. This creates or updates the entry in your default persistent keyring without changing TOML or connecting to a cluster. The username defaults to the unique username among machines whose `credential_group` or `password_keyring` matches `mpcdf`. If the credential group already exists, saving under its name is enough to enable automatic lookup on your next login. Missing or conflicting matches produce an error before prompting. To override the username, or work without a config file, use `cluster-watcher keyring store mpcdf --username cbraunst`. There is intentionally no password command-line argument or command to print saved passwords; storage aborts if the terminal cannot hide input.

   During development, run `python3 -m clusterwatcher keyring store mpcdf --username cbraunst` from the checkout, or first install the updated backend with `./install.sh --from-source --add-to-path`. Passwords saved previously with the documented `secret-tool` attributes remain compatible; removing that executable does not delete keyring entries.

3. Keep your existing credential group in `clusters.toml`; a matching keyring entry needs no extra setting:

   ```toml
   [[machine]]
   name = "raven"
   host = "raven01i.mpcdf.mpg.de"
   username = "cbraunst"
   interactive_auth = true
   credential_group = "mpcdf"
   # Optional override, only if the saved entry has a different name:
   # password_keyring = "my-other-entry"
   ```

   Edit your existing entry rather than adding a duplicate; keep any alternate hosts and other settings. The default also applies with `login --only`. An explicit `password_keyring` on any group member is inherited by the others and overrides the group-name lookup; explicit references within a group must agree. For a password-only cluster without a shared credential group, set `password_keyring` to the saved entry name. `interactive_auth = true` enables login at automatic startup; explicit `login` also works without that flag. References are 1–128 characters using letters, digits, dot, dash, or underscore, starting with a letter or digit. The lookup attributes are exactly `application=cluster-watcher`, your configured `username`, and `credential=<password_keyring or credential_group>`. Config loading and the setup wizard never retrieve passwords; lookup happens only when SSH asks for one. Groups created through the wizard get the same default automatically.

4. With the updated backend installed, log in normally:

   ```bash
   cluster-watcher login raven --only
   ```

   Or use the sidebar's **Log in** button. Restart an already-running server to apply configuration changes. If developing from source, install the changed backend with `./install.sh --from-source --add-to-path` before testing the installed application.

**Password rotation:** change your password through your cluster's normal process, then repeat the same `cluster-watcher keyring store` command to replace the saved value. Each new login operation reads the current entry; no TOML edit is needed. A password is shared only within that login operation, and OTPs are never saved. Already-authenticated SSH sessions continue to be reused. To return a group to manual password prompts, clear its same-named saved entry. If you configured an explicit `password_keyring`, also remove that field from the group members (removing it alone restores the group-name fallback):

```bash
cluster-watcher keyring clear mpcdf
```

Both commands use the selected configuration (`--config PATH` before `keyring` overrides it). Only the username is inferred; the entry name is unchanged. If a group uses a different `password_keyring` name, pass that entry name. The clear command uses the same username default/override and removes unlocked matching entries; if nothing was removed, it reports that the entry may be absent or locked. It does not erase the whole keyring.

**If lookup fails:** the implicit credential-group lookup falls back to a normal password prompt when the entry is missing, libsecret/Secret Service is unavailable, or the password cannot be retrieved or validated. An **explicit** `password_keyring` instead reports an error without falling back or trying the group name. Cancellation stops login rather than opening a new password prompt. Keyring operations have a 60-second timeout and use native cancellation. Unlock the keyring in your desktop's password manager and retry. A saved password that SSH rejects does not trigger a manual-password fallback and is not repeatedly retried by SSH; if an OTP was requested, one fresh-code retry remains possible. Authentication rejection can also mean maintenance or an account restriction, not necessarily a wrong password.

VS Code Remote SSH needs the keyring on the **remote extension host**, not your laptop. When tunneling to a Cluster Watcher service, configure credentials on the host performing the cluster login. A headless/tmux session may lack access to your desktop's Secret Service; having the library installed does not unlock a keyring. Use interactive login or an institution-approved key/agent there if a keyring session is unavailable. Second-hop `submission_host` authentication remains noninteractive and is not supplied this saved password.

The sidebar checks the lightweight `/api/v1/service` endpoint to see whether that local process is running. A single slow check shows **Service check timed out; retrying…** while keeping the current views; the third consecutive timeout marks it offline. A definite connection refusal marks it offline immediately. The SSH session inventory can also confirm that the service is reachable when the identity check is slow. A timed-out cluster snapshot keeps the last Cluster Status visible with a warning; before the first snapshot, it stays on Loading and retries. This prevents a busy host from briefly collapsing My Jobs and Cluster Status. If the sidebar reports repeated timeouts, compare `curl --max-time 10 http://127.0.0.1:8080/api/v1/service` with your configured `clusterWatcher.backendUrl` and check whether the host or tmux service is overloaded.

If scheduler commands run on a submission host behind the login node, set `submission_host` on that machine. Cluster Watcher authenticates to `host` once, then SSHes from there to `submission_host` for status, jobs, logs, commands, and shells:

```toml
[[machine]]
name = "atlas"
host = "login.atlas.example.org"
username = "alex"
interactive_auth = true
submission_host = "submit.atlas.internal"
```

The second hop must work without another password or OTP. `cluster-watcher login atlas --only` checks the hop and offers first-time host-key approval using the login node's SSH configuration. Routine polling stays noninteractive. The session view shows the login-to-submission route. See [Two-hop SSH](REFERENCE.md#two-hop-ssh-to-a-submission-host) for details.

### HTCondor machines

For a Condor submit host, use the same `[[machine]]` entry and select `scheduler = "condor"`; `scheduler = "auto"` is the default. Auto detection checks for `sinfo` and `condor_q` on the final submission host once per process. If both are installed, set the scheduler explicitly. If neither is present, check the SSH route and remote `PATH`.

```toml
[[machine]]
name = "lst"
host = "login.lst.uni-saarland.de"
username = "cameronb"
submission_host = "your-submit-host" # Omit when `host` already runs Condor commands.
scheduler = "condor"
```

HTCondor has slots rather than Slurm partitions. The dashboard shows **pool: H200**, **pool: H100**, and other GPU-model groups based on each host's advertised model. **pool** remains an aggregate of all hosts; do not add its counts to the model groups. These names are display groups, not submit targets. Hosts with unknown or mixed GPU models remain only in pool. It reads live jobs with `condor_q -json`, recent completed jobs with `condor_history -json`, capacity and GPU names with `condor_status -json`, and pool-wide submitter priority with `condor_userprio`. An empty queue is normal. `ClusterId.ProcId` keeps individual jobs in one submit cluster distinct. Add a `[[profile]]` with the reported model as an alias to display TFLOPS/s. HTCondor user priority is **lower is better**; pool share is an estimate from the negotiator, not a GPU-model-specific entitlement.

Condor `.out` and `.err` files are read from the submit host when a job ad contains their paths. A running job may not have created a file yet, and file transfer or site policy may delay its appearance. The first read needs an SSH round trip; recent job history and resolved paths are cached to avoid repeating slow `condor_history` lookups on each click. When a job advertises `JobSubmitFile`, its card offers **script** to open the current `.sub` file. Condor does not retain an immutable copy here, so this file may have changed since submission or may no longer exist. Held Condor jobs appear in Held Jobs, with their `HoldReason` visible when reported. Slurm jobs enter Held Jobs when their state is `REQUEUE_HOLD` or `RESV_DEL_HOLD`, or their reason begins with `JobHeld` or `JobHold`.

The `lst` configuration now includes these five models. Values are **per GPU**; the node table's memory column summed eight devices. The throughput column uses dense FP16/BF16 Tensor performance, excluding the vendor's sparsity multiplier.

| LST GPU | VRAM | Dense Tensor TFLOPS/s |
| --- | ---: | ---: |
| H200 NVL | 141 GB | 835.5 |
| H100 PCIe | 80 GB | 756 |
| A100 PCIe 80 GB | 80 GB | 312 |
| A100 PCIe 40 GB | 40 GB | 312 |
| V100 PCIe 32 GB | 32 GB | 112 |

Sources: [H200 NVL datasheet](https://www.nvidia.com/en-in/data-center/h200/), [H100 PCIe whitepaper](https://resources.nvidia.com/en-us-hopper-architecture), [A100 datasheet](https://www.nvidia.com/content/dam/en-zz/Solutions/Data-Center/a100/pdf/nvidia-a100-datasheet-us-nvidia-1758950-r4-web.pdf), [V100 PCIe datasheet](https://images.nvidia.com/content/technologies/volta/pdf/tesla-volta-v100-datasheet-letter-fnl-web.pdf). H200's published BF16 value includes sparsity, so the dense value is half of 1,671 TFLOPS/s.

Multiple login nodes, optional identity files, GPU/APU profiles, time limits, wait thresholds, and log roots are documented in [Configuration](REFERENCE.md#configure). The setup wizard validates the file and retains a backup when replacing one.

## Other install options

| Platform or use | Method |
| --- | --- |
| Windows | Download and run [`install.ps1`](install.ps1) with `-AddToPath`. Password/OTP session reuse needs WSL because Windows OpenSSH does not provide the required connection sharing. |
| Python 3.11+ | `pipx install git+https://github.com/CameronBraunstein/cluster-watcher` |
| Editable development checkout | `python3 -m pip install --editable .` |
| Build a native executable locally | `./install.sh --from-source --add-to-path` |
| Remove the installed command | `./uninstall.sh` (or `uninstall.ps1` on Windows). Configuration is preserved unless you request its removal. |

The extension and standalone command can coexist. On the same host, as the same local user, and with matching cluster settings, they recognize the same OpenSSH control sessions. Details on binary naming, checksums, PATH changes, custom destinations, and uninstall behavior are in [the installation reference](REFERENCE.md#install).

### Standalone packaging and updates

Standalone builds now use PyInstaller's **one-folder** format. The installer
extracts the release archive once, installing the executable and a uniquely
named `.cluster-watcher-runtime-<build-id>/` directory beside it. Each command
reuses those libraries; it does not create a `/tmp/_MEI…` directory. Python is
still bundled, and the public `cluster-watcher` command and configuration paths
are unchanged. Keep the executable and its runtime directory together if you
copy an installation manually.

Linux, macOS, and Windows release assets are now named, for example,
`cluster-watcher-linux-x86_64.tar.gz` and
`cluster-watcher-windows-x86_64.exe.tar.gz`. The shell/PowerShell installers and
VS Code/desktop backend manager verify the archive's checksum and reject unsafe
archive paths and links before extracting. They still accept older single-file
releases. `tar` is required (included with supported Windows versions).

An update installs a new runtime before switching the executable. It never
replaces an older runtime's libraries, allowing existing processes to finish.
Windows may refuse replacement of a running executable; stop it and retry if
that happens. Linux installers attempt to prune verified unused runtimes older
than ten minutes. You can repeat this check with:

```bash
cluster-watcher runtime-maintenance prune
```

Cleanup is deliberately conservative: active runtimes remain, and if process
inspection is unavailable or incomplete, nothing is deleted. Shared or unknown
filesystems are also retained, since another host may be using them. macOS and Windows
currently retain old runtimes. Uninstallers likewise preserve runtimes whose
usage cannot be verified; after all applications using that installation have
stopped, these named runtime directories can be removed manually. This is
storage per **installation/update**, rather than per CLI invocation.

To switch an existing source installation, run
`./install.sh --from-source --add-to-path` (Windows: `./install.ps1 -FromSource`).
The running server keeps its existing runtime until restarted. No SSH-session
reset is needed. This change does not automatically remove old `/tmp/_MEI…`
leftovers; some may still belong to live applications.

The [packaging benchmark](docs/packaging-benchmark.md) records timings, methodology,
and a command for repeating the comparison. The one-file build option is kept
only for that comparison, via `CLUSTER_WATCHER_BUILD_ONEFILE=1`.

## Scripts and agents

The local service provides versioned JSON endpoints for cluster snapshots, personal jobs, session state, logs, and submitted scripts:

```bash
curl --fail --silent http://127.0.0.1:8080/api/v1/snapshot?detail=summary
curl --fail --silent http://127.0.0.1:8080/api/v1/jobs
```

Start the service with `--jobs-api` for personal jobs. Cancellation is a separate action; remote command execution needs the separate `--command-api` opt-in. The service binds to loopback by default and has no built-in authentication or TLS. Keep personal APIs on loopback; use an SSH tunnel to view the dashboard from another machine.

See [API schemas and examples](REFERENCE.md#apis-for-scripts-and-agents) and the copy-ready [agent capabilities guide](AGENT_CAPABILITIES.md).

## Develop and contribute

```bash
python3 -m unittest discover -s tests -q
cd vscode && npm test
```

Tests use simulated clusters and do not need your private config or active SSH sessions. For the VS Code integration suite, run `npm run test:integration` from `vscode/` (headless Linux needs `xvfb-run -a`). The repository's [reference](REFERENCE.md#development) covers the module layout, source extension launch, packaging, and release workflow.

Sidebar styling updates require the updated extension and a reload of the Extension Development Host (or the installed extension window); reinstalling the backend alone does not update the VS Code sidebar. The browser serves its UI from the backend, so a standalone browser deployment needs an updated backend and a server restart.

The VS Code sidebar renderer is shared with the browser. After editing `vscode/renderers.js` or `vscode/browser-entry.js`, rebuild the checked-in browser asset with `cd vscode && npm ci && npm run build:browser`. The extension tests check that this asset matches the source and builds identically from the repository root or the extension directory. Normal source installs and standalone builds use the bundled asset and do not require Node.js.

The [original project icon](vscode/media/LICENSE.txt) is CC0-1.0. Cluster Watcher itself is licensed under [GPL-3.0-or-later](LICENSE).

### Automatic cleanup of development artifacts

Successful `npm test` runs in `vscode/` or `desktop/` automatically prune superseded generated artifacts. Cleanup also runs after successful VS Code integration tests, desktop smoke tests, and desktop packaging commands. It retains:

- The newest **complete** downloaded VS Code test runtime per platform/architecture in `vscode/.vscode-test/`.
- The newest desktop installer per platform/architecture/file format in `desktop/dist/`.

Older Linux `*-unpacked` bundles are removed only when they are at least a day old and a matching-architecture installer at least as new is available. Sole installers, test profiles, source files, fixtures, unknown files, and personal configuration are retained. Nothing touched within the last hour is pruned. Artifacts referenced by a current-user process (including an AppImage) are retained. Cleanup skips deletion if process inspection is unavailable; automatic process checks currently support Linux. A missing Git checkout or failed source-file check also skips cleanup. Close test instances and stop builds before manual cleanup.

Preview or apply the same rules from the repository root:

```bash
node scripts/prune-artifacts.cjs
node scripts/prune-artifacts.cjs --apply
```

Cleanup is best-effort and never turns a successful test/build into a failure. Deleted runtimes are downloaded again if a later integration test requests them; desktop outputs can be rebuilt. No global cache or installed extension/application is removed.

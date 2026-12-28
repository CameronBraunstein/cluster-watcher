# Changelog

All notable changes to the Cluster Watcher VS Code extension.

## Unreleased

## 0.2.9 - 2026-12-28

- Download the Linux desktop app as a Debian package or AppImage from GitHub Releases.
- Use **Application → Check for Desktop Updates…** to find and verify new desktop installers.

## 0.2.8 - 2026-12-23

- Publish to the VS Code Marketplace using tenant-level OIDC login without
  requiring Azure subscription access. Apply the same authentication mode to
  the publisher-identity setup workflow.
- Include all storage, quota, keyring, capacity-display, accessibility, and
  standalone-runtime improvements from 0.2.7, whose GitHub assets were published
  but whose Marketplace publication was blocked by the subscription check.

## 0.2.7 - 2026-12-23

- Package native release archives in the runner temporary directory so Linux
  builds can publish even when Docker owns the build-output directory.

- Install standalone backends as one-folder archives, reusing bundled libraries
  across commands and preserving older runtimes during updates. Includes updated
  installers, safe archive handling, and a reproducible startup benchmark.
- Monitor configured storage paths in cluster summaries with cached capacity,
  compact occupancy indicators, and three-significant-digit free-space labels.
  Share one reading across clusters; refresh paths sequentially per collector.
- Support explicit Linux user-quota monitoring, preserve readings through failures,
  and show an exclamation mark with the amount over quota. Directory scans are
  disabled; filesystem and quota checks stay independent of job polling.
- Retrieve rotated passwords from Linux Secret Service through libsecret, with
  credential-group defaults, keyring store/clear commands, and OTP prompts only
  when SSH requests them. No secret-tool installation is required.
- Add partition-specific job bars and navigation. Sort active jobs by cluster,
  partition, and submission time, and show your GPU/node allocations in blue
  with separate hover details for each availability segment.
- Improve keyboard access to partition cards, capacity segments, and warnings;
  simplify capacity labels and keep storage indicators aligned in narrow views.
- Keep reachable workstation capacity visible when another direct host fails,
  and allow individual workstation hosts to be ignored in configuration.
- Restore individual job-completion alerts with a Close all alerts action, and
  show group-login actions only when multiple group members are logged out.
- Automatically prune superseded test runtimes and desktop packages while
  preserving the newest artifacts and those referenced by active processes.

## 0.2.6 - 2026-12-23

- Release aborted during Linux archive packaging; no GitHub Release or
  Marketplace extension was published. Changes are included in 0.2.7.

## 0.2.5 - 2026-12-06

- Connect through configured SSH tunnels to a remote Cluster Watcher service,
  reusing or starting that service and switching dashboard endpoints with a toggle.
- Share the VS Code dashboard with the browser and a new Electron desktop app.
  Add local Linux desktop packaging, native credential dialogs, and persistent
  service/session controls; desktop installers are built separately from the VSIX.
- Put full-width Cluster Status above My Jobs in the browser and desktop. Use
  responsive job and partition grids, preserve independent card heights, and
  keep compact action buttons on one row across narrow layouts.
- Add a muted-yellow Hold action for running, pending and depending Slurm and
  HTCondor jobs, with confirmation before stopping execution and live ownership
  and state checks to protect jobs that started after the last refresh.
- Standardize dashboard hover descriptions on a 100 ms delay, including job
  cards and newly added controls. Match navigation highlights to card toggles,
  restore familiar button colors, and wrap long tunnel names.
- Edit cluster configuration in the browser, retain jobs through connection
  failures, and improve service startup, executable discovery and login cancellation.
- Report installed versions with `-v`, distinguish development builds, and allow
  compatible source-built backends to work with released extensions.
- Require a supported Node version for desktop builds and update the packaging
  archive dependency to address its reported high-severity vulnerabilities.

## 0.2.4 - 2026-12-03

- Monitor HTCondor pools and jobs alongside Slurm in the terminal, browser,
  and VS Code sidebar. Show GPU-model capacity and available scheduler data.
- Monitor configured direct-SSH workstation pools, show their declared hardware,
  and launch remote scripts in persistent tmux sessions with jobs visible in
  the dashboards.
- Keep last-known cluster and job information visible through refresh failures,
  with connection warnings and faster independent sidebar updates.
- Tighten expanded job-card resource spacing, move the copyable job ID into its
  details, and use a paler blue for failed and cancelled job progress.
- Restore fixed blue running-job progress, place free GPU/node capacity on the
  right, and reverse cluster job-bar segments so Running is rightmost.

- Show an explicit host-trust dialog with OpenSSH's hostname and fingerprint
  on first password/OTP login, so new hosts can be approved within VS Code.
  Keep existing SSH host-key policies and stored keys intact.
- Include password-only and key/agent clusters in explicit login, requesting
  credentials only when SSH asks. Verify a configured submission hop through
  the existing login session and offer separate first-time host approval.

## 0.2.3 - 2026-11-12

- Show cached cluster and job summaries sooner while each cluster refreshes,
  retaining the last successful data and a visible timeout warning when a
  refresh fails. Make status collection more responsive and its terminal
  readout consistent with the sidebar.
- Rewrite the README around current screenshots, with detailed behavior moved
  into a separate reference. Match the extension's green indicators to the
  screenshot palette.

## 0.2.2 - 2026-11-11

- Separate dependency-held jobs into **Depending** across the terminal, web,
  and VS Code boards. Show running, pending, and depending activity in cluster
  summaries, with segment-specific counts and GPU-hour estimates.
- Make Cluster Status activity segments open the matching jobs for that
  cluster. Order active VS Code jobs by cluster and submission time, and keep
  the sidebar's refresh time and status tooltip concise.
- Resolve per-job GPU or APU models from Slurm allocations and configured
  profiles, show whole-job accelerator counts, and link expanded job cards to
  their cluster and partition with a brief partition highlight.
- Tighten expanded job card resource and lifecycle layouts, including
  date-before-time labels and consistent wrapping in narrow sidebars.

## 0.2.1 - 2026-11-09

- Show account-specific FairShare markers with compact `account: rank/total`
  tooltips and keep hover boxes within narrow sidebars.
- Add a centered SSH Sessions popup with configuration-order entries, compact
  clock labels, gray separators, and one scrollbar. Tighten Cluster Status
  spacing and use square corners for partition and job cards.
- Support persistent tmux-backed services, scoped re-login actions, and
  failover between configured login nodes.
- Reduce repeated capacity, accounting, and association queries while keeping
  status and personal job refreshes independent.
- Fix backward log paging and explicit-path symlink checks on macOS/BSD while
  preserving bounded reads and configured log-root restrictions.
- Build Linux executables inside the glibc 2.17 compatibility container and
  verify them in a fresh container; select native interpreters for ARM64 builds.

## 0.2.0 - 2026-10-13

- Archiving or restoring a job now preserves the **My Jobs** viewport instead
  of resetting the sidebar to the top.
- Attached and extension-owned services now use the same URL-only Server Status
  row, without an “Attached to an existing service” prefix.

## 0.1.6 - 2026-10-13

- Services started from the sidebar now run as extension-owned background
  processes instead of integrated terminals. Password and OTP requests use
  masked VS Code input boxes and a private stdin protocol, and re-login uses
  the same flow. A new **Server Status** view shows lifecycle, PID/URL, bounded
  diagnostics, reusable SSH-session health, and start/stop/login controls.
  Attached local services now show a confirmation-protected **Stop service**
  control that requests a graceful backend shutdown. Server Status places its
  smaller start/stop toggle to the left of its clickable service URL on one
  compact line. The URL hover reports the actual backend PID and start time;
  its dummy `#` target tooltip, the redundant running label, and the legacy
  global login action were removed. Service and SSH-session rows now remain
  compact at the sidebar's minimum width. Open session cards move their
  remaining lifetime into a hover, partition cards say **Free GPUs**, and an
  over-wide launchability strip wraps intact and flush left below its partition
  name.
  Closed machine cards offer an exact-machine login and, when configured, a
  second credential-group login action.
  The extension now probes the backend's machine-readable capabilities first,
  so an older installed executable produces upgrade guidance instead of an
  `unrecognized arguments: --credential-stdin-json` failure.
- Expanded Pending cards show a compact, number-free gauge ranking each job's
  Slurm priority against the user's other visible pending jobs on that
  cluster. If no wait estimate exists, the thicker gauge moves into the card
  summary. Its hover now shows both `Global priority x / total` and `Your
  priority y / your total`; a lightweight queue-wide histogram supplies the
  global rank. The two ranks occupy separate hover lines, and a visible
  **Priority** label to the left of each bar replaces the info icon and gives a
  short reminder that lower rank numbers are better, followed by a scheduling
  caveat. The marker now visualizes the global rank, falling back to the user's
  rank only when cluster-wide data is unavailable; a single pending job now
  receives a gauge when its global rank is known. Cluster Status now
  replaces the misleading partition-priority
  gauge with account-aware launchability blocks for 1–64 GPUs. Blocks use the
  configured wait thresholds, expose exact estimates and errors on hover, and
  replace the duplicate expanded wait graph. Partition cards are now
  permanently expanded and compact: GPU model, labeled VRAM hover, TFLOPS/s,
  labeled CPU-thread hover, and the availability bar remain visible together.
- A collapsed job card shows its full-name hover label only while the pointer
  is over the title, not anywhere on the card. The copyable job-ID badge moved
  from the expanded metadata line to the right of the progress bar (or
  priority gauge), and appears only while the card is expanded.
- Cluster Status shows each partition as a compact card instead of a table row.

## 0.1.5 — 2026-10-09

- Narrow job cards keep progress, elapsed/total time, and the complete action
  row on single lines. Expanded resource metadata wraps instead of truncating;
  lifecycle dates keep their time on the same line when possible and wrap it
  onto a right-aligned second line when necessary. Running-job deadlines moved
  to expanded details, while archive/log/script/cancel actions use compact
  icons or labels with full tooltips.
- Collapsed cards now truncate long job names to one line and expose the full
  name on hover. Hover boxes now have a white outline and show the cluster, job
  ID, and full name in both interfaces. The copyable job ID moved beside
  expanded resource metadata, and elapsed/end text moved into expanded
  lifecycle details.
- Dependency waits now use the compact `dependency:<type> <job ID>` label; the
  ID opens its job card or reports that it could not be found. In expanded
  details, waiting, satisfied, and failed IDs are followed by clock, check, and
  x icons with descriptive fast hover text instead of visible status parentheses;
  impossible jobs move from **Pending** to **Failed Dependency**. Unavailable
  starts say **no estimate available**, and dependency/no-estimate cases omit
  the empty progress bar. Open cards use a summary/detail divider instead of a disclosure icon,
  card borders flash immediately after layout changes and fade back more
  slowly, and full-name hover labels appear immediately.
- Completed and failed cards keep the progress bar's `time run / time allotted`
  comparison. Elapsed time is no longer duplicated in expanded details;
  running cards omit **Ended**, and pending cards omit **Launched** and
  **Ended**. The backend now includes Slurm's accounting time limit for
  terminal jobs so the denominator and proportional fill remain available
  after a job leaves the live queue.
- Job IDs now precede cluster and resource metadata. Failed jobs are split into
  **Failed (Early)** and **Failed (Timeout)** sections in both the sidebar and
  browser dashboard.
- Job-ID badges now use rectangular corners and a four-sided inset hover/focus
  highlight, while compact cards use less internal padding and tighter spacing
  between cards.
- Opening `.err`, `.out`, or `script` preserves the My Jobs list's scroll
  position.
- Pending cards now omit `.err` and `.out`. Archived pending jobs continue to
  refresh and gain both log actions as soon as their Slurm state advances.
- **My Jobs** and **Cluster Status** now show compact `Last update:` text
  directly below their native headings, with second precision.
  Each heading has an independent **Refresh** action; the Command Palette's
  **Refresh Sidebar** action still refreshes both. Less-frequent actions remain
  in the Command Palette.
- The running/pending status-bar hover now pluralizes `job` for each count and
  shows the local date and time, including seconds, of the latest successful
  jobs refresh.
- Cluster Status puts each partition name in a full-width row above its data,
  removing the dedicated **Partition** column. The data columns begin
  **Available**, **GPU**, **VRAM**, and **TFLOPS/s**. GPU names use compact model
  labels such as `H100`, with the full catalog name available through the same
  fast hover used by availability in both interfaces.
- Cluster Status keeps each availability bar and fraction on one line, puts
  green available capacity before red unavailable capacity, and shows a
  nonzero-only, node-only state breakdown after a 100 ms hover. Manual
  view refreshes briefly show a spinning sync icon so fast and unchanged
  checks still provide immediate feedback, followed by a notification that
  distinguishes refreshed data from a check with no updates.
- Narrow job cards use **estimated wait** when an estimate exists, ellipsize
  long progress/metadata text, and safely wrap explanations and dependency
  expressions so user- and cluster-provided values cannot escape the card.
  Zero-length job durations render as `<1m` rather than `now`.

## 0.1.3 — 2026-10-07

- First-use backend installation can now download the exact native release for
  the extension host, verify its embedded SHA-256 checksum, and either expose
  it only inside VS Code or add it to the user's PATH.
- New **Manage Backend Installation** command switches reversibly between the
  managed and an existing executable, manages PATH, repairs/updates the
  managed copy, and uninstalls only extension-owned files.
- Backend choices are local to each local, WSL, SSH, or container extension
  host, and Workspace Trust is required before native execution.
- Integrated CLI terminals now launch the executable and arguments directly,
  so service startup, setup, and login work without POSIX shell quoting on
  native Windows as well as Linux and macOS.
- Tagged releases now publish the CI-built VSIX to the VS Code Marketplace
  with short-lived Microsoft Entra credentials after the GitHub Release is
  available.

## 0.1.2 — 2026-10-07

- Job card titles sit next to the collapse arrow instead of below it, with the
  progress bar aligned under the title.
- The job ID badge fits its ID, and the progress label (elapsed time, limit or
  start estimate) sits to the right of the bar, which makes cards more compact.
- State groups (Running, Pending, …) and cluster names use the 11px size of
  the view headings; job titles are slightly smaller.
- New `clusterWatcher.dateFormat` setting (default `DD.MM.YYYY`); times are
  shown as 24-hour `HH:mm`.
- **Log in again** on a Cluster Status card whose SSH session has closed. It
  runs the new `cluster-watcher login` command, asks for a shared password
  once per credential group, and skips clusters that are still connected.
  Shared sessions now send keepalives, so they close less often.
- Wait estimates: 16-, 32- and 64-GPU requests are now probed (as multi-node
  jobs), refusals show why (`DENY`, `min`, `limit`, `n/a`; `ERR` is now only a
  real failure, with Slurm's message on hover), and cells show `…` until the
  first probes finish. Requires cluster-watcher 0.1.2, which also probes each
  partition in one SSH call and allows slow Slurm controllers 60 s per probe.
- **End Job** sits in the lower-right corner of the card, apart from the other
  actions.
- The sidebar's Refresh, Start Service, Edit Config, Setup and Settings
  buttons now appear in the **My Jobs** title bar. They used a proposed VS Code
  menu that published extensions cannot use, so they were missing before.
- The Activity Bar icon hides the servers behind the magnifying glass, like
  the Marketplace icon.
- Refreshes are conditional: unchanged data is answered with `304 Not
  Modified` and the views are not rebuilt, while progress bars, elapsed times,
  and wait estimates keep counting locally. Requires `cluster-watcher` 0.1.2.

## 0.1.1 — 2026-10-06

- When the service is running but was started without `--jobs-api`, My Jobs
  now explains this and offers **Copy restart command** and **Retry**, and the
  status bar shows "jobs API off" instead of wrongly reporting the service
  offline.
- **Start service** warns instead of silently attaching to such a service.
- Actions unsupported by an older service now suggest upgrading
  `cluster-watcher` instead of showing a bare HTTP 404.

## 0.1.0 — 2026-10-06

First public release.

- **My Jobs** sidebar: running, pending, completed, failed, and cancelled
  groups with collapsible job cards, progress bars, and start estimates.
- Fixed-width job ID badges; click one to copy the ID.
- **End Job** button for running and pending jobs, with a confirmation dialog.
- **Depends on** row for dependent jobs; each job ID jumps to its card.
- Archive and restore jobs; the archive persists across restarts.
- **Open script** shows the Slurm batch script a job ran.
- Open a job's `.out` or `.err` log as a read-only document and load older
  pages on demand.
- **Cluster Status** sidebar: per-cluster partition tables with GPU model,
  VRAM, throughput, availability, and wait estimates for 1–64 GPUs.
- Expanded/collapsed sections survive refreshes.
- Notifications when jobs complete, fail, or are cancelled
  (`clusterWatcher.notifications`).
- Status bar summary of running and pending jobs (`clusterWatcher.statusBar`).
- Welcome screen with buttons to start the service, run the setup wizard, or
  edit the configuration; the configuration is validated on save.

## 0.1.4 — 2026-10-07

- Releases now publish the CI-built VSIX automatically to the VS Code
  Marketplace using Microsoft Entra workload identity federation.

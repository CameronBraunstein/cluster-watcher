"""Local HTTP dashboard and periodic status cache."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from copy import deepcopy
import hashlib
import json
import os
import sys
import threading
import time
import webbrowser
from dataclasses import asdict
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import re
import socket
import subprocess
from urllib.parse import parse_qs, unquote, urlsplit

from .commands import (
    MAX_COMMAND_TIMEOUT_SECONDS,
    RemoteCommandService,
    SessionUnavailableError,
    UnknownMachineError,
)
from .config import DEFAULT_WAIT_THRESHOLD_MINUTES
from .credentials import SecretPrompt, establish_interactive_sessions
from .job_scripts import JobScriptNotFound
from .jobs import JobLogNotFound, JobService, parse_since
from .models import ClusterStatus, Machine
from .scheduler import collect_status
from .ssh import session_status
from .snapshot import active_job_counts, build_snapshot
from .wait_probes import (
    WAIT_PROBE_REFRESH_SECONDS,
    WAIT_PROBE_STARTUP_DELAY_SECONDS,
    collect_wait_estimates,
)


PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cluster Watcher</title><style>
:root { color-scheme: light dark; font-family: system-ui, sans-serif; }
body { max-width: 1100px; margin: 2rem auto; padding: 0 1rem; }
header { margin-bottom:1rem; } .title-row { display:flex; align-items:center; gap:1rem; } .title-row h1 { margin:.45rem 0; } #updated { color:#777; font-size:.9rem; }
.refresh-countdown { display:inline-flex; align-items:center; gap:.5rem; font-size:.8rem; color:#666; }
.refresh-clock { width:1.8rem; height:1.8rem; flex:none; }
.refresh-clock-face { fill:none; stroke:currentColor; stroke-width:1.5; }
.refresh-clock-tick { stroke:currentColor; stroke-width:1.25; stroke-linecap:round; opacity:.6; }
.refresh-clock-hand { stroke:#2563eb; stroke-width:2; stroke-linecap:round; transform-origin:12px 12px; transition:transform .25s linear; }
.refresh-clock-center { fill:#2563eb; }
.cluster { border:1px solid #8885; border-radius:.5rem; margin:1rem 0; padding:1rem; }
.partition-fair-share { display:flex; align-items:center; gap:.35rem; margin:.45rem 0; } .fair-share-title { flex:0 0 3.2rem; color:#666; font-size:.78rem; } .fair-share-bars { display:grid; flex:1 1 auto; gap:.35rem; min-width:0; }
.fair-share-row { display:block; min-width:0; } .fair-share-track { box-sizing:border-box; position:relative; display:block; width:100%; height:.42rem; overflow:visible; border-radius:999px; background:linear-gradient(90deg,#dc2626,#777 50%,#16a34a); cursor:help; } .fair-share-marker { position:absolute; top:-.18rem; width:2px; height:.98rem; transform:translateX(-1px); background:CanvasText; box-shadow:0 0 0 1px Canvas; } .fair-share-track.unavailable { background:#8883; }
.key { border:1px solid #8885; border-radius:.5rem; margin:1rem 0; padding:1rem; }
.key h2 { margin-top:0; } .key-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:.5rem 1.5rem; }
.key-grid p { margin:.35rem 0; }
.my-jobs { border:1px solid #2563eb66; background:#2563eb0c; border-radius:.5rem; margin:1rem 0; padding:1rem; }
.my-jobs h2 { margin:0 0 .75rem; } .job-group { margin:.7rem 0; } .job-group > summary { cursor:pointer; font-weight:700; }
.job-card-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(280px, 1fr)); gap:.65rem; margin:.65rem 0; }
.job-card { border:1px solid #8885; border-radius:.4rem; background:Canvas; min-width:0; } .job-card > summary { display:grid; position:relative; gap:.25rem; padding:.7rem; cursor:pointer; min-width:0; }
.job-card-summary-title[data-full-name]::after { content:attr(data-full-name); position:absolute; z-index:10; left:0; top:calc(100% + 2px); max-width:100%; padding:.25rem .4rem; border:1px solid #8888; outline:1px solid #fff; border-radius:2px; background:Canvas; color:CanvasText; font-size:.75rem; font-weight:400; line-height:1.25; white-space:normal; overflow-wrap:anywhere; visibility:hidden; opacity:0; pointer-events:none; }
.job-card:not([open]) .job-card-summary-title[data-full-name]:hover::after { visibility:visible; opacity:1; }
.job-card-summary-title { position:relative; display:flex; justify-content:space-between; gap:.5rem; align-items:baseline; min-width:0; }
.job-card-body { padding:0 .7rem .7rem; min-width:0; } .job-card-actions, .job-sort-controls { display:flex; flex-wrap:wrap; gap:.4rem; margin:.55rem 0; }
.job-card-actions button, .job-sort-controls button { cursor:pointer; }
.job-times { display:grid; grid-template-columns:auto minmax(0, 1fr); gap:.2rem .7rem; margin:.55rem 0; font-size:.8rem; } .job-times dt { color:#666; white-space:nowrap; } .job-times dd { min-width:0; margin:0; white-space:normal; text-align:right; }
.job-name { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:700; } .job-card[open] .job-name { white-space:normal; overflow-wrap:anywhere; } .job-location, .job-resources, .job-id { color:#666; font-size:.78rem; } .job-id { flex:0 1 auto; max-width:45%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; } .job-location, .job-resources, .job-message { overflow-wrap:anywhere; } .job-state { font-size:.74rem; text-transform:uppercase; letter-spacing:.04em; overflow-wrap:anywhere; }
.job-progress { display:block; margin-top:.5rem; } .job-progress-track { display:block; height:.62rem; overflow:hidden; border-radius:999px; background:#8883; }
.job-progress-fill { display:block; height:100%; background:#2563eb; transition:width 1s linear; } .job-progress-text { display:block; max-width:100%; margin-top:.22rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:.76rem; color:#666; }
.job-progress-message { display:block; max-width:100%; margin-top:.5rem; overflow-wrap:anywhere; font-size:.76rem; line-height:1.3; color:#666; }
.job-dependency-link { color:LinkText; font-family:ui-monospace, monospace; } .job-dependency-icon { display:inline-block; margin-left:.15rem; font-family:system-ui, sans-serif; font-weight:700; } .job-dependency-icon.waiting { font-weight:400; } .job-dependency-icon.satisfied { color:#16a34a; } .job-dependency-icon.failed { color:#dc2626; }
.priority-context { display:flex; align-items:center; gap:.35rem; margin-top:.5rem; min-width:0; } .priority-gauge { display:flex; align-items:center; flex:1 1 auto; min-width:4rem; max-width:10rem; } .priority-track { position:relative; display:block; flex:1 1 auto; height:.3rem; border-radius:999px; background:linear-gradient(90deg,#dc2626,#777 50%,#16a34a); } .priority-marker { position:absolute; top:-.2rem; width:2px; height:.7rem; transform:translateX(-1px); background:CanvasText; box-shadow:0 0 0 1px Canvas; } .priority-prominent { margin-top:.5rem; } .priority-prominent .priority-track { height:.62rem; } .priority-prominent .priority-marker { top:-.18rem; height:.98rem; } .priority-help { color:#666; font-size:.8em; cursor:help; }
.job-progress.pending .job-progress-fill { background:#dc2626; } .job-progress.depending .job-progress-fill { background:#6b1026; } .job-message { margin-top:.5rem; font-size:.78rem; color:#666; }
.job-progress.completed .job-progress-fill { background:#16a34a; } .job-progress.failed_early .job-progress-fill, .job-progress.failed_timeout .job-progress-fill { background:#dc2626; } .job-progress.cancelled .job-progress-fill, .job-progress.other .job-progress-fill { background:#6b7280; }
.sr-only { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0, 0, 0, 0); white-space:nowrap; border:0; }
.archived-jobs { margin-top:1rem; border-top:1px solid #8884; padding-top:.75rem; } .archived-jobs > summary { cursor:pointer; font-weight:700; }
.job-card .job-progress { margin-top:.5rem; } .log-tail { max-width:720px; max-height:20rem; overflow:auto; white-space:pre-wrap; font-size:.75rem; background:#111; color:#eee; padding:.5rem; border-radius:.3rem; }
.log-button { white-space:nowrap; cursor:pointer; }
.partition-section { margin:1.25rem 0; } .partition-heading { display:flex; align-items:center; gap:.65rem; margin:0 0 .55rem; } .partition-heading h3 { margin:0; }
.partition-status { display:flex; position:relative; flex-wrap:wrap; gap:2px; cursor:help; } .node-state-block { width:.75rem; height:.75rem; border-radius:2px; }
.partition-status[data-availability]::after { content:attr(data-availability); position:absolute; z-index:20; left:0; top:calc(100% + 4px); width:max-content; max-width:min(24rem, 80vw); padding:.25rem .4rem; border:1px solid #8888; outline:1px solid #fff; border-radius:2px; background:Canvas; color:CanvasText; font-size:.75rem; font-weight:400; line-height:1.25; white-space:normal; visibility:hidden; opacity:0; pointer-events:none; }
.fast-hover { display:inline-block; position:relative; cursor:help; }
.fast-hover[data-fast-tooltip]::after { content:attr(data-fast-tooltip); position:absolute; z-index:20; left:0; top:calc(100% + 4px); width:max-content; max-width:min(24rem, 80vw); padding:.25rem .4rem; border:1px solid #8888; outline:1px solid #fff; border-radius:2px; background:Canvas; color:CanvasText; font-size:.75rem; font-weight:400; line-height:1.25; white-space:pre-line; visibility:hidden; opacity:0; pointer-events:none; }
@keyframes availability-hover-in { from { opacity:0; } to { opacity:1; } }
.partition-status[data-availability]:hover::after, .fast-hover[data-fast-tooltip]:hover::after { visibility:visible; animation:availability-hover-in .05s linear .1s both; }
.partition-compute { color:#666; font-size:.8rem; margin:-.2rem 0 .55rem; }
.partition-specs { color:#666; font-size:.8rem; margin:.3rem 0; }
.partition-availability { display:flex; align-items:center; gap:.35rem; margin:.22rem 0; font-size:.78rem; }
.partition-availability-label { flex:0 0 3.2rem; color:#666; }
.partition-availability-track { display:flex; flex:1 1 auto; min-width:2rem; height:.42rem; overflow:hidden; border-radius:999px; background:#8883; }
.partition-availability-track .free { background:#16a34a; } .partition-availability-track .busy { background:#dc2626; }
.partition-availability-track .unknown { background:#8887; }
.partition-availability-count { white-space:nowrap; font-variant-numeric:tabular-nums; }
.cluster > summary { cursor:pointer; list-style:none; } .cluster > summary::-webkit-details-marker { display:none; }
.cluster-summary { display:flex; align-items:center; gap:.75rem; min-width:0; }
.cluster-summary h2 { margin:0; flex:0 0 auto; } .cluster-summary small { color:#666; font-size:.7rem; }
.cluster-job-track { display:flex; flex:1 1 auto; max-width:16rem; height:.5rem; overflow:hidden; border-radius:999px; background:#8883; margin-left:auto; }
.cluster-job-track button { display:block; height:100%; border:0; padding:0; cursor:pointer; }
.cluster-job-track button:hover, .cluster-job-track button:focus-visible { outline:1px solid #fff; outline-offset:-1px; }
.cluster-job-running { background:#2563eb; } .cluster-job-pending { background:#dc2626; } .cluster-job-depending { background:#6b1026; } .cluster-job-held { background:#eab308; } .cluster-job-failed-dependency { background:#c4c4c4; }
.cluster-detail { margin-top:.75rem; }
.launchability { display:flex; align-items:end; gap:3px; min-width:0; }
.launch-shape { display:grid; grid-template-rows:.65rem .85rem; justify-items:center; gap:2px; }
.launch-count { color:#666; font-size:.62rem; line-height:.65rem; }
.launch-block { box-sizing:border-box; display:flex; align-items:center; justify-content:center; width:.85rem; height:.85rem; border:1px solid #0004; border-radius:2px; color:#fff; font-size:.62rem; font-weight:700; line-height:1; }
.launch-wait-0 { background:#15803d; } .launch-wait-1 { background:#22c55e; } .launch-wait-2 { background:#eab308; color:#111; } .launch-wait-3 { background:#f97316; } .launch-wait-4 { background:#dc2626; }
.launch-blocked { background:#111; } .launch-missing, .launch-pending { background:#777; }
.launch-unsupported { color:#666; background:repeating-linear-gradient(135deg, transparent 0 3px, #7774 3px 6px); }
.partition-section > summary { cursor:pointer; } .partition-section > summary .partition-heading { display:inline-flex; margin:0; }
.node-grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(150px, 1fr)); gap:.65rem; }
.node { border:1px solid #8884; border-radius:.4rem; padding:.75rem; }
.node.mine { outline:2px solid #2563eb; outline-offset:2px; } .cell.mine { outline:2px solid #2563eb; outline-offset:1px; }
.cell-row { display:flex; flex-wrap:wrap; gap:2px; margin:.25rem 0 .4rem; } .cell { border-radius:2px; }
.gpu-cell { width:1.1rem; height:1.1rem; } .cpu-cell { width:.42rem; height:.42rem; }
.powered-off { background:#000; } .drained { background:#8b4513; } .down { background:#991b1b; } .reserved { background:#7c3aed; } .maintenance, .rebooting { background:#2563eb; } .allocated { background:#dc2626; } .mixed-powered-off { background:#f97316; } .mixed { background:#eab308; } .idle { background:#16a34a; } .unknown { background:#6b7280; } .other { background:#eab308; }
.legend { display:flex; flex-wrap:wrap; gap:.35rem .75rem; font-size:.85rem; }
.legend-item { display:inline-flex; gap:.3rem; align-items:center; } .swatch { display:inline-block; width:.7rem; height:.7rem; border-radius:50%; vertical-align:middle; }
.error { color:#c33; white-space:pre-wrap; }
.cluster-warning { color:#d9a400; margin-left:.35rem; font-weight:700; }
.job-connection-warning { position:relative; z-index:11; color:#d9a400; margin-left:.3rem; font-weight:700; flex:0 0 auto; }
.job-badges { display:flex; flex-wrap:wrap; gap:.35rem; } .job-badge { border:1px solid #8885; border-radius:.55rem; font-size:.82rem; padding:.2rem .5rem; white-space:nowrap; }
.job-badge .job-progress { display:inline-grid; grid-template-columns:70px auto; align-items:center; gap:.35rem; margin:0 0 0 .35rem; } .job-badge .job-progress-track { width:70px; height:.4rem; } .job-badge .job-progress-text { margin:0; }
@media (max-width:600px) { .title-row { flex-wrap:wrap; gap:.25rem .75rem; } .partition-heading { flex-wrap:wrap; } .job-badge .job-progress { display:none; } }
</style></head><body><header><div class="title-row"><h1>Cluster Watcher</h1><span id="updated">Loading…</span><div class="refresh-countdown"><svg class="refresh-clock" viewBox="0 0 24 24" role="img" aria-labelledby="refresh-label"><circle class="refresh-clock-face" cx="12" cy="12" r="9.5"></circle><path class="refresh-clock-tick" d="M12 3.8v1.4M20.2 12h-1.4M12 20.2v-1.4M3.8 12h1.4"></path><line id="refresh-clock-hand" class="refresh-clock-hand" x1="12" y1="12" x2="12" y2="5"></line><circle class="refresh-clock-center" cx="12" cy="12" r="1.25"></circle></svg><span id="refresh-label">Waiting for first refresh…</span></div></div></header>
<section class="my-jobs" id="my-jobs"><h2>My jobs</h2><div id="my-jobs-content">Waiting for job data…</div></section>
<section class="key"><h2>How to read this dashboard</h2><div class="key-grid"><div><p><i class="swatch powered-off"></i> <b>Drained (powered off)</b> — unavailable and powered off.</p><p><i class="swatch drained"></i> <b>Drained</b> — removed from scheduling.</p><p><i class="swatch allocated"></i> <b>Allocated</b> — fully assigned to jobs, including GPU-saturated nodes.</p><p><i class="swatch mixed-powered-off"></i> <b>Mixed~</b> — partly allocated and powered off/transitioning.</p><p><i class="swatch mixed"></i> <b>Mixed</b> — assigned and free resources coexist.</p><p><i class="swatch idle"></i> <b>Idle</b> — available for eligible jobs.</p></div><div><p><b>Cluster job bar:</b> <span style="color:#2563eb">blue</span> running, <span style="color:#dc2626">red</span> pending, <span style="color:#6b1026">maroon</span> depending, <span style="color:#eab308">yellow</span> held. Click a segment to find those jobs.</p><p><b>Free GPUs</b> excludes idle devices on unschedulable nodes. <b>Free Nodes</b> counts fully idle nodes.</p><p><b>FairShare</b> is account-specific: higher factors generally help, but do not predict a start time.</p><p><b>Wait squares</b> estimate one-hour GPU requests. A denied or missing probe is not a wait-time prediction.</p><p><b>Blue outlines</b> mark your resources. Slurm start and node-release times can change.</p></div></div></section>
<main id="clusters"></main><script>
const escapeHtml = value => String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
const asNumber = value => /^\\d+$/.test(value) ? Number(value) : 0;
function cells(kind, count, cellClass, label, mineCount = 0) {
  return Array.from({ length: asNumber(count) }, (_, index) => `<i class="cell ${cellClass} ${kind}${index < mineCount ? ' mine' : ''}" title="${escapeHtml(label)}"></i>`).join('');
}

function resourceCells(label, resource, cellClass, mineCount) {
  if (!resource || !resource.total) return '';
  const allocated = asNumber(resource.allocated), idle = asNumber(resource.idle), total = asNumber(resource.total);
  const unavailable = Math.max(0, total - allocated - idle);
  const accessibleLabel = `${label}: ${allocated} allocated, ${idle} idle, ${unavailable} unavailable, ${total} total`;
  return `<div class="cell-row" role="img" aria-label="${escapeHtml(accessibleLabel)}">${cells('idle', idle, cellClass, `${label}: idle`)}${cells('allocated', allocated, cellClass, `${label}: allocated`, Math.min(mineCount, allocated))}${cells('other', unavailable, cellClass, `${label}: unavailable`)}</div>`;
}

/** Group one raw Slurm state into a concise availability category. */
function availabilityStateLabel(node) {
  const value = String(node?.state || 'unknown').toLowerCase();
  if (value.includes('reserved')) return 'reserved';
  if (value.includes('drain')) return 'drained';
  if (value.includes('maint')) return 'maintenance';
  if (value.includes('reboot')) return 'rebooting';
  if (value.includes('power') || value.includes('~')) return 'powered off';
  if (value.includes('down') || value.includes('fail') || value.includes('no_resp')) return 'down';
  if (value.startsWith('alloc') || (asNumber(node?.gpu?.total) && !asNumber(node?.gpu?.idle))) return 'full';
  if (value.startsWith('idle')) return 'idle';
  if (value.startsWith('mix')) return 'mixed';
  return value.replace(/[+_]+/g, ' ');
}

/** Describe only node-state categories represented in this partition. */
function availabilityDescription(nodes) {
  const counts = new Map();
  for (const node of nodes) {
    const label = availabilityStateLabel(node);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const order = ['idle', 'mixed', 'full', 'reserved', 'drained', 'down', 'maintenance', 'rebooting', 'powered off'];
  return `Nodes: ${[...counts.entries()].sort(([left], [right]) => {
    const leftIndex = order.indexOf(left), rightIndex = order.indexOf(right);
    return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex) || left.localeCompare(right);
  }).map(([label, count]) => `${count} ${label}`).join(', ')}`;
}

function nodeCard(node) {
  const mine = node.my_usage || {}, hasMine = asNumber(mine.gpus) || asNumber(mine.cpus);
  const gpu = node.gpu || {}, cpu = node.cpu || {};
  const hasFreeResource = asNumber(gpu.total) ? asNumber(gpu.idle) : asNumber(cpu.idle);
  const wait = hasFreeResource ? 'Resources available now' : node.next_release ? `Earliest visible resource release: ${node.next_release}` : 'No node release estimate available';
  return `<article class="node${hasMine ? ' mine' : ''}" title="${escapeHtml(node.name)} · ${escapeHtml(node.state)} · ${escapeHtml(wait)}">${resourceCells('GPUs', gpu, 'gpu-cell', asNumber(mine.gpus))}${resourceCells('CPUs', node.cpu, 'cpu-cell', asNumber(mine.cpus))}</article>`;
}

function statePriority(node) {
  return { idle: 0, allocated: 1, mixed: 2, 'mixed-powered-off': 3, reserved: 4, drained: 5, down: 6, maintenance: 7, rebooting: 8, 'powered-off': 9, unknown: 10 }[summaryStateClass(node)] ?? 11;
}

function summaryStateClass(node) {
  const label = availabilityStateLabel(node);
  if (label === 'full') return 'allocated';
  if (label === 'powered off') return String(node?.state || '').toLowerCase().startsWith('mix') ? 'mixed-powered-off' : 'powered-off';
  return ['idle', 'mixed', 'reserved', 'drained', 'down', 'maintenance', 'rebooting'].includes(label) ? label : 'unknown';
}

function nodesByAvailableGpu(nodes) {
  return [...nodes].sort((left, right) => asNumber(right.gpu?.idle) - asNumber(left.gpu?.idle) || asNumber(right.cpu?.idle) - asNumber(left.cpu?.idle) || String(left.name).localeCompare(String(right.name)));
}

function partitionGroups(nodes, compute) {
  const groups = new Map();
  for (const node of nodes) {
    const names = String(node.partitions || '').split(',').filter(name => name && name !== '(null)');
    for (const name of names.length ? names : ['unassigned']) {
      const group = groups.get(name) || [];
      group.push(node); groups.set(name, group);
    }
  }
  return [...groups.entries()].sort(([left], [right]) => (compute.get(left)?.rank || Infinity) - (compute.get(right)?.rank || Infinity) || left.localeCompare(right));
}

function durationLabel(minutes) {
  if (minutes % 60 === 0) return `${minutes / 60} ${minutes === 60 ? 'hour' : 'hours'}`;
  return `${minutes} minutes`;
}

function waitLabel(startTime, thresholds) {
  const start = new Date(startTime);
  if (Number.isNaN(start.getTime())) return 'no estimate available';
  const minutes = Math.max(0, (start.getTime() - Date.now()) / 60000);
  for (const threshold of thresholds) if (minutes < threshold) return `< ${durationLabel(threshold)}`;
  const hours = Math.max(1, Math.round(minutes / 60));
  return `~${hours} ${hours === 1 ? 'hour' : 'hours'}`;
}

function formatSeconds(value, withSeconds = false) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  const days = Math.floor(seconds / 86400), hours = Math.floor((seconds % 86400) / 3600), minutes = Math.floor((seconds % 3600) / 60), remainder = seconds % 60;
  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours || days) parts.push(`${hours}h`);
  if (minutes || hours || days) parts.push(`${minutes}m`);
  if (withSeconds && !days) parts.push(`${remainder}s`);
  return parts.join(' ') || (withSeconds ? '0s' : '< 1m');
}

function allottedRuntime(job) {
  const total = Number(job.time_limit_seconds);
  if (job.time_limit_seconds != null && Number.isFinite(total) && total > 0) return `${formatSeconds(total)} allotted`;
  if (job.time_limit && !['N/A', 'NOT_SET'].includes(job.time_limit)) return `${job.time_limit} allotted`;
  return 'no time limit';
}

function runningJobProgress(job, compact = false) {
  const total = Number(job.time_limit_seconds), reportedElapsed = Number(job.elapsed_seconds), reportedRemaining = Number(job.time_left_seconds);
  const elapsed = job.elapsed_seconds != null ? reportedElapsed : job.time_left_seconds != null ? Math.max(0, total - reportedRemaining) : NaN;
  if (job.time_limit_seconds == null || !Number.isFinite(total) || total <= 0 || !Number.isFinite(elapsed)) {
    const label = Number.isFinite(elapsed) ? `${formatSeconds(elapsed)} elapsed · ${allottedRuntime(job)}` : allottedRuntime(job);
    return `<span class="job-progress-text">${escapeHtml(label)}</span>`;
  }
  if (job.refresh_error) {
    const observed = Math.max(0, Math.min(total, elapsed)), remaining = Math.max(0, total - observed);
    const label = compact ? `${formatSeconds(remaining, true)} left / ${formatSeconds(total)}`
      : `${formatSeconds(observed, true)} elapsed · ${formatSeconds(remaining, true)} remaining · ${formatSeconds(total)} allotted`;
    return `<span class="job-progress" role="progressbar" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${observed}"><span class="job-progress-track"><span class="job-progress-fill" style="width:${observed / total * 100}%"></span></span><span class="job-progress-text">${escapeHtml(label)}</span></span>`;
  }
  return `<span class="job-progress" data-running-progress data-total-seconds="${total}" data-elapsed-seconds="${Math.max(0, elapsed)}" data-sampled-at="${Date.now()}" data-compact="${compact}" role="progressbar" aria-valuemin="0" aria-valuemax="${total}"><span class="job-progress-track"><span class="job-progress-fill"></span></span><span class="job-progress-text"></span></span>`;
}

/** Parse dependency clauses sufficiently to link their referenced job IDs. */
function dependencyClauses(value) {
  const text = String(value || '').trim();
  if (!text || ['(null)', 'NULL', 'None', 'N/A'].includes(text)) return [];
  return text.split(/[,?]/).map(part => part.trim()).filter(Boolean).map(part => {
    const match = /^([A-Za-z_]+)(?::([^()]*))?(?:\\(([^)]*)\\))?$/.exec(part);
    if (!match) return null;
    const ids = (match[2] || '').split(':').map(id => id.replace(/\\+\\d+$/, '')).filter(id => /^\\d+(?:_(?:\\d+|\\*))?$/.test(id)).map(id => id.replace(/_\\*$/, ''));
    return { type:match[1], ids, status:match[3] || '' };
  }).filter(Boolean);
}

/** Return whether Slurm says the overall pending dependency cannot succeed. */
function hasFailedDependency(job) {
  if (!ACTIVE_JOB_STATES.has(String(job.state || '').toUpperCase())) return false;
  if (/dependency\\s*never\\s*satisfied/i.test(String(job.reason || ''))) return true;
  const expression = String(job.dependency || ''), clauses = dependencyClauses(expression);
  if (!clauses.length) return false;
  const failed = clause => /^(?:failed|invalid|never satisfied)$/i.test(clause.status.trim());
  return expression.includes('?') ? clauses.every(failed) : clauses.some(failed);
}

/** Return every current or saved job that a dependency link can target. */
function knownDependencyJobs() {
  return [...currentJobs, ...restoredJobs.values(), ...archivedJobs.values()];
}

/** Find a dependency's referenced card, including an array task by parent ID. */
function referencedDependencyJob(owner, id) {
  const target = `${owner.cluster}/${id}`;
  const ref = candidate => `${candidate.cluster}/${jobId(candidate)}`;
  const jobs = knownDependencyJobs();
  return jobs.find(candidate => ref(candidate) === target)
    || jobs.find(candidate => ref(candidate).startsWith(target + '_'));
}

/** Infer one dependency ID's waiting, satisfied, or failed state. */
function dependencyStatus(owner, clause, id) {
  const annotation = String(clause.status || '').trim().toLowerCase();
  if (['failed', 'invalid', 'never satisfied'].includes(annotation)) return 'failed';
  if (['satisfied', 'fulfilled', 'complete', 'completed', 'success'].includes(annotation)) return 'satisfied';
  if (annotation) return 'waiting';
  const referenced = referencedDependencyJob(owner, id);
  if (referenced) {
    const state = String(referenced.state || '').toUpperCase();
    const terminal = state === 'COMPLETED' || state === 'CANCELLED' || FAILED_JOB_STATES.has(state);
    const type = String(clause.type || '').toLowerCase();
    if (type === 'afterany' && terminal) return 'satisfied';
    if (type === 'after' && (state === 'RUNNING' || terminal)) return 'satisfied';
    if (['afterok', 'aftercorr'].includes(type)) {
      if (state === 'COMPLETED') return 'satisfied';
      if (terminal) return 'failed';
    }
    if (type === 'afternotok') {
      if (state === 'COMPLETED') return 'failed';
      if (terminal) return 'satisfied';
    }
  }
  return hasFailedDependency(owner) ? 'failed' : 'waiting';
}

/** Render a dependency job ID link without expanded-card status decoration. */
function dependencyJobLink(owner, id) {
  return `<a href="#" class="job-dependency-link" data-job-jump="${escapeHtml(`${owner.cluster}/${id}`)}" title="Show job ${escapeHtml(id)}">${escapeHtml(id)}</a>`;
}

/** Describe an expanded dependency icon for hover and assistive technology. */
function dependencyStatusDescription(status, clause, id) {
  const annotation = String(clause.status || '').trim();
  const annotatedStatus = annotation ? annotation[0].toUpperCase() + annotation.slice(1) : '';
  const type = String(clause.type || 'dependency');
  if (status === 'satisfied') return `${annotatedStatus || 'Satisfied'}: job ${id} satisfied ${type}`;
  if (status === 'failed') return `${annotatedStatus || 'Failed'}: job ${id} cannot satisfy ${type}`;
  return `${annotatedStatus || 'Waiting'}: waiting for job ${id} to satisfy ${type}`;
}

/** Render a linked dependency job ID followed by its accessible state icon. */
function dependencyLink(owner, clause, id) {
  const status = dependencyStatus(owner, clause, id);
  const icons = { waiting:'⏳', satisfied:'✓', failed:'✕︎' };
  const description = dependencyStatusDescription(status, clause, id);
  return `${dependencyJobLink(owner, id)} <span class="job-dependency-icon fast-hover ${status}" role="img" aria-label="${escapeHtml(description)}" data-fast-tooltip="${escapeHtml(description)}">${icons[status]}</span>`;
}

/** Render the compact dependency label with links to jobs already on the page. */
function pendingDependency(job, expression) {
  const clauses = dependencyClauses(expression);
  const rendered = clauses.map(clause => {
    const links = clause.ids.map(id => dependencyJobLink(job, id)).join(',');
    return `${escapeHtml(clause.type)}${links ? ` ${links}` : ''}`;
  }).join(', ');
  return `dependency:${rendered || escapeHtml(expression)}`;
}

/** Render dependency links and status icons only inside the expanded card. */
function expandedDependency(job) {
  const clauses = dependencyClauses(job.dependency);
  if (!clauses.length) return '';
  const rendered = clauses.map(clause => {
    const links = clause.ids.map(id => dependencyLink(job, clause, id)).join(', ');
    return `${escapeHtml(clause.type)}${links ? ` ${links}` : ''}`;
  }).join('<br>');
  return `<dt>Depends on</dt><dd class="job-dependency-value">${rendered}</dd>`;
}

function pendingJobProgress(job, noEstimatePriority = '') {
  const dependency = String(job.dependency || '').trim(), runtime = allottedRuntime(job);
  if (dependency && !['(null)', 'NULL', 'None', 'N/A'].includes(dependency)) {
    return `<span class="job-progress-message">${pendingDependency(job, dependency)}</span>`;
  }
  if (waitsForDependency(job)) return '<span class="job-progress-message">waiting for dependency</span>';
  const submittedAt = new Date(job.submit_time).getTime(), startAt = new Date(job.start_time).getTime();
  if (!Number.isFinite(submittedAt) || !Number.isFinite(startAt) || startAt <= submittedAt) {
    if (noEstimatePriority) return noEstimatePriority;
    return '<span class="job-progress-message">no estimate available</span>';
  }
  const waitSeconds = Math.max(1, Math.round((startAt - submittedAt) / 1000));
  if (job.refresh_error) {
    const sampledAt = Date.parse(job.last_success_at || '');
    const observedAt = Number.isFinite(sampledAt) ? sampledAt : Date.now();
    const waited = Math.max(0, Math.min(waitSeconds, (observedAt - submittedAt) / 1000));
    const remaining = Math.max(0, (startAt - observedAt) / 1000);
    const label = remaining > 0 ? `${formatSeconds(remaining, true)} estimated wait` : 'estimate passed';
    return `<span class="job-progress pending" role="progressbar" aria-valuemin="0" aria-valuemax="${waitSeconds}" aria-valuenow="${Math.floor(waited)}"><span class="job-progress-track"><span class="job-progress-fill" style="width:${waited / waitSeconds * 100}%"></span></span><span class="job-progress-text">${escapeHtml(label)}</span></span>`;
  }
  return `<span class="job-progress pending" data-pending-progress data-submitted-at="${submittedAt}" data-start-at="${startAt}" data-wait-seconds="${waitSeconds}" data-runtime-label="${escapeHtml(runtime)}" role="progressbar" aria-valuemin="0" aria-valuemax="${waitSeconds}"><span class="job-progress-track"><span class="job-progress-fill"></span></span><span class="job-progress-text"></span></span>`;
}

function pendingJobStatus(job, thresholds) {
  if (isHeldJob(job)) return 'held';
  const dependency = String(job.dependency || '').trim();
  const waitingForDependency = dependency && !['(null)', 'NULL', 'None', 'N/A'].includes(dependency);
  return waitingForDependency ? 'waiting for dependency' : waitLabel(job.start_time, thresholds);
}

function jobBadges(jobs, partition, thresholds) {
  return (jobs || []).filter(job => job.partition === partition).map(job => {
    const name = job.name || job.id, dependency = String(job.dependency || '').trim();
    const title = dependency && !['(null)', 'NULL', 'None', 'N/A'].includes(dependency) ? `Job ${job.id} · remaining dependency: ${dependency}` : `Job ${job.id}`;
    if (job.state === 'RUNNING') return `<span class="job-badge" title="${escapeHtml(title)}">▶ ${escapeHtml(name)}${runningJobProgress(job, true)}</span>`;
    return `<span class="job-badge" title="${escapeHtml(title)}">${isHeldJob(job) ? '⏸' : '⌛'} ${escapeHtml(name)}: ${escapeHtml(pendingJobStatus(job, thresholds))}</span>`;
  }).join('');
}

const launchGpuCounts = [1, 2, 4, 8, 16, 32, 64];
const launchErrorLabels = { denied:'access denied', minimum:'below the minimum request', limit:'over a limit', unavailable:'no node can run it now', timeout:'Slurm did not answer in time', budget:'not checked', error:'error' };

function probeMinutes(row) {
  return Number(row?.walltime_minutes ?? Number(row?.walltime_hours || 1) * 60);
}

function baselineWaitEstimate(rows, gpus) {
  return (rows || []).filter(row => Number(row.gpus) === gpus).sort((left, right) => Math.abs(probeMinutes(left) - 60) - Math.abs(probeMinutes(right) - 60) || probeMinutes(left) - probeMinutes(right))[0];
}

function launchWaitColor(seconds, thresholds) {
  const limits = thresholds?.length ? thresholds : [5, 30, 60, 120];
  const minutes = Math.max(0, Number(seconds) || 0) / 60;
  const bucket = limits.findIndex(limit => minutes < Number(limit));
  const index = bucket < 0 ? limits.length : bucket;
  return Math.round(index * 4 / limits.length);
}

function launchabilityStrip(estimates, partition, totalGpus, updatedAt, thresholds) {
  if (!(Number(totalGpus) > 0)) return '';
  const rows = estimates?.[partition] || [], pending = !updatedAt;
  const blocks = launchGpuCounts.map(gpus => {
    const row = baselineWaitEstimate(rows, gpus), minutes = probeMinutes(row);
    const runtime = minutes < 60 ? `${minutes}m job` : '1h job';
    const label = `${gpus} GPU${gpus === 1 ? '' : 's'}${row?.capacity_state ? '' : ` · ${runtime}`}`;
    let state = 'launch-missing', content = '?', detail;
    if (gpus > totalGpus && !row?.capacity_state) {
      state = 'launch-unsupported'; content = '—'; detail = `exceeds the partition's ${totalGpus} GPUs`;
    } else if (!row) {
      state = pending ? 'launch-pending' : 'launch-missing'; content = pending ? '…' : '?'; detail = pending ? 'still checking' : 'not probed';
    } else if (row.capacity_state) {
      state = row.capacity_state === 'free' ? 'launch-wait-1' : row.capacity_state === 'busy' ? 'launch-wait-3' : 'launch-unsupported';
      content = row.capacity_state === 'free' ? '✓' : row.capacity_state === 'busy' ? '·' : '—';
      detail = row.error;
    } else if (row.error) {
      const kind = row.error_kind || 'error';
      state = ['denied', 'minimum', 'limit'].includes(kind) ? 'launch-blocked' : 'launch-missing';
      content = state === 'launch-blocked' ? '×' : kind === 'timeout' || kind === 'error' ? '!' : '?';
      detail = `${launchErrorLabels[kind] || kind}: ${row.error}`;
    } else {
      const start = new Date(row.start_time), waitSeconds = Number.isNaN(start.getTime()) ? null : Math.max(0, (start.getTime() - Date.now()) / 1000);
      if (waitSeconds === null) { content = '!'; detail = 'invalid start estimate'; }
      else {
        state = `launch-wait-${launchWaitColor(waitSeconds, thresholds)}`; content = '';
        detail = `${formatSeconds(waitSeconds)} estimated wait`;
      }
    }
    const title = `${label}: ${detail}`;
    return `<span class="launch-shape"><span class="launch-count">${gpus}</span><span class="fast-hover launch-block ${state}" role="img" aria-label="${escapeHtml(title)}" data-fast-tooltip="${escapeHtml(title)}">${content}</span></span>`;
  }).join('');
  return `<span class="launchability" role="group" aria-label="${rows.some(row => row.capacity_state) ? 'Current single-host GPU capacity' : 'Estimated launch wait for GPU requests'}">${blocks}</span>`;
}

const JOB_ARCHIVE_STORAGE_KEY = 'cluster-watcher.archived-jobs.v1';
const jobSorts = {
  active: { key: 'state', direction: 'asc' },
  archived: { key: 'submitted', direction: 'desc' },
};
let currentJobs = [], jobWarnings = '', jobsApiEnabled = false;
const jobDisclosure = new Map();

function jobId(job) { return String(job.job_id || job.id || 'unknown'); }
function jobSubmittedAt(job) { return job.submit_at || job.submit_time || null; }
function jobSubmissionDate(job) {
  const value = jobSubmittedAt(job);
  if (!value) return null;
  const normalized = job.submit_at && !/[zZ]|[+-]\\d\\d:\\d\\d$/.test(value) ? `${value}Z` : value;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
const FAILED_JOB_STATES = new Set(['BOOT_FAIL', 'DEADLINE', 'FAILED', 'NODE_FAIL', 'OUT_OF_MEMORY', 'PREEMPTED', 'REVOKED', 'SPECIAL_EXIT', 'TIMEOUT']);
function jobLifecycleDate(job, event) {
  const state = String(job.state || '').toUpperCase();
  const visible = event === 'launched' ? state === 'RUNNING' || state === 'COMPLETED' || FAILED_JOB_STATES.has(state) : state === 'COMPLETED' || FAILED_JOB_STATES.has(state);
  if (!visible) return { applicable: false, value: null, raw: null };
  const raw = event === 'launched' ? job.start_at || job.start_time : job.end_at;
  if (!raw) return { applicable: true, value: null, raw: null };
  const parsed = new Date(raw);
  return { applicable: true, value: Number.isNaN(parsed.getTime()) ? null : parsed, raw };
}
function jobLifecycleCell(job, event) {
  const timestamp = jobLifecycleDate(job, event);
  if (!timestamp.applicable) return '<span aria-label="Not applicable">—</span>';
  if (!timestamp.value) return 'Unavailable';
  return `<time datetime="${escapeHtml(timestamp.raw)}">${escapeHtml(timestamp.value.toLocaleString())}</time>`;
}
function jobArchiveKey(job) {
  const submitted = jobSubmissionDate(job);
  return JSON.stringify([String(job.cluster || ''), jobId(job), submitted ? submitted.toISOString() : '']);
}

function loadJobStorage() {
  try {
    const document = JSON.parse(localStorage.getItem(JOB_ARCHIVE_STORAGE_KEY) || '{}');
    if (document.version !== 1 || !Array.isArray(document.jobs)) return { archived: new Map(), restored: new Map() };
    const toMap = jobs => new Map((jobs || []).filter(job => job && typeof job === 'object').map(job => [jobArchiveKey(job), job]));
    return { archived: toMap(document.jobs), restored: toMap(document.restored_jobs) };
  } catch (error) {
    console.warn('Could not read the local job archive:', error);
    return { archived: new Map(), restored: new Map() };
  }
}

const storedJobs = loadJobStorage(), archivedJobs = storedJobs.archived, restoredJobs = storedJobs.restored;

function persistArchivedJobs() {
  try {
    localStorage.setItem(JOB_ARCHIVE_STORAGE_KEY, JSON.stringify({ version: 1, jobs: [...archivedJobs.values()], restored_jobs: [...restoredJobs.values()] }));
  } catch (error) {
    console.warn('Could not persist the local job archive:', error);
  }
}

function compareText(left, right) { return String(left || '').localeCompare(String(right || ''), undefined, { sensitivity: 'base', numeric: true }); }
function nodeCount(job) { return Number(job.node_count) || (job.nodes || []).length; }

function compareResources(left, right) {
  for (const value of [[Number(left.gpus) || 0, Number(right.gpus) || 0], [Number(left.cpus) || 0, Number(right.cpus) || 0], [nodeCount(left), nodeCount(right)]]) {
    if (value[0] !== value[1]) return value[0] - value[1];
  }
  return 0;
}

function compareJobs(left, right, key) {
  if (key === 'name') return compareText(left.name || jobId(left), right.name || jobId(right));
  if (key === 'location') return compareText(left.cluster, right.cluster) || compareText(left.partition, right.partition);
  if (key === 'state') return compareText(left.state, right.state);
  if (key === 'progress') return (Number(left.elapsed_seconds) || 0) - (Number(right.elapsed_seconds) || 0);
  if (key === 'resources') return compareResources(left, right);
  if (key === 'submitted') return (jobSubmissionDate(left)?.getTime() || 0) - (jobSubmissionDate(right)?.getTime() || 0);
  if (key === 'launched' || key === 'ended') return (jobLifecycleDate(left, key).value?.getTime() || 0) - (jobLifecycleDate(right, key).value?.getTime() || 0);
  return 0;
}

function sortedJobs(jobs, listName) {
  const sort = jobSorts[listName];
  return [...jobs].sort((left, right) => {
    const compared = compareJobs(left, right, sort.key) * (sort.direction === 'asc' ? 1 : -1);
    return compared || compareText(jobArchiveKey(left), jobArchiveKey(right));
  });
}

const JOB_GROUP_ORDER = ['RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY', 'COMPLETED', 'FAILED_EARLY', 'FAILED_TIMEOUT', 'CANCELLED', 'OTHER'];
const JOB_GROUP_LABELS = { RUNNING:'Running', PENDING:'Pending', DEPENDING:'Depending', HELD:'Held Jobs', FAILED_DEPENDENCY:'Failed Dependency', COMPLETED:'Completed', FAILED_EARLY:'Failed (Early)', FAILED_TIMEOUT:'Failed (Timeout)', CANCELLED:'Cancelled', OTHER:'Other' };
const PRIORITY_HELP = 'Lower rank numbers are considered sooner, but QOS, reservations, resource fit, and backfill can change the start order.';
const ACTIVE_JOB_STATES = new Set(['CONFIGURING', 'PENDING', 'REQUEUED', 'REQUEUE_FED', 'REQUEUE_HOLD', 'RESV_DEL_HOLD', 'RESIZING', 'SIGNALING', 'STAGE_OUT', 'SUSPENDED']);
/** Recognize Slurm and HTCondor holds regardless of their source. */
function isHeldJob(job) {
  const state = String(job.state || '').toUpperCase();
  return state === 'HELD' || state === 'REQUEUE_HOLD' || state === 'RESV_DEL_HOLD' ||
    (ACTIVE_JOB_STATES.has(state) && /^JobHold|^JobHeld/i.test(String(job.reason || '').trim()));
}
function jobGroup(job) {
  const state = String(job.state || 'UNKNOWN').toUpperCase();
  if (state === 'RUNNING' || state === 'COMPLETED' || state === 'CANCELLED') return state;
  if (isHeldJob(job)) return 'HELD';
  if (hasFailedDependency(job)) return 'FAILED_DEPENDENCY';
  if (ACTIVE_JOB_STATES.has(state) && waitsForDependency(job)) return 'DEPENDING';
  if (ACTIVE_JOB_STATES.has(state)) return 'PENDING';
  if (state === 'TIMEOUT') return 'FAILED_TIMEOUT';
  if (FAILED_JOB_STATES.has(state)) return 'FAILED_EARLY';
  return 'OTHER';
}

/** Return whether a queued job carries a meaningful dependency constraint. */
function waitsForDependency(job) {
  const dependency = String(job.dependency || '').trim();
  return (dependency && !['(null)', 'NULL', 'None', 'N/A'].includes(dependency))
    || /^dependency(?:\\s*:|$)/i.test(String(job.reason || '').trim());
}

/** Return a pending job's relative position among visible peers on its cluster. */
function relativeJobPriority(job, jobs) {
  if (job.priority == null || job.priority === '') return null;
  const priority = Number(job.priority);
  if (!Number.isFinite(priority)) return null;
  const peers = jobs.filter(candidate => candidate.cluster === job.cluster && jobGroup(candidate) === 'PENDING' && candidate.priority != null && candidate.priority !== '' && Number.isFinite(Number(candidate.priority)));
  if (!peers.length) return null;
  const values = peers.map(candidate => Number(candidate.priority));
  const lower = values.filter(value => value < priority).length;
  const equal = values.filter(value => value === priority).length;
  const higher = values.length - lower - equal;
  const tie = equal > 1 ? ` (tied with ${equal - 1})` : '';
  const globalRank = Number(job.global_priority_rank), globalTotal = Number(job.global_priority_total);
  const hasGlobalRank = Number.isInteger(globalRank) && globalRank > 0 && Number.isInteger(globalTotal) && globalTotal >= globalRank;
  const hasGlobalPosition = hasGlobalRank && globalTotal > 1;
  if (!hasGlobalPosition && peers.length < 2) return null;
  const userPercent = peers.length > 1
    ? (lower + (equal - 1) / 2) / (values.length - 1) * 100
    : 100;
  const global = hasGlobalRank
    ? `Global priority ${globalRank} / ${globalTotal}` : 'Global priority unavailable';
  const percent = hasGlobalPosition
    ? (globalTotal - globalRank) / (globalTotal - 1) * 100
    : userPercent;
  return { percent, title:`${global}\nYour priority ${higher + 1} / ${values.length}${tie}` };
}

/** Render a compact, unlabeled, number-free low-to-high gauge with details on fast hover. */
function priorityGauge(markers, title, prominent = false) {
  if (!markers.length) return '';
  const ticks = markers.map(percent => `<i class="priority-marker" style="left:${Math.max(0, Math.min(100, percent))}%"></i>`).join('');
  return `<span class="priority-context${prominent ? ' priority-prominent' : ''}"><span class="fast-hover priority-help" aria-label="${escapeHtml(PRIORITY_HELP)}" data-fast-tooltip="${escapeHtml(PRIORITY_HELP)}">Priority</span><span class="priority-gauge fast-hover" role="img" aria-label="${escapeHtml(title)}" data-fast-tooltip="${escapeHtml(title)}"><span class="priority-track">${ticks}</span></span></span>`;
}

function jobPriorityGauge(job, jobs, prominent = false) {
  const relative = relativeJobPriority(job, jobs);
  return relative ? priorityGauge([relative.percent], relative.title, prominent) : '';
}

/** Render only the lifecycle rows meaningful for this card's state group. */
function jobLifecycleRows(job, submittedAt, submittedText) {
  const group = jobGroup(job);
  const rows = [`<dt>Submitted</dt><dd><time datetime="${escapeHtml(submittedAt || '')}">${escapeHtml(submittedText)}</time></dd>`];
  if (!['PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY'].includes(group)) rows.push(`<dt>Launched</dt><dd>${jobLifecycleCell(job, 'launched')}</dd>`);
  if (group !== 'RUNNING' && !['PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY'].includes(group)) rows.push(`<dt>Ended</dt><dd>${jobLifecycleCell(job, 'ended')}</dd>`);
  return rows.join('');
}

function sortControls(listName) {
  const labels = { name:'Name', location:'Cluster / partition', state:'State', progress:'Progress', resources:'Resources', submitted:'Submitted', launched:'Launched', ended:'Ended' };
  const sort = jobSorts[listName];
  return `<div class="job-sort-controls" aria-label="Sort jobs">Sort: ${Object.entries(labels).map(([key, label]) => {
    const indicator = sort.key === key ? (sort.direction === 'asc' ? ' ▲' : ' ▼') : '';
    return `<button data-job-sort="${key}" data-job-list="${listName}">${escapeHtml(label + indicator)}</button>`;
  }).join('')}</div>`;
}

function jobDisclosureAttribute(key, defaultOpen = false) {
  const open = jobDisclosure.has(key) ? jobDisclosure.get(key) : defaultOpen;
  return open ? ' open' : '';
}

function jobCard(job, listName, jobs) {
  const identifier = jobId(job), name = job.name || identifier;
  const hoverText = [job.cluster, identifier, name].filter(Boolean).join(' ');
  const warningText = job.refresh_error && listName !== 'archived'
    ? `Cluster connection issue.\\nLatest update: ${job.last_success_at ? new Date(job.last_success_at).toLocaleString() : 'unavailable'}\\n${job.refresh_error}` : '';
  const warning = warningText ? `<span class="job-connection-warning fast-hover" role="img" aria-label="${escapeHtml(warningText)}" data-fast-tooltip="${escapeHtml(warningText)}">⚠</span>` : '';
  const nodes = nodeCount(job), gpus = Number(job.gpus) || 0, cpus = Number(job.cpus) || 0;
  const resources = job.id || gpus || cpus ? `${nodes} node${nodes === 1 ? '' : 's'} · ${gpus} GPU${gpus === 1 ? '' : 's'} · ${cpus} CPU${cpus === 1 ? '' : 's'}` : `${nodes} node${nodes === 1 ? '' : 's'}`;
  const group = jobGroup(job);
  const priority = listName === 'active' && !['condor', 'direct'].includes(job.scheduler) && group === 'PENDING' ? jobPriorityGauge(job, jobs) : '';
  const dependency = String(job.dependency || '').trim();
  const hasDependency = dependency && !['(null)', 'NULL', 'None', 'N/A'].includes(dependency);
  const submittedMs = new Date(job.submit_time).getTime(), startMs = new Date(job.start_time).getTime();
  const hasWaitEstimate = Number.isFinite(submittedMs) && Number.isFinite(startMs) && startMs > submittedMs;
  const noEstimatePriority = priority && !hasDependency && !hasWaitEstimate ? jobPriorityGauge(job, jobs, true) : '';
  let timing;
  if (group === 'RUNNING') timing = runningJobProgress(job);
  else if (group === 'HELD') timing = '<span class="job-progress-message">held</span>';
  else if (group === 'PENDING' || group === 'DEPENDING' || group === 'FAILED_DEPENDENCY') timing = pendingJobProgress(job, noEstimatePriority);
  else {
    const ended = jobLifecycleDate(job, 'ended');
    const label = `${formatSeconds(job.elapsed_seconds)} elapsed${ended.value ? ` · ended ${ended.value.toLocaleString()}` : ''}`;
    timing = `<span class="job-progress ${group.toLowerCase()}" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="1"><span class="job-progress-track"><span class="job-progress-fill" style="width:100%"></span></span><span class="job-progress-text">${escapeHtml(label)}</span></span>`;
  }
  const rawReason = String(job.reason || '');
  const reason = rawReason && !/^Dependency(?::|NeverSatisfied)/i.test(rawReason) ? `<div class="job-message">${escapeHtml(rawReason)}</div>` : '';
  const submittedAt = jobSubmittedAt(job), submitted = jobSubmissionDate(job);
  const submittedText = submitted ? submitted.toLocaleString() : 'Unavailable';
  const action = listName === 'archived' ? 'restore' : 'archive';
  const actionLabel = listName === 'archived' ? 'Restore' : 'Archive';
  const actionButton = `<button data-job-action="${action}" data-job-key="${escapeHtml(jobArchiveKey(job))}">${actionLabel}</button>`;
  const logButtons = jobsApiEnabled && !['PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY'].includes(group) ? `<button class="log-button" data-log-stream="err" data-cluster="${escapeHtml(job.cluster)}" data-job-id="${escapeHtml(identifier)}">Open .err</button><button class="log-button" data-log-stream="out" data-cluster="${escapeHtml(job.cluster)}" data-job-id="${escapeHtml(identifier)}">Open .out</button>` : '';
  const disclosureKey = `card:${listName}:${jobArchiveKey(job)}`;
  return `<details class="job-card" data-job-disclosure-key="${escapeHtml(disclosureKey)}" data-job-ref="${escapeHtml(`${job.cluster}/${identifier}`)}"${jobDisclosureAttribute(disclosureKey)}><summary><span class="job-card-summary-title" data-full-name="${escapeHtml(hoverText)}"><span class="job-name">${escapeHtml(name)}</span><span class="job-id">${escapeHtml(identifier)}</span>${warning}</span>${timing}</summary><div class="job-card-body"><div class="job-location">${escapeHtml(job.cluster)} / ${escapeHtml(job.partition || 'no partition')}</div><div><span class="job-state">${escapeHtml(job.state)}</span> · <span class="job-resources">${escapeHtml(resources)}</span></div>${reason}${noEstimatePriority ? '' : priority}<dl class="job-times">${jobLifecycleRows(job, submittedAt, submittedText)}${expandedDependency(job)}</dl><div class="job-card-actions">${actionButton}${logButtons}</div><pre class="log-tail" hidden></pre></div></details>`;
}

function jobGroups(jobs, listName) {
  const sorted = sortedJobs(jobs, listName);
  return JOB_GROUP_ORDER.map(group => {
    const grouped = sorted.filter(job => jobGroup(job) === group);
    if (!grouped.length) return '';
    const disclosureKey = `group:${listName}:${group}`;
    return `<details class="job-group" data-job-disclosure-key="${disclosureKey}"${jobDisclosureAttribute(disclosureKey, true)}><summary>${JOB_GROUP_LABELS[group]} (${grouped.length})</summary><div class="job-card-grid">${grouped.map(job => jobCard(job, listName, sorted)).join('')}</div></details>`;
  }).join('');
}

function renderJobs() {
  const activeByKey = new Map(restoredJobs);
  for (const job of currentJobs) activeByKey.set(jobArchiveKey(job), job);
  const active = [...activeByKey.values()].filter(job => !archivedJobs.has(jobArchiveKey(job)));
  const archived = [...archivedJobs.values()];
  const activeContent = active.length ? `${sortControls('active')}${jobGroups(active, 'active')}` : '<p>No jobs to show.</p>';
  const archiveKey = 'group:archive';
  const archive = `<details class="archived-jobs" data-job-disclosure-key="${archiveKey}"${jobDisclosureAttribute(archiveKey)}><summary>Archive (${archived.length})</summary>${archived.length ? `${sortControls('archived')}${jobGroups(archived, 'archived')}` : '<p>No archived jobs.</p>'}</details>`;
  return `${jobWarnings}${activeContent}${archive}`;
}

let pendingJobJump = null;
/** Open the matching My jobs section and reveal the first card on a cluster. */
function revealJobGroup(group, cluster) {
  const section = [...document.querySelectorAll('.job-group[data-job-disclosure-key]')]
    .find(details => details.dataset.jobDisclosureKey === `group:active:${group}`);
  if (!section) return false;
  section.open = true;
  const card = [...section.querySelectorAll('.job-card[data-job-ref]')]
    .find(item => item.dataset.jobRef.startsWith(cluster + '/'));
  if (!card) return false;
  card.scrollIntoView({ behavior:'smooth', block:'center' });
  return true;
}

function renderJobsIntoPage() {
  document.querySelectorAll('[data-job-disclosure-key]').forEach(details => jobDisclosure.set(details.dataset.jobDisclosureKey, details.open));
  document.querySelector('#my-jobs-content').innerHTML = renderJobs();
  if (pendingJobJump && revealJobGroup(pendingJobJump.group, pendingJobJump.cluster)) pendingJobJump = null;
  updateDynamicDisplays();
}

function setCurrentJobs(jobs, warnings, apiEnabled) {
  currentJobs = jobs;
  jobWarnings = warnings;
  jobsApiEnabled = apiEnabled;
  let archiveChanged = false;
  for (const job of jobs) {
    const key = jobArchiveKey(job);
    if (archivedJobs.has(key)) {
      archivedJobs.set(key, { ...archivedJobs.get(key), ...job });
      archiveChanged = true;
    }
    if (restoredJobs.has(key)) {
      restoredJobs.set(key, { ...restoredJobs.get(key), ...job });
      archiveChanged = true;
    }
  }
  if (archiveChanged) persistArchivedJobs();
  renderJobsIntoPage();
}

function jobsView(clusters, warning = '') {
  const jobs = clusters.flatMap(cluster => (cluster.user_jobs || []).map(job => ({ ...job, cluster: cluster.name })));
  setCurrentJobs(mergeJobRefresh(jobs, clusters, warning), '', false);
}

function recentJobsView(payload, clusters) {
  const active = new Map(clusters.flatMap(cluster => (cluster.user_jobs || []).map(job => [`${cluster.name}|${job.id}`, { ...job, cluster: cluster.name }])));
  const jobs = (payload.jobs || []).map(job => ({ ...job, ...(active.get(`${job.cluster}|${job.job_id}`) || {}) }));
  setCurrentJobs(mergeJobRefresh(jobs, payload.clusters || [], '', payload.generated_at), '', true);
}

const jobSuccessAt = new Map();
/** Retain only the failed clusters' prior cards and flag them until recovery. */
function mergeJobRefresh(incoming, clusters, globalError = '', generatedAt = '') {
  const problems = new Map(clusters.filter(cluster => globalError || cluster.error || cluster.reachable === false)
    .map(cluster => [cluster.name, cluster]));
  const fresh = incoming.filter(job => !problems.has(job.cluster)).map(job => {
    const clean = { ...job }; delete clean.refresh_error; delete clean.last_success_at; return clean;
  });
  for (const cluster of clusters) {
    if (!problems.has(cluster.name)) jobSuccessAt.set(cluster.name, cluster.last_success_at || generatedAt || new Date().toISOString());
  }
  for (const [name, cluster] of problems) {
    const known = currentJobs.filter(job => job.cluster === name);
    const source = known.length ? known : incoming.filter(job => job.cluster === name);
    for (const job of source) fresh.push({ ...job, refresh_error: String(globalError || cluster.error || 'Cluster disconnected'),
      last_success_at: cluster.last_success_at || jobSuccessAt.get(name) || job.last_success_at });
  }
  return fresh;
}

// Conditional GET: unchanged data comes back as 304 and is served from this cache.
const responseCache = new Map();
async function fetchUnlessUnchanged(url) {
  const cached = responseCache.get(url);
  const response = await fetch(url, { headers: cached ? { 'If-None-Match': cached.etag } : {} });
  if (response.status === 304 && cached) return { response, payload: cached.payload, notModified: true };
  const payload = await response.json();
  const etag = response.headers.get('ETag');
  if (response.ok && etag) responseCache.set(url, { etag, payload }); else responseCache.delete(url);
  return { response, payload, notModified: false };
}

async function refreshJobs(result, statusChanged) {
  if (!result.jobs_api_enabled) { if (statusChanged) jobsView(result.clusters); return; }
  try {
    const { response, payload, notModified } = await fetchUnlessUnchanged('/api/v1/jobs');
    if (!response.ok && response.status !== 304) throw new Error(payload.error || `HTTP ${response.status}`);
    if (!notModified) recentJobsView(payload, result.clusters);
  } catch (error) {
    responseCache.delete('/api/v1/jobs');
    jobsView(result.clusters, `Could not load recent jobs: ${error.message}`);
  }
}

const partitionDisclosure = new Map();
const partitionBodies = new Map();

function rememberPartitionDisclosure() {
  document.querySelectorAll('details[data-partition-key]').forEach(details => partitionDisclosure.set(details.dataset.partitionKey, details.open));
}

function materializePartition(details) {
  const container = details.querySelector(':scope > .partition-body');
  if (!container || container.dataset.materialized === 'true') return;
  const render = partitionBodies.get(details.dataset.partitionKey);
  if (!render) return;
  container.innerHTML = render();
  container.dataset.materialized = 'true';
}

function releasePartition(details) {
  const container = details.querySelector(':scope > .partition-body');
  if (!container || container.dataset.materialized !== 'true') return;
  container.replaceChildren();
  delete container.dataset.materialized;
}

// Keep cluster summaries compact while retaining the catalog name on hover.
function compactGpuName(value) {
  const name = String(value || '').trim();
  if (!name) return '—';
  const patterns = [
    /\\b((?:RTX|GTX)(?:\\s+PRO)?\\s+\\d{3,4}(?:\\s+Ti)?)\\b/i,
    /\\b((?:MI|GH|GB)\\d{2,4}[A-Z]*|(?:H|A|B|L|T|V|P)\\d{1,4}[A-Z]*)\\b/i,
    /\\b(Max\\s+\\d{3,4})\\b/i,
    /\\b(M\\d(?:\\s+(?:Pro|Max|Ultra))?)\\b/i,
  ];
  for (const pattern of patterns) {
    const match = name.match(pattern);
    if (match) return match[1].replace(/\\s+/g, ' ');
  }
  const withoutBrand = name
    .replace(/^(?:NVIDIA|AMD|Advanced Micro Devices|Intel)\\s+/i, '')
    .replace(/^(?:GeForce|Tesla|Quadro|Instinct|Data Center GPU)\\s+/i, '');
  return withoutBrand.split(/\\s+/).slice(0, 2).join(' ');
}

/** Show the same physical free-capacity fraction as the VS Code partition card. */
function capacityBar(label, free, total, tooltip) {
  const available = Math.min(Math.max(0, Number(free) || 0), Math.max(0, Number(total) || 0));
  const count = Math.max(0, Number(total) || 0);
  const percent = count ? available / count * 100 : 0;
  const description = escapeHtml(tooltip);
  return `<div class="partition-availability"><span class="partition-availability-label">${label}:</span><span class="partition-availability-track fast-hover" role="img" aria-label="${description}" data-fast-tooltip="${description}"><span class="busy" style="width:${100 - percent}%"></span><span class="free" style="width:${percent}%"></span></span><span class="partition-availability-count">${available}/${count} Free</span></div>`;
}

/** Keep direct-host bars aligned with partitions without claiming free capacity. */
function unknownCapacityBar(label, total) {
  const count = total == null ? '?' : Math.max(0, Number(total) || 0);
  const description = escapeHtml(`Free ${label.toLowerCase()} unknown; ${count} declared. Direct SSH does not reserve resources.`);
  return `<div class="partition-availability"><span class="partition-availability-label">${label}:</span><span class="partition-availability-track fast-hover" role="img" aria-label="${description}" data-fast-tooltip="${description}"><span class="unknown" style="width:100%"></span></span><span class="partition-availability-count">?/${count} Free</span></div>`;
}

/** Render a direct host with the same visual hierarchy as a partition. */
function directHostView(member) {
  const hardware = member.hardware || {};
  const profile = hardware.gpu_profile || {};
  const name = hardware.gpu_model || profile.name;
  const specs = [name ? `<span class="fast-hover" data-fast-tooltip="${escapeHtml(name)}">${escapeHtml(compactGpuName(name))}</span>` : hardware.gpu_count === 0 ? 'No GPUs' : 'GPU details unavailable'];
  if (profile.vram_gb != null) specs.push(`<span class="fast-hover" data-fast-tooltip="VRAM: ${escapeHtml(profile.vram_gb)} GB">${escapeHtml(profile.vram_gb)} GB</span>`);
  if (profile.fp16_bf16_tensor_tflops != null) specs.push(`${escapeHtml(profile.fp16_bf16_tensor_tflops)} TFLOPS/s`);
  if (hardware.cpu_threads != null) specs.push(`${escapeHtml(hardware.cpu_threads)} threads`);
  return `<section class="partition-section direct-host"><div class="partition-heading"><h3>${escapeHtml(member.name)}</h3><span>${Number(member.running) || 0} running</span></div><div class="partition-specs">${specs.join(' · ')}</div><div class="partition-specs">Direct SSH · fair share not applicable</div>${unknownCapacityBar('GPUs', hardware.gpu_count)}${unknownCapacityBar('Nodes', 1)}</section>`;
}

function partitionView(clusterName, [name, nodes], compute, jobs, thresholds, estimates, estimatesUpdatedAt, fairShare, snapshotPartition, scheduler = 'slurm', condorPriority = []) {
  const availability = availabilityDescription(nodes);
  const summary = compute.get(name);
  const models = snapshotPartition?.gpus?.models || [];
  const fallback = summary?.best_gpu;
  const best = models[0] ? {
    ...fallback, ...models[0],
    vram_gb: models[0].vram_gb ?? fallback?.vram_gb,
    fp16_bf16_tensor_tflops: models[0].fp16_bf16_tensor_tflops ?? fallback?.tensor_tflops,
  } : fallback;
  const totalGpus = nodes.reduce((total, node) => total + asNumber(node.gpu?.total), 0);
  const threads = snapshotPartition?.cpus?.total ?? summary?.cpu_threads ?? 0;
  const tflops = best?.fp16_bf16_tensor_tflops ?? best?.tensor_tflops;
  const details = best ? `<span class="fast-hover" data-fast-tooltip="${escapeHtml(best.name)}">${escapeHtml(compactGpuName(best.name))}</span> · <span class="fast-hover" data-fast-tooltip="VRAM: ${escapeHtml(best.vram_gb)} GB">${escapeHtml(best.vram_gb)} GB</span> · ${escapeHtml(tflops ?? '—')} TFLOPS/s · <span class="fast-hover" data-fast-tooltip="CPU threads: ${escapeHtml(threads)}">${escapeHtml(threads)} threads</span>` : `${totalGpus ? 'GPU model unavailable' : 'No GPUs'} · ${escapeHtml(threads)} threads`;
  const gpu = snapshotPartition?.gpus || {};
  const gpuTotal = Number(gpu.total) || totalGpus;
  const freeGpu = snapshotPartition ? Number(gpu.schedulable_idle) || 0
    : nodes.filter(node => ['idle', 'mixed'].includes(availabilityStateLabel(node))).reduce((sum, node) => sum + asNumber(node.gpu?.idle), 0);
  const nodeStates = snapshotPartition?.node_states || {};
  const nodeTotal = Object.values(nodeStates).reduce((sum, value) => sum + (Number(value) || 0), 0) || nodes.length;
  const freeNodes = snapshotPartition?.available === false ? 0 : Object.keys(nodeStates).length
    ? Object.entries(nodeStates).reduce((sum, [state, value]) => sum + (availabilityStateLabel({ state }) === 'idle' ? Number(value) || 0 : 0), 0)
    : nodes.filter(node => availabilityStateLabel(node) === 'idle').length;
  const gpuIdle = gpu.idle ?? nodes.reduce((sum, node) => sum + asNumber(node.gpu?.idle), 0);
  const gpuAllocated = gpu.allocated ?? nodes.reduce((sum, node) => sum + asNumber(node.gpu?.allocated), 0);
  const gpuTooltip = `${gpuIdle} idle, ${gpuAllocated} allocated, ${Math.max(0, gpuIdle - freeGpu)} unavailable`;
  const nodeTooltip = availability.replace(/^Nodes: /, '');
  const badges = jobBadges(jobs, name, thresholds);
  const launchability = launchabilityStrip(estimates, name, totalGpus, estimatesUpdatedAt, thresholds);
  const priority = scheduler === 'condor' ? condorPoolShareView(condorPriority) : partitionFairShareView(fairShare, name);
  const heading = `<div class="partition-heading"><h3>${escapeHtml(name)}${summary?.aggregate ? ' (aggregate)' : ''}</h3>${launchability}</div><div class="partition-specs">${details}</div>${priority}${capacityBar('GPUs', freeGpu, gpuTotal, gpuTooltip)}${capacityBar('Nodes', freeNodes, nodeTotal, nodeTooltip)}${badges ? `<div class="job-badges">${badges}</div>` : ''}`;
  const disclosureKey = JSON.stringify([clusterName, name]);
  partitionBodies.set(disclosureKey, () => `<div class="node-grid">${nodesByAvailableGpu(nodes).map(nodeCard).join('')}</div>`);
  return `<details class="partition-section${summary?.aggregate ? ' aggregate-partition' : ''}" data-partition-key="${escapeHtml(disclosureKey)}"${partitionDisclosure.get(disclosureKey) ? ' open' : ''}><summary>${heading}</summary><div class="partition-body"></div></details>`;
}

function fairShareFactorBar(entry) {
  const factor = Number(entry.factor), rank = Number(entry.rank), total = Number(entry.total);
  if (entry.factor == null || !Number.isFinite(factor) || factor < 0 || factor > 1 || !Number.isInteger(rank) || !Number.isInteger(total) || rank < 1 || total < rank) return '';
  const details = `${entry.account}: ${rank}/${total}`;
  const tooltip = escapeHtml(details).replace(/\\n/g, '&#10;');
  return `<div class="fair-share-row"><div class="fast-hover fair-share-track" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${factor}" aria-label="${tooltip}" data-fast-tooltip="${tooltip}"><i class="fair-share-marker" style="left:${(factor * 100).toFixed(2)}%"></i></div></div>`;
}

function partitionFairShareView(share, partition) {
  const associations = Array.isArray(share?.associations) ? share.associations : [];
  const bars = associations.filter(entry => (entry.matched_partitions || [entry.partition]).includes(partition)).map(fairShareFactorBar).filter(Boolean).join('');
  const explanation = escapeHtml(share?.mapping_error || share?.error || 'No confirmed association match for this partition.').replace(/\\n/g, '&#10;');
  const unavailable = `<div class="fair-share-row"><div class="fast-hover fair-share-track unavailable" aria-label="${explanation}" data-fast-tooltip="${explanation}"></div></div>`;
  return `<div class="partition-fair-share"><span class="fair-share-title">FairShare:</span><div class="fair-share-bars">${bars || unavailable}</div></div>`;
}

function condorPoolShareView(rows) {
  if (!Array.isArray(rows) || !rows.length) return '<div class="partition-specs">Pool share unavailable</div>';
  return rows.map(row => {
    const share = row.pool_share == null ? NaN : Number(row.pool_share);
    const priority = row.effective_priority == null ? NaN : Number(row.effective_priority);
    const percent = Number.isFinite(share) && share >= 0 && share <= 1 ? `${(share * 100).toFixed(1)}%` : 'unavailable';
    const marker = Number.isFinite(share) && share >= 0 && share <= 1 ? `<i class="fair-share-marker" style="left:${(share * 100).toFixed(2)}%"></i>` : '';
    return `<div class="partition-fair-share" title="Pool-wide share, not reserved for this GPU model. Lower effective priority has precedence; matchmaking and access rules still apply."><span class="fair-share-title">Share:</span><div class="fair-share-bars"><div class="fair-share-row"><div class="fair-share-track${marker ? '' : ' unavailable'}" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${Number.isFinite(share) ? share : 0}">${marker}</div><span class="partition-specs">Pool share ${escapeHtml(percent)} · Effective priority ${Number.isFinite(priority) ? escapeHtml(priority) : 'unavailable'}</span></div></div></div>`;
  }).join('');
}

/** Summarize jobs from failed dependencies on the left to running on the right. */
function clusterJobRatio(summary) {
  if (!summary || summary.collecting) return '<span class="cluster-collecting">Loading…</span>';
  const counts = summary.user_jobs || {};
  const groups = ['failed_dependency', 'held', 'depending', 'pending', 'running'];
  const total = groups.reduce((sum, key) => sum + (Number(counts[key]) || 0), 0);
  const segments = groups.map(group => {
    const count = Number(counts[group]) || 0;
    if (!count) return '';
    const hours = summary.user_gpu_hours?.[group];
    const detail = group === 'failed_dependency' ? 'Dependencies cannot be satisfied'
      : group === 'held' ? 'Held; no start estimate'
      : hours == null ? 'GPU-hours unavailable' : `${Number(hours).toLocaleString()} GPU-hours ${group === 'running' ? 'remaining' : 'requested'}`;
    const label = group.replace('_', ' ');
    const tooltip = `${count} ${label} job${count === 1 ? '' : 's'}\n${detail}`;
    return `<button class="cluster-job-${group.replace('_', '-')}" style="width:${count / total * 100}%" data-job-group="${group.toUpperCase()}" data-cluster="${escapeHtml(summary.name)}" title="${escapeHtml(tooltip)}" aria-label="${escapeHtml(tooltip)}"></button>`;
  }).join('');
  const empty = total === 0;
  const heldLabel = Number(counts.held) ? `, ${Number(counts.held)} held` : '';
  const label = empty ? 'No jobs running nor queued' : `${Number(counts.running) || 0} running, ${Number(counts.pending) || 0} pending, ${Number(counts.depending) || 0} depending${heldLabel}, ${Number(counts.failed_dependency) || 0} failed dependency`;
  return `<span class="cluster-job-track" role="group" aria-label="${label}"${empty ? ` title="${label}"` : ''}>${segments}</span>`;
}

const clusterDisclosure = new Map();
function rememberClusterDisclosure() {
  document.querySelectorAll('details[data-cluster-key]').forEach(details => clusterDisclosure.set(details.dataset.clusterKey, details.open));
}

function clusterView(cluster, waitThresholds, summary) {
  let content;
  if (cluster.scheduler === 'direct') {
    content = (summary?.direct_members || []).map(directHostView).join('') || '<p>No direct SSH hosts are configured.</p>';
  }
  else if (!cluster.nodes || !cluster.nodes.length) content = cluster.error ? '<p>No previous node information is available.</p>' : cluster.capacity_updated_at ? '<p>No individual node information was returned by scontrol.</p>' : '<p>Collecting cluster data…</p>';
  else {
    const compute = new Map((cluster.partition_compute || []).map(item => [item.name, item]));
    const snapshotPartitions = new Map((summary?.partitions || []).map(item => [item.name, item]));
    content = partitionGroups(cluster.nodes, compute).map(group => partitionView(cluster.name, group, compute, cluster.user_jobs, waitThresholds || [5, 30, 60, 120], cluster.wait_estimates, cluster.wait_estimates_updated_at, cluster.fair_share, snapshotPartitions.get(group[0]), cluster.scheduler, cluster.condor_priority)).join('');
  }
  if (cluster.jobs) content += `<p><b>Jobs:</b> ${Object.entries(cluster.jobs).map(([state, count]) => `${escapeHtml(state)}=${count}`).join(', ') || 'none'}</p>`;
  const error = cluster.error || cluster.resource_error;
  const timeout = error && /timed?\\s*out|timeout/i.test(error);
  const latest = summary?.last_success_at ? `Latest update: ${new Date(summary.last_success_at).toLocaleString()}` : 'Latest update unavailable';
  const warningText = error ? `${timeout ? 'Cluster refresh timed out.' : 'Cluster refresh failed.'}\\n${latest}${timeout ? '' : `\\n${error}`}` : '';
  const warning = error ? `<span class="fast-hover cluster-warning" role="img" aria-label="${escapeHtml(warningText)}" data-fast-tooltip="${escapeHtml(warningText)}">⚠</span>` : '';
  return `<details class="cluster" data-cluster-key="${escapeHtml(cluster.name)}"${clusterDisclosure.get(cluster.name) ? ' open' : ''}><summary><span class="cluster-summary"><h2>${escapeHtml(cluster.name)}</h2>${clusterJobRatio(summary)}${warning}</span></summary><div class="cluster-detail"><small>${escapeHtml(cluster.username)}@${escapeHtml(cluster.host)}${cluster.submission_host ? ` → ${escapeHtml(cluster.submission_host)}` : ''}</small>${content}</div></details>`;
}

let refreshTimer, refreshDeadline = 0, refreshPeriodMs = 1;
function scheduleRefresh(seconds, fullPeriodSeconds = seconds) {
  clearTimeout(refreshTimer); refreshPeriodMs = fullPeriodSeconds * 1000; refreshDeadline = Date.now() + seconds * 1000;
  refreshTimer = setTimeout(refresh, seconds * 1000); updateDynamicDisplays();
}

function updateDynamicDisplays() {
  if (refreshDeadline) {
    const remainingMs = Math.max(0, refreshDeadline - Date.now());
    document.querySelector('#refresh-label').textContent = `Next refresh in ${Math.ceil(remainingMs / 1000)}s`;
    document.querySelector('#refresh-clock-hand').style.transform = `rotate(${remainingMs / refreshPeriodMs * 360}deg)`;
  }
  document.querySelectorAll('[data-running-progress]').forEach(progress => {
    const total = Number(progress.dataset.totalSeconds), initialElapsed = Number(progress.dataset.elapsedSeconds), sampledAt = Number(progress.dataset.sampledAt);
    const elapsed = Math.min(total, initialElapsed + Math.max(0, Math.floor((Date.now() - sampledAt) / 1000)));
    const remaining = Math.max(0, total - elapsed), completed = Math.max(0, Math.min(100, elapsed / total * 100));
    progress.querySelector('.job-progress-fill').style.width = `${completed}%`;
    progress.querySelector('.job-progress-text').textContent = progress.dataset.compact === 'true' ? `${formatSeconds(remaining, true)} left / ${formatSeconds(total)}` : `${formatSeconds(elapsed, true)} elapsed · ${formatSeconds(remaining, true)} remaining · ${formatSeconds(total)} allotted`;
    progress.setAttribute('aria-valuenow', String(elapsed));
  });
  document.querySelectorAll('[data-pending-progress]').forEach(progress => {
    const submittedAt = Number(progress.dataset.submittedAt), startAt = Number(progress.dataset.startAt), waitSeconds = Number(progress.dataset.waitSeconds);
    const elapsed = Math.max(0, Math.min(waitSeconds, (Date.now() - submittedAt) / 1000));
    const remaining = Math.max(0, (startAt - Date.now()) / 1000), completed = Math.max(0, Math.min(100, elapsed / waitSeconds * 100));
    progress.querySelector('.job-progress-fill').style.width = `${completed}%`;
    const estimatedStart = new Date(startAt).toLocaleString(), submitted = new Date(submittedAt).toLocaleString(), runtime = progress.dataset.runtimeLabel;
    const label = progress.querySelector('.job-progress-text');
    label.textContent = remaining > 0 ? `${formatSeconds(remaining, true)} estimated wait` : 'estimate passed';
    label.title = `Estimated start ${estimatedStart} · submitted ${submitted} · ${runtime}`;
    progress.setAttribute('aria-valuenow', String(Math.floor(elapsed)));
  });
}

async function refresh() {
  document.querySelector('#refresh-label').textContent = 'Refreshing…'; document.querySelector('#refresh-clock-hand').style.transform = 'rotate(0deg)';
  try { const { response, payload: result, notModified } = await fetchUnlessUnchanged('/api/status');
    if (response.status === 503) {
      const retryAfter = Math.max(1, Number(response.headers.get('Retry-After')) || 1);
      document.querySelector('#updated').textContent = 'Waiting for first result…';
      scheduleRefresh(retryAfter); return;
    }
    if (!response.ok && !notModified) throw new Error(result.error || `HTTP ${response.status}`);
    const thresholds = result.wait_threshold_minutes || [5, 30, 60, 120];
    if (!result.updated_at) { document.querySelector('#updated').textContent = 'Waiting for first result…'; scheduleRefresh(1); return; }
    if (!notModified) {
      rememberClusterDisclosure(); rememberPartitionDisclosure(); partitionBodies.clear();
      const summaries = new Map((result.summary?.clusters || []).map(cluster => [cluster.name, cluster]));
      document.querySelector('#clusters').innerHTML = result.clusters.map(cluster => clusterView(cluster, thresholds, summaries.get(cluster.name))).join('');
      document.querySelectorAll('details[data-partition-key][open]').forEach(materializePartition);
    }
    await refreshJobs(result, !notModified);
    if (result.clusters.some(cluster => !cluster.capacity_updated_at && !cluster.error)) {
      document.querySelector('#updated').textContent = 'Loading clusters as they respond…';
      scheduleRefresh(1, result.refresh_seconds);
      return;
    }
    const checked = notModified ? ` · checked ${new Date().toLocaleTimeString()}` : '';
    document.querySelector('#updated').textContent = `Updated ${new Date(result.updated_at).toLocaleTimeString()}${checked}`;
    // An unchanged (304) answer carries the old updated_at, which must not look overdue.
    const collectedAt = notModified ? Date.now() : new Date(result.updated_at).getTime();
    const ageSeconds = Number.isFinite(collectedAt) ? Math.max(0, (Date.now() - collectedAt) / 1000) : 0;
    updateDynamicDisplays(); scheduleRefresh(Math.max(1, result.refresh_seconds - ageSeconds), result.refresh_seconds);
  } catch (error) { document.querySelector('#updated').textContent = `Dashboard error: ${error.message}`; scheduleRefresh(15); }
}
document.addEventListener('click', async event => {
  const jobSegment = event.target.closest('[data-job-group][data-cluster]');
  if (jobSegment) {
    event.preventDefault(); event.stopPropagation();
    pendingJobJump = { group: jobSegment.dataset.jobGroup, cluster: jobSegment.dataset.cluster };
    if (revealJobGroup(pendingJobJump.group, pendingJobJump.cluster)) pendingJobJump = null;
    else document.querySelector('#my-jobs').scrollIntoView({ behavior:'smooth', block:'start' });
    return;
  }
  const dependencyLink = event.target.closest('[data-job-jump]');
  if (dependencyLink) {
    event.preventDefault(); event.stopPropagation();
    const target = dependencyLink.dataset.jobJump;
    const cards = [...document.querySelectorAll('.job-card[data-job-ref]')];
    const card = cards.find(candidate => candidate.dataset.jobRef === target)
      || cards.find(candidate => candidate.dataset.jobRef.startsWith(target + '_'));
    if (!card) { window.alert(`Job ${target} could not be found in My jobs.`); return; }
    for (let node = card; node; node = node.parentElement?.closest('details')) node.open = true;
    card.scrollIntoView({ behavior:'smooth', block:'center' });
    return;
  }
  const sortButton = event.target.closest('[data-job-sort]');
  if (sortButton) {
    const sort = jobSorts[sortButton.dataset.jobList];
    if (sort.key === sortButton.dataset.jobSort) sort.direction = sort.direction === 'asc' ? 'desc' : 'asc';
    else { sort.key = sortButton.dataset.jobSort; sort.direction = 'asc'; }
    renderJobsIntoPage();
    return;
  }
  const archiveButton = event.target.closest('[data-job-action]');
  if (archiveButton) {
    const key = archiveButton.dataset.jobKey;
    if (archiveButton.dataset.jobAction === 'restore') {
      const job = archivedJobs.get(key);
      if (job) { const { archived_at, ...restored } = job; restoredJobs.set(key, restored); }
      archivedJobs.delete(key);
    }
    else {
      const job = currentJobs.find(candidate => jobArchiveKey(candidate) === key) || restoredJobs.get(key);
      if (job) archivedJobs.set(key, { ...job, archived_at: new Date().toISOString() });
      restoredJobs.delete(key);
    }
    persistArchivedJobs();
    renderJobsIntoPage();
    return;
  }
  const button = event.target.closest('.log-button');
  if (!button) return;
  const output = button.closest('.job-card').querySelector('.log-tail');
  const stream = button.dataset.logStream;
  button.disabled = true; output.hidden = false; output.textContent = `Loading .${stream} tail…`;
  try {
    const url = `/api/v1/jobs/${encodeURIComponent(button.dataset.cluster)}/${encodeURIComponent(button.dataset.jobId)}/log?stream=${encodeURIComponent(stream)}&tail=100`;
    const response = await fetch(url), payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    const notice = payload.truncated ? `Showing the last ${payload.lines} lines of ${payload.path}.\n\n` : `${payload.path}\n\n`;
    output.textContent = notice + (payload.content || '(log file is empty)');
  } catch (error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});
document.addEventListener('toggle', event => {
  const cluster = event.target.closest?.('details[data-cluster-key]');
  if (cluster) clusterDisclosure.set(cluster.dataset.clusterKey, cluster.open);
  const details = event.target.closest?.('details[data-partition-key]');
  if (!details) return;
  partitionDisclosure.set(details.dataset.partitionKey, details.open);
  if (details.open) materializePartition(details); else releasePartition(details);
}, true);
setInterval(updateDynamicDisplays, 1000); refresh();
</script></body></html>"""


class StatusStore:
    """Thread-safe cache periodically populated by scheduler-specific collectors."""

    def __init__(self, machines: list[Machine], timeout: int, include_jobs: bool, refresh_seconds: int, wait_threshold_minutes: tuple[int, ...] = DEFAULT_WAIT_THRESHOLD_MINUTES, jobs_api_enabled: bool = False, command_api_enabled: bool = False):
        self.machines, self.timeout = machines, timeout
        self.include_jobs, self.refresh_seconds = include_jobs, refresh_seconds
        self.wait_threshold_minutes = wait_threshold_minutes
        self.jobs_api_enabled = jobs_api_enabled
        self.command_api_enabled = command_api_enabled
        self._lock = threading.Lock()
        self._statuses: list[ClusterStatus] = []
        self._wait_estimates: dict[str, dict[str, list[dict[str, object]]]] = {}
        self._wait_estimates_updated_at: dict[str, str] = {}
        self._updated_at: str | None = None
        self._capacity_collected: dict[str, float] = {}
        self._document_cache: dict[str, tuple[bytes, str, object]] = {}
        self._service_started_at = datetime.now(timezone.utc).isoformat()
        self.job_service = JobService(machines, timeout, refresh_seconds, self.statuses) if jobs_api_enabled else None
        self.session_service = RemoteCommandService(machines, timeout)
        self.command_service = self.session_service if command_api_enabled else None
        self._session_lock = threading.Lock()
        self._session_cache: tuple[float, dict[str, object]] | None = None

    def refresh(self) -> None:
        """Collect every cluster with one SSH call each (see ``collect_status``).

        Capacity data refreshes every :data:`CAPACITY_REFRESH_SECONDS`; the
        user's jobs (and, with the jobs API, fingerprint-gated accounting)
        refresh every time. Clusters are collected in parallel and published
        as they finish, so one slow controller cannot hold back another
        cluster's result. A failed refresh retains that cluster's last good
        inventory, jobs, and accounting while exposing the current error.
        """
        with self._lock:
            previous = {status.name: status for status in self._statuses}
            if not self.machines:
                self._updated_at = datetime.now(timezone.utc).isoformat()
                return
        now = time.monotonic()
        due = {
            machine.name: now - self._capacity_collected.get(machine.name, float("-inf")) >= CAPACITY_REFRESH_SECONDS
            for machine in self.machines
        }

        def collect(machine: Machine) -> ClusterStatus:
            status = collect_status(
                machine, self.timeout, self.include_jobs,
                previous=previous.get(machine.name), refresh_capacity=due[machine.name],
                include_accounting=self.jobs_api_enabled,
            )
            if status.error and machine.interactive_auth:
                # A local ``ssh -O check``: did the failure come from a closed session?
                status.login_required = not session_status(machine, self.timeout)["session_open"]
            return status

        ordered = [previous.get(machine.name) or ClusterStatus(
            machine.name, machine.host, machine.username, hosts=machine.candidate_hosts,
            submission_host=machine.submission_host,
        ) for machine in self.machines]
        positions = {machine.name: index for index, machine in enumerate(self.machines)}
        with ThreadPoolExecutor(max_workers=max(1, len(self.machines)), thread_name_prefix="collect") as pool:
            futures = {pool.submit(collect, machine): machine for machine in self.machines}
            for future in as_completed(futures):
                machine = futures[future]
                status = future.result()
                old = previous.get(machine.name)
                if status.error and old is not None:
                    retained = deepcopy(old)
                    retained.host = status.host
                    retained.error = status.error
                    retained.login_required = status.login_required
                    status = retained
                if status.error or status.resource_error:
                    status.error_since = (
                        old.error_since if old is not None and (old.error or old.resource_error)
                        and old.error_since else datetime.now(timezone.utc).isoformat()
                    )
                    status.last_success_at = old.last_success_at if old is not None else None
                else:
                    status.error_since = None
                    status.last_success_at = datetime.now(timezone.utc).isoformat()
                if due[status.name] and status.error is None:
                    self._capacity_collected[status.name] = now
                with self._lock:
                    status.wait_estimates = self._wait_estimates.get(status.name, status.wait_estimates)
                    status.wait_estimates_updated_at = self._wait_estimates_updated_at.get(
                        status.name, status.wait_estimates_updated_at,
                    )
                    ordered[positions[status.name]] = status
                    snapshot_changed = self._snapshot_source_changed(self._statuses, ordered)
                    status_changed = self._status_source_changed(self._statuses, ordered)
                    self._statuses = list(ordered)
                    self._updated_at = datetime.now(timezone.utc).isoformat()
                    if status_changed:
                        self._document_cache.pop("status", None)
                    if snapshot_changed:
                        self._document_cache.pop("snapshot-full", None)
                        self._document_cache.pop("snapshot-summary", None)

    @staticmethod
    def _snapshot_source_changed(
        previous: list[ClusterStatus], current: list[ClusterStatus],
    ) -> bool:
        """Return whether fields represented by the snapshot API changed."""
        if len(previous) != len(current):
            return True
        fields = (
            "name", "host", "hosts", "partitions", "nodes", "partition_compute",
            "scheduling", "fair_share", "fair_share_updated_at", "condor_priority", "scheduler",
            "resource_error", "error", "error_since", "login_required",
        )
        return any(
            any(getattr(before, field) != getattr(after, field) for field in fields)
            or (before.capacity_updated_at is None) != (after.capacity_updated_at is None)
            or active_job_counts(before) != active_job_counts(after)
            or (before.scheduler == "direct" and sorted(
                (str(job.get("id")), str(job.get("partition")), str(job.get("state")))
                for job in before.user_jobs or []
            ) != sorted(
                (str(job.get("id")), str(job.get("partition")), str(job.get("state")))
                for job in after.user_jobs or []
            ))
            for before, after in zip(previous, current)
        )

    @staticmethod
    def _stable_public_equal(before: object, after: object) -> bool:
        """Compare API values while ignoring fields clients extrapolate locally."""
        if isinstance(before, dict) and isinstance(after, dict):
            before_keys = set(before) - VOLATILE_FIELDS
            after_keys = set(after) - VOLATILE_FIELDS
            return before_keys == after_keys and all(
                StatusStore._stable_public_equal(before[key], after[key])
                for key in before_keys
            )
        if isinstance(before, list) and isinstance(after, list):
            return len(before) == len(after) and all(
                StatusStore._stable_public_equal(left, right)
                for left, right in zip(before, after)
            )
        return before == after

    @classmethod
    def _status_source_changed(
        cls, previous: list[ClusterStatus], current: list[ClusterStatus],
    ) -> bool:
        """Return whether the browser status document has a stable change."""
        if len(previous) != len(current):
            return True
        ignored = {"accounting", "fair_share_rules", *VOLATILE_FIELDS}
        fields = set(ClusterStatus.__dataclass_fields__) - ignored
        return any(
            (before.capacity_updated_at is None) != (after.capacity_updated_at is None)
            or any(
                not cls._stable_public_equal(
                    getattr(before, field), getattr(after, field),
                )
                for field in fields
            )
            for before, after in zip(previous, current)
        )

    def refresh_wait_estimates(self) -> bool:
        """Refresh slow hypothetical-job probes independently of status polling.

        Clusters remain concurrent so one slow controller does not delay all
        results. A process-wide semaphore in :mod:`wait_probes` bounds their
        combined partition SSH calls, while the startup delay staggers this
        work behind normal status collection.
        """
        with self._lock:
            statuses = list(self._statuses)
        if not statuses:
            return False
        probed = [status for status in statuses if not status.error and status.nodes]
        if probed:
            with ThreadPoolExecutor(max_workers=len(probed), thread_name_prefix="wait-probe") as pool:
                list(pool.map(self._probe_cluster, probed))
        return True

    def _probe_cluster(self, status: ClusterStatus) -> None:
        """Probe one cluster's wait estimates and publish them."""
        machine = next(machine for machine in self.machines if machine.name == status.name)
        if status.scheduler == "condor":
            from .condor import capacity_signals
            estimates = capacity_signals(status.nodes or [])
        else:
            estimates = collect_wait_estimates(machine, status.nodes, self.timeout)
        updated_at = datetime.now(timezone.utc).isoformat()
        with self._lock:
            self._wait_estimates[status.name] = estimates
            self._wait_estimates_updated_at[status.name] = updated_at
            for current in self._statuses:
                if current.name == status.name:
                    current.wait_estimates = estimates
                    current.wait_estimates_updated_at = updated_at
            self._document_cache.pop("status", None)
            self._document_cache.pop("snapshot-full", None)
            self._document_cache.pop("snapshot-summary", None)

    def payload(self) -> dict[str, object]:
        """Return the dashboard's internal status representation."""
        with self._lock:
            clusters = [asdict(status) for status in self._statuses]
            for cluster in clusters:
                cluster.pop("accounting", None)  # Server-internal sacct cache.
                cluster.pop("fair_share_rules", None)  # Includes other users' account hierarchy.
                if cluster.get("scheduler") == "condor":
                    cluster["user_jobs"] = [
                        {key: value for key, value in job.items() if not key.startswith("_")}
                        for job in cluster.get("user_jobs") or []
                    ]
            return {"clusters": clusters, "updated_at": self._updated_at, "refresh_seconds": self.refresh_seconds, "wait_threshold_minutes": self.wait_threshold_minutes, "jobs_api_enabled": self.jobs_api_enabled, "command_api_enabled": self.command_api_enabled}

    def is_ready(self) -> bool:
        """Check first-refresh readiness without copying cluster node detail."""
        with self._lock:
            return self._updated_at is not None

    def statuses(self) -> list[ClusterStatus]:
        """Return the latest per-cluster objects for the personal-job service."""
        with self._lock:
            return list(self._statuses)

    def snapshot_payload(self) -> dict[str, object]:
        """Return the stable, versioned snapshot intended for API consumers."""
        with self._lock:
            return build_snapshot(
                self._statuses, self._updated_at, self.refresh_seconds,
                self.wait_threshold_minutes,
            )

    def json_document(
        self, kind: str, *, include_nodes: bool = True,
    ) -> tuple[bytes, str, bool]:
        """Return cached serialized API bytes, ETag, and collection readiness.

        Snapshot documents survive fast personal-job refreshes when none of
        their capacity/fair-share/reachability inputs changed. Status documents
        are invalidated by every refresh because they include personal jobs.
        """
        cache_key = kind if kind == "status" else (
            "snapshot-full" if include_nodes else "snapshot-summary"
        )
        with self._lock:
            marker: object = tuple(
                (status.name, status.error, status.resource_error, status.login_required)
                for status in self._statuses
            )
            cached = self._document_cache.get(cache_key)
            ready = self._updated_at is not None
            if cached is not None and cached[2] == marker:
                return cached[0], cached[1], ready
            if kind == "status":
                payload: dict[str, object] = {
                    "clusters": [asdict(status) for status in self._statuses],
                    "summary": build_snapshot(
                        self._statuses, self._updated_at, self.refresh_seconds,
                        self.wait_threshold_minutes, include_nodes=False,
                    ),
                    "updated_at": self._updated_at,
                    "refresh_seconds": self.refresh_seconds,
                    "wait_threshold_minutes": self.wait_threshold_minutes,
                    "jobs_api_enabled": self.jobs_api_enabled,
                    "command_api_enabled": self.command_api_enabled,
                }
                for cluster in payload["clusters"]:
                    cluster.pop("accounting", None)
                    cluster.pop("fair_share_rules", None)
                    if cluster.get("scheduler") == "condor":
                        cluster["user_jobs"] = [
                            {key: value for key, value in job.items() if not key.startswith("_")}
                            for job in cluster.get("user_jobs") or []
                        ]
            elif kind == "snapshot":
                payload = build_snapshot(
                    self._statuses, self._updated_at, self.refresh_seconds,
                    self.wait_threshold_minutes, include_nodes=include_nodes,
                )
            else:
                raise ValueError(f"unknown JSON document kind: {kind}")
            body = json.dumps(payload).encode()
            document = (body, stable_etag(payload), marker)
            if ready:
                self._document_cache[cache_key] = document
            return body, document[1], ready

    def sessions_payload(self, max_age_seconds: int = 30) -> dict[str, object]:
        """Return a briefly cached read-only SSH session inventory."""
        with self._session_lock:
            now = time.monotonic()
            if self._session_cache and now - self._session_cache[0] < max_age_seconds:
                return self._session_cache[1]
            payload = self.session_service.sessions()
            self._session_cache = (now, payload)
            return payload

    def service_payload(self) -> dict[str, object]:
        """Return identity metadata for clients attached to this process."""
        return {
            "schema_version": "1.0",
            "pid": os.getpid(),
            "started_at": self._service_started_at,
        }

    def run_forever(self, stop: threading.Event) -> None:
        while not stop.is_set():
            self.refresh()
            stop.wait(self.refresh_seconds)

    def run_wait_probes_forever(self, stop: threading.Event) -> None:
        """Run controller-intensive test-only queries no more than every ten minutes."""
        if stop.wait(WAIT_PROBE_STARTUP_DELAY_SECONDS):
            return
        while not stop.is_set():
            try:
                refreshed = self.refresh_wait_estimates()
            except Exception as exc:  # Keep this daemon alive after an unexpected collector defect.
                print(f"Wait-probe refresh failed: {exc}", file=sys.stderr)
                stop.wait(60)
                continue
            if refreshed:
                stop.wait(WAIT_PROBE_REFRESH_SECONDS)
            else:
                # Let the normal collector produce its first node snapshot.
                stop.wait(1)


# Partition/node capacity is collected at most this often; the user's own jobs
# are collected on every refresh. Capacity changes slowly but its node detail
# can be over a megabyte per refresh on large clusters.
CAPACITY_REFRESH_SECONDS = 60

# Fields that change on every refresh without anything having happened. They
# are excluded from ETags so clients can skip unchanged responses; clients
# extrapolate them from the response's generated_at instead.
VOLATILE_FIELDS = frozenset({
    # ``since`` is the moving start of the jobs API's default 24-hour window.
    "generated_at", "updated_at", "since", "capacity_updated_at", "elapsed", "elapsed_seconds",
    "time_left", "time_left_seconds", "estimated_wait_seconds", "last_success_at",
})


def stable_etag(payload: object) -> str:
    """Return a strong ETag for ``payload`` that ignores :data:`VOLATILE_FIELDS`."""
    def strip(value: object) -> object:
        if isinstance(value, dict):
            return {key: strip(item) for key, item in value.items() if key not in VOLATILE_FIELDS}
        if isinstance(value, list):
            return [strip(item) for item in value]
        return value
    digest = hashlib.sha256(json.dumps(strip(payload), sort_keys=True, default=str).encode()).hexdigest()
    return f'"{digest[:32]}"'


def make_handler(store: StatusStore, *, public_status: bool = False):
    """Create a handler; public status mode serves only nonsensitive routes."""

    class DashboardHandler(BaseHTTPRequestHandler):
        def _trusted_host(self) -> bool:
            """Reject DNS rebinding requests addressed to a non-loopback host."""
            if public_status and self.command == "GET" and urlsplit(self.path).path in {
                "/", "/api/status", "/api/v1/snapshot", "/api/v1/service",
            }:
                return True
            host = self.headers.get("Host", "")
            if not host or any(char in host for char in "/@\\?#\r\n\t "):
                return False
            try:
                parsed = urlsplit(f"//{host}")
                name = parsed.hostname
                if parsed.port is not None and not 1 <= parsed.port <= 65535:
                    return False
                return name == "localhost" or bool(name and ipaddress.ip_address(name).is_loopback)
            except ValueError:
                return False

        def do_GET(self) -> None:  # noqa: N802
            if not self._trusted_host():
                self._write_response(b"Invalid Host header\n", "text/plain; charset=utf-8", 421, {"Cache-Control": "no-store"})
                return
            parsed_url = urlsplit(self.path)
            path = parsed_url.path
            query = parse_qs(parsed_url.query, keep_blank_values=True)
            extra_headers: dict[str, str] = {}
            if path == "/":
                body, content_type, code = PAGE.encode(), "text/html; charset=utf-8", 200
            elif path == "/api/status":
                body, etag, ready = store.json_document("status")
                code = 200 if ready else 503
                if not ready:
                    payload = json.loads(body)
                    payload["error"] = "The first cluster status collection has not completed"
                    body = json.dumps(payload).encode()
                    extra_headers["Retry-After"] = "1"
                else:
                    extra_headers["ETag"] = etag
                content_type = "application/json; charset=utf-8"
                extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/snapshot":
                details = query.get("detail", ["full"])
                if len(details) != 1 or details[0] not in {"full", "summary"}:
                    body, content_type, code, headers = self._json_error(
                        "detail must be full or summary", 400,
                        {"Cache-Control": "no-store"},
                    )
                    extra_headers.update(headers)
                else:
                    body, etag, ready = store.json_document(
                        "snapshot", include_nodes=details[0] == "full",
                    )
                    code = 200 if ready else 503
                    if not ready:
                        snapshot = json.loads(body)
                        snapshot["error"] = "The first cluster status collection has not completed"
                        body = json.dumps(snapshot).encode()
                        extra_headers["Retry-After"] = "1"
                    else:
                        extra_headers["ETag"] = etag
                    content_type = "application/json; charset=utf-8"
                    extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/service":
                body = json.dumps(store.service_payload()).encode()
                content_type, code = "application/json; charset=utf-8", 200
                extra_headers["Cache-Control"] = "no-store"
            elif path == "/api/v1/jobs":
                body, content_type, code, headers = self._jobs_response(query)
                extra_headers.update(headers)
            elif path == "/api/v1/sessions":
                body, content_type, code, headers = self._sessions_response()
                extra_headers.update(headers)
            elif match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/script", path):
                body, content_type, code, headers = self._job_script_response(
                    unquote(match.group(1)), unquote(match.group(2))
                )
                extra_headers.update(headers)
            elif match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/log", path):
                body, content_type, code, headers = self._job_log_response(
                    unquote(match.group(1)), unquote(match.group(2)), query
                )
                extra_headers.update(headers)
            else:
                body, content_type, code = b"Not found\n", "text/plain; charset=utf-8", 404
            if code == 200 and path in {"/api/status", "/api/v1/snapshot", "/api/v1/jobs"}:
                # Let polling clients skip unchanged data with If-None-Match.
                etag = extra_headers.get("ETag") or stable_etag(json.loads(body))
                extra_headers["ETag"] = etag
                requested = {value.strip() for value in self.headers.get("If-None-Match", "").split(",")}
                if etag in requested:
                    body, code = b"", 304
            self._write_response(body, content_type, code, extra_headers)

        def do_POST(self) -> None:  # noqa: N802
            """Handle service control and the explicitly enabled write APIs."""
            if not self._trusted_host():
                self._write_response(b"Invalid Host header\n", "text/plain; charset=utf-8", 421, {"Cache-Control": "no-store"})
                return
            path = urlsplit(self.path).path
            headers = {"Cache-Control": "no-store"}
            shutdown_requested = False
            if match := re.fullmatch(r"/api/v1/jobs/([^/]+)/([^/]+)/cancel", path):
                body, content_type, code, response_headers = self._cancel_response(
                    unquote(match.group(1)), unquote(match.group(2))
                )
            elif path == "/api/v1/commands":
                body, content_type, code, response_headers = self._command_response()
            elif path == "/api/v1/shutdown":
                body, content_type, code, response_headers = self._shutdown_response()
                shutdown_requested = code == 202
            else:
                self._write_response(b"Not found\n", "text/plain; charset=utf-8", 404, headers)
                return
            headers.update(response_headers)
            self._write_response(body, content_type, code, headers)
            if shutdown_requested:
                # ``ThreadingHTTPServer`` handles this request outside the
                # serve_forever thread, as required by BaseServer.shutdown().
                self.server.shutdown()

        def _write_response(self, body: bytes, content_type: str, code: int, headers: dict[str, str]) -> None:
            """Write one response, tolerating clients that disconnect early.

            Browsers routinely abandon in-flight refresh requests when a page
            reloads, closes, or supersedes a fetch. In that case the response
            is no longer useful, and logging a thread traceback obscures real
            collector and SSH failures.
            """
            try:
                self.send_response(code)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("X-Content-Type-Options", "nosniff")
                for name, value in headers.items():
                    self.send_header(name, value)
                self.end_headers()
                self.wfile.write(body)
            except ConnectionError:
                # The peer has gone away; there is no response left to send.
                return

        def _sessions_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Serve cached control-master state to loopback clients only."""
            headers = {"Cache-Control": "no-store"}
            try:
                client_host = str(self.client_address[0]).split("%", 1)[0]
                if not ipaddress.ip_address(client_host).is_loopback:
                    return self._json_error(
                        "SSH session inventory is available only from the local machine",
                        403,
                        headers,
                    )
            except (AttributeError, ValueError):
                return self._json_error("Could not verify the session client's address", 403, headers)
            try:
                payload = store.sessions_payload()
            except ValueError as exc:
                return self._json_error(str(exc), 500, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _shutdown_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate a loopback-only request for graceful service shutdown.

            Requiring JSON prevents ordinary cross-origin HTML forms from
            stopping the local service: an application/json browser request
            requires a CORS preflight, which this server does not approve.
            """
            headers = {"Cache-Control": "no-store"}
            try:
                client_host = str(self.client_address[0]).split("%", 1)[0]
                if not ipaddress.ip_address(client_host).is_loopback:
                    return self._json_error("Service shutdown is available only from the local machine", 403, headers)
            except (AttributeError, ValueError):
                return self._json_error("Could not verify the shutdown client's address", 403, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                content_length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json_error("Content-Length must be supplied", 411, headers)
            if not 1 <= content_length <= 1024:
                return self._json_error("request body must be between 1 and 1024 bytes", 413, headers)
            try:
                request = json.loads(self.rfile.read(content_length))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return self._json_error("request body must be valid JSON", 400, headers)
            if request != {}:
                return self._json_error("request body must be an empty JSON object", 400, headers)
            return json.dumps({"stopping": True}).encode(), "application/json; charset=utf-8", 202, headers

        def _command_response(self) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate and execute one bounded command request."""
            headers = {"Cache-Control": "no-store"}
            if store.command_service is None:
                return self._json_error("The command API is disabled; restart with --command-api", 404, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                content_length = int(self.headers.get("Content-Length", ""))
            except ValueError:
                return self._json_error("Content-Length must be supplied", 411, headers)
            if not 1 <= content_length <= 131072:
                return self._json_error("request body must be between 1 and 131072 bytes", 413, headers)
            try:
                request = json.loads(self.rfile.read(content_length))
            except (UnicodeDecodeError, json.JSONDecodeError):
                return self._json_error("request body must be valid JSON", 400, headers)
            if not isinstance(request, dict):
                return self._json_error("request body must be a JSON object", 400, headers)
            unknown = set(request) - {"machine", "command", "timeout_seconds"}
            if unknown:
                return self._json_error(f"unknown request field(s): {', '.join(sorted(unknown))}", 400, headers)
            if not isinstance(request.get("machine"), str):
                return self._json_error("machine must be a string", 400, headers)
            command_timeout = request.get("timeout_seconds", 30)
            if (
                isinstance(command_timeout, bool)
                or not isinstance(command_timeout, int)
                or not 1 <= command_timeout <= MAX_COMMAND_TIMEOUT_SECONDS
            ):
                return self._json_error(
                    f"timeout_seconds must be between 1 and {MAX_COMMAND_TIMEOUT_SECONDS}",
                    400,
                    headers,
                )
            try:
                payload = store.command_service.execute(
                    request["machine"], request.get("command"),
                    command_timeout,
                )
            except UnknownMachineError as exc:
                return self._json_error(str(exc), 404, headers)
            except SessionUnavailableError as exc:
                return self._json_error(str(exc), 409, headers)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Remote execution failed: {exc}", 502, headers)
            code = 504 if payload["timed_out"] else 502 if payload["connection_dropped"] else 200
            return json.dumps(payload).encode(), "application/json; charset=utf-8", code, headers

        def _cancel_response(self, cluster: str, job_id: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Cancel one personal job through the jobs API.

            A JSON content type is required even though the body is unused:
            browsers cannot send it cross-origin without a CORS preflight,
            which this server never approves, so web pages cannot cancel jobs.
            """
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            if self.headers.get_content_type() != "application/json":
                return self._json_error("Content-Type must be application/json", 415, headers)
            try:
                payload = store.job_service.cancel(cluster, job_id)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not cancel job {job_id} on {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _jobs_response(self, query: dict[str, list[str]]) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate query parameters and serve the versioned jobs document."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            if not store.is_ready():
                headers["Retry-After"] = "1"
                return self._json_error("The first cluster status collection has not completed", 503, headers)
            try:
                state_values = query.get("state", ["both"])
                since_values = query.get("since", [])
                if len(state_values) != 1 or len(since_values) > 1:
                    raise ValueError("state and since may each be supplied at most once")
                payload = store.job_service.query(
                    tuple(query.get("cluster", [])),
                    tuple(query.get("job_id", [])),
                    state_values[0],
                    parse_since(since_values[0]) if since_values else None,
                )
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            headers["ETag"] = stable_etag(payload)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _job_script_response(self, cluster: str, job_id: str) -> tuple[bytes, str, int, dict[str, str]]:
            """Serve the batch script of one personal job."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            try:
                payload = store.job_service.batch_script(cluster, job_id)
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except JobScriptNotFound as exc:
                return self._json_error(str(exc), 404, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not query {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        def _job_log_response(
            self,
            cluster: str,
            job_id: str,
            query: dict[str, list[str]],
        ) -> tuple[bytes, str, int, dict[str, str]]:
            """Validate and serve one explicitly requested bounded log tail."""
            headers = {"Cache-Control": "no-store"}
            if store.job_service is None:
                return self._json_error("The personal jobs API is disabled; restart with --jobs-api", 404, headers)
            try:
                stream_values = query.get("stream", ["err"])
                tail_values = query.get("tail", ["100"])
                before_values = query.get("before", ["0"])
                path_values = query.get("path", [])
                if len(stream_values) != 1 or len(tail_values) != 1 or len(before_values) != 1 or len(path_values) > 1:
                    raise ValueError("stream, tail, before, and path may each be supplied at most once")
                try:
                    tail = int(tail_values[0])
                    before = int(before_values[0])
                except ValueError as exc:
                    raise ValueError("tail and before must be integers") from exc
                payload = store.job_service.log_tail(
                    cluster, job_id, stream_values[0], tail,
                    path_values[0] if path_values else None,
                    before,
                )
            except ValueError as exc:
                return self._json_error(str(exc), 400, headers)
            except JobLogNotFound as exc:
                return self._json_error(str(exc), 404, headers)
            except (OSError, RuntimeError, subprocess.TimeoutExpired) as exc:
                return self._json_error(f"Could not query {cluster}: {exc}", 502, headers)
            return json.dumps(payload).encode(), "application/json; charset=utf-8", 200, headers

        @staticmethod
        def _json_error(message: str, code: int, headers: dict[str, str]) -> tuple[bytes, str, int, dict[str, str]]:
            """Build a consistent JSON error response tuple."""
            return json.dumps({"error": message}).encode(), "application/json; charset=utf-8", code, headers

        def log_message(self, format: str, *args: object) -> None:
            return

    return DashboardHandler


def is_loopback_host(host: str) -> bool:
    """Return whether an HTTP bind host is explicitly loopback-only."""
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def serve(
    machines: list[Machine],
    host: str,
    port: int,
    timeout: int,
    include_jobs: bool,
    refresh_seconds: int,
    open_browser: bool,
    wait_threshold_minutes: tuple[int, ...] = DEFAULT_WAIT_THRESHOLD_MINUTES,
    jobs_api_enabled: bool = False,
    command_api_enabled: bool = False,
    credential_prompt: SecretPrompt | None = None,
    skip_login: bool = False,
) -> int:
    """Start the dashboard and its collectors, optionally deferring SSH login."""
    if (jobs_api_enabled or command_api_enabled) and not is_loopback_host(host):
        raise ValueError("--jobs-api and --command-api require a loopback --host (127.0.0.1, ::1, or localhost)")
    if not skip_login:
        for machine, error in establish_interactive_sessions(machines, timeout, credential_prompt):
            print(f"Could not establish reusable SSH session for {machine.name}: {error}", file=sys.stderr)
    store = StatusStore(
        machines, timeout, include_jobs, refresh_seconds, wait_threshold_minutes,
        jobs_api_enabled, command_api_enabled,
    )
    stop = threading.Event()
    threading.Thread(target=store.run_forever, args=(stop,), name="cluster-refresh", daemon=True).start()
    threading.Thread(target=store.run_wait_probes_forever, args=(stop,), name="wait-probes", daemon=True).start()
    try:
        server_type = ThreadingHTTPServer
        try:
            if isinstance(ipaddress.ip_address(host.strip("[]")), ipaddress.IPv6Address):
                class IPv6ThreadingHTTPServer(ThreadingHTTPServer):
                    address_family = socket.AF_INET6

                server_type = IPv6ThreadingHTTPServer
        except ValueError:
            pass
        server = server_type(
            (host.strip("[]"), port), make_handler(store, public_status=not is_loopback_host(host)),
        )
    except OSError as exc:
        stop.set()
        print(f"Could not start dashboard: {exc}", file=sys.stderr)
        return 1
    address, actual_port = server.server_address[:2]
    url_host = f"[{address}]" if ":" in address else address
    url = f"http://{url_host}:{actual_port}/"
    print(
        f"Cluster Watcher dashboard: {url}\n"
        f"Availability API: {url}api/v1/snapshot\n"
        f"Personal jobs API: {url + 'api/v1/jobs' if jobs_api_enabled else 'disabled (use --jobs-api)'}\n"
        f"Remote command API: {url + 'api/v1/commands' if command_api_enabled else 'disabled (use --command-api)'}\n"
        f"Refreshing every {refresh_seconds} seconds. Press Ctrl-C to stop."
    )
    if open_browser and not webbrowser.open(url):
        print("Could not open a browser automatically; open the URL above.", file=sys.stderr)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping dashboard.")
    finally:
        stop.set()
        server.shutdown()
        server.server_close()
    return 0

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { DEFAULT_DATE_FORMAT, availabilityStateLabel, availabilityTitle, clusterWarningSeverity, clusterLabelColumnWidth, compactGpuName, gpuAvailabilityTitle, localTime, setDateFormat, progressSpec, progressView, commandAttributes, commandButtonAttributes, dependencyStatus, escapeHtml, hasFailedDependency, renderJobsApiDisabled, renderLoading, jobGroup, jobKey, jobRef, renderWelcome, metadataSameLine, openAttribute, parseDependency, relativeJobPriority, lifecycle, renderJobs, renderStatus, stateGroup, viewFreshness, waitCell } = require('../renderers');

test('Cluster Status warnings and partition/host cards are named keyboard stops', () => {
  const now = new Date().toISOString();
  const html = renderStatus({ clusters: [
    { name: 'slurm', error: 'Timed out', error_since: now, last_success_at: now,
      partitions: [{ name: 'gpu', aggregate: true }] },
    { name: 'condor', scheduler: 'condor', error: 'Disconnected', error_since: '2000-01-01T00:00:00Z',
      partitions: [{ name: 'pool' }] },
    { name: 'direct', scheduler: 'direct', direct_members: [{ name: 'host"<&' }] },
  ] });
  for (const severity of ['recent', 'stale']) {
    assert.match(html, new RegExp(`<span class="cluster-warning cluster-warning-${severity} fast-hover" tabindex="0" role="img" aria-label="[^\"]+" data-fast-tooltip=`));
  }
  for (const label of ['gpu (aggregate) partition', 'pool partition', 'host&quot;&lt;&amp; host']) {
    assert.ok(html.includes(`tabindex="0" aria-label="${label}"`), label);
  }
  const cards = html.match(/<article\b[^>]+>/g);
  assert.equal(cards.length, 3);
  for (const card of cards) {
    assert.match(card, /tabindex="0"/);
    assert.doesNotMatch(card, /role="button"|data-command=/);
  }
  assert.match(html, /\.partition-card:focus-visible,\.cluster-warning:focus-visible\{outline:2px solid var\(--vscode-focusBorder,#007fd4\)/);
});

test('first-collection loading views place service controls in the Cluster Status footer', () => {
  const jobs = renderLoading('My Jobs');
  assert.match(jobs, /role="status">Cluster Watcher is running\. Loading jobs/);
  assert.doesNotMatch(jobs, /class="service-summary"|class="error"/);

  const status = renderLoading('Cluster Status', {}, false, { service: {
    state: 'attached', url: 'http://127.0.0.1:8080/', pid: 42,
    recentLines: [{ stream: 'stderr', text: 'startup diagnostic' }],
  } });
  assert.match(status, /role="status">Cluster Watcher is running\. Loading cluster status…<\/p><div class="service-summary">.*?http:\/\/127\.0\.0\.1:8080\/.*?<\/div><div class="cluster-footer-links"><button class="view-sessions" type="button" data-open-sessions>view sessions<\/button><span class="footer-divider" aria-hidden="true">\|<\/span><button class="configure-clusters"/s);
  assert.match(status, /data-command="clusterWatcher\.stopService"/);
  assert.doesNotMatch(status, /class="error"/);
  assert.doesNotMatch(status, /Recent backend output|startup diagnostic/);

  const connecting = renderLoading('Cluster Status', {}, true);
  assert.match(connecting, /Connecting to the local Cluster Watcher service/);
  assert.doesNotMatch(connecting, /is running/);
});
const { launchabilityStrip, waitColorIndex, waitEstimate } = require('../launchability');

test('sidebar green indicators match the screenshot palette', () => {
  const html = renderStatus({ clusters: [] });
  assert.match(html, /:root\{--cluster-watcher-green:#16a34a\}/);
  for (const selector of ['.available', '.completed', '.service-toggle.on', '.dependency-icon.satisfied']) {
    assert.ok(html.includes(`${selector}{background:var(--cluster-watcher-green)}`)
      || html.includes(`${selector}{color:var(--cluster-watcher-green)}`), selector);
  }
  assert.doesNotMatch(html, /var\(--vscode-testing-iconPassed\)/);
});

test('jobs retain terminal state grouping and lifecycle visibility', () => {
  const jobs = [
    {
      job_id: '3', name: 'finished', cluster: 'cluster_1', partition: 'apu', state: 'COMPLETED',
      node_count: 1, gpus: 1, cpus: 48, elapsed_seconds: 60,
      submit_at: '2026-09-30T14:00:00Z', start_at: '2026-09-30T14:05:00Z', end_at: '2026-09-30T14:06:00Z',
    },
    {
      job_id: '1', name: 'active', cluster: 'cluster_0', partition: 'gpu-h100', state: 'RUNNING',
      node_count: 1, gpus: 1, cpus: 10, elapsed_seconds: 60, time_limit_seconds: 3600,
      submit_at: '2026-09-30T15:00:00Z', start_at: '2026-09-30T15:01:00Z', end_at: null,
    },
  ];

  const html = renderJobs({ generated_at: '2026-09-30T15:02:00Z', jobs, archived_jobs: [jobs[0]] });

  assert.ok(html.indexOf('Running (1)') < html.indexOf('Completed (1)'));
  assert.doesNotMatch(html, /### RUNNING ###/);
  assert.match(html, /<details class="job-group" data-disclosure-key="group:active:RUNNING" open><summary>Running \(1\)<\/summary>/);
  assert.match(html, /<details class="card" data-disclosure-key=/);
  assert.match(html, /class="card-summary-progress"/);
  assert.match(html, /<div class="time-row"><dt>Limit<\/dt><dd>/);
  assert.doesNotMatch(html, /<body><h2>My Jobs<\/h2>/);
  assert.match(html, /api\.postMessage\(\{ type: 'disclosure'/);
  assert.match(html, /title="Archive job" aria-label="Archive job"><svg class="action-icon"/);
  assert.match(html, />Restore<\/a>/);
  assert.match(html, />\.err<\/button>/);
  assert.match(html, />\.out<\/button>/);
  assert.match(html, /Submitted/);
  assert.match(html, /Launched/);
  assert.match(html, /Ended/);
  assert.equal(lifecycle(jobs[1], 'ended'), '—');
  assert.notEqual(lifecycle(jobs[0], 'ended'), 'Unavailable');
  assert.equal(stateGroup('OUT_OF_MEMORY'), 'FAILED_EARLY');
  assert.equal(stateGroup('TIMEOUT'), 'FAILED_TIMEOUT');
  assert.match(jobKey(jobs[0]), /cluster_1/);
});

test('a disconnected job shows a small warning and no stale End action', () => {
  const job = { cluster: 'alpha', job_id: '7', name: 'training', state: 'RUNNING',
    refresh_error: 'SSH timed out', last_success_at: '2026-11-13T10:00:00Z' };
  const html = renderJobs({ jobs: [job], archived_jobs: [job] });
  const activeCard = html.match(/data-job-ref="alpha\/7"[^>]*>.*?<\/details>/s)[0];
  assert.match(activeCard, /class="job-connection-warning fast-hover"[^>]*>⚠<\/span>/);
  assert.match(activeCard, /Cluster connection issue\.\nLatest update:/);
  assert.doesNotMatch(activeCard, /clusterWatcher\.cancelJob/);
  assert.doesNotMatch(activeCard, /data-progress=/);
  const archiveCard = html.slice(html.indexOf('group:archive'));
  assert.doesNotMatch(archiveCard, /job-connection-warning/);
});

test('dependency waits appear in Depending between Pending and failed dependencies', () => {
  const jobs = [
    { job_id: 'ready', cluster: 'c', state: 'PENDING', reason: 'Priority' },
    { job_id: 'held', cluster: 'c', state: 'PENDING', dependency: 'afterok:11(unfulfilled)', expected_start_at: '2026-10-01T11:00:00Z' },
    { job_id: 'failed', cluster: 'c', state: 'PENDING', reason: 'DependencyNeverSatisfied', dependency: 'afterok:12(failed)' },
  ];
  const html = renderJobs({ jobs });
  assert.equal(jobGroup(jobs[0]), 'PENDING');
  assert.equal(jobGroup(jobs[1]), 'DEPENDING');
  assert.equal(jobGroup(jobs[2]), 'FAILED_DEPENDENCY');
  assert.ok(html.indexOf('Pending (1)') < html.indexOf('Depending (1)'));
  assert.ok(html.indexOf('Depending (1)') < html.indexOf('Failed Dependency (1)'));
  assert.match(html, /group:active:DEPENDING" open/);
  const held = html.match(/data-job-ref="c\/held"[^>]*>.*?<\/details>/s)[0];
  assert.doesNotMatch(held, /<dt>Launched<\/dt>/);
  assert.doesNotMatch(held, /data-progress=/);
});

test('all held jobs have a section and a yellow cluster bar segment after Depending', () => {
  const jobs = [
    { job_id: 'ready', cluster: 'c', state: 'PENDING', reason: 'Priority' },
    { job_id: 'dependency', cluster: 'c', state: 'PENDING', dependency: 'afterok:9' },
    { job_id: 'user', cluster: 'c', state: 'PENDING', reason: 'JobHeldUser', dependency: 'afterok:9' },
    { job_id: 'admin', cluster: 'c', state: 'PENDING', reason: 'JobHeldAdmin' },
    { job_id: 'system', cluster: 'c', state: 'REQUEUE_HOLD', reason: 'Requeued' },
    { job_id: 'condor', cluster: 'c', state: 'HELD', scheduler: 'condor', reason: 'Missing input', hold_reason_code: 13 },
    { job_id: 'done', cluster: 'c', state: 'COMPLETED' },
  ];
  for (const held of jobs.slice(2, 6)) assert.equal(jobGroup(held), 'HELD');
  const html = renderJobs({ jobs });
  assert.ok(html.indexOf('Depending (1)') < html.indexOf('Held Jobs (4)'));
  assert.ok(html.indexOf('Held Jobs (4)') < html.indexOf('Completed (1)'));
  const heldCard = html.match(/data-job-ref="c\/admin"[^>]*>.*?<\/details>/s)[0];
  assert.match(heldCard, /held<\/span>/);
  assert.doesNotMatch(heldCard, /no estimate available|data-progress=/);

  const status = renderStatus({ clusters: [{ name: 'c', reachable: true,
    user_jobs: { running: 1, pending: 1, depending: 1, held: 4, failed_dependency: 1 }, partitions: [] }] });
  const segments = [...status.matchAll(/class="cluster-job-(running|pending|depending|held|failed-dependency)" style=/g)]
    .map((match) => match[1]);
  assert.deepEqual(segments, ['failed-dependency', 'held', 'depending', 'pending', 'running']);
  assert.match(status, /class="cluster-job-held"[^>]*data-command="clusterWatcher\.showJobsGroup" data-args="\[&quot;HELD&quot;,&quot;c&quot;\]"/);
  assert.match(status, /\.cluster-job-held\{display:block;height:100%;background:#eab308\}/);
});

test('finished and failed cards expose one Archive icon before summary progress', () => {
  const cases = [
    ['running', 'RUNNING', {}, false],
    ['pending', 'PENDING', {}, false],
    ['dependency', 'PENDING', { reason: 'DependencyNeverSatisfied' }, true],
    ['completed', 'COMPLETED', {}, true],
    ['failed-early', 'FAILED', {}, true],
    ['failed-timeout', 'TIMEOUT', {}, true],
    ['cancelled', 'CANCELLED', {}, true],
    ['other', 'UNKNOWN', {}, true],
  ];
  const jobs = cases.map(([id, state, extra]) => ({ job_id: id, name: id, cluster: 'cluster_0', state, ...extra }));
  const archived = { job_id: 'archived', name: 'archived', cluster: 'cluster_0', state: 'COMPLETED' };
  const html = renderJobs({ jobs, archived_jobs: [archived] });
  const cardFor = (id) => html.match(new RegExp(`<details class="card"[^>]*data-job-ref="cluster_0/${id}"[^>]*>.*?</details>`, 's'))[0];

  for (const [id, , , quickArchive] of cases) {
    const card = cardFor(id);
    const summary = card.match(/<summary>.*?<\/summary>/s)[0];
    const actions = card.match(/<div class="actions">.*?<\/div>/s)[0];
    assert.equal((card.match(/data-command="clusterWatcher\.archiveJob"/g) || []).length, 1, id);
    if (quickArchive) {
      assert.match(summary, /<span class="card-summary-progress"><a class="button compact-action archive-action summary-archive-action"[^>]*data-command="clusterWatcher\.archiveJob"[^>]*>.*?<\/a><span class="(?:job-progress|muted progress-message)"/s, id);
      assert.doesNotMatch(actions, /clusterWatcher\.archiveJob/, id);
    } else {
      assert.doesNotMatch(summary, /clusterWatcher\.archiveJob/, id);
      assert.match(actions, /clusterWatcher\.archiveJob/, id);
    }
  }

  const archivedCard = cardFor('archived');
  assert.doesNotMatch(archivedCard.match(/<summary>.*?<\/summary>/s)[0], /clusterWatcher\.(?:archiveJob|restoreJob)/);
  assert.match(archivedCard.match(/<div class="actions">.*?<\/div>/s)[0], /clusterWatcher\.restoreJob/);
  assert.match(html, /\.card-summary-progress>\.summary-archive-action\{[^}]*flex:0 0 auto/);
  assert.match(html, /event\.preventDefault\(\);\s+if \(button\.closest\('summary'\)\) event\.stopPropagation\(\)/);
});

test('status shows every partition detail compactly without a card disclosure', () => {
  const partition = {
    name: 'gpu-h100', rank: 1, aggregate: false,
    cpus: { total: 128 },
    gpus: {
      total: 8, allocated: 4, idle: 4, schedulable_idle: 2, unavailable_idle: 2,
      models: [{ name: 'NVIDIA H100 NVL', vram_gb: 80, fp16_bf16_tensor_tflops: 989 }],
    },
    node_states: { IDLE: 2, MIXED: 0, ALLOCATED: 3, RESERVED: 1, DOWN: 1 },
    nodes: [
      { state: 'IDLE', gpus: { total: 1, allocated: 0, idle: 1, schedulable_idle: 1 } },
      { state: 'IDLE', gpus: { total: 1, allocated: 0, idle: 1, schedulable_idle: 1 } },
      { state: 'ALLOCATED', gpus: { total: 1, allocated: 1, idle: 0, schedulable_idle: 0 } },
      { state: 'ALLOCATED', gpus: { total: 1, allocated: 1, idle: 0, schedulable_idle: 0 } },
      { state: 'ALLOCATED', gpus: { total: 2, allocated: 2, idle: 0, schedulable_idle: 0 } },
      { state: 'RESERVED', gpus: { total: 1, allocated: 0, idle: 1, schedulable_idle: 0 } },
      { state: 'DOWN', gpus: { total: 1, allocated: 0, idle: 1, schedulable_idle: 0 } },
    ],
    wait_estimates: [
      { gpus: 1, estimated_wait_seconds: 300, error: null },
      { gpus: 2, estimated_wait_seconds: null, error: 'Access/permission denied' },
    ],
  };

  const html = renderStatus({
    generated_at: '2026-09-30T15:02:00Z',
    wait_threshold_minutes: [5, 30, 60, 120],
    clusters: [{ name: 'cluster_0', host: 'login-02.example', reachable: true, user_jobs: { running: 3, pending: 1 }, partitions: [partition] }],
  });

  const card = html.match(/<article class="card partition-card" data-partition="gpu-h100"[^>]* style="--availability-count-width:9ch">.*?<\/article>/s)[0];
  assert.match(card, /<div class="card-summary-title partition-title"><span class="name">gpu-h100<\/span><span class="cluster-job-track"/);
  assert.match(card, /class="launch-block launch-wait-1"/);
  assert.match(card, /class="launch-block launch-blocked"[^>]*>×<\/span>/);
  assert.equal((card.match(/class="launch-shape"/g) || []).length, 7);
  assert.match(card, /<span class="gpu-model" data-fast-tooltip="NVIDIA H100 NVL" aria-label="NVIDIA H100 NVL">H100<\/span> · <span class="vram-spec" data-fast-tooltip="VRAM: 80 GB" aria-label="VRAM: 80 GB">80 GB<\/span> · 989 TFLOPS\/s · <span class="thread-spec" data-fast-tooltip="CPU threads: 128 threads" aria-label="CPU threads: 128 threads">128 threads<\/span>/);
  assert.doesNotMatch(card, /partition-availability-label/);
  assert.match(card, /class="availability-count" aria-label="8 GPUs"/);

  assert.match(card, /class="availability-count" aria-label="7 nodes"/);
  assert.doesNotMatch(card, /<details|<summary|data-disclosure-key|wait-chart|wait-figure|<svg/);
  assert.match(html, /\.partition-specs\{[^}]*white-space:normal;overflow-wrap:anywhere/);
  assert.match(html, /\.partition-title\{[^}]*flex-wrap:wrap/);
  assert.match(html, /\.partition-title>\.name\{[^}]*margin-right:auto/);
  assert.match(html, /\.partition-waits>\.launchability\{margin-left:0;flex-wrap:wrap/);
  assert.match(html, /\.availability-cell\{display:flex;align-items:center;gap:2px;white-space:nowrap\}/);
  assert.match(html, /\.partition-availability\{[^}]*gap:0/);
  assert.match(html, /\.partition-availability>\.availability-cell\{display:grid;grid-template-columns:minmax\(0,1fr\) minmax\(0,max-content\);column-gap:4px;flex:1 1 auto;min-width:0\}/);
  assert.match(html, /\.partition-availability \.availability-cell>\.availability\{width:100%;min-width:0\}/);
  assert.match(html, /\.partition-card\{padding:5px;container-type:inline-size\}/);
  assert.match(html, /\.partition-availability \.availability-count,\.fair-share-title\{[^}]*width:min\(var\(--availability-count-width,14ch\),60cqw\)[^}]*white-space:normal;overflow-wrap:anywhere/);
  assert.match(html, /\.availability-count\{font-variant-numeric:tabular-nums;white-space:nowrap\}/);
  assert.match(card, /aria-label="8 GPUs" title="8 GPUs">8 GPUs<\/span>/);
  assert.match(card, /aria-label="7 nodes" title="7 nodes">7 nodes<\/span>/);
  assert.ok(html.indexOf('class="unavailable"') < html.indexOf('class="available"'));
  assert.match(html, /data-availability="2 idle, 4 allocated, 1 reserved, 1 down"/);
  assert.match(html, /data-fast-tooltip="4 allocated, 1 reserved, 1 down"/);
  assert.match(html, /data-availability="2 idle, 3 full, 1 reserved, 1 down"/);
  assert.match(html, /data-fast-tooltip="3 allocated, 1 reserved, 1 down"/);
  assert.match(html, /const FAST_HOVER_DELAY_MS = 100/);
  assert.match(html, /document\.addEventListener\('mouseover'/);
  assert.match(html, /attributeFilter: \['title'\]/);
  assert.doesNotMatch(html, /0 mixed/);
  assert.doesNotMatch(html, /<table/);
  assert.match(html, /<details class="cluster-group" data-disclosure-key="cluster:cluster_0" open><summary><span class="cluster-disclosure" aria-hidden="true"><\/span><span class="cluster-summary"><span class="cluster-summary-main cluster-summary-with-bar"><span class="cluster-summary-name" title="cluster_0">cluster_0<\/span><span class="cluster-job-track" role="group" aria-label="3 running, 1 pending, 0 depending, 0 failed dependency"/);
  assert.match(html, /class="cluster-job-running" style="width:75%"/);
  assert.match(html, /class="cluster-job-pending" style="width:25%"/);
  assert.match(html, /class="cluster-job-running"[^>]*data-command="clusterWatcher\.showJobsGroup" data-args="\[&quot;RUNNING&quot;,&quot;cluster_0&quot;\]"/);
  assert.match(html, /class="cluster-job-pending"[^>]*data-command="clusterWatcher\.showJobsGroup" data-args="\[&quot;PENDING&quot;,&quot;cluster_0&quot;\]"/);
  assert.doesNotMatch(html, /data-args="\[&quot;DEPENDING&quot;,&quot;cluster_0&quot;\]"/);
  assert.match(html, /data-fast-tooltip="3 running jobs\nGPU-hours unavailable"/);
  assert.match(html, /data-fast-tooltip="1 pending job\nGPU-hours unavailable"/);
  assert.doesNotMatch(html, /data-fast-tooltip="[^"]*(?:cluster_0|Click to view)/);
  assert.doesNotMatch(html.match(/<summary>(.*?)<\/summary>/s)[1], /class="cluster-job-track"[^>]*data-fast-tooltip=/);
  assert.doesNotMatch(html, /class="cluster-login-host"|login-02\.example/);
  assert.match(html, /\.progress-fill\.running\{background:#2563eb\}/);
  assert.match(html, /\.progress-fill\.failed,\.progress-fill\.cancelled\{background:#60a5fa\}/);
  assert.match(html, /\.cluster-job-pending\{background:var\(--vscode-editorError-foreground\)\}/);
  assert.match(html, /\.cluster-job-depending\{display:block;height:100%;background:#6b1026\}/);
  assert.match(html, /\.cluster-job-running\{background:#2563eb\}\.cluster-job-pending\{background:#dc2626\}/);
  assert.match(html, /\.cluster-job-track\{[^}]*height:6px/);
  assert.match(html, /\.cluster-job-track>button:hover,\.cluster-job-track>button:focus-visible\{box-shadow:inset 0 0 0 1px #fff\}/);
  assert.doesNotMatch(html, /\.cluster-group(?:\[open\])?>summary::before/);
  assert.match(html, /\.cluster-summary\{[^}]*display:inline-flex;flex-direction:column/);
  assert.match(html, /<dialog class="sessions-dialog" aria-labelledby="sessions-dialog-title">/);
  assert.match(html, /class="sessions-dialog-text" tabindex="0">No SSH sessions are available\./);
  assert.match(html, /class="sessions-dialog-header"><button class="sessions-dialog-close" type="button" data-close-sessions aria-label="Close SSH Sessions">×<\/button><h2/);
  assert.doesNotMatch(html, /data-copy-sessions|sessions-dialog-actions|>Close<\/button>/);
  assert.match(html, /\.sessions-dialog-text\{[^}]*user-select:text/);
  assert.match(html, /sessionsDialog\.showModal\(\)/);
  assert.match(html, /sessionsOpen: open/);
  assert.doesNotMatch(html, /copySessions/);
  assert.ok(html.lastIndexOf('class="configure-clusters"') > html.lastIndexOf('class="cluster-group"'));
  assert.match(html, /<div class="service-summary">.*?<\/div><div class="cluster-footer-links"><button class="view-sessions" type="button" data-open-sessions>view sessions<\/button><span class="footer-divider" aria-hidden="true">\|<\/span><button class="configure-clusters"/s);
  assert.match(html, /\.cluster-group\+\.cluster-group\{border-top:1px solid color-mix\(in srgb,var\(--vscode-foreground\) 35%,transparent\);padding-top:4px\}/);
  assert.match(html, /<button class="configure-clusters" data-scroll-anchor="configure-clusters" type="button" data-command="clusterWatcher\.editConfig" data-args="\[\]">configure clusters<\/button><\/div>/);
  assert.match(html, /\.cluster-footer-links\{display:flex;align-items:center;gap:3px;margin:4px 0 0;white-space:nowrap/);
  assert.match(html, /const statusAnchor = document\.querySelector\('\[data-scroll-anchor="configure-clusters"\]'\)/);
  assert.doesNotMatch(html, /## cluster_0 ##/);
  assert.doesNotMatch(html, /<body><h2>Cluster Status<\/h2>/);
  assert.equal(waitCell(partition, 1), '5m');
  assert.equal(waitCell(partition, 2), 'DENY');
  assert.equal(waitCell(partition, 16), '—');
});

test('cluster job ratio remains empty when no jobs are running or pending', () => {
  const html = renderStatus({ clusters: [
    { name: 'idle', reachable: true, user_jobs: { running: 0, pending: 0 }, partitions: [] },
  ] });
  const track = html.match(/<span class="cluster-job-track"[^>]*>.*?<\/span>/s)[0];
  assert.match(track, /aria-label="No jobs running nor queued" data-fast-tooltip="No jobs running nor queued"/);
  assert.doesNotMatch(track, /cluster-job-(?:running|pending|depending)/);
});

test('narrow Cluster Status headings reserve space for short cluster names', () => {
  const names = ['inf', 'viper', 'dais', 'raven', 'lst'];
  const html = renderStatus({ clusters: names.map(name => ({
    name, reachable: true, user_jobs: { running: 1, pending: 2 }, partitions: [],
  })) });
  for (const name of names) {
    assert.match(html, new RegExp(`<span class="cluster-summary-name" title="${name}">${name}</span><span class="cluster-job-track"`));
  }
  assert.match(html, /\.cluster-summary-with-bar\{display:grid;grid-template-columns:minmax\(0,var\(--cluster-label-column,46px\)\) minmax\(40px,1fr\);column-gap:7px\}/);
  assert.match(html, /\.cluster-summary-with-warning\{grid-template-columns:minmax\(0,var\(--cluster-label-column,46px\)\) minmax\(40px,1fr\) 13px\}/);
  assert.match(html, /\.cluster-summary-name\{[^}]*text-overflow:ellipsis/);
  assert.match(html, /window\.addEventListener\('resize', alignClusterJobBars\)/);
});

test('cluster bars share the widest name column and use the remaining width', () => {
  assert.equal(clusterLabelColumnWidth([21, 39, 30], 220), 39);
  assert.equal(clusterLabelColumnWidth([21, 39, 30], 400), 39);
  assert.equal(clusterLabelColumnWidth([21, 210, 30], 180), 133);
  assert.equal(clusterLabelColumnWidth([21, 210, 30], 180, true), 113);
  assert.equal(clusterLabelColumnWidth([], 220), 0);
  const html = renderStatus({ clusters: [
    { name: 'inf', reachable: true, user_jobs: { running: 1 }, partitions: [] },
    { name: 'viper', reachable: true, user_jobs: { pending: 1 }, partitions: [] },
  ] });
  assert.match(html, /grid-template-columns:minmax\(0,var\(--cluster-label-column,46px\)\) minmax\(40px,1fr\);column-gap:7px/);
  assert.match(html, /const hasWarning = Boolean\(document\.querySelector\('\.cluster-summary-with-warning'\)\)/);
  assert.match(html, /document\.documentElement\.style\.setProperty\('--cluster-label-column', width \+ 'px'\)/);
});

test('small cluster job segments remain visible and job cards fit responsive columns', () => {
  const status = renderStatus({ clusters: [{ name: 'inf', reachable: true,
    user_jobs: { running: 1, pending: 99 }, partitions: [] }] });
  assert.match(status, /class="cluster-job-running" style="width:1%"/);
  assert.match(status, /\.cluster-job-track>button\{[^}]*min-width:5px/);

  const jobs = renderJobs({ jobs: [
    { cluster: 'inf', job_id: '1', name: 'first', state: 'RUNNING' },
    { cluster: 'inf', job_id: '2', name: 'second', state: 'RUNNING' },
    { cluster: 'other', job_id: '3', name: 'third', state: 'RUNNING' },
  ] });
  assert.match(jobs, /\.job-card-grid,\.partition-card-grid\{display:grid;grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,230px\),1fr\)\)/);
  assert.match(jobs, /<summary>Running \(3\)<\/summary><div class="job-card-grid"><details class="card"/);
  assert.match(jobs, /const clusterCards = \[\.\.\.target\.querySelectorAll\('details\.card\[data-job-ref\]'\)\]\s+\.filter\(\(card\) => card\.dataset\.jobRef\.startsWith\(cluster \+ '\/'\)/);
  assert.match(jobs, /clusterCards\.forEach\(\(card\) => card\.classList\.add\('flash'\)\)/);
});

test('all cluster job colors share full-track geometry without native button painting', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', reachable: true, partitions: [],
    user_jobs: { running: 1, pending: 1, depending: 1, held: 1, failed_dependency: 1 } }] });
  for (const state of ['running', 'pending', 'depending', 'held', 'failed-dependency']) {
    assert.match(html, new RegExp(`<button class="cluster-job-${state}"`));
  }
  const geometry = /\.cluster-job-track>button\{([^}]+)\}/.exec(html)[1];
  assert.match(geometry, /appearance:none/);
  assert.match(geometry, /align-self:stretch/);
  assert.match(geometry, /height:auto/);
  assert.match(geometry, /border-radius:0/);
});

test('Condor pool cards show negotiator share and omit Slurm-only script actions', () => {
  const partition = {
    name: 'pool', available: true, rank: 1,
    cpus: { total: 128 }, gpus: { total: 8, allocated: 5, idle: 3, schedulable_idle: 3, models: [] },
    node_states: { mixed: 1 }, wait_estimates: [{ gpus: 1, error_kind: 'unavailable', error: 'HTCondor has no generic start-time estimate' }],
  };
  const status = renderStatus({ clusters: [{
    name: 'saar', scheduler: 'condor', reachable: true, partitions: [partition],
    condor_priority: [{ submitter: 'cameronb@submit', pool_share: 0.25, effective_priority: 2.5 }],
  }] });
  assert.match(status, /Pool share 25\.0% · Effective priority 2\.5/);
  assert.doesNotMatch(status, /FairShare:<\/span>/);

  const jobs = renderJobs({ jobs: [{
    cluster: 'saar', scheduler: 'condor', job_id: '42.0', name: 'train', state: 'RUNNING',
    partition: 'pool', node_count: 1, gpus: 1, cpus: 2,
  }] });
  assert.match(jobs, /42\.0/);
  assert.doesNotMatch(jobs, /clusterWatcher\.openScript/);
  assert.match(jobs, /clusterWatcher\.openLog/);
});

test('direct SSH hosts and jobs appear without scheduler capacity or cancellation controls', () => {
  const status = renderStatus({ clusters: [{
    name: 'lab', scheduler: 'direct', reachable: true,
    direct_members: [{ name: 'gpu-a.example', running: 2,
      hardware: { gpu_count: 1, gpu_model: 'RTX 4090', cpu_threads: 28,
        gpu_profile: { name: 'NVIDIA GeForce RTX 4090', vram_gb: 24, fp16_bf16_tensor_tflops: 165.2 } } },
    { name: 'gpu-b.example', running: 0 }],
    user_jobs: { running: 2 }, partitions: [],
  }] });
  assert.match(status, /gpu-a\.example/);
  assert.match(status, /gpu-b\.example/);
  assert.match(status, /RTX 4090.*24 GB.*165\.2 TFLOPS\/s.*28 threads/);
  assert.match(status, /Direct SSH · fair share not applicable/);
  assert.match(status, /class="direct-unknown" style="width:100%"/);
  assert.match(status, />1 GPUs<\/span>/);
  assert.doesNotMatch(status, /0\/1 GPUs free/);
  assert.equal((status.match(/class="card partition-card direct-member-card"/g) || []).length, 2);

  const jobs = renderJobs({ jobs: [{
    cluster: 'lab', scheduler: 'direct', job_id: '123', name: 'training',
    state: 'RUNNING', partition: 'gpu-a.example', node_count: 1,
    gpus: 1, cpus: 4, script_available: true,
    log_paths_available: { out: true, err: true },
  }] });
  assert.match(jobs, /training/);
  assert.match(jobs, /clusterWatcher\.openLog/);
  assert.match(jobs, /clusterWatcher\.openScript/);
  assert.doesNotMatch(jobs, /clusterWatcher\.cancelJob/);
});

test('Condor model cards show current GPU fit and submit-file actions', () => {
  const partition = {
    name: 'pool: H200', cpus: { total: 128 },
    gpus: { total: 8, allocated: 8, idle: 0, schedulable_idle: 0,
      models: [{ name: 'NVIDIA H200 NVL', vram_gb: 141, fp16_bf16_tensor_tflops: 835.5 }] },
    wait_estimates: [
      { gpus: 1, capacity_state: 'busy', error_kind: 'capacity', error: 'No host currently advertises this many free GPUs; wait is unknown' },
      { gpus: 16, capacity_state: 'multi_node', error_kind: 'capacity', error: 'No single host has this many GPUs; a multi-node workflow is required' },
    ],
  };
  const status = renderStatus({ clusters: [{ name: 'lst', scheduler: 'condor', reachable: true,
    partitions: [partition], condor_priority: [{ submitter: 'poweruser.cameronb@coli', pool_share: 0.135, effective_priority: 5 }] }] });
  assert.match(status, /data-partition="pool: H200"/);
  assert.match(status, /Pool share 13\.5%/);
  assert.match(status, /Current single-host GPU capacity/);
  assert.match(status, /multi-node workflow is required/);
  assert.equal(waitCell(partition, 1), 'BUSY');
  assert.equal(waitCell(partition, 16), 'MULTI');
  const jobs = renderJobs({ jobs: [{ cluster: 'lst', scheduler: 'condor', job_id: '42.0', state: 'RUNNING',
    script_available: true, log_paths_available: { out: true, err: false } }] });
  assert.match(jobs, /Open current HTCondor submit file/);
  assert.match(jobs, /clusterWatcher\.openScript/);
  assert.match(jobs, />\.out<\/button>/);
  assert.doesNotMatch(jobs, />\.err<\/button>/);
});

test('early cluster overview keeps clickable job segments while details load', () => {
  const html = renderStatus({ overview_only: true, clusters: [{
    name: 'alpha', reachable: true, user_jobs: { running: 2, pending: 1, depending: 1 }, partitions: [],
  }] }, { 'cluster:alpha': false });

  assert.match(html, /<details class="cluster-group" data-disclosure-key="cluster:alpha"><summary>/);
  assert.match(html, /aria-label="2 running, 1 pending, 1 depending, 0 failed dependency"/);
  for (const group of ['RUNNING', 'PENDING', 'DEPENDING']) {
    assert.match(html, new RegExp(`data-args="\\[&quot;${group}&quot;,&quot;alpha&quot;\\]"`));
  }
  assert.match(html, /Loading cluster details…/);
  assert.doesNotMatch(html, /<article class="card partition-card"/);
});

test('cluster ratio puts failed dependencies in a clickable light gray leftmost segment', () => {
  const html = renderStatus({ clusters: [
    { name: 'busy', reachable: true, user_jobs: {
      running: 2, pending: 1, depending: 1, failed_dependency: 1,
    }, partitions: [] },
  ] });
  assert.match(html, /aria-label="2 running, 1 pending, 1 depending, 1 failed dependency"/);
  assert.match(html, /class="cluster-job-running" style="width:40%"/);
  assert.match(html, /class="cluster-job-pending" style="width:20%"/);
  assert.match(html, /class="cluster-job-depending" style="width:20%"/);
  assert.match(html, /class="cluster-job-failed-dependency" style="width:20%"/);
  assert.ok(html.indexOf('class="cluster-job-depending" style=')
    > html.indexOf('class="cluster-job-failed-dependency" style='));
  assert.match(html, /class="cluster-job-depending"[^>]*data-command="clusterWatcher\.showJobsGroup" data-args="\[&quot;DEPENDING&quot;,&quot;busy&quot;\]"/);
  assert.match(html, /class="cluster-job-failed-dependency"[^>]*data-command="clusterWatcher\.showJobsGroup" data-args="\[&quot;FAILED_DEPENDENCY&quot;,&quot;busy&quot;\]"/);
  assert.match(html, /data-fast-tooltip="1 depending job\nGPU-hours unavailable"/);
  assert.match(html, /data-fast-tooltip="1 failed dependency job\nDependencies cannot be satisfied"/);
  assert.match(html, /\.cluster-job-failed-dependency\{display:block;height:100%;background:#c4c4c4\}/);
  assert.match(html, /const target = \[\.\.\.document\.querySelectorAll\('details\.job-group\[data-disclosure-key\]'\)\]/);
  assert.match(html, /if \(!target\.open\) \{ target\.open = true; remember\(target\); \}/);
  assert.match(html, /clusterCards\[0\]\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\)/);
});

test('cluster ratio hover estimates remaining and requested GPU hours', () => {
  const html = renderStatus({ clusters: [{
    name: 'c', reachable: true, partitions: [],
    user_jobs: { running: 2, pending: 1, depending: 1 },
    user_gpu_hours: { running: 7.5, pending: 8, depending: 2 },
  }] });
  assert.match(html, /data-fast-tooltip="2 running jobs\n7\.5 GPU-hours remaining"/);
  assert.match(html, /data-fast-tooltip="1 pending job\n8 GPU-hours requested"/);
  assert.match(html, /data-fast-tooltip="1 depending job\n2 GPU-hours requested"/);
});

test('expanded job shows total GPUs, model breakdown, and partition navigation', () => {
  const html = renderJobs({ jobs: [{
    job_id: '42', name: 'train', cluster: 'inf', partition: 'gpu-all', state: 'RUNNING',
    node_count: 2, gpus: 2, gpu_total: 4, cpus: 24,
    gpu_models: [{ name: 'A100', count: 2 }, { name: 'H100', count: 2 }],
  }] });
  const meta = html.match(/<div class="muted card-meta">.*?<\/div>/s)[0];
  assert.match(meta, /data-command="clusterWatcher\.showCluster" data-args="\[&quot;inf&quot;\]"/);
  assert.match(meta, /data-command="clusterWatcher\.showPartition" data-args="\[&quot;inf&quot;,&quot;gpu-all&quot;\]"/);
  assert.match(meta, /data-fast-tooltip="A100: 2\nH100: 2"[^>]*>4 GPU<\/span>/);
  assert.doesNotMatch(meta, /class="job-gpu-count"[^>]*title=/);
  const one = renderJobs({ jobs: [{ job_id: '43', cluster: 'inf', partition: 'gpu-h100',
    state: 'RUNNING', node_count: 2, gpus: 1, gpu_total: 2,
    gpu_models: [{ name: 'H100', count: 2 }] }] });
  assert.match(one, /data-fast-tooltip="H100"[^>]*>2 GPU<\/span>/);
  assert.match(html, /event\.data\?\.type === 'jumpPartition'/);
  assert.match(html, /if \(!partition\) \{ group\.scrollIntoView\(\{ behavior: 'smooth', block: 'start' \}\); return; \}/);
  const status = renderStatus({ clusters: [{ name: 'inf', reachable: true,
    partitions: [{ name: 'gpu-all', gpus: { total: 4 } }] }] });
  assert.match(status, /data-partition="gpu-all"/);
});

test('APU jobs show APU counts and the configured model', () => {
  const html = renderJobs({ jobs: [{
    job_id: '42', cluster: 'viper', partition: 'apu', state: 'RUNNING',
    node_count: 2, gpus: 2, gpu_total: 4, accelerator_type: 'apu',
    gpu_models: [{ name: 'AMD Instinct MI300A', count: 4 }],
  }] });
  assert.match(html, /data-fast-tooltip="AMD Instinct MI300A"[^>]*>4 APU<\/span>/);
  const unknown = renderJobs({ jobs: [{ job_id: '43', cluster: 'viper', state: 'RUNNING',
    gpus: 1, accelerator_type: 'apu', gpu_models: [] }] });
  assert.match(unknown, /data-fast-tooltip="APU model unavailable"[^>]*>1 APU<\/span>/);
});

test('cluster-name navigation preserves the cluster disclosure state', () => {
  const html = renderJobs({ jobs: [{ job_id: '42', cluster: 'viper', state: 'RUNNING' }] });
  const clusterJump = html.indexOf("if (!partition) { group.scrollIntoView");
  const partitionOpens = html.indexOf('if (!group.open) { group.open = true; remember(group); }', clusterJump);
  assert.ok(clusterJump > -1 && partitionOpens > clusterJump);
  const source = fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8');
  assert.match(source, /if \(partition\) this\.disclosures\[`cluster:\$\{cluster\}`\] = true;/);
  assert.match(source, /if \(!partition && this\.showingData\) \{[\s\S]*?this\.view\.webview\.postMessage\(\{ type: 'jumpPartition', \.\.\.target \}\)/);
  assert.match(html, /data-command="clusterWatcher\.showCluster" data-args="\[&quot;viper&quot;\]"/);
  assert.match(renderStatus({ clusters: [{ name: 'viper', reachable: true, partitions: [] }] },
    { 'cluster:viper': false }), /data-disclosure-key="cluster:viper"><summary>/);
});

test('partition navigation briefly highlights only the destination card', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', reachable: true,
    partitions: [{ name: 'gpu-h100', gpus: { total: 1 } }] }] });
  assert.match(html, /@keyframes partition-jump-highlight\{0%,55%\{box-shadow:0 0 0 2px #2563eb\}100%\{box-shadow:none\}\}/);
  assert.match(html, /\.partition-card\.jump-highlight\{animation:partition-jump-highlight 1\.5s ease-out both\}/);
  const clusterJump = html.indexOf("if (!partition) { group.scrollIntoView");
  const cardJump = html.indexOf("card.scrollIntoView({ behavior: 'smooth', block: 'start' });", clusterJump);
  const highlight = html.indexOf("card.classList.add('jump-highlight');", cardJump);
  assert.ok(clusterJump > -1 && cardJump > clusterJump && highlight > cardJump);
  assert.match(html, /clearTimeout\(partitionHighlightTimers\.get\(card\)\)/);
  assert.match(html, /setTimeout\(\(\) => card\.classList\.remove\('jump-highlight'\), 1500\)/);
});

test('expanded lifecycle rows keep label, date, and clock on one line', () => {
  const html = renderJobs({ jobs: [{
    job_id: '7', cluster: 'c', state: 'COMPLETED',
    submit_at: '2026-09-30T15:00:00Z', start_at: '2026-09-30T15:01:00Z',
    end_at: '2026-09-30T15:02:00Z',
  }] });
  const submitted = html.match(/<div class="time-row"><dt>Submitted<\/dt><dd>([^<]+)<\/dd><\/div>/);
  assert.ok(submitted);
  assert.match(submitted[1], /^\d\d\.\d\d \d\d:\d\d$/);
  assert.match(html, /<div class="time-row"><dt>Launched<\/dt><dd>[^<]+<\/dd><\/div>/);
  assert.match(html, /<div class="time-row"><dt>Ended<\/dt><dd>[^<]+<\/dd><\/div>/);
  assert.match(html, /\.time-row\{[^}]*justify-content:space-between;[^}]*white-space:nowrap\}/);
  assert.match(html, /\.time-row dd\{[^}]*text-align:right\}/);
  assert.match(html, /\.times dd\.dependency-value\{overflow-wrap:anywhere\}/);
});

test('expanded timestamps honor month-first date settings without showing a year', () => {
  try {
    setDateFormat('MM/DD/YY');
    const html = renderJobs({ jobs: [{ job_id: '7', cluster: 'c', state: 'PENDING',
      submit_at: '2026-09-30T15:00:00Z' }] });
    assert.match(html, /<div class="time-row"><dt>Submitted<\/dt><dd>09\/30 \d\d:\d\d<\/dd><\/div>/);
    assert.doesNotMatch(html.match(/<div class="time-row">.*?<\/div>/s)[0], /2026|<dt>Submitted:/);
  } finally {
    setDateFormat();
  }
});

test('running, pending, and depending jobs group by cluster then newest submission', () => {
  const jobs = [
    { job_id: 'b-new', cluster: 'beta', state: 'RUNNING', submit_at: '2026-10-01T12:00:00Z' },
    { job_id: 'a-old', cluster: 'alpha', state: 'RUNNING', submit_at: '2026-10-01T10:00:00Z' },
    { job_id: 'a-new', cluster: 'alpha', state: 'RUNNING', submit_at: '2026-10-01T11:00:00Z' },
    { job_id: 'p-beta', cluster: 'beta', state: 'PENDING', submit_at: '2026-10-01T12:00:00Z' },
    { job_id: 'p-alpha', cluster: 'alpha', state: 'PENDING', submit_at: '2026-10-01T10:00:00Z' },
    { job_id: 'd-beta', cluster: 'beta', state: 'PENDING', dependency: 'afterok:1', submit_at: '2026-10-01T12:00:00Z' },
    { job_id: 'd-alpha', cluster: 'alpha', state: 'PENDING', dependency: 'afterok:1', submit_at: '2026-10-01T10:00:00Z' },
  ];
  const html = renderJobs({ jobs });
  assert.ok(html.indexOf('data-job-ref="alpha/a-new"') < html.indexOf('data-job-ref="alpha/a-old"'));
  assert.ok(html.indexOf('data-job-ref="alpha/a-old"') < html.indexOf('data-job-ref="beta/b-new"'));
  assert.ok(html.indexOf('data-job-ref="alpha/p-alpha"') < html.indexOf('data-job-ref="beta/p-beta"'));
  assert.ok(html.indexOf('data-job-ref="alpha/d-alpha"') < html.indexOf('data-job-ref="beta/d-beta"'));
  assert.doesNotMatch(html, /job-cluster-heading|data-job-cluster/);
  assert.match(html, /card\.dataset\.jobRef\.startsWith\(cluster \+ '\/'\)/);
});

test('matched fair-share factors have bars above GPU and node availability', () => {
  const html = renderStatus({ clusters: [
    { name: 'cluster_a', reachable: true, fair_share: {
      associations: [
        { account: 'gpu_a100_bs_default', partition: 'gpu_a100', factor: 0.725, rank: 1302, total: 4728 },
        { account: 'unscoped', partition: null, factor: 0.5, rank: 9, total: 20 },
      ],
    }, partitions: [
      { name: 'gpu_a100', gpus: { total: 0 }, fair_share: [{ account: 'gpu_a100_bs_default', partition: 'gpu_a100', factor: 0.725, rank: 1302, total: 4728 }] },
      { name: 'apu', gpus: { total: 0 }, fair_share: [] },
    ] },
    { name: 'cluster_b', reachable: true, fair_share: {
      associations: [], error: 'sshare unavailable',
    }, partitions: [{ name: 'gpu', gpus: { total: 0 } }] },
  ] });

  const cards = [...html.matchAll(/<article class="card partition-card"[^>]*>.*?<\/article>/gs)].map((match) => match[0]);
  const gpuCard = cards.find((card) => card.includes('>gpu_a100</span>'));
  const apuCard = cards.find((card) => card.includes('>apu</span>'));
  assert.match(gpuCard, /role="progressbar"[^>]*aria-valuenow="0\.725"/);
  assert.match(gpuCard, /class="fair-share-marker" style="left:72\.50%"/);
  assert.match(gpuCard, /<div class="fair-share-bars"><div class="fair-share-row"><div class="fair-share-track"/);
  assert.ok(gpuCard.indexOf('class="fair-share-track"') < gpuCard.indexOf('>Fairshare</span>'));
  assert.doesNotMatch(gpuCard, /fair-share-label|0\.725000/);
  assert.match(gpuCard, /gpu_a100_bs_default: 1302\/4728/);
  assert.match(html, /\.fair-share-track\{[^}]*height:6px/);
  assert.match(html, /\.partition-fair-share\{display:grid;[^}]*align-items:center/);
  assert.match(html, /\.fair-share-bars\{display:grid;min-width:0;gap:4px\}/);
  assert.match(html, /\.fair-share-track\{[^}]*linear-gradient\(90deg,var\(--vscode-editorError-foreground\),var\(--vscode-descriptionForeground\) 50%,var\(--cluster-watcher-green\)\)/);
  assert.ok(gpuCard.indexOf('>Fairshare</span>') < gpuCard.indexOf(' GPUs</span>'));
  assert.ok(gpuCard.indexOf(' GPUs</span>') < gpuCard.indexOf(' nodes</span>'));
  assert.doesNotMatch(apuCard, /gpu_a100_bs_default|unscoped/);
  assert.match(apuCard, /class="fair-share-track unavailable"/);
  assert.match(apuCard, /No confirmed association match for this partition/);
  assert.match(html, /sshare unavailable/);
  assert.doesNotMatch(html, /Other fair-share associations|fair-share-card/);
});

test('two fair-share associations share one track with separate markers and hover details', () => {
  const entry = { account: 'lab', partition: 'gpu', factor: 0.8, rank: 4, total: 100 };
  const second = { account: 'other', partition: 'gpu', factor: 0.25, rank: 50, total: 100 };
  const html = renderStatus({ clusters: [{ name: 'cluster_d', reachable: true,
    fair_share: { associations: [entry, second] },
    partitions: [{ name: 'gpu', gpus: { total: 0 }, fair_share: [entry, second] }],
  }] });

  assert.equal((html.match(/class="fair-share-track" role="img"/g) || []).length, 1);
  assert.equal((html.match(/class="fair-share-marker"/g) || []).length, 2);
  assert.match(html, /class="fair-share-marker" style="left:80\.00%"/);
  assert.match(html, /class="fair-share-marker" style="left:25\.00%"/);
  assert.doesNotMatch(html, /fair-share-label|0\.800000|0\.250000/);
  assert.match(html, /lab: 4\/100/);
  assert.match(html, /other: 50\/100/);
  assert.doesNotMatch(html, /Other fair-share associations/);
});

test('unscoped accounts matched through access rules appear on the partition card', () => {
  const entry = {
    account: 'gpu_v100_bs_default', partition: null, factor: 0.998557,
    rank: 3, total: 4728, matched_partitions: ['gpu-v100'], mapping_source: 'account_qos',
  };
  const html = renderStatus({ clusters: [{
    name: 'cluster_d', reachable: true,
    fair_share: { associations: [entry] },
    partitions: [{ name: 'gpu-v100', gpus: { total: 6 }, fair_share: [entry] }],
  }] });

  assert.match(html, /aria-valuenow="0\.998557"/);
  assert.doesNotMatch(html, /fair-share-label/);
  assert.match(html, /gpu_v100_bs_default: 3\/4728/);
  assert.doesNotMatch(html, /Other fair-share associations|No partition specified/);
});

test('large capacity counts retain descriptive labels and full values', () => {
  const partition = {
    name: 'large', gpus: { total: 12345, schedulable_idle: 1234 },
    node_states: { IDLE: 2, ALLOCATED: 5 },
  };
  const html = renderStatus({ clusters: [{ name: 'large-cluster', reachable: true, partitions: [partition] }] });

  assert.match(html, /<article class="card partition-card" data-partition="large"[^>]* style="--availability-count-width:10ch">/);
  assert.match(html, /aria-label="12345 GPUs" title="12345 GPUs">12345 GPUs<\/span>/);
  assert.match(html, /aria-label="7 nodes" title="7 nodes">7 nodes<\/span>/);
});

test('Cluster Status shows only the toggle and URL for a running local service', () => {
  const html = renderStatus({ clusters: [
    { name: 'cluster_0', reachable: true, partitions: [] },
  ] }, {}, {}, { service: {
    state: 'attached', pid: 1234, startedAt: '2026-10-13T10:00:00Z', url: 'http://127.0.0.1:8080/',
  } });

  assert.match(html, /class="service-toggle on"[^>]*data-command="clusterWatcher\.stopService"[^>]*aria-label="Stop local server"/);
  assert.match(html, /<span class="service-heading"><button class="service-toggle on"[^>]*><\/button><\/span><button class="service-url"[^>]*data-command="clusterWatcher\.openDashboard"[^>]*>http:\/\/127\.0\.0\.1:8080\/<\/button>/);
  assert.match(html, /data-fast-tooltip="local server&#10;Process: 1234&#10;Started: [^"]+"/);
  assert.ok(html.indexOf('class="service-summary"') < html.indexOf('class="configure-clusters"'));
  assert.doesNotMatch(html, /class="service-url"[^>]*href="#"/);

  const stopped = renderStatus({ clusters: [] }, {}, {}, { service: { state: 'offline' } });
  assert.match(stopped, /class="service-toggle off"[^>]*data-command="clusterWatcher\.startService"[^>]*data-fast-tooltip="Start local server"/);
  assert.match(stopped, /<span class="service-heading"><button class="service-toggle off"[^>]*><\/button><strong>local server<\/strong><\/span>/);
  assert.match(stopped, /\.service-summary\{[^}]*white-space:nowrap/);
  assert.match(stopped, /\.service-summary\{[^}]*flex-wrap:wrap/);
  assert.match(stopped, /\.service-url\{[^}]*max-width:100%/);
  assert.match(stopped, /\.service-toggle\{[^}]*width:22px;height:12px;margin:0/);

  const starting = renderStatus({ clusters: [] }, {}, {}, { service: { state: 'starting' } });
  assert.match(starting, /class="service-toggle on"[^>]*data-command="clusterWatcher\.stopService"[^>]* disabled/);
  assert.match(starting, /<strong>local server<\/strong>/);
});

test('tunnel selection hides every other service toggle and restores choices when off', () => {
  const tunnels = [{ name: 'lab' }, { name: 'office' }];
  const off = renderStatus({ clusters: [] }, {}, {}, { service: { state: 'offline', tunnels } });
  assert.equal((off.match(/class="service-toggle /g) || []).length, 3);
  assert.match(off, /Tunnel to lab/);
  assert.match(off, /Tunnel to office/);
  const on = renderStatus({ clusters: [] }, {}, {}, { service: {
    state: 'attached', tunnels, activeTunnel: 'lab', url: 'http://127.0.0.1:49100/',
  } });
  assert.equal((on.match(/class="service-toggle /g) || []).length, 1);
  assert.match(on, /Disconnect tunnel to lab/);
  assert.doesNotMatch(on, /Tunnel to office|clusterWatcher\.stopService/);
  assert.match(on, /http:\/\/127\.0\.0\.1:49100\//);
});

test('tunnel controls use the real host in action and URL tooltips, with no connected label', () => {
  const tunnels = [{ name: 'workstation', host: 'wks-24-0306.mpi-inf.mpg.de' }];
  const off = renderWelcome('Cluster Status', '', {}, { service: { state: 'offline', tunnels } });
  assert.match(off, /data-fast-tooltip="Tunnel to wks-24-0306\.mpi-inf\.mpg\.de"/);
  assert.match(off, /\.tunnel-summary \.service-heading>strong\{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere\}/);
  const on = renderStatus({ clusters: [] }, {}, {}, { service: {
    state: 'attached', tunnels, activeTunnel: 'workstation', url: 'http://127.0.0.1:49100/',
  } });
  assert.match(on, /data-fast-tooltip="tunnel to wks-24-0306\.mpi-inf\.mpg\.de&#10;Process:/);
  const row = /<div class="service-summary tunnel-summary">(.*?)<\/div>/.exec(on)[1];
  assert.doesNotMatch(row, /<strong>/);
  assert.match(row, /class="service-toggle on"/);
  assert.match(row, /class="service-url"/);
});

test('Cluster Status replaces logged-out session details with scoped login actions', () => {
  const html = renderStatus({ clusters: [
    { name: 'open', host: 'old.example', reachable: true, user_jobs: { running: 2, pending: 1 }, partitions: [] },
    { name: 'closed', host: 'b.example', reachable: false, login_required: true, error: 'alice@b.example: Permission denied', user_jobs: { running: 9, pending: 4 }, partitions: [] },
  ] }, {}, {}, {
    service: {
      state: 'attached', url: 'http://127.0.0.1:8080/', activity: 'Refreshing sessions…',
      recentLines: [{ stream: 'stderr', text: 'diagnostic <line>' }],
    },
    sessionsError: 'alice@b.example: temporary inspection error',
    sessions: { machines: [
      { name: 'open', username: 'alice', host: 'a.example', session_open: true, interactive_auth: true, control_persist_seconds: 3600, estimated_remaining_seconds: 28740 },
      { name: 'closed', username: 'alice', host: 'b.example', session_open: false, interactive_auth: true, credential_group: 'shared-site', error: 'No master' },
    ] },
  });
  const summaryFor = (name) => html.match(new RegExp(`data-disclosure-key="cluster:${name}"[^>]*><summary>.*?</summary>`, 's'))[0];
  const open = summaryFor('open');
  const closed = summaryFor('closed');

  assert.match(open, /class="cluster-job-track"[^>]*aria-label="2 running, 1 pending, 0 depending, 0 failed dependency"/);
  assert.doesNotMatch(open, /cluster-login-host|a\.example|alice/);
  assert.match(html, /open: alice@a\.example\n🕒 07:59 left/);
  assert.doesNotMatch(open, /alice@/);
  assert.doesNotMatch(open, /clusterWatcher\.login/);
  assert.match(closed, /data-command="clusterWatcher\.login" data-args="\[&quot;closed&quot;,false\]">Log in<\/button>/);
  assert.doesNotMatch(closed, /Log into all machines/);
  assert.doesNotMatch(closed, /cluster-job-track|cluster-login-host|alice@b\.example/);
  assert.match(html, /b\.example: Permission denied/);
  assert.equal((html.match(/>Log in<\/button>/g) || []).length, 1);
  assert.match(html, /Refreshing sessions…/);
  assert.match(html, /Could not inspect SSH sessions: b\.example: temporary inspection error/);
  assert.doesNotMatch(html, /Recent backend output|cluster-diagnostics|service-output|diagnostic &lt;line&gt;/);
  assert.match(html, /\.cluster-login-actions\{display:flex;[^}]*flex-wrap:wrap/);
  assert.doesNotMatch(html, /<title>Server Status<\/title>|class="session-row"/);

  const fallback = renderStatus({ clusters: [
    { name: 'fallback', host: 'login.example', reachable: false, login_required: true },
  ] });
  assert.match(fallback, /data-command="clusterWatcher\.login" data-args="\[&quot;fallback&quot;,false\]">Log in<\/button>/);
  assert.equal((fallback.match(/clusterWatcher\.login/g) || []).length, 1);
});

test('group login disappears as soon as only one group member remains logged out', () => {
  const machines = [
    { name: 'first', credential_group: 'shared', session_open: false },
    { name: 'second', credential_group: 'shared', session_open: false },
    { name: 'open', credential_group: 'shared', session_open: true },
    { name: 'unknown', credential_group: 'shared' },
    { name: 'other', credential_group: 'different', session_open: false },
    { name: 'ungrouped', session_open: false },
  ];
  const payload = { clusters: machines.map(({ name }) => ({ name, partitions: [] })) };
  const render = (snapshot = payload) => renderStatus(snapshot, {}, {}, { sessions: { machines } });
  const together = render();
  assert.equal((together.match(/>Log into all machines on shared<\/button>/g) || []).length, 2);
  for (const name of ['first', 'second']) {
    assert.ok(together.includes(`data-args="[&quot;${name}&quot;,true]">Log into all machines on shared`));
  }
  assert.doesNotMatch(together, />Log into all machines on different/);
  // Still consider the second closed member before its snapshot has loaded.
  assert.match(render({ overview_only: true, clusters: [{ name: 'first' }] }), /Log into all machines on shared/);
  machines[1].session_open = true;
  const oneLeft = render();
  assert.doesNotMatch(oneLeft, /Log into all machines/);
  assert.ok(oneLeft.includes('data-args="[&quot;first&quot;,false]">Log in'));
  machines[0].session_open = true;
  assert.doesNotMatch(render(), /Log into all machines/);
});

test('session dialog escapes SSH account text before placing it in the webview', () => {
  const html = renderStatus({ clusters: [] }, {}, {}, { sessions: { machines: [
    { name: 'test', username: '<img src=x>', host: 'login.example', session_open: true },
  ] } });
  assert.match(html, /test: &lt;img src=x&gt;@login\.example/);
  assert.doesNotMatch(html, /test: <img src=x>/);
});

test('password-only clusters and untrusted submission hops offer login', () => {
  for (const sessionOpen of [false, true]) {
    const html = renderStatus({ clusters: [{
      name: 'lst', host: 'login.example', reachable: false, partitions: [],
      error: sessionOpen ? 'Host key verification failed.' : 'Permission denied',
    }] }, {}, {}, {
      service: { state: 'attached', url: 'http://127.0.0.1:8080/' },
      sessions: { machines: [{ name: 'lst', host: 'login.example', username: 'alice',
        interactive_auth: false, session_open: sessionOpen, submission_host: 'submit' }] },
    });
    assert.match(html, /data-command="clusterWatcher\.login" data-args="\[&quot;lst&quot;,false\]">Log in<\/button>/);
  }
});

test('availability tooltips group restrictive Slurm states and omit zero counts', () => {
  const partition = {
    gpus: { total: 16, schedulable_idle: 4 },
    node_states: { IDLE: 2, 'IDLE+DRAIN': 1, 'MIXED+RESERVED': 2, ALLOCATED: 3, DOWN: 0 },
  };

  assert.equal(availabilityStateLabel('IDLE+DRAIN'), 'drained');
  assert.equal(availabilityStateLabel('MIXED+RESERVED'), 'reserved');
  assert.equal(
    availabilityTitle(partition),
    '2 idle, 3 full, 2 reserved, 1 drained',
  );
  assert.doesNotMatch(availabilityTitle(partition), /down/);
  assert.equal(
    availabilityTitle({ nodes: [{ state: 'IDLE' }, { state: 'MIXED' }, { state: 'MIXED' }] }),
    '1 idle, 2 mixed',
  );
});

test('GPU availability tooltips count resources separately from node states', () => {
  const partition = {
    gpus: { total: 8, allocated: 2, idle: 6, schedulable_idle: 3, unavailable_idle: 3 },
    nodes: [
      { state: 'MIXED', gpus: { total: 4, allocated: 1, idle: 3, schedulable_idle: 3 } },
      { state: 'ALLOCATED', gpus: { total: 1, allocated: 1, idle: 0, schedulable_idle: 0 } },
      { state: 'IDLE+DRAIN', gpus: { total: 2, allocated: 0, idle: 2, schedulable_idle: 0 } },
      { state: 'RESERVED', gpus: { total: 1, allocated: 0, idle: 1, schedulable_idle: 0 } },
    ],
  };

  assert.equal(gpuAvailabilityTitle(partition), '3 idle, 2 allocated, 1 reserved, 2 drained');
  assert.equal(gpuAvailabilityTitle({
    gpus: {
      total: 8, allocated: 2, schedulable_idle: 3,
      unavailable_by_state: { 'IDLE+DRAIN': 2, RESERVED: 1 },
    },
  }), '3 idle, 2 allocated, 1 reserved, 2 drained');
});

test('GPU catalog names are reduced to recognizable model labels', () => {
  assert.equal(compactGpuName('NVIDIA H100 NVL'), 'H100');
  assert.equal(compactGpuName('NVIDIA A100 80 GB'), 'A100');
  assert.equal(compactGpuName('AMD Instinct MI300A'), 'MI300A');
  assert.equal(compactGpuName('NVIDIA GeForce RTX 4090'), 'RTX 4090');
  assert.equal(compactGpuName('Intel Data Center GPU Max 1550'), 'Max 1550');
  assert.equal(compactGpuName('Custom Accelerator Name'), 'Custom Accelerator');
});

test('API text is escaped before entering a webview', () => {
  assert.equal(escapeHtml('<script>bad()</script>'), '&lt;script&gt;bad()&lt;/script&gt;');
  const html = renderJobs({ jobs: [{ job_id: '1', name: '<img src=x>', state: 'PENDING' }] });
  assert.doesNotMatch(html, /<img src=x>/);
  assert.match(html, /&lt;img src=x&gt;/);
});

test('remembered disclosure choices override default open/closed state', () => {
  const job = { job_id: '7', name: 'kept', cluster: 'cluster_0', state: 'RUNNING', submit_at: '2026-09-30T15:00:00Z' };
  const cardKey = `card:active:${jobKey(job)}`;
  const html = renderJobs({ jobs: [job], archived_jobs: [] }, {
    'group:active:RUNNING': false,
    'group:archive': true,
    [cardKey]: true,
  });
  assert.match(html, /data-disclosure-key="group:active:RUNNING"><summary>/);
  assert.match(html, /data-disclosure-key="group:archive" open>/);
  assert.match(html, /<details class="card" data-disclosure-key="[^"]+" data-job-ref="cluster_0\/7" data-job-partition="[^"]*" open>/);

  const status = renderStatus({ clusters: [{ name: 'cluster_0', host: 'login.example', reachable: false }] }, { 'cluster:cluster_0': false });
  assert.match(status, /data-disclosure-key="cluster:cluster_0"><summary><span class="cluster-disclosure" aria-hidden="true"><\/span><span class="cluster-summary"><span class="cluster-summary-main"><span class="cluster-summary-name" title="cluster_0">cluster_0<\/span>/);
  assert.doesNotMatch(status, /class="cluster-login-host"|login\.example/);
});

test('openAttribute falls back to the renderer default', () => {
  assert.equal(openAttribute({}, 'missing', true), ' open');
  assert.equal(openAttribute({}, 'missing', false), '');
  assert.equal(openAttribute({ key: false }, 'key', true), '');
});

test('collapsed title hover shows the full name and only expanded details contain the copyable ID', () => {
  const html = renderJobs({ jobs: [{ job_id: '2000068_123', name: 'a very long job title indeed', cluster: 'cluster_0', state: 'RUNNING' }] });
  const cardSummary = html.match(/<summary><span class="card-summary-title".*?<\/summary>/s)[0];
  assert.match(cardSummary, /^<summary><span class="card-summary-title" data-full-name="cluster_0 2000068_123 a very long job title indeed"><span class="name">a very long job title indeed<\/span><\/span>/);
  assert.doesNotMatch(cardSummary, /data-copy=|class="badge job-id"/);
  assert.match(cardSummary, /<span class="card-summary-progress"><span class="job-progress"[^>]*>.*?<\/span><\/span><\/summary>$/s);
  assert.match(html, /\.name\{[^}]*overflow:hidden;text-overflow:ellipsis;white-space:nowrap;/);
  assert.match(html, /\.card\[open\] \.name\{white-space:normal;overflow-wrap:anywhere\}/);
  assert.match(html, /return target\.closest\('\.card'\)\?\.open \? '' : target\.dataset\.fullName/);
  assert.doesNotMatch(html, /summary\[data-full-name\]/);
  assert.match(html, /\.fast-tooltip\{[^}]*outline:1px solid #fff/);
  assert.doesNotMatch(html, /data-full-name\]::after/);
  assert.match(html, /\.card-summary-progress>\*\{flex:1 1 auto;min-width:0\}/);
  assert.doesNotMatch(cardSummary, /<summary[^>]* title=/);
  assert.match(html, /<div class="muted card-meta"><span class="badge job-id" role="button" tabindex="0" data-copy="2000068_123"[^>]*>2000068_123<\/span><span class="meta-field meta-cluster"><button class="job-cluster-link"[^>]*>cluster_0<\/button><\/span><span class="meta-field meta-partition" data-separator="\/">no partition<\/span><span class="meta-field meta-nodes" data-separator="·">0 node<\/span><span class="meta-field meta-accelerators" data-separator="·"><span class="job-gpu-count"[^>]*>0 GPU<\/span><\/span><span class="meta-field meta-cpus" data-separator="·">0 CPU<\/span><\/div>/);
  assert.equal((html.match(/data-copy=/g) || []).length, 1);
  assert.match(html, /\.job-id\{[^}]*border-radius:0\}/);
  assert.match(html, /\.job-id:hover,\.job-id:focus-visible\{outline:none;box-shadow:inset 0 0 0 1px var\(--vscode-focusBorder\)\}/);
  assert.doesNotMatch(html, /\.job-id\{[^}]*width:/);
  assert.match(html, /type: 'copy'/);
});

test('a no-estimate priority gauge stays in the summary while its ID is in the details', () => {
  const low = { job_id: '1', cluster: 'c', state: 'PENDING', priority: 1 };
  const high = { job_id: '2', cluster: 'c', state: 'PENDING', priority: 2 };
  const html = renderJobs({ jobs: [low, high] });
  const card = html.match(/data-job-ref="c\/1"[^>]*>.*?<\/details>/s)[0];
  const summary = card.match(/<summary>.*?<\/summary>/s)[0];
  assert.match(summary, /priority-prominent/);
  assert.doesNotMatch(summary, /data-copy=/);
  assert.match(card, /<div class="muted card-meta"><span class="badge job-id"[^>]*data-copy="1"[^>]*>1<\/span><span class="meta-field meta-cluster"/);
});

test('End appears only for running and pending jobs and hides while ending', () => {
  const jobs = [
    { job_id: '1', cluster: 'cluster_0', state: 'RUNNING' },
    { job_id: '2', cluster: 'cluster_0', state: 'PENDING' },
    { job_id: '3', cluster: 'cluster_0', state: 'COMPLETED' },
  ];
  const html = renderJobs({ jobs });
  assert.equal(html.match(/aria-label="End job">End<\/a>/g).length, 2);
  assert.match(html, /data-command="clusterWatcher\.cancelJob" data-args="\[&quot;cluster_0&quot;,&quot;1&quot;/);
  assert.doesNotMatch(html, /href="command:/);

  const ending = renderJobs({ jobs }, {}, new Set([jobRef(jobs[0])]));
  assert.equal(ending.match(/aria-label="End job">End<\/a>/g).length, 1);
  assert.match(ending, /class="badge job-id ending"/);
});

test('dependencies are parsed and rendered as links to the referenced card', () => {
  assert.deepEqual(parseDependency('afterok:12(unfulfilled),afterany:13_4+5:14_*(failed)'), [
    { type: 'afterok', ids: ['12'], status: 'unfulfilled' },
    { type: 'afterany', ids: ['13_4', '14'], status: 'failed' },
  ]);
  assert.deepEqual(parseDependency('(null)'), []);
  assert.deepEqual(parseDependency('singleton'), [{ type: 'singleton', ids: [], status: '' }]);

  const html = renderJobs({ jobs: [
    { job_id: '12', cluster: 'cluster_0', state: 'RUNNING' },
    { job_id: '13', cluster: 'cluster_0', state: 'PENDING', dependency: 'afterok:12(unfulfilled)' },
  ] });
  assert.match(html, /<dt>Depends on<\/dt><dd class="dependency-value">afterok <a class="dep-link" href="#" data-jump="cluster_0\/12"[^>]*>12<\/a> <span class="dependency-icon waiting"[^>]*data-fast-tooltip="Unfulfilled: waiting for job 12 to satisfy afterok"[^>]*>⏳<\/span>/);
  const summary = html.match(/<summary><span class="card-summary-title" data-full-name="cluster_0 13 13">.*?<\/summary>/s)[0];
  assert.match(summary, /dependency:afterok <a class="dep-link" href="#" data-jump="cluster_0\/12"[^>]*>12<\/a>/);
  assert.doesNotMatch(summary, /dependency-icon/);
  assert.doesNotMatch(html, /<span class="muted">\(unfulfilled\)<\/span>/);
  assert.match(html, /<details class="card" data-disclosure-key="[^"]+" data-job-ref="cluster_0\/12"/);
  assert.match(html, /type: 'missingJob'/);
  assert.equal((html.match(/<dt>Depends on/g) || []).length, 1);
});

test('dependency icons reflect referenced outcomes and impossible jobs get their own group', () => {
  const completed = { job_id: '10', cluster: 'c', state: 'COMPLETED' };
  const failed = { job_id: '11', cluster: 'c', state: 'FAILED' };
  const waiting = { job_id: '12', cluster: 'c', state: 'RUNNING' };
  const clauses = parseDependency('afterany:10,afterok:11,afterok:12');
  const owner = { job_id: '20', cluster: 'c', state: 'PENDING' };
  assert.equal(dependencyStatus(owner, clauses[0], '10', [completed, failed, waiting]), 'satisfied');
  assert.equal(dependencyStatus(owner, clauses[1], '11', [completed, failed, waiting]), 'failed');
  assert.equal(dependencyStatus(owner, clauses[2], '12', [completed, failed, waiting]), 'waiting');

  const recoverableOr = { ...owner, dependency: 'afterok:10(failed)?afterok:12(unfulfilled)' };
  const failedOr = { ...owner, dependency: 'afterok:10(failed)?afterok:11(failed)' };
  const impossible = { ...owner, job_id: '21', dependency: 'afterok:11(failed)', reason: 'DependencyNeverSatisfied' };
  assert.equal(hasFailedDependency(recoverableOr), false);
  assert.equal(hasFailedDependency(failedOr), true);
  assert.equal(jobGroup(impossible), 'FAILED_DEPENDENCY');

  const html = renderJobs({ jobs: [
    completed, failed, waiting, impossible,
    { ...owner, dependency: 'afterany:10' },
    { ...owner, job_id: '22', dependency: 'afterok:12' },
  ] });
  assert.match(html, /Failed Dependency \(1\)/);
  assert.match(html, /class="dependency-icon satisfied"[^>]*>✓<\/span>/);
  assert.match(html, /class="dependency-icon failed"[^>]*>✕︎<\/span>/);
  assert.match(html, /class="dependency-icon waiting"[^>]*>⏳<\/span>/);
  assert.match(html, /data-fast-tooltip="Satisfied: job 10 satisfied afterany"/);
  assert.match(html, /data-fast-tooltip="Failed: job 11 cannot satisfy afterok"/);
  assert.match(html, /data-fast-tooltip="Waiting: waiting for job 12 to satisfy afterok"/);
  assert.match(html, /\.dependency-icon\.satisfied\{color:var\(--cluster-watcher-green\)\}/);
  assert.match(html, /\.dependency-icon\.failed\{color:var\(--vscode-errorForeground\)\}/);
});

test('pending cards show a labeled relative-priority gauge only in expanded content', () => {
  const low = { job_id: '1', cluster: 'c', state: 'PENDING', priority: 100, global_priority_rank: 50, global_priority_total: 100, submit_at: '2026-01-01T00:00:00Z', expected_start_at: '2026-01-01T01:00:00Z' };
  const high = { job_id: '2', cluster: 'c', state: 'PENDING', priority: 900, global_priority_rank: 10, global_priority_total: 100, submit_at: '2026-01-01T00:00:00Z', expected_start_at: '2026-01-01T01:00:00Z' };
  assert.ok(Math.abs(relativeJobPriority(low, [low, high]).percent - (50 / 99 * 100)) < 1e-9);
  assert.ok(Math.abs(relativeJobPriority(high, [low, high]).percent - (90 / 99 * 100)) < 1e-9);
  assert.ok(Math.abs(relativeJobPriority(low, [low]).percent - (50 / 99 * 100)) < 1e-9);
  assert.equal(relativeJobPriority({ ...low, priority: null }, [low, high]), null);
  const localOnlyLow = { ...low, global_priority_rank: null, global_priority_total: null };
  const localOnlyHigh = { ...high, global_priority_rank: null, global_priority_total: null };
  assert.equal(
    relativeJobPriority(localOnlyLow, [localOnlyLow, localOnlyHigh]).title,
    'Global priority unavailable\nYour priority 2 / 2',
  );
  assert.equal(relativeJobPriority(localOnlyLow, [localOnlyLow, localOnlyHigh]).percent, 0);
  assert.equal(relativeJobPriority(localOnlyLow, [localOnlyLow]), null);

  const html = renderJobs({ jobs: [low, high] });
  const lowCard = html.match(/<details class="card"[^>]*data-job-ref="c\/1".*?<\/details>/s)[0];
  const lowSummary = lowCard.match(/<summary.*?<\/summary>/s)[0];
  assert.doesNotMatch(lowSummary, /priority-gauge/);
  assert.match(lowCard, /class="priority-marker" style="left:50\.5050/);
  assert.match(lowCard, /data-fast-tooltip="Global priority 50 \/ 100\nYour priority 2 \/ 2"/);
  assert.doesNotMatch(lowCard, /Priority 100|position 2 of 2/);
  assert.doesNotMatch(lowCard, /←|→/);
  assert.equal((html.match(/class="priority-gauge"/g) || []).length, 2);
  assert.doesNotMatch(html, /Pending \(2\)<span class="priority-help"/);
  assert.equal((html.match(/class="priority-help"/g) || []).length, 2);
  assert.match(lowCard, /<span class="priority-help"[^>]*>Priority<\/span><span class="priority-gauge".*?<\/span><\/span><\/span>/s);
  assert.match(html, /data-fast-tooltip="Lower rank numbers are considered sooner,[^"]*resource fit, and backfill can change the start order/);
  assert.doesNotMatch(html, /Global priority ranks|user priority ranks|>ⓘ</);
  assert.match(html, /\.fast-tooltip\{[^}]*white-space:pre-line/);

  const noEstimateHtml = renderJobs({ jobs: [
    { ...low, expected_start_at: null },
    { ...high, expected_start_at: null },
  ] });
  const noEstimateCard = noEstimateHtml.match(/<details class="card"[^>]*data-job-ref="c\/1".*?<\/details>/s)[0];
  const noEstimateSummary = noEstimateCard.match(/<summary.*?<\/summary>/s)[0];
  assert.match(noEstimateSummary, /priority-context priority-prominent/);
  assert.doesNotMatch(noEstimateCard, /no estimate available/);
  assert.equal((noEstimateCard.match(/class="priority-gauge"/g) || []).length, 2);
  assert.match(noEstimateCard, /<\/summary><div class="card-body">.*?<span class="priority-context"><span class="priority-help"/s);
  assert.match(noEstimateHtml, /\.priority-prominent \.priority-track\{height:6px\}/);
  assert.match(noEstimateHtml, /\.card\[open\] \.card-summary-progress>\.priority-prominent\{display:none\}/);
  const expanded = renderJobs({ jobs: [
    { ...low, expected_start_at: null },
    { ...high, expected_start_at: null },
  ] }, { [`card:active:${jobKey(low)}`]: true });
  assert.match(expanded, /data-job-ref="c\/1" data-job-partition="[^"]*" open><summary>/);
  assert.match(expanded, /data-job-ref="c\/1" data-job-partition="[^"]*" open>.*?<\/summary><div class="card-body">.*?class="priority-context"/s);
});

test('partition launchability uses absolute configurable wait buckets, not priority factors', () => {
  const partition = {
    name: 'gpu', priority_job_factor: 9999, gpus: { total: 64 },
    wait_estimates: [
      { gpus: 1, walltime_seconds: 3600, estimated_wait_seconds: 60 },
      { gpus: 2, walltime_seconds: 3600, estimated_wait_seconds: 600 },
      { gpus: 4, walltime_seconds: 3600, estimated_wait_seconds: 2700 },
      { gpus: 8, walltime_seconds: 3600, estimated_wait_seconds: 5400 },
      { gpus: 16, walltime_seconds: 3600, estimated_wait_seconds: 10800 },
    ],
  };
  const strip = launchabilityStrip(partition, false, 0, [5, 30, 60, 120]);
  for (const index of [0, 1, 2, 3, 4]) assert.match(strip, new RegExp(`launch-wait-${index}`));
  assert.doesNotMatch(strip, /priority|9999/i);
  assert.equal(waitColorIndex(299, [5, 30, 60, 120]), 0);
  assert.equal(waitColorIndex(300, [5, 30, 60, 120]), 1);
  assert.equal(waitColorIndex(7200, [5, 30, 60, 120]), 4);

  const html = renderStatus({ wait_threshold_minutes: [5, 30, 60, 120], clusters: [{ name: 'c', reachable: true, partitions: [partition] }] });
  assert.match(html, /class="launchability"/);
  assert.doesNotMatch(html, /class="priority-context"|partition job factor/);
});

test('webview buttons post allow-listed commands instead of using command URIs', () => {
  assert.equal(
    commandAttributes('clusterWatcher.openLog', ['cluster_0', '1', 'err']),
    'href="#" data-command="clusterWatcher.openLog" data-args="[&quot;cluster_0&quot;,&quot;1&quot;,&quot;err&quot;]"',
  );
  assert.equal(
    commandButtonAttributes('clusterWatcher.openLog', ['cluster_0', '1', 'out']),
    'type="button" data-command="clusterWatcher.openLog" data-args="[&quot;cluster_0&quot;,&quot;1&quot;,&quot;out&quot;]"',
  );
  const html = renderJobs({ jobs: [{ job_id: '1', cluster: 'cluster_0', state: 'RUNNING' }] });
  assert.match(html, /type: 'command', command: button\.dataset\.command/);
  assert.match(html, /const savedViewport = api\.getState\(\) \|\| \{\}/);
  assert.match(html, /visibleJobCards\(\)\.find\(\(card\) => card\.dataset\.jobRef === savedViewport\.anchorRef\)/);
  assert.match(html, /requestAnimationFrame\(\(\) => \{\s+restoreScroll\(\);\s+requestAnimationFrame\(\(\) => \{ restoreScroll\(\); restoringScroll = false; \}\);\s+\}\)/);
  assert.match(html, /const movesJob = \['clusterWatcher\.archiveJob', 'clusterWatcher\.restoreJob'\]\.includes\(button\.dataset\.command\)/);
  assert.match(html, /rememberScroll\(movesJob \? button\.closest\('\[data-job-ref\]'\) : undefined\);\s+let args/);
});

test('offline controls omit redundant guidance and the footer divider', () => {
  const html = renderWelcome('My Jobs', 'connect ECONNREFUSED <127.0.0.1>');
  assert.doesNotMatch(html, /No service found/);
  assert.doesNotMatch(html, /data-command="clusterWatcher\.(?:startService|runSetup|editConfig|openSettings)"/);
  assert.match(html, /ECONNREFUSED &lt;127\.0\.0\.1&gt;/);
  const status = renderWelcome('Cluster Status', '', {}, { service: {
    state: 'offline', recentLines: [{ stream: 'stderr', text: 'offline diagnostic' }],
  } });
  assert.doesNotMatch(status, /Connection details|No service found|cluster-config-separator/);
  assert.match(status, /class="service-toggle off"[^>]*data-command="clusterWatcher\.startService"/);
  assert.equal((status.match(/data-command="clusterWatcher\.startService"/g) || []).length, 1);
  assert.match(status, /<div class="service-summary">.*?<\/div><div class="cluster-footer-links"><button class="view-sessions" type="button" data-open-sessions>view sessions<\/button><span class="footer-divider" aria-hidden="true">\|<\/span><button class="configure-clusters"/s);
  assert.match(status, /class="configure-clusters"[^>]*data-command="clusterWatcher\.editConfig"/);
  assert.doesNotMatch(status, /Recent backend output|offline diagnostic/);
});

test('every card offers a compact script action for its job', () => {
  const html = renderJobs({ jobs: [{ job_id: '5', cluster: 'cluster_0', state: 'COMPLETED' }] });
  assert.match(html, /<button class="button secondary compact-action" type="button" data-command="clusterWatcher\.openScript" data-args="\[&quot;cluster_0&quot;,&quot;5&quot;\]"[^>]*>script<\/button>/);
});

test('pending jobs hide log actions until a refreshed archived snapshot leaves pending', () => {
  const pending = { job_id: '7', name: 'pending', cluster: 'cluster_0', state: 'PENDING', submit_at: '2026-10-01T10:00:00Z' };
  const completedArchive = { ...pending, name: 'archived-completed', state: 'COMPLETED', end_at: '2026-10-01T10:05:00Z' };
  const html = renderJobs({ jobs: [pending], archived_jobs: [completedArchive] });
  const card = name => html.match(new RegExp(`<summary><span class="card-summary-title" data-full-name="cluster_0 7 ${name}">.*?</details>`, 's'))[0];

  assert.doesNotMatch(card('pending'), /clusterWatcher\.openLog/);
  assert.match(card('pending'), /clusterWatcher\.openScript/);
  assert.equal((card('archived-completed').match(/clusterWatcher\.openLog/g) || []).length, 2);
});

test('jobs-API-disabled view explains the fix and offers copy and retry', () => {
  const html = renderJobsApiDisabled('My Jobs', "'cluster-watcher' 'serve' '--jobs-api'");
  assert.match(html, /started without <code>--jobs-api<\/code>/);
  assert.match(html, /<pre class="command-line">&#39;cluster-watcher&#39; &#39;serve&#39; &#39;--jobs-api&#39;<\/pre>/);
  assert.match(html, /data-command="clusterWatcher\.copyServiceCommand"/);
  assert.match(html, /data-command="clusterWatcher\.refresh"/);
});

test('open card uses a divider and every layout toggle flashes its border', () => {
  const html = renderJobs({ jobs: [{ job_id: '1', cluster: 'cluster_0', state: 'RUNNING' }] });
  assert.match(html, /\.card\{[^}]*margin:3px 0;/);
  assert.match(html, /\.card>summary\{position:relative;padding:4px 5px;/);
  assert.match(html, /\.card\[open\]>summary\{border-bottom:1px solid var\(--vscode-panel-border\)\}/);
  assert.doesNotMatch(html, /\.card>summary::before/);
  assert.match(html, /@keyframes card-layout-flash/);
  assert.match(html, /@keyframes card-layout-flash\{0%\{border-color:var\(--vscode-focusBorder\);box-shadow:0 0 0 1px var\(--vscode-focusBorder\)\}100%\{/);
  assert.match(html, /\.card\.layout-flash\{animation:card-layout-flash \.9s ease-out both\}/);
  assert.match(html, /details\.classList\.add\('layout-flash'\)/);
  assert.match(html, /setTimeout\(\(\) => details\.classList\.remove\('layout-flash'\), 950\)/);
  assert.match(html, /\.actions>\.end-job\{margin-left:auto\}/);
  // End is the last action, so it lands at the right of the bottom row.
  assert.match(html, /<a class="button danger compact-action end-job"[^>]*aria-label="End job">End<\/a><\/div><\/div><\/details>/);
});

test('running progress keeps advancing from generated_at without new data', () => {
  const asOf = Date.parse('2026-10-06T10:00:00Z');
  const spec = progressSpec({ state: 'RUNNING', elapsed_seconds: 600, time_limit_seconds: 3600 }, asOf);
  const atRender = progressView(spec, asOf);
  const later = progressView(spec, asOf + 30 * 60 * 1000);
  assert.equal(atRender.label, '10m / 1h');
  assert.equal(later.label, '40m / 1h');
  assert.ok(later.percent > atRender.percent);
  assert.equal(progressView(progressSpec({ state: 'RUNNING', elapsed_seconds: 600 }, asOf), asOf).label, '10m');
  // Completed and failed cards compare recorded runtime with the allocation.
  const done = progressView(progressSpec({ state: 'COMPLETED', elapsed_seconds: 600, time_limit_seconds: 3600 }, asOf), asOf);
  const failed = progressView(progressSpec({ state: 'FAILED', elapsed_seconds: 1800, time_limit_seconds: 3600 }, asOf), asOf);
  const immediateFailure = progressView(progressSpec({ state: 'FAILED', elapsed_seconds: 0, time_limit_seconds: 10800 }, asOf), asOf);
  assert.equal(done.label, '10m / 1h');
  assert.equal(done.percent, 600 / 3600 * 100);
  assert.equal(failed.label, '30m / 1h');
  assert.equal(failed.percent, 50);
  assert.equal(immediateFailure.label, '<1m / 3h');
});

test('failed and cancelled job progress uses a paler blue than running jobs', () => {
  const asOf = Date.parse('2026-10-06T10:00:00Z');
  for (const state of ['FAILED', 'TIMEOUT']) {
    assert.equal(progressView(progressSpec({ state }, asOf), asOf).fill, 'failed');
  }
  assert.equal(progressView(progressSpec({ state: 'CANCELLED' }, asOf), asOf).fill, 'cancelled');

  const html = renderJobs({ jobs: [
    { job_id: 'early', cluster: 'c', state: 'FAILED' },
    { job_id: 'timeout', cluster: 'c', state: 'TIMEOUT' },
    { job_id: 'cancelled', cluster: 'c', state: 'CANCELLED' },
  ] });
  assert.match(html, /\.progress-fill\.running\{background:#2563eb\}/);
  assert.match(html, /\.progress-fill\.failed,\.progress-fill\.cancelled\{background:#60a5fa\}/);
  assert.match(html, /\.pending,\.unavailable\{background:var\(--vscode-editorError-foreground\)\}/);
  assert.match(html, /\.completed\{background:var\(--cluster-watcher-green\)\}/);
  assert.equal((html.match(/class="progress-fill failed"/g) || []).length, 2);
  assert.equal((html.match(/class="progress-fill cancelled"/g) || []).length, 1);
});

test('pending wait counts down and the webview re-runs the shared code', () => {
  const asOf = Date.parse('2026-10-06T10:00:00Z');
  const spec = progressSpec({ state: 'PENDING', submit_at: '2026-10-06T09:00:00Z', expected_start_at: '2026-10-06T11:00:00Z' }, asOf);
  assert.equal(progressView(spec, asOf).label, '1h estimated wait');
  assert.equal(progressView(spec, asOf + 30 * 60 * 1000).label, '30m estimated wait');
  assert.equal(progressView(spec, Date.parse('2026-10-06T11:00:00Z')).label, '<1m estimated wait');
  const dependency = progressSpec({ state: 'PENDING', reason: 'Dependency: afterok:12(unfulfilled)' }, asOf);
  assert.equal(progressView(dependency, asOf).label, 'dependency');
  assert.equal(progressView(progressSpec({ state: 'PENDING' }, asOf), asOf).label, 'no estimate available');

  const html = renderJobs({ generated_at: '2026-10-06T10:00:00Z', jobs: [{ job_id: '1', cluster: 'c', state: 'RUNNING', elapsed_seconds: 1 }] });
  assert.match(html, /<span class="job-progress" data-progress="\{&quot;group&quot;:&quot;RUNNING&quot;/);
  assert.match(html, /function progressView\(spec, now\)/);
  assert.match(html, /setInterval\(tick, 5000\)/);
  assert.doesNotMatch(html, /<div class="meta"/);
  assert.match(html, /event\.data\?\.type === 'checked'/);
});

test('pending jobs without an estimate explain why and omit the empty bar', () => {
  const dependencyHtml = renderJobs({ jobs: [{
    job_id: '1', cluster: 'c', state: 'PENDING', dependency: 'afterok:123(unfulfilled)',
  }] });
  const dependencySummary = dependencyHtml.match(/<summary><span class="card-summary-title" data-full-name="c 1 1">.*?<\/summary>/s)[0];
  assert.match(dependencySummary, /dependency:afterok <a class="dep-link" href="#" data-jump="c\/123"[^>]*>123<\/a>/);
  assert.doesNotMatch(dependencySummary, /dependency-icon/);
  assert.match(dependencyHtml, /event\.preventDefault\(\);\s+event\.stopPropagation\(\);\s+const target = link\.dataset\.jump/);
  assert.doesNotMatch(dependencySummary, /class="progress"/);

  const unavailableHtml = renderJobs({ jobs: [{ job_id: '2', cluster: 'c', state: 'PENDING' }] });
  const unavailableSummary = unavailableHtml.match(/<summary><span class="card-summary-title" data-full-name="c 2 2">.*?<\/summary>/s)[0];
  assert.match(unavailableSummary, /no estimate available/);
  assert.doesNotMatch(unavailableSummary, /class="progress"/);
  assert.match(unavailableHtml, /\.progress-message\{[^}]*overflow-wrap:anywhere/);
});

test('launchability blocks carry exact hover estimates and count down locally', () => {
  const partition = {
    name: 'gpu', gpus: { total: 8, schedulable_idle: 0, models: [] },
    wait_estimates: [
      { gpus: 1, walltime_seconds: 3600, estimated_wait_seconds: 900, expected_start_at: '2026-10-06T10:15:00Z', error: null },
      { gpus: 2, walltime_seconds: 3600, estimated_wait_seconds: null, error: 'Access denied', error_kind: 'denied' },
    ],
  };
  const html = renderStatus({ generated_at: '2026-10-06T10:00:00Z', wait_threshold_minutes: [5, 30, 60, 120], clusters: [{ name: 'c', reachable: true, partitions: [partition] }] });
  assert.match(html, /data-fast-tooltip="1 GPU · 1h job: 15m estimated wait" data-launch-wait="\[900,1791280800000,&quot;1 GPU · 1h job&quot;,\[5,30,60,120\]\]"/);
  assert.match(html, /class="launch-block launch-blocked"[^>]*data-fast-tooltip="2 GPUs · 1h job: Access denied"[^>]*>×<\/span>/);
  assert.match(html, /querySelectorAll\('\[data-launch-wait\]'\)/);
  assert.match(html, /waitColorIndex\(remaining, thresholds\)/);
  assert.match(html, /target\.dataset\.fastTooltip = label \+ ': ' \+ formatDuration\(remaining\) \+ ' estimated wait'/);
  assert.doesNotMatch(html, /expected start 2026-10-06T10:15:00Z/);
});

test('launchability selects the one-hour probe and preserves capped runtimes', () => {
  const normal = { gpus: { total: 2 }, wait_estimates: [
    { gpus: 1, walltime_seconds: 43200, estimated_wait_seconds: 100 },
    { gpus: 1, walltime_seconds: 3600, estimated_wait_seconds: 200 },
  ] };
  assert.equal(waitEstimate(normal, 1).estimated_wait_seconds, 200);
  const development = { gpus: { total: 1 }, wait_estimates: [
    { gpus: 1, walltime_seconds: 900, estimated_wait_seconds: 60 },
  ] };
  assert.match(launchabilityStrip(development), /1 GPU · 15m job/);
  assert.equal(launchabilityStrip({ gpus: { total: 0 } }), '');
});

test('heading sizes: groups and cluster names match the 11px view headings, job titles are smaller', () => {
  const html = renderJobs({ jobs: [] });
  assert.match(html, /\.job-group>summary,\.cluster-group>summary\{[^}]*font-size:11px/);
  assert.doesNotMatch(html, /\.cluster-group>summary\{[^}]*font-size:1\.2rem/);
  assert.match(html, /\.name\{[^}]*font-size:10\.5px/);
});

test('progress label stays beside the bar at the narrowest expanded width', () => {
  const html = renderJobs({ generated_at: '2026-09-30T15:02:00Z', jobs: [{ job_id: '1', cluster: 'cluster_0', state: 'RUNNING', elapsed_seconds: 60, time_limit_seconds: 3600 }] });
  assert.match(html, /\.job-progress\{display:flex;flex-wrap:nowrap;/);
  assert.match(html, /\.job-progress>\.progress\{flex:1 1 auto;min-width:20px\}/);
  assert.match(html, /\.progress-label\{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:\.72em\}/);
  assert.match(html, /<span class="job-progress"[^>]*><span class="progress">.*?<\/span><\/span><span class="muted progress-label" title="[^"]*">/);
});

test('narrow cards contain long metadata and dependency text', () => {
  const html = renderJobs({ jobs: [{
    job_id: '12345678901234567890', name: 'long', cluster: 'cluster-with-a-very-long-name',
    partition: 'partition-with-a-very-long-name', state: 'PENDING', dependency: 'afterok:12345678901234567890(unfulfilled)',
  }] });

  assert.match(html, /\.card-meta\{min-width:0;white-space:normal;overflow-wrap:anywhere\}/);
  assert.match(html, /\.times dd\.dependency-value\{overflow-wrap:anywhere\}/);
  assert.match(html, /<div class="muted card-meta"><span class="badge job-id"[^>]*>12345678901234567890<\/span><span class="meta-field meta-cluster"><button class="job-cluster-link"[^>]*>cluster-with-a-very-long-name<\/button><\/span><span class="meta-field meta-partition" data-separator="\/">(?:<button class="job-partition-link"[^>]*>partition-with-a-very-long-name<\/button>)/);
  assert.match(html, /<dd class="dependency-value">/);
});

test('resource labels stay intact and separators follow visual line breaks', () => {
  const sameRow = { top: 10, bottom: 22, left: 40 };
  assert.equal(metadataSameLine(sameRow, { top: 10, left: 95 }), true);
  assert.equal(metadataSameLine(sameRow, { top: 24, left: 10 }), false);
  assert.equal(metadataSameLine(sameRow, { top: 10, left: 40 }), false);

  const html = renderJobs({ jobs: [{
    job_id: '9', cluster: 'viper', partition: 'apu', state: 'RUNNING',
    gpus: 4, accelerator_type: 'apu', cpus: 48,
  }] });
  const meta = html.match(/<div class="muted card-meta">.*?<\/div>/s)[0];
  assert.match(meta, /class="meta-field meta-accelerators" data-separator="·"><span class="job-gpu-count"[^>]*>4 APU<\/span><\/span>/);
  assert.match(meta, /class="meta-field meta-cpus" data-separator="·">48 CPU<\/span>/);
  assert.match(html, /\.meta-nodes,\.meta-accelerators,\.meta-cpus,\.job-gpu-count\{white-space:nowrap\}/);
  assert.match(html, /\.card-meta\{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:7px;row-gap:1px\}/);
  assert.match(html, /\.meta-field\.same-line::before\{content:attr\(data-separator\);position:absolute;left:-5px\}/);
  assert.match(html, /new ResizeObserver\(\(entries\) => entries\.forEach\(\(entry\) => updateMetadataSeparators\(entry\.target\)\)\)/);
  assert.match(html, /if \(meta && details\.open\) requestAnimationFrame\(\(\) => updateMetadataSeparators\(meta\)\)/);
});

test('expanded card moves the running deadline down and keeps details and actions compact', () => {
  const html = renderJobs({
    generated_at: '2026-09-30T15:02:00Z',
    jobs: [{
      job_id: '1', cluster: 'cluster_0', state: 'RUNNING', elapsed_seconds: 60, time_limit_seconds: 3600,
      submit_at: '2026-09-30T15:00:00Z', start_at: '2026-09-30T15:01:00Z',
    }],
  });
  assert.match(html, /<div class="time-row"><dt>Limit<\/dt><dd>[^<]+<\/dd><\/div>/);
  assert.doesNotMatch(html, /<dt>Elapsed<\/dt>/);
  assert.doesNotMatch(html, /<dt>Ended<\/dt>/);
  assert.match(html, /<span class="muted progress-label" title="[^"]+ \/ 1h">[^<]+ \/ 1h<\/span>/);
  assert.match(html, /\.times dt\{color:var\(--vscode-descriptionForeground\);white-space:nowrap\}/);
  assert.match(html, /\.times dd\{margin:0;min-width:0;white-space:normal;text-align:right\}/);
  assert.match(html, /\.actions\{display:flex;flex-wrap:nowrap;/);
  assert.match(html, /title="Archive job" aria-label="Archive job"><svg class="action-icon"/);
  assert.match(html, /title="Open \.err log" aria-label="Open \.err log">\.err<\/button>/);
  assert.match(html, /title="Open \.out log" aria-label="Open \.out log">\.out<\/button>/);
  assert.match(html, /title="Open the Slurm batch script this job ran" aria-label="Open batch script">script<\/button>/);
  assert.match(html, /title="End job" aria-label="End job">End<\/a>/);
  assert.doesNotMatch(html, />Open (?:\.err|\.out|script)<\/a>/);
});

test('terminal cards keep elapsed time in the compact fraction and end time in details', () => {
  const html = renderJobs({
    jobs: [{
      job_id: '3', name: 'finished', cluster: 'cluster_0', state: 'COMPLETED', elapsed_seconds: 600, time_limit_seconds: 3600,
      submit_at: '2026-09-30T15:00:00Z', start_at: '2026-09-30T15:01:00Z', end_at: '2026-09-30T15:11:00Z',
    }],
  });
  const cardSummary = html.match(/<summary><span class="card-summary-title" data-full-name="cluster_0 3 finished">.*?<\/summary>/s)[0];
  assert.match(cardSummary, /<span class="muted progress-label" title="10m \/ 1h">10m \/ 1h<\/span>/);
  assert.doesNotMatch(cardSummary, />[^<]*(?:elapsed|ended)[^<]*</i);
  assert.doesNotMatch(html, /<dt>Elapsed<\/dt>/);
  assert.match(html, /<div class="time-row"><dt>Ended<\/dt><dd>[^<]+<\/dd><\/div>/);
  assert.match(html, /\.progress-label:empty\{display:none\}/);
});

test('expanded lifecycle rows are state-specific and failure groups distinguish timeouts', () => {
  const jobs = [
    { job_id: '1', name: 'running-job', cluster: 'c', state: 'RUNNING', submit_at: '2026-10-01T10:00:00Z', start_at: '2026-10-01T10:01:00Z' },
    { job_id: '2', name: 'pending-job', cluster: 'c', state: 'PENDING', submit_at: '2026-10-01T10:00:00Z' },
    { job_id: '3', name: 'early-job', cluster: 'c', state: 'OUT_OF_MEMORY', submit_at: '2026-10-01T10:00:00Z', start_at: '2026-10-01T10:01:00Z', end_at: '2026-10-01T10:02:00Z' },
    { job_id: '4', name: 'timeout-job', cluster: 'c', state: 'TIMEOUT', submit_at: '2026-10-01T10:00:00Z', start_at: '2026-10-01T10:01:00Z', end_at: '2026-10-01T11:01:00Z' },
  ];
  const html = renderJobs({ jobs });
  const identifiers = { 'running-job': '1', 'pending-job': '2', 'early-job': '3', 'timeout-job': '4' };
  const card = name => html.match(new RegExp(`<summary><span class="card-summary-title" data-full-name="c ${identifiers[name]} ${name}">.*?</details>`, 's'))[0];

  assert.doesNotMatch(card('running-job'), /<dt>Ended<\/dt>/);
  assert.doesNotMatch(card('pending-job'), /<dt>(?:Launched|Ended):<\/dt>/);
  assert.doesNotMatch(html, /<dt>Elapsed<\/dt>/);
  assert.ok(html.indexOf('Failed (Early) (1)') < html.indexOf('Failed (Timeout) (1)'));
  assert.match(html, /data-disclosure-key="group:active:FAILED_EARLY" open><summary>Failed \(Early\) \(1\)<\/summary>/);
  assert.match(html, /data-disclosure-key="group:active:FAILED_TIMEOUT" open><summary>Failed \(Timeout\) \(1\)<\/summary>/);
});

test('dates use DD.MM.YYYY by default and follow the configured pattern', () => {
  const value = new Date(2026, 9, 6, 9, 5).toISOString();
  try {
    assert.equal(DEFAULT_DATE_FORMAT, 'DD.MM.YYYY');
    assert.equal(localTime(value), '06.10.2026 09:05');
    setDateFormat('YYYY-MM-DD');
    assert.equal(localTime(value), '2026-10-06 09:05');
    setDateFormat('MM/DD/YY');
    assert.equal(localTime(value), '10/06/26 09:05');
    assert.match(renderJobs({ jobs: [] }), /const dateFormat = "MM\/DD\/YY";/);
    setDateFormat('  ');
    assert.equal(localTime(value), '06.10.2026 09:05');
    setDateFormat('</script>DD');
    assert.doesNotMatch(renderJobs({ jobs: [] }), /"<\/script>/);
    assert.equal(localTime('not a date'), 'Unavailable');
  } finally {
    setDateFormat();
  }
});

test('Cluster Status freshness precedes its links while My Jobs freshness stays last', () => {
  const updated = new Date(2026, 9, 8, 14, 5, 23).toISOString();
  assert.equal(viewFreshness(updated), 'Last update: 08.10.2026 14:05:23');
  assert.equal(viewFreshness(undefined), '');

  const html = renderStatus(
    { clusters: [] }, {}, { updatedAt: updated },
  );
  assert.match(html, /<p class="view-freshness">Last update: 08\.10\.2026 14:05:23<\/p>/);
  assert.ok(html.indexOf('<p class="view-freshness">') < html.indexOf('view sessions</button>'));
  assert.ok(html.indexOf('view sessions</button>') < html.indexOf('configure clusters</button>'));
  assert.equal((html.match(/Last update:/g) || []).length, 1);
  const loading = renderLoading('Cluster Status', { updatedAt: updated });
  const offline = renderWelcome('Cluster Status', '', { updatedAt: updated });
  for (const view of [loading, offline]) {
    assert.ok(view.indexOf('<p class="view-freshness">') < view.indexOf('view sessions</button>'));
    assert.equal((view.match(/Last update:/g) || []).length, 1);
  }
  const jobsHtml = renderJobs({ jobs: [] }, {}, new Set(), { updatedAt: updated });
  assert.ok(jobsHtml.indexOf('Archive (0)') < jobsHtml.indexOf('<p class="view-freshness">'));
  assert.match(jobsHtml, /<\/details><p class="view-freshness">Last update: 08\.10\.2026 14:05:23<\/p><script/);
  assert.doesNotMatch(html, /Last checked|data-last-checked/);
  assert.match(html, /\.view-freshness\{margin:8px 0 0\}/);
});

test('a closed SSH session offers its login button in the cluster summary', () => {
  const html = renderStatus({ clusters: [
    { name: 'cluster_0', reachable: false, error: 'Permission denied (gssapi-with-mic,password).', login_required: true },
    { name: 'cluster_1', reachable: false, error: 'Connection timed out', login_required: false },
  ] });
  assert.match(html, /data-command="clusterWatcher\.login" data-args="\[&quot;cluster_0&quot;,false\]">Log in<\/button>/);
  assert.equal((html.match(/>Log in<\/button>/g) || []).length, 1);
  assert.doesNotMatch(html, /Log in again|The SSH session has closed/);
});

test('a partially reachable direct cluster keeps its job bar and a yellow warning', () => {
  const cluster = {
    name: 'wks', scheduler: 'direct', reachable: true, collecting: false,
    resource_error: 'gpu-a: Connection timed out',
    error_since: '2026-01-01T00:00:00Z', user_jobs: { running: 2 }, partitions: [],
    direct_members: [{ name: 'gpu-a', reachable: false }, { name: 'gpu-b', reachable: true }],
  };
  const html = renderStatus({ clusters: [cluster] }, {}, {}, {
    sessions: { machines: [{ name: 'wks', session_open: false }] },
  });
  assert.match(html, /class="cluster-job-running"/);
  assert.match(html, /cluster-summary-with-warning/);
  assert.match(html, /class="cluster-warning cluster-warning-recent fast-hover"[^>]*>⚠<\/span>/);
  assert.match(html, /Some workstations could not be refreshed/);
  assert.match(html, /gpu-a: Connection timed out/);
  assert.doesNotMatch(html, />Unavailable<|>Log in<|data-warning-since="/);
  assert.equal(clusterWarningSeverity(cluster), 'recent');
  const offline = renderStatus({ clusters: [{ ...cluster, reachable: false, error: 'All hosts offline' }] });
  assert.match(offline, />Unavailable</);
});

test('a timed-out cluster keeps its job bar and partition cards with a warning hover', () => {
  const updated = new Date(2026, 9, 8, 14, 5, 23).toISOString();
  const html = renderStatus({ clusters: [{
    name: 'inf', reachable: false, error: 'alice@login.example: SSH timed out after 35 seconds',
    last_success_at: updated,
    user_jobs: { running: 2, pending: 1 },
    partitions: [{ name: 'gpu-h100', gpus: { total: 4 } }],
  }] });
  assert.match(html, /class="cluster-job-running"/);
  assert.match(html, /class="cluster-job-pending"/);
  assert.match(html, /class="cluster-warning cluster-warning-stale fast-hover"[^>]*data-fast-tooltip="Cluster refresh timed out\.\nLatest update: 14:05:23 08\.10\.2026\nRefresh has failed for over 3 minutes\."[^>]*>!<\/span>/);
  assert.doesNotMatch(html, /35 seconds/);
  assert.match(html, /class="card partition-card/);
  assert.doesNotMatch(html, /<p class="error">/);
  assert.doesNotMatch(html, /alice@login\.example/);
});

test('cluster warnings turn red after three minutes without moving their job bars', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  assert.equal(clusterWarningSeverity({ error_since: '2026-11-16T11:57:01Z' }, now), 'recent');
  assert.equal(clusterWarningSeverity({ error_since: '2026-11-16T11:57:00Z' }, now), 'recent');
  assert.equal(clusterWarningSeverity({ error_since: '2026-11-16T11:56:59Z' }, now), 'stale');
  assert.equal(clusterWarningSeverity({}, now), 'stale');

  const recent = renderStatus({ clusters: [
    { name: 'short', user_jobs: { running: 1 }, partitions: [] },
    { name: 'long-name', error: 'SSH timeout', error_since: new Date(Date.now() - 60_000).toISOString(),
      last_success_at: '2026-11-16T11:50:00Z', user_jobs: { running: 1 }, partitions: [{ name: 'gpu' }] },
  ] });
  assert.equal((recent.match(/class="cluster-summary-main cluster-summary-with-bar(?: cluster-summary-with-warning)?"/g) || []).length, 2);
  assert.equal((recent.match(/class="cluster-summary-main cluster-summary-with-bar cluster-summary-with-warning"/g) || []).length, 1);
  assert.match(recent, /\.cluster-summary-with-warning\{grid-template-columns:minmax\(0,var\(--cluster-label-column,46px\)\) minmax\(40px,1fr\) 13px\}/);
  assert.match(recent, /class="cluster-warning cluster-warning-recent fast-hover"[^>]*data-warning-since="\d+"[^>]*>⚠<\/span>/);
  assert.match(recent, /target\.classList\.replace\('cluster-warning-recent', 'cluster-warning-stale'\)/);

  const stale = renderStatus({ clusters: [{ name: 'old', error: 'SSH timeout',
    error_since: new Date(Date.now() - 181_000).toISOString(), partitions: [{ name: 'gpu' }] }] });
  assert.match(stale, /class="cluster-warning cluster-warning-stale fast-hover"[^>]*>!<\/span>/);
});

test('an unfinished cluster shows a loading placeholder beside completed clusters', () => {
  const html = renderStatus({ clusters: [
    { name: 'fast', reachable: true, partitions: [{ name: 'gpu', gpus: { total: 1 } }] },
    { name: 'slow', reachable: true, collecting: true, partitions: [] },
  ] });
  assert.match(html, /gpu/);
  assert.match(html, /cluster-collecting">Loading…<\/span>/);
  assert.match(html, /Collecting cluster data…/);
});

test('a first-refresh failure does not present invented zero job counts', () => {
  const html = renderStatus({ clusters: [{
    name: 'slow', reachable: false, error: 'SSH timed out', partitions: [],
    user_jobs: { running: 0, pending: 0 },
  }] });
  assert.match(html, /cluster-collecting">Unavailable<\/span>/);
  assert.match(html, /Latest update: Unavailable/);
  assert.doesNotMatch(html, /<span class="cluster-job-track"/);
});

test('wait cells label policy refusals separately from real errors', () => {
  const rows = [
    { gpus: 1, error: 'QOSMinGRES', error_kind: 'minimum' },
    { gpus: 2, error: 'More than 4 gpus per node were requested', error_kind: 'limit' },
    { gpus: 4, error: 'Requested node configuration is not available', error_kind: 'unavailable' },
    { gpus: 8, error: 'Slurm probe timed out after 60 seconds', error_kind: 'timeout' },
    { gpus: 16, error: 'partition wait-probe budget exhausted after 240 seconds', error_kind: 'budget' },
    { gpus: 32, error: 'Invalid account or account/partition combination specified' },
  ];
  const partition = { name: 'gpu', gpus: { total: 64 }, wait_estimates: rows };
  assert.deepEqual([1, 2, 4, 8, 16, 32, 64].map((count) => waitCell(partition, count)), ['min', 'limit', 'n/a', 'ERR', '?', 'DENY', '?']);
  const html = renderStatus({ clusters: [{ name: 'cluster_0', reachable: true, wait_estimates_updated_at: '2026-10-06T16:00:00Z', partitions: [partition] }] });
  assert.match(html, /data-fast-tooltip="2 GPUs · 1h job: More than 4 gpus per node were requested"/);
  assert.match(html, /class="launch-block launch-blocked"[^>]*>×<\/span>/);
});

test('wait cells show … until the first probe round finishes', () => {
  const partition = { name: 'gpu', gpus: { total: 8 }, wait_estimates: [] };
  assert.equal(waitCell(partition, 4, true), '…');
  assert.equal(waitCell(partition, 16, true), '—');
  const html = renderStatus({ clusters: [{ name: 'cluster_0', reachable: true, partitions: [partition] }] });
  assert.match(html, /data-fast-tooltip="1 GPU · 1h job: still checking"/);
  assert.match(html, /class="launch-block launch-pending"[^>]*>…<\/span>/);
  const done = renderStatus({ clusters: [{ name: 'cluster_0', reachable: true, wait_estimates_updated_at: '2026-10-06T16:00:00Z', partitions: [partition] }] });
  assert.match(done, /data-fast-tooltip="1 GPU · 1h job: not probed"/);
  assert.match(done, /data-fast-tooltip="16 GPUs · 1h job: exceeds the partition&#39;s 8 GPUs"/);
});

test('session dialog scrolls only its outer container', () => {
  const html = renderStatus({ clusters: [] });
  assert.match(html, /\.sessions-dialog\{[^}]*max-height:calc\(100vh - 8px\);overflow:auto/);
  const textStyles = html.match(/\.sessions-dialog-text\{([^}]*)\}/)[1];
  assert.doesNotMatch(textStyles, /(?:^|;)overflow:|max-height:/);
  assert.match(textStyles, /white-space:pre-wrap;overflow-wrap:anywhere/);
  assert.match(html, /querySelector\('\[data-close-sessions\]'\).*sessionsDialog\.close\(\)/);
});

test('cluster spacing is compact and the sessions popup stays wide and fits its content', () => {
  const html = renderStatus({ clusters: [] });
  assert.match(html, /\.cluster-group\{margin:4px 0\}/);
  assert.match(html, /\.cluster-group>summary\{margin-bottom:3px/);
  assert.match(html, /\.sessions-dialog\{[^}]*width:calc\(100vw - 16px\);max-width:none;inset:50% auto auto 50%;transform:translate\(-50%,-50%\);margin:0;height:fit-content/);
  assert.match(html, /\.sessions-dialog\{[^}]*padding:4px 8px/);
  assert.match(html, /\.sessions-dialog-close\{padding:0 2px/);
});

test('session popup keeps update text color and hides background scrolling only while open', () => {
  const html = renderStatus({ clusters: [] });
  const freshness = html.match(/\.view-freshness\{([^}]*)\}/)[1];
  const dialog = html.match(/\.sessions-dialog\{([^}]*)\}/)[1];
  for (const property of ['color']) {
    const value = new RegExp(`(?:^|;)${property}:([^;}]*)`);
    assert.equal(dialog.match(value)[1], freshness.match(value)[1]);
  }
  assert.match(dialog, /border-left:6px solid #000;border-right:6px solid #000/);
  assert.match(html, /html:has\(\.sessions-dialog\[open\]\)\{overflow:hidden\}/);
  assert.match(html, /\.sessions-dialog-text\{[^}]*font:inherit;line-height/);
});

test('sidebar content cards have square corners and session text and close control are larger', () => {
  const html = renderStatus({ clusters: [] });
  assert.match(html, /\.card\{[^}]*border-radius:0;/);
  const dialog = html.match(/\.sessions-dialog\{([^}]*)\}/)[1];
  const freshness = html.match(/\.view-freshness\{([^}]*)\}/)[1];
  assert.equal(dialog.match(/font-size:([^;}]*)/)[1], '.82em');
  assert.ok(parseFloat(dialog.match(/font-size:([^;}]*)/)[1])
    > parseFloat(freshness.match(/font-size:([^;}]*)/)[1]));
  assert.match(html, /\.sessions-dialog-close\{[^}]*font-size:1\.6em;/);
});

test('long session addresses fill the heading line before wrapping within the account', () => {
  const html = renderStatus({ clusters: [] }, {}, {}, { sessions: { machines: [{
    name: 'cluster_a', username: 'alice', host: 'login12.research.example.org',
    session_open: true, control_persist_seconds: 7200, estimated_remaining_seconds: 3900,
  }] } });
  assert.match(html, /cluster_a: alice@login12\.research\.example\.org\n🕒 01:05 left/);
  assert.match(html, /\.sessions-dialog-text\{[^}]*word-break:break-all;/);
});

test('session popup separates each entry and fits its content with minimal bottom spacing', () => {
  const html = renderStatus({ clusters: [] }, {}, {}, { sessions: { machines: [
    { name: 'cluster_a', username: 'alice', host: 'login1.example.org' },
    { name: 'cluster_b', username: 'bob', host: 'login2.example.org' },
  ] } });
  const popup = html.match(/<dialog class="sessions-dialog"[^>]*>(.*?)<\/dialog>/s)[1];
  assert.equal((popup.match(/class="sessions-dialog-text"/g) || []).length, 2);
  assert.match(popup, /<\/h2><\/div><pre class="sessions-dialog-text"/);
  assert.match(popup, /cluster_a: alice@login1\.example\.org\nclosed<\/pre><pre[^>]*>cluster_b: bob@login2\.example\.org/);
  assert.match(html, /\.sessions-dialog-text\{[^}]*border-top:1px solid color-mix/);
  assert.match(html, /\.sessions-dialog-text:last-of-type\{padding-bottom:0\}/);
  assert.match(html, /\.sessions-dialog\{[^}]*height:fit-content;min-height:0;max-height:calc\(100vh - 8px\)/);
});

test('each fair-share marker has only its own account and rank tooltip', () => {
  const html = renderStatus({ clusters: [{ name: 'cluster_a', reachable: true, partitions: [{
    name: 'gpu', gpus: { total: 0 }, fair_share: [
      { account: 'account_a', factor: 0.8, rank: 2, total: 10 },
      { account: 'account_b', factor: 0.3, rank: 7, total: 10 },
    ],
  }] }] });
  const tooltips = [...html.matchAll(/class="fair-share-marker"[^>]*data-fast-tooltip="([^"]*)"/g)]
    .map((match) => match[1]);
  assert.ok(tooltips.every((text) => !/Account:|Visible rank:|&#10;/.test(text)));
  assert.deepEqual(tooltips, ['account_a: 2/10',
    'account_b: 7/10']);
  for (const track of html.matchAll(/<div class="fair-share-track[^>]*>/g)) {
    assert.doesNotMatch(track[0], /data-fast-tooltip=|title=/);
  }
  assert.match(html, /\.fair-share-marker:hover\{outline:1px solid var\(--vscode-focusBorder\)\}/);
  assert.doesNotMatch(html, /Startup dry run|Matched by:/);
});

test('fair-share marker tooltips escape account names and cover single and missing associations', () => {
  const html = renderStatus({ clusters: [{ name: 'cluster_a', reachable: true, partitions: [{
    name: 'gpu', gpus: { total: 0 }, fair_share: [
      { account: '<project>"', factor: 0.5, rank: 1, total: 2 },
    ],
  }, { name: 'cpu', gpus: { total: 0 }, fair_share: [] }] }] });
  assert.match(html, /data-fast-tooltip="&lt;project&gt;&quot;: 1\/2"/);
  assert.equal((html.match(/class="fair-share-marker"/g) || []).length, 1);
  for (const track of html.matchAll(/<div class="fair-share-track[^>]*>/g)) {
    assert.doesNotMatch(track[0], /data-fast-tooltip=|title=/);
  }
});

test('account hover boxes fit their text and constrain long names to the visible sidebar', () => {
  const html = renderStatus({ clusters: [] });
  const styles = html.match(/\.fast-tooltip\{([^}]*)\}/)[1];
  assert.match(styles, /box-sizing:border-box;width:max-content/);
  assert.match(styles, /max-width:min\(220px,calc\(100vw - 8px\)\)/);
  assert.match(styles, /overflow-wrap:anywhere/);
  assert.match(html, /const viewportWidth = document\.documentElement\.clientWidth/);
  assert.match(html, /fastTooltip\.style\.maxWidth = Math\.max\(0, Math\.min\(220, viewportWidth - 8\)\)/);
  assert.match(html, /viewportWidth - tooltipBounds\.width - 4/);
  assert.match(html, /addEventListener\('resize', hideFastTooltip\)/);
});

test('SSH Sessions popup title capitalizes Sessions', () => {
  const html = renderStatus({ clusters: [] });
  assert.match(html, /<h2 id="sessions-dialog-title">SSH Sessions<\/h2>/);
});

test('SSH error wording does not disable individual or group login', () => {
  const sessions = { machines: ['raven', 'viper'].map((name) => ({
    name, session_open: false, credential_group: 'mpcdf',
    error: 'Server is in maintenance. Permission denied.',
  })) };
  const html = renderStatus({ clusters: [{ name: 'raven' }, { name: 'viper' }] }, {}, {}, { sessions });
  assert.equal((html.match(/>Log in<\/button>/g) || []).length, 2);
  assert.match(html, /Log into all machines/);
  assert.doesNotMatch(html, /login-blocked/);
});

test('cluster disclosure triangles share the storage icon column and keep native details semantics', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', reachable: true, partitions: [] }] });
  assert.match(html, /<details class="cluster-group"[^>]*><summary><span class="cluster-disclosure" aria-hidden="true"><\/span><span class="cluster-summary">/);
  assert.match(html, /\.cluster-group>summary\{[^}]*position:relative;padding-left:18px;list-style:none/);
  assert.match(html, /\.cluster-disclosure\{position:absolute;left:0;top:0;[^}]*width:14px;height:14px/);
  assert.match(html, /\.cluster-group\[open\]>summary>\.cluster-disclosure::before\{transform:rotate\(90deg\)\}/);
});

test('Fairshare is compact and only capacity count text shares its muted color', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', partitions: [{ name: 'gpu', gpus: { total: 4, schedulable_idle: 2 } }] }] });
  assert.match(html, /class="fair-share-title">Fairshare<\/span>/);
  assert.doesNotMatch(html, /class="fair-share-title">Fair share/);
  assert.match(html, /\.fair-share-title,\.partition-availability \.availability-count\{color:var\(--vscode-descriptionForeground\)\}/);
  assert.match(html, /\.available\{background:var\(--cluster-watcher-green\)\}/);
});

test('partition cards have scoped job bars and waits above Fairshare and capacity', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', user_jobs: { running: 9 }, partitions: [{
    name: 'gpu-a', user_jobs: { running: 2, pending: 1, depending: 1, held: 1, failed_dependency: 1 },
    user_gpu_hours: { running: 3 }, gpus: { total: 4, schedulable_idle: 1 },
  }] }] });
  const card = html.match(/<article class="card partition-card"[^>]*>.*?<\/article>/s)[0];
  for (const group of ['RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY']) {
    assert.ok(card.includes(`data-args="[&quot;${group}&quot;,&quot;inf&quot;,&quot;gpu-a&quot;]"`));
  }
  assert.match(card, /2 running jobs\n3 GPU-hours remaining/);
  assert.doesNotMatch(card, /9 running jobs/);
  assert.ok(card.indexOf('cluster-job-track') < card.indexOf('partition-specs'));
  assert.ok(card.indexOf('class="partition-waits"') < card.indexOf('class="partition-fair-share"'));
  assert.ok(card.indexOf('class="partition-fair-share"') < card.indexOf(' nodes</span>'));
  assert.ok(card.indexOf('class="partition-waits"') < card.indexOf('class="launchability"'));
  assert.match(html, /<\/details><hr class="cluster-service-separator"><div class="service-summary"/);
  const direct = renderStatus({ clusters: [{ name: 'lab', scheduler: 'direct',
    direct_members: [{ name: 'wks-a', user_jobs: { running: 1 } }],
  }] });
  assert.match(direct, /data-args="\[&quot;RUNNING&quot;,&quot;lab&quot;,&quot;wks-a&quot;\]"/);
});

test('partition jumps highlight only exact matching cards in the chosen cluster and state', () => {
  const html = renderJobs({ jobs: [{ cluster: 'inf', partition: 'gpu-a', job_id: '1', state: 'RUNNING' }] });
  assert.match(html, /data-job-partition="gpu-a"/);
  const start = html.indexOf("if (event.data?.type !== 'jumpGroup') return;");
  const end = html.indexOf("\n  });\n  document.addEventListener('click'", start);
  assert.ok(start > 0 && end > start);
  // Execute the actual generated webview handler against a small DOM stand-in.
  const handle = new Function('event', 'document', 'api', 'remember', 'setTimeout', 'clearTimeout',
    `let highlightedGroupCards = []; let groupHighlightTimer; ${html.slice(start, end)}`);
  const card = (ref, partition) => ({
    dataset: { jobRef: ref, jobPartition: partition },
    highlighted: false, scrolled: false,
    classList: { add() { this.owner.highlighted = true; }, remove() {} },
    scrollIntoView() { this.scrolled = true; },
  });
  for (const state of ['RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY']) {
    const cards = [card('inf/1', 'gpu-a'), card('inf/2', 'gpu-ab'), card('other/3', 'gpu-a'),
      card('inf/4', 'gpu-b, gpu-a*'), card('inf/5', 'gpu-b')];
    cards.forEach(item => { item.classList.owner = item; });
    const target = { dataset: { disclosureKey: `group:active:${state}` }, open: false,
      querySelectorAll: () => cards };
    const missing = [];
    handle({ data: { type: 'jumpGroup', group: state, cluster: 'inf', partition: 'gpu-a' } },
      { querySelectorAll: () => [target] }, { postMessage: message => missing.push(message) },
      () => {}, () => 1, () => {});
    assert.deepEqual(cards.map(item => item.highlighted), [true, false, false, true, false]);
    assert.equal(cards[0].scrolled, true);
    assert.equal(target.open, true);
    assert.equal(missing.length, 0);
  }
});

test('every My Jobs state groups cards by cluster then partition then newest submission', () => {
  const jobs = [];
  for (const [group, state, reason] of [
    ['running', 'RUNNING', ''], ['pending', 'PENDING', 'Priority'],
    ['depending', 'PENDING', 'Dependency'], ['held', 'PENDING', 'JobHeldUser'],
    ['completed', 'COMPLETED', ''], ['cancelled', 'CANCELLED', ''],
  ]) {
    for (const [id, cluster, partition, date] of [
      ['z', 'zeta', 'gpu1', '2026-12-23'], ['ten', 'alpha', 'gpu10', '2026-12-23'],
      ['old', 'alpha', 'gpu2', '2026-12-21'], ['new', 'alpha', 'gpu2', '2026-12-22'],
    ]) jobs.push({ cluster, partition, job_id: `${group}-${id}`, state, reason, submit_at: `${date}T10:00:00Z` });
  }
  const refs = [...renderJobs({ jobs }).matchAll(/data-job-ref="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(refs, ['running', 'pending', 'depending', 'held', 'completed', 'cancelled'].flatMap(group =>
    [`alpha/${group}-new`, `alpha/${group}-old`, `alpha/${group}-ten`, `zeta/${group}-z`]));
});

test('personal GPU and full or shared node allocations split red before green', () => {
  const partition = { name: 'gpu', gpus: { total: 8, allocated: 6, allocated_to_user: 3, schedulable_idle: 2 },
    node_states: { IDLE: 1, MIXED: 2, ALLOCATED: 1 }, user_nodes: { full: 1, partial: 1 }, user_node_states: { ALLOCATED: 1, MIXED: 1 } };
  const html = renderStatus({ clusters: [{ name: 'inf', partitions: [partition] }] });
  const card = html.match(/<article class="card partition-card"[^>]*>.*?<\/article>/s)[0];
  assert.match(card, /class="unavailable" style="width:37.5%"[^>]*><\/span><span class="allocated-mine" style="width:37.5%"[^>]*><\/span><span class="available" style="width:25%"/);
  assert.match(card, /class="unavailable" style="width:25%"[^>]*><\/span><span class="allocated-mine" style="width:50%"[^>]*><\/span><span class="available" style="width:25%"/);
  assert.match(card, /3 GPUs allocated to you/);
  assert.match(card, /1 partially allocated\n1 fully allocated/);
  assert.match(card, />8 GPUs</);
  assert.match(card, />4 nodes</);
  assert.match(html, /\.allocated-mine\{[^}]*background:#2563eb\}/);
  assert.doesNotMatch(html, /allocated-mine-partial/);
  partition.gpus.allocated_to_user = 99;
  const raced = renderStatus({ clusters: [{ name: 'inf', partitions: [partition] }] });
  assert.match(raced, /class="allocated-mine" style="width:75%"/);
  assert.doesNotMatch(raced, /width:-/);
});


test('capacity segments have isolated hover labels and matching keyboard highlights', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', partitions: [{ name: 'gpu',
    gpus: { total: 8, allocated: 6, allocated_to_user: 3, schedulable_idle: 2 },
    node_states: { IDLE: 1, MIXED: 2, ALLOCATED: 1 }, user_nodes: { full: 1, partial: 1 }, user_node_states: { ALLOCATED: 1, MIXED: 1 },
  }] }] });
  const bars = [...html.matchAll(/<div class="availability"([^>]*)>(.*?)<\/div>/gs)];
  assert.equal(bars.length, 2);
  const expected = [
    ['3 allocated', '3 GPUs allocated to you', '2 idle'],
    ['1 mixed', '1 partially allocated\n1 fully allocated', '1 node free'],
  ];
  bars.forEach(([, attributes, content], index) => {
    assert.doesNotMatch(attributes, /data-fast-tooltip|title=/);
    const segments = [...content.matchAll(/<span class="([^"]+)"[^>]*>/g)];
    assert.deepEqual(segments.map(match => match[1]), ['unavailable', 'allocated-mine', 'available']);
    assert.deepEqual(segments.map(match => /data-fast-tooltip="([^"]*)"/.exec(match[0])[1]), expected[index]);
    segments.forEach(match => {
      assert.match(match[0], /tabindex="0" role="img"/);
      assert.equal(/aria-label="([^"]*)"/.exec(match[0])[1], /data-fast-tooltip="([^"]*)"/.exec(match[0])[1]);
    });
  });
  assert.match(html, /\.availability>\[data-fast-tooltip\]:hover,\.availability>\[data-fast-tooltip\]:focus-visible\{box-shadow:inset 0 0 0 1px #fff\}/);
});

test('blue node tooltip omits zero categories and zero-sized segments are absent', () => {
  for (const [full, partial, label] of [
    [2, 0, '2 fully allocated'], [0, 2, '2 partially allocated'],
  ]) {
    const html = renderStatus({ clusters: [{ name: 'inf', partitions: [{ name: 'gpu',
      gpus: { total: 0 }, node_states: { MIXED: 2 }, user_nodes: { full, partial },
    }] }] });
    const bars = [...html.matchAll(/<div class="availability(?: empty-gpus)?"([^>]*)>(.*?)<\/div>/gs)];
    const nodes = bars[1][2];
    assert.match(nodes, /class="allocated-mine" style="width:100%"/);
    assert.equal(/data-fast-tooltip="([^"]*)"/.exec(nodes)[1], label);
    assert.equal((nodes.match(/<span /g) || []).length, 1);
    assert.match(bars[0][1], /data-fast-tooltip="No GPUs"/);
    assert.equal(bars[0][2], '');
  }
  const html = renderStatus({ clusters: [{ name: 'inf', partitions: [{ name: 'gpu',
    gpus: { total: 4, schedulable_idle: 4 }, node_states: { IDLE: 1 }, user_nodes: { full: 0, partial: 0 },
  }] }] });
  const bars = [...html.matchAll(/<div class="availability"([^>]*)>(.*?)<\/div>/gs)];
  for (const [, , content] of bars) {
    assert.doesNotMatch(content, /allocated-mine|class="unavailable"/);
    assert.match(content, /class="available" style="width:100%"/);
  }
});


test('red GPU tooltip restores unavailable states and excludes personal allocations and idle GPUs', () => {
  const nodes = [
    { state: 'MIXED', gpus: { total: 4, allocated: 3, schedulable_idle: 1 } },
    ...['RESERVED', 'DOWN', 'DRAINED', 'POWERED_OFF'].map(state => ({ state,
      gpus: { total: 1, allocated: 0, schedulable_idle: 0 } })),
  ];
  const partition = { name: 'gpu', nodes, gpus: { total: 8, allocated: 3,
    allocated_to_user: 2, schedulable_idle: 1,
    unavailable_by_state: { RESERVED: 1, DOWN: 1, DRAINED: 1, POWERED_OFF: 1 } } };
  for (const compact of [false, true]) {
    const source = { ...partition, nodes: compact ? undefined : nodes };
    const html = renderStatus({ clusters: [{ name: 'inf', partitions: [source] }] });
    const content = [...html.matchAll(/<div class="availability"[^>]*>(.*?)<\/div>/gs)][0][1];
    const tips = [...content.matchAll(/data-fast-tooltip="([^"]*)"/g)].map(match => match[1]);
    assert.deepEqual(tips, [
      '1 allocated, 1 reserved, 1 drained, 1 down, 1 powered off', '2 GPUs allocated to you', '1 idle',
    ]);
    assert.doesNotMatch(tips[0], /idle|to you|0 allocated/);
    assert.match(html, />8 GPUs</);
    source.gpus = { ...source.gpus, allocated_to_user: 3 };
    assert.equal(gpuAvailabilityTitle(source, true), '1 reserved, 1 drained, 1 down, 1 powered off');
  }
});


test('red node breakdown excludes personal and idle nodes and omits zero counts', () => {
  const partition = { name: 'gpu', node_states: { MIXED: 3, ALLOCATED: 2, IDLE: 1,
    RESERVED: 1, DOWN: 1, DRAINED: 0 }, user_nodes: { full: 2, partial: 1 },
    user_node_states: { MIXED: 1, ALLOCATED: 2 }, gpus: { total: 0 } };
  const html = renderStatus({ clusters: [{ name: 'inf', partitions: [partition] }] });
  const nodes = [...html.matchAll(/<div class="availability(?: empty-gpus)?"[^>]*>(.*?)<\/div>/gs)][1][1];
  const red = /class="unavailable"[^>]*data-fast-tooltip="([^"]*)"/.exec(nodes)[1];
  assert.equal(red, '2 mixed, 1 reserved, 1 down');
  assert.doesNotMatch(red, /0 |idle|allocated|drained/);
  assert.match(html, /aria-label="8 nodes" title="8 nodes">8 nodes<\/span>/);
  const full = { ...partition, user_node_states: undefined, nodes: [
    ...Array.from({ length: 3 }, (_, i) => ({ state: 'MIXED', user_usage: { node: i === 0 ? 'partial' : null } })),
    ...Array.from({ length: 2 }, () => ({ state: 'ALLOCATED', user_usage: { node: 'full' } })),
    ...['IDLE', 'RESERVED', 'DOWN'].map(state => ({ state, user_usage: { node: null } })),
  ] };
  assert.equal(availabilityTitle(full, true), red);
  assert.equal(availabilityTitle({ node_states: { IDLE: 2, DOWN: 0 }, available: false }, true), '2 partition unavailable');
  assert.equal(availabilityTitle({ reported_nodes: 3 }, true), '3 unknown');
  assert.equal(availabilityTitle({ node_states: { MIXED: 4 }, user_nodes: { partial: 2 } }, true), '2 unknown');
});

test('zero GPUs uses the empty job-track color, while fully occupied and unknown GPUs remain distinct', () => {
  const snapshot = { clusters: [
    { name: 'slurm', partitions: [
      { name: 'cpu', gpus: { total: 0 } },
      { name: 'busy', gpus: { total: 2, allocated: 2 } },
    ] },
    { name: 'workstations', scheduler: 'direct', direct_members: [
      { name: 'cpu-only', hardware: { gpu_count: 0 } }, { name: 'unknown' },
    ] },
  ] };
  const html = renderStatus(snapshot);
  const card = name => html.split('data-partition="' + name + '"')[1].split('</article>')[0];
  assert.match(html, /\.cluster-job-track,\.availability\.empty-gpus\{background:/);
  for (const name of ['cpu', 'cpu-only']) {
    assert.match(card(name), /class="availability empty-gpus"[^>]+aria-label="No GPUs"[^>]*><\/div>/);
    assert.match(card(name), />0 GPUs<\/span>/);
  }
  assert.doesNotMatch(card('busy'), /empty-gpus/);
  assert.match(card('busy'), /class="unavailable" style="width:100%"/);
  assert.match(card('unknown'), /\? GPUs/);
  assert.doesNotMatch(card('unknown'), /empty-gpus/);
});

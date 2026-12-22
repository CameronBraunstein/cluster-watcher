'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { renderStatus } = require('../renderers');
const { frameDocument } = require('../browser-entry');
const { storageRows, formatBytes, STORAGE_CSS } = require('../storage');

const row = { name: 'scratch', path: '/scratch/project', metric: 'filesystem',
  used_bytes: 600 * 1024, available_bytes: 300 * 1024, total_bytes: 1000 * 1024,
  used_percent: 66.67, status: 'ok', stale: false, error: null, updated_at: '2026-12-16T12:00:00Z' };

test('filesystem text remains beneath the job bar in a collapsed cluster across hosts', () => {
  const html = renderStatus({ clusters: [{ name: 'inf', user_jobs: { running: 1 }, storage: [row], partitions: [] }] }, { 'cluster:inf': false });
  const group = html.match(/<details class="cluster-group"[^>]*><summary>(.*?)<\/summary>/s);
  assert.doesNotMatch(group[0], /data-disclosure-key="cluster:inf" open/);
  assert.ok(group[1].indexOf('cluster-storage') > group[1].indexOf('cluster-job-track'));
  assert.match(group[1], /data-storage="\/scratch\/project" tabindex="0" role="meter"/);
  assert.match(group[1], /class="storage-name">scratch<\/span>/);
  assert.doesNotMatch(group[1], /storage-track|class="storage-fill"/);
  assert.doesNotMatch(group[1], /% used/);
  assert.match(group[1], /class="storage-value">307 KB left<\/span>/);
  assert.match(group[1], /614 KB used; 307 KB available; 1 MB total/);
  assert.match(group[1], /not a project quota or directory size/);
  assert.match(frameDocument(html, 'status'), /class="cluster-storage"/);
});

test('storage errors preserve old capacity and distinguish missing data from zero usage', () => {
  const stale = storageRows([{ ...row, status: 'error', stale: true, error: 'Timed out' }]);
  assert.match(stale, /storage-stale/);
  assert.match(stale, /storage-warning/);
  assert.match(stale, /class="storage-value">307 KB left/);
  assert.doesNotMatch(stale, /% used/);
  assert.match(stale, /Last known reading/);
  const missing = storageRows([{ status: 'error', error: 'Permission denied' }]);
  assert.match(missing, /Unavailable/);
  assert.doesNotMatch(missing, /aria-valuenow|0% used/);
  assert.match(storageRows([{ status: 'loading' }]), /Loading…/);
  assert.match(storageRows([{ ...row, used_percent: 0, used_bytes: 0 }]), /class="storage-value">307 KB left/);
  assert.match(storageRows([{ ...row, used_percent: 100 }]), /class="storage-value">307 KB left/);
});

test('storage labels and errors are escaped and invalid capacities cannot inject CSS', () => {
  const html = storageRows([{ ...row, name: '<img>', path: '/"<script>', error: '<script>bad</script>', used_percent: '5; color:red' }]);
  assert.doesNotMatch(html, /<img>|<script>|width:5;|color:red/);
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /&lt;script&gt;bad/);
  assert.equal(formatBytes(1000 ** 4), '1 TB');
  assert.equal(formatBytes(-1), 'Unavailable');
});

test('clusters without storage have no extra storage row', () => {
  const html = renderStatus({ clusters: [{ name: 'old-backend', partitions: [] }] });
  assert.doesNotMatch(html, /class="cluster-storage"/);
});

test('storage shows names and capacity without bars in all states', () => {
  for (const status of ['ok', 'loading', 'error']) {
    const html = storageRows([{ ...row, name: 'project <scratch>', status,
      used_percent: status === 'ok' ? 66.67 : null, error: status === 'error' ? 'Timed out' : null }]);
    assert.doesNotMatch(html, /storage-track|class="storage-fill"|% used/);
    assert.match(html, /class="storage-name">project &lt;scratch&gt;<\/span>/);
    const label = status === 'ok' ? '307 KB left' : status === 'loading' ? 'Loading…' : 'Unavailable';
    assert.ok(html.includes('class="storage-value">' + label));
  }
});

test('remaining space selects whole-number units without a used/total fraction', () => {
  for (const [total, expected] of [[200.2e12, '200 TB'], [8e9, '8 GB'],
    [2e15, '2 PB'], [1e12, '1 TB'], [100, '100 B'], [1000, '1 KB']]) {
    assert.equal(formatBytes(total), expected);
    const html = storageRows([{ ...row, total_bytes: total * 3, used_bytes: total, available_bytes: total }]);
    assert.ok(html.includes('class="storage-value">' + expected + ' left</span>'));
  }
});

test('circular occupancy starts at the top and fills clockwise from green to red', () => {
  assert.match(STORAGE_CSS, /conic-gradient\(from 0deg/);
  for (const [percent, color] of [[0, '22,163,74'], [37.5, '128,171,41'],
    [75, '234,179,8'], [87.5, '227,109,23'], [100, '220,38,38']]) {
    const html = storageRows([{ ...row, used_percent: percent }]);
    assert.ok(html.includes('--storage-fill:' + percent + '%;--storage-color:rgb(' + color + ')'));
    assert.ok(html.includes('aria-valuenow="' + percent + '"'));
    assert.match(html, /class="storage-circle" aria-hidden="true"/);
  }
});

test('unknown and invalid capacities never resemble an empty disk', () => {
  for (const change of [{ used_percent: null }, { used_percent: NaN }, { used_percent: 101 },
    { used_percent: -1 }, { total_bytes: 0 }, { used_bytes: Infinity }, { used_bytes: row.total_bytes + 1 }]) {
    const html = storageRows([{ ...row, ...change }]);
    assert.match(html, /storage-circle storage-unknown/);
    assert.match(html, /role="group"/);
    assert.doesNotMatch(html, /--storage-fill:|aria-valuenow=/);
  }
});

test('unnamed storage omits its label rather than using the path basename', () => {
  for (const name of [null, undefined, '']) {
    const html = storageRows([{ ...row, name }]);
    assert.doesNotMatch(html, /class="storage-name"/);
    assert.match(html, /class="storage-value">307 KB left/);
  }
});

test('directory details stay in tooltips while the visible text shows only remaining space', () => {
  const html = storageRows([{ ...row, directory: { status: 'ok', used_bytes: 4096 } }]);
  assert.match(html, /class="storage-value">307 KB left<\/span>/);
  assert.match(html, /Directory disk usage: 4 KB/);
  assert.doesNotMatch(html, /class="storage-directory|filesystem used<\/span>/);
  assert.match(html, /aria-valuenow="66.67"/); // Circle still represents filesystem utilization.
  const equal = storageRows([{ ...row, directory: { status: 'ok', used_bytes: row.used_bytes } }]);
  assert.doesNotMatch(equal, /class="storage-directory/);
  assert.match(equal, /Directory disk usage: 614 KB/); // Details remain in tooltip.
  const zero = storageRows([{ ...row, directory: { status: 'ok', used_bytes: 0 } }]);
  assert.match(zero, /Directory disk usage: 0 B/);
});

test('directory failures retain known bytes without hiding filesystem data', () => {
  const html = storageRows([{ ...row, directory: { status: 'error', used_bytes: 4096,
    stale: true, error: 'Timed out <script>', updated_at: '2026-12-16T12:00:00Z' } }]);
  assert.match(html, /Directory: last known reading; the latest scan failed/);
  assert.match(html, /Directory disk usage: 4 KB/);
  assert.match(html, /storage-warning/);
  assert.match(html, /Directory latest update:/);
  assert.match(html, /Timed out &lt;script&gt;/);
  assert.doesNotMatch(html, /class="storage-row storage-stale"/);
  for (const [status, text] of [['loading', 'Directory loading…'], ['error', 'Directory unavailable']]) {
    const missing = storageRows([{ ...row, directory: { status } }]);
    assert.ok(missing.includes(text));
    assert.match(missing, /class="storage-value">307 KB left/);
  }
  const failedFilesystem = storageRows([{ ...row, used_percent: null, error: 'df failed',
    directory: { status: 'ok', used_bytes: 4096 } }]);
  assert.match(failedFilesystem, /Directory disk usage: 4 KB/);
  assert.match(failedFilesystem, /storage-unknown/);
});

test('auto mount-root decisions hide directory text without a warning', () => {
  const html = storageRows([{ ...row, directory: { status: 'skipped', reason: 'mount_root', error: null } }]);
  assert.match(html, /Directory scan skipped: this path is a mount root/);
  assert.match(html, /class="storage-value">307 KB left/);
  assert.doesNotMatch(html, /class="storage-directory|storage-warning|Directory unavailable/);
});

test('quota usage has an explicit filesystem-wide scope and separate limits', () => {
  const quota = { status: 'ok', used_bytes: 420e9, soft_limit_bytes: 500e9, hard_limit_bytes: 600e9,
    scope: 'user_filesystem', username: 'alice', filesystem: 'server:/home', updated_at: row.updated_at };
  const html = storageRows([{ ...row, quota }]);
  assert.match(html, /420 GB used;/);
  assert.match(html, /not just this directory/);
  assert.match(html, /soft limit: 500 GB; hard limit: 600 GB/);
  assert.doesNotMatch(html, /class="storage-directory/);
  assert.match(html, /aria-valuenow="66.67"/);
  const stale = storageRows([{ ...row, quota: { ...quota, stale: true, error: 'Quota failed <script>' } }]);
  assert.match(stale, /420 GB used;/);
  assert.match(stale, /Quota failed &lt;script&gt;/);
  assert.match(stale, /storage-warning/);
  const missing = storageRows([{ ...row, quota: { status: 'error', error: 'Unsupported' } }]);
  assert.match(missing, /User usage unavailable/);
  const loading = storageRows([{ ...row, quota: { status: 'loading' } }]);
  assert.match(loading, /User usage loading/);
});

test('expired cached readings are distinguished from failed refreshes', () => {
  const html = storageRows([{ ...row, cached: true, stale: true,
    directory: { status: 'ok', used_bytes: 4096, cached: true, stale: true },
    quota: { status: 'ok', used_bytes: 4096, cached: true, stale: true } }]);
  assert.match(html, /Cached filesystem reading; awaiting refresh/);
  assert.match(html, /Cached directory reading; awaiting refresh/);
  assert.match(html, /Cached quota reading; awaiting refresh/);
  assert.doesNotMatch(html, /latest check failed|latest scan failed|storage-warning/);
});

test('shared storage tooltips identify the collector while keeping names optional', () => {
  const html = storageRows([{ ...row, name: null, clusters: ['inf', 'wks'], collector: 'inf' }]);
  assert.match(html, /Checked via: inf/);
  assert.doesNotMatch(html, /class="storage-name"/);
});


test('storage circles occupy a left gutter so text aligns with cluster names', () => {
  assert.match(STORAGE_CSS, /\.cluster-storage\{[^}]*margin:3px 0 0 -18px;min-width:0/);
  assert.match(STORAGE_CSS, /\.storage-row\{position:relative;[^}]*padding-left:18px;min-height:14px/);
  assert.match(STORAGE_CSS, /\.storage-circle\{position:absolute;left:0;top:0/);
  assert.doesNotMatch(STORAGE_CSS, /--cluster-label-column/);
});


test('remaining space uses available bytes, excluding reserved space, and preserves zero', () => {
  const html = storageRows([{ ...row, total_bytes: 10e12, used_bytes: 6e12, available_bytes: 3e12 }]);
  assert.match(html, /class="storage-value">3 TB left<\/span>/);
  assert.doesNotMatch(html, /class="storage-value">4 TB/);
  assert.match(storageRows([{ ...row, available_bytes: 0 }]), /class="storage-value">0 B left<\/span>/);
});

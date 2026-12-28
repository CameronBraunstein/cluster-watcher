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
  assert.match(group[1], /class="storage-value">307 KB free<\/span>/);
  assert.match(group[1], /Used: 614 KB\nAvailable: 307 KB\nTotal: 1.02 MB/);
  assert.doesNotMatch(group[1], /not a project quota|Latest update|Filesystem usage/);
  assert.match(frameDocument(html, 'status'), /class="cluster-storage"/);
});

test('storage errors preserve old capacity and distinguish missing data from zero usage', () => {
  const stale = storageRows([{ ...row, status: 'error', stale: true, error: 'Timed out' }]);
  assert.match(stale, /storage-stale/);
  assert.match(stale, /storage-warning/);
  assert.match(stale, /class="storage-value">307 KB free/);
  assert.doesNotMatch(stale, /% used/);
  assert.match(stale, /Showing the last known filesystem reading/);
  const missing = storageRows([{ status: 'error', error: 'Permission denied' }]);
  assert.match(missing, /Unavailable/);
  assert.doesNotMatch(missing, /aria-valuenow|0% used/);
  assert.match(storageRows([{ status: 'loading' }]), /Loading…/);
  assert.match(storageRows([{ ...row, used_percent: 0, used_bytes: 0 }]), /class="storage-value">307 KB free/);
  assert.match(storageRows([{ ...row, used_percent: 100 }]), /class="storage-value">307 KB free/);
});

test('storage labels and errors are escaped and invalid capacities cannot inject CSS', () => {
  const html = storageRows([{ ...row, name: '<img>', path: '/"<script>', error: '<script>bad</script>', used_percent: '5; color:red' }]);
  assert.doesNotMatch(html, /<img>|<script>|width:5;|color:red/);
  assert.match(html, /&lt;img&gt;/);
  assert.match(html, /&lt;script&gt;bad/);
  assert.equal(formatBytes(1000 ** 4), '1.00 TB');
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
    const label = status === 'ok' ? '307 KB free' : status === 'loading' ? 'Loading…' : 'Unavailable';
    assert.ok(html.includes('class="storage-value">' + label));
  }
});

test('remaining space selects three-significant-digit units without a used/total fraction', () => {
  for (const [total, expected] of [[200.2e12, '200 TB'], [8e9, '8.00 GB'],
    [2e15, '2.00 PB'], [1e12, '1.00 TB'], [100, '100 B'], [1000, '1.00 KB']]) {
    assert.equal(formatBytes(total), expected);
    const html = storageRows([{ ...row, total_bytes: total * 3, used_bytes: total, available_bytes: total }]);
    assert.ok(html.includes('class="storage-value">' + expected + ' free</span>'));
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
    assert.match(html, /class="storage-value">307 KB free/);
  }
});

test('storage tooltip has only path and filesystem capacities despite legacy auxiliary readings', () => {
  const expected = '/scratch/project\nUsed: 614 KB\nAvailable: 307 KB\nTotal: 1.02 MB';
  for (const extra of [
    { directory: { status: 'ok', used_bytes: 4096 } },
    { directory: { status: 'error', used_bytes: 4096, error: 'Old du timeout' } },
    { directory: { status: 'skipped', reason: 'mount_root' } },
    { quota: { status: 'ok', used_bytes: 42, soft_limit_bytes: 100, hard_limit_bytes: 200 } },
    { quota: { status: 'error', error: 'Old quota timeout' } },
    { cached: true, stale: true, collector: 'inf', clusters: ['inf', 'wks'] },
  ]) {
    const html = storageRows([{ ...row, ...extra }]);
    assert.equal(/data-fast-tooltip="([^"]*)"/.exec(html)[1], expected);
    assert.doesNotMatch(html, /storage-warning|Directory|Quota|Checked via|Latest update/);
    assert.match(html, /class="storage-value">307 KB free/);
  }
});

test('filesystem errors have their own warning tooltip without expanding the capacity tooltip', () => {
  const html = storageRows([{ ...row, stale: true, error: 'Connection timed out' }]);
  const tips = [...html.matchAll(/data-fast-tooltip="([^"]*)"/g)].map(match => match[1]);
  assert.equal(tips[0].split('\n').length, 4);
  assert.doesNotMatch(tips[0], /timed out|update|cached/i);
  assert.match(tips[1], /Storage refresh failed: Connection timed out/);
  assert.match(html, /class="storage-warning" tabindex="0" role="img"/);
});

test('storage circles occupy a left gutter so text aligns with cluster names', () => {
  assert.match(STORAGE_CSS, /\.cluster-storage\{[^}]*margin:3px 0 0 -18px;min-width:0/);
  assert.match(STORAGE_CSS, /\.storage-row\{position:relative;[^}]*padding-left:18px;min-height:14px/);
  assert.match(STORAGE_CSS, /\.storage-circle\{position:absolute;left:0;top:0/);
  assert.doesNotMatch(STORAGE_CSS, /--cluster-label-column/);
});


test('remaining space uses available bytes, excluding reserved space, and preserves zero', () => {
  const html = storageRows([{ ...row, total_bytes: 10e12, used_bytes: 6e12, available_bytes: 3e12 }]);
  assert.match(html, /class="storage-value">3.00 TB free<\/span>/);
  assert.doesNotMatch(html, /class="storage-value">4 TB/);
  assert.match(storageRows([{ ...row, available_bytes: 0 }]), /class="storage-value">0 B free<\/span>/);
});


test('remaining capacity keeps three significant digits including trailing decimals and unit boundaries', () => {
  for (const [bytes, expected] of [
    [144e9, '144 GB'], [27.43e9, '27.4 GB'], [27e9, '27.0 GB'],
    [3.523e9, '3.52 GB'], [1e9, '1.00 GB'], [999.9e9, '1.00 TB'],
    [999.4e9, '999 GB'], [99.99e9, '100 GB'], [0, '0 B'], [Infinity, 'Unavailable'],
  ]) assert.equal(formatBytes(bytes), expected);
});


test('quota rows show personal headroom and quota-specific four-line tooltip', () => {
  const html = storageRows([{ ...row, usage_source: 'quota', used_bytes: 73e9,
    total_bytes: 100e9, available_bytes: 27e9, used_percent: 73 }]);
  assert.match(html, /class="storage-value">27.0 GB free/);
  assert.match(html, /--storage-fill:73%/);
  const tooltip = /data-fast-tooltip="([^"]*)"/.exec(html)[1];
  assert.equal(tooltip, '/scratch/project\nQuota used: 73.0 GB\nQuota available: 27.0 GB\nQuota total: 100 GB');
});

test('over-quota usage replaces the circle with an exclamation and exact excess', () => {
  const html = storageRows([{ ...row, usage_source: 'quota', used_bytes: 110e9,
    total_bytes: 100e9, available_bytes: 0, used_percent: 100,
    stale: true, error: 'Quota check timed out' }]);
  assert.match(html, /class="storage-value">10.0 GB over/);
  assert.match(html, /class="storage-over" aria-hidden="true">❗/);
  assert.match(html, /Quota exceeded by 10.0 GB/);
  assert.doesNotMatch(html, /class="storage-circle"|--storage-fill:/);
  assert.match(html, /Quota used: 110 GB/);
  assert.match(html, /Showing the last known quota reading/);
  assert.doesNotMatch(html, /last known filesystem|storage-unknown/);
});


test('quota limit equality and filesystem fullness retain circles and free text', () => {
  for (const usage_source of ['quota', 'filesystem']) {
    const html = storageRows([{ ...row, usage_source, used_bytes: 100e9,
      total_bytes: 100e9, available_bytes: 0, used_percent: 100 }]);
    assert.match(html, /class="storage-value">0 B free/);
    assert.match(html, /class="storage-circle"/);
    assert.doesNotMatch(html, /storage-over|Quota exceeded|❗/);
  }
});

test('quota overage uses three significant digits, keeps tooltip compact, and recovers', () => {
  const quota = { ...row, usage_source: 'quota', name: 'nethome', used_bytes: 127.43e9,
    total_bytes: 100e9, available_bytes: 0, used_percent: 100 };
  const html = storageRows([quota]);
  assert.match(html, /class="storage-name">nethome/);
  assert.match(html, /class="storage-value">27.4 GB over/);
  assert.equal(/data-fast-tooltip="([^"]*)"/.exec(html)[1].split('\n').length, 4);
  const recovered = storageRows([{ ...quota, used_bytes: 73e9, available_bytes: 27e9, used_percent: 73 }]);
  assert.match(recovered, /class="storage-value">27.0 GB free/);
  assert.doesNotMatch(recovered, /storage-over|Quota exceeded|❗/);
});

test('only a configured analysis circle opens a scan and only its text owns the capacity tooltip', () => {
  const id = 'a'.repeat(64);
  const html = storageRows([{ ...row, analysis_id: id }]);
  assert.match(html, /<button[^>]+aria-label="Analyze disk usage for \/scratch\/project"[^>]+data-command="clusterWatcher.storageAnalysis"/);
  assert.ok(html.indexOf('</button>') < html.indexOf('data-fast-tooltip='));
  assert.doesNotMatch(storageRows([row, { ...row, analysis_id: '../etc' }]), /data-command=/);
});

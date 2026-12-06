'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { frameDocument, pollJson, readArchive, scriptJson } = require('../browser-entry');
const { jobKey, renderJobs, renderStatus } = require('../renderers');

test('checked-in browser bundle is reproducible from root and extension directories', { timeout: 10000 }, () => {
  const root = path.resolve(__dirname, '../..');
  const script = path.join(root, 'vscode/scripts/build-browser-ui.js');
  for (const cwd of [root, path.join(root, 'vscode')]) {
    execFileSync(process.execPath, [script, '--check'], { cwd, timeout: 5000 });
  }
});

test('browser embeds the actual VS Code documents with a scoped message bridge', () => {
  const jobs = renderJobs({ jobs: [{ cluster: 'inf', job_id: '42', name: 'training', state: 'RUNNING' }] });
  const browserJobs = frameDocument(jobs, 'jobs', { scrollY: 72 });
  assert.match(browserJobs, /<span class="name">training<\/span>/);
  assert.match(browserJobs, /<style>\s*:root\{color-scheme:dark;/);
  assert.match(browserJobs, /window\.acquireVsCodeApi = \(\) =>/);
  assert.match(browserJobs, /content\.getBoundingClientRect\(\)\.height/);
  assert.match(browserJobs, /<div id="browser-content">/);
  assert.doesNotMatch(browserJobs, /documentElement\.scrollHeight/);
  assert.match(browserJobs, /getState: \(\) => state/);
  assert.match(browserJobs, /"scrollY":72/);
  assert.equal((browserJobs.match(/<script nonce="[a-f0-9]+">/g) || []).length, 2);

  const status = renderStatus({ clusters: [{ name: 'inf', reachable: true, partitions: [] }] });
  const browserStatus = frameDocument(status, 'status');
  assert.match(browserStatus, /class="cluster-summary-name" title="inf">inf<\/span>/);
  assert.match(browserStatus, /window\.acquireVsCodeApi = \(\) =>/);
  assert.throws(() => frameDocument(status, 'unknown'), /missing its script nonce/);
});

test('desktop frames share the parent CSP nonce without allowing arbitrary inline scripts', () => {
  const nonce = '1234567890abcdef1234567890abcdef';
  const html = frameDocument(renderJobs({ jobs: [] }), 'jobs', {}, nonce);
  assert.equal((html.match(new RegExp(`<script nonce="${nonce}">`, 'g')) || []).length, 2);
  assert.match(html, new RegExp(`script-src 'nonce-${nonce}'`));
  assert.throws(() => frameDocument(renderJobs({ jobs: [] }), 'jobs', {}, 'unsafe'), /Invalid parent/);
});

test('browser skips unchanged ETag responses without rebuilding either view', async () => {
  const calls = [];
  const unchanged = await pollJson('/api/v1/jobs', '"old"', async (_path, options) => {
    calls.push(options.headers);
    return { status: 304, ok: false };
  });
  assert.deepEqual(unchanged, { notModified: true, etag: '"old"' });
  assert.equal(calls[0]['If-None-Match'], '"old"');
  const changed = await pollJson('/api/v1/jobs', '"old"', async () => ({
    status: 200, ok: true, headers: { get: () => '"new"' }, json: async () => ({ jobs: [] }),
  }));
  assert.deepEqual(changed, { payload: { jobs: [] }, etag: '"new"' });
});

test('shared browser renderer shows terminal groups and the browser archive', () => {
  const html = renderJobs({ jobs: [
    { cluster: 'inf', job_id: '1', name: 'failed job', state: 'FAILED' },
    { cluster: 'inf', job_id: '2', name: 'cancelled job', state: 'CANCELLED' },
  ], archived_jobs: [{ cluster: 'inf', job_id: '3', name: 'archived job', state: 'COMPLETED' }] });
  assert.match(html, /Failed \(Early\) \(1\)/);
  assert.match(html, /Cancelled \(1\)/);
  assert.match(html, /Archive \(1\)/);
  assert.match(html, /archived job/);
});

test('shared renderer also supports VS Code runtimes without global Web Crypto', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    assert.match(renderJobs({ jobs: [] }), /script-src 'nonce-[a-f0-9]{32}'/);
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
    else delete globalThis.crypto;
  }
});

test('browser bridge escapes stored state before inserting it into a script', () => {
  const serialized = scriptJson({ value: '</script><img src=x>' });
  assert.doesNotMatch(serialized, /<|>/);
  assert.deepEqual(JSON.parse(serialized), { value: '</script><img src=x>' });
});

test('browser imports the former dashboard archive without changing job identities', () => {
  const job = { cluster: 'inf', job_id: '42', submit_time: '2026-12-04T10:00:00Z' };
  const archive = readArchive({ getItem: () => JSON.stringify({ version: 1, jobs: [job], restored_jobs: [] }) });
  assert.deepEqual(archive.archived.get(jobKey(job)), job);
  assert.equal(archive.restored.size, 0);
  assert.equal(readArchive({ getItem: () => '{bad' }).archived.size, 0);
});

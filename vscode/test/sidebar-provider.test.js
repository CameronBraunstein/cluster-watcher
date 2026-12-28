'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

/** Load the view provider with a minimal VS Code stub for standalone tests. */
function extensionClasses() {
  const originalLoad = Module._load;
  try {
    Module._load = function load(request, parent, isMain) {
      if (request === 'vscode') return { commands: { executeCommand: async () => {} }, workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }) } };
      return originalLoad.call(this, request, parent, isMain);
    };
    return require('../extension');
  } finally {
    Module._load = originalLoad;
  }
}

function sidebarProviderClass() { return extensionClasses().SidebarProvider; }

test('a later service-reachable event keeps an overview received while the view was hidden', () => {
  const SidebarProvider = sidebarProviderClass();
  const provider = new SidebarProvider('status');
  provider.updateOverview({ overview_only: true, clusters: [{
    name: 'alpha', reachable: true, user_jobs: { running: 2, pending: 1, depending: 1 }, partitions: [],
  }] });

  assert.equal(provider.hasSuccessfulData, true);
  assert.equal(provider.showingData, false);
  provider.loading();
  assert.equal(provider.loadingState, false);

  const view = {
    webview: { html: '', onDidReceiveMessage() {} },
    onDidDispose() {},
  };
  provider.resolveWebviewView(view);
  assert.match(view.webview.html, /data-disclosure-key="cluster:alpha"><summary>/);
  assert.match(view.webview.html, /aria-label="2 running, 1 pending, 1 depending, 0 failed dependency"/);
  assert.doesNotMatch(view.webview.html, /Cluster Watcher is running\. Loading cluster status/);
});

test('a prior offline error still changes to Loading when the service returns', () => {
  const SidebarProvider = sidebarProviderClass();
  const provider = new SidebarProvider('status');
  provider.updateOverview({ overview_only: true, clusters: [{ name: 'alpha', user_jobs: {} }] });
  provider.error(new Error('Connection refused'));

  provider.loading();

  assert.equal(provider.loadingState, true);
  assert.equal(provider.errorState, undefined);
});

test('a slow status response keeps the prior cluster card and clears its notice on recovery', () => {
  const SidebarProvider = sidebarProviderClass();
  const provider = new SidebarProvider('status');
  provider.update({ generated_at: '2026-11-15T10:00:00Z', clusters: [{
    name: 'alpha', reachable: true, partitions: [], user_jobs: {},
  }] });
  const view = { webview: { html: '', onDidReceiveMessage() {} }, onDidDispose() {} };
  provider.resolveWebviewView(view);

  provider.refreshError(new Error('Cluster Watcher service request timed out'));
  assert.match(view.webview.html, /data-disclosure-key="cluster:alpha"/);
  assert.match(view.webview.html, /Status check timed out; showing the last update/);
  assert.doesNotMatch(view.webview.html, /No service found/);

  provider.checked(Date.now());
  assert.doesNotMatch(view.webview.html, /Status check timed out/);
  assert.match(view.webview.html, /data-disclosure-key="cluster:alpha"/);
});

test('one service timeout keeps the sidebar available, then repeated timeouts mark it offline', async () => {
  const { ServiceController } = extensionClasses();
  const availability = [];
  const client = {
    serviceInfo: async () => { throw new Error('Cluster Watcher service request timed out (/api/v1/service)'); },
    sessionInfo: async () => { throw new Error('Cluster Watcher service request timed out (/api/v1/sessions)'); },
  };
  const controller = new ServiceController(client, () => {}, {}, { updateServer() {} },
    () => {}, (available) => availability.push(available));
  controller.lifecycle.state = 'attached';

  await controller.refreshStatus();
  assert.equal(controller.lifecycle.state, 'attached');
  assert.match(controller.lifecycle.activity, /retrying/);
  assert.equal(availability.at(-1), true);

  await controller.refreshStatus();
  assert.equal(controller.lifecycle.state, 'attached');
  await controller.refreshStatus();
  assert.equal(controller.lifecycle.state, 'offline');
  assert.equal(availability.at(-1), false);
});


test('partition navigation retains its scope while My Jobs is still loading', async () => {
  const { JobsSidebarProvider } = extensionClasses();
  const provider = new JobsSidebarProvider({ get: (_key, fallback) => fallback, update: async () => {} });
  for (const group of ['RUNNING', 'PENDING', 'DEPENDING', 'HELD', 'FAILED_DEPENDENCY']) {
    await provider.revealGroup(group, 'inf', 'gpu-a');
    assert.deepEqual(provider.pendingGroup, { group, cluster: 'inf', partition: 'gpu-a' });
    assert.equal(provider.disclosures[`group:active:${group}`], true);
    provider.showingData = true;
    let received;
    provider.view = { webview: { postMessage: async message => { received = message; return true; } } };
    provider.receive({ type: 'ready' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(received, { type: 'jumpGroup', group, cluster: 'inf', partition: 'gpu-a' });
    assert.equal(provider.pendingGroup, undefined);
    provider.view = undefined;
  }
});

test('storage drill-down stays in the sidebar across refreshes and closes without stopping the scan', async () => {
  const calls = [], replies = [];
  let endpoint = 'http://127.0.0.1:8123/';
  const client = {
    url: () => new URL(endpoint),
    get: async path => { calls.push(path); return { state: 'running' }; },
    post: async path => { calls.push(path); return {}; },
  };
  const provider = new (sidebarProviderClass())('status', client);
  const id = 'a'.repeat(64);
  const view = { webview: { onDidReceiveMessage() {}, postMessage: reply => replies.push(reply) }, onDidDispose() {} };
  const payload = { clusters: [{ name: 'test', storage: [{ path: '/scratch', analysis_id: id }] }] };
  provider.update(payload);
  provider.resolveWebviewView(view);
  const html = view.webview.html;
  assert.match(html, /<dialog class="sessions-dialog storage-dialog"/);
  const open = () => provider.receive({ type: 'storageDialog', id, open: true });
  const request = (action, page = 0) => provider.receive({ type: 'storageRequest', id, seq: 1, action, page });
  open();
  await request('start');
  await request('read', 7);
  assert.deepEqual(replies.at(-1).result, { state: 'running' });
  assert.deepEqual(calls, ['/api/v1/storage-analysis/' + id + '/start', '/api/v1/storage-analysis/' + id + '?page=7']);
  provider.update({ ...payload, generated_at: '2026-01-02T03:04:05Z' });
  assert.equal(view.webview.html, html);
  provider.receive({ type: 'storageDialog', id, open: false });
  assert.notEqual(view.webview.html, html);
  assert.equal(calls.length, 2);
  await request('stop');
  assert.match(replies.at(-1).error, /Close the dialog/);
  open();
  await request('stop');
  assert.equal(calls.at(-1), '/api/v1/storage-analysis/' + id + '/stop');
  endpoint = 'http://127.0.0.1:8222/';
  await request('start');
  assert.match(replies.at(-1).error, /Close the dialog/);
  assert.equal(calls.length, 3);
});

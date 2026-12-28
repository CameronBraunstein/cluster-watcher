'use strict';

/** Real Electron renderer smoke test; all API responses are local fixtures. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');
const { app } = require('electron');
const { createDesktop, registerScheme } = require('../build/main.cjs');
const { CancellationTokenSource } = require('../ui.cjs');
const { assertDashboardLayout } = require('./layout.cjs');
const { assertDashboardTooltips } = require('./tooltips.cjs');
const { assertClusterKeyboardNavigation } = require('./accessibility.cjs');
const { assertStorageLayout } = require('./storage.cjs');
const { assertCapacityLayout } = require('./capacity-layout.cjs');
registerScheme();
app.setName('Cluster Watcher');
app.setDesktopName('org.clusterwatcher.Desktop.desktop');
if (process.platform === 'linux' && process.env.DISPLAY) app.commandLine.appendSwitch('ozone-platform', 'x11');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-watcher-desktop-smoke-'));
app.setPath('userData', root);
process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); } catch (_error) { /* Chromium may still hold its temporary profile. */ } });
const now = new Date().toISOString();
const holds = [];
let scanState = 'idle';
const fixture = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (request.url.startsWith('/api/v1/storage-analysis/' + 'a'.repeat(64))) {
    if (request.method === 'POST') scanState = request.url.endsWith('/start') ? 'running' : 'stopped';
    response.end(JSON.stringify({ state: scanState, cluster: 'demo', path: '/scratch/project', progress: {}, page: null }));
    return;
  }
  if (request.method === 'POST' && request.url === '/api/v1/jobs/demo/42/hold') {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      holds.push(JSON.parse(body));
      response.end(JSON.stringify({ job_id: '42', hold_requested_at: now }));
    });
    return;
  }
  const payload = request.url.startsWith('/api/v1/service')
    ? { schema_version: '1.0', pid: 1234, started_at: now, jobs_api_enabled: true }
    : request.url.startsWith('/api/v1/jobs')
      ? { schema_version: '1.0', generated_at: now, jobs: [{ cluster: 'demo', job_id: '42', name: 'Desktop smoke job', state: 'RUNNING', partition: 'gpu', gpu_count: 1, elapsed_seconds: 900, time_limit_seconds: 3600, submit_time: now }], clusters: [{ name: 'demo', reachable: true }] }
      : request.url.startsWith('/api/v1/snapshot')
        ? { schema_version: '1.0', generated_at: now, clusters: [{ name: 'demo', reachable: true,
          error: 'Refresh timed out', error_since: now, last_success_at: now,
          storage: [{ analysis_id: 'a'.repeat(64), name: 'scratch', path: '/scratch/project', status: 'ok', metric: 'filesystem',
            total_bytes: 147e12, used_bytes: 88.2e12, available_bytes: 58.8e12,
            used_percent: 60, updated_at: now, checked_at: now, stale: false, error: null,
            directory: { status: 'ok', used_bytes: 420e9, updated_at: now, error: null, stale: false },
            quota: { status: 'ok', scope: 'user_filesystem', username: 'alice', filesystem: 'server:/scratch',
              used_bytes: 500e9, soft_limit_bytes: 600e9, hard_limit_bytes: 800e9, updated_at: now, error: null, stale: false } }],
          user_jobs: { running: 1 }, partitions: [{
          name: 'gpu', cpus: { total: 128 }, gpus: { total: 8, allocated: 4, idle: 4, schedulable_idle: 4,
            models: [{ name: 'NVIDIA H100', vram_gb: 80, fp16_bf16_tensor_tflops: 756 }] },
          node_states: { IDLE: 1, ALLOCATED: 1 }, nodes: [],
          wait_estimates: [{ gpus: 1, estimated_wait_seconds: 0 }, { gpus: 2, estimated_wait_seconds: 1200 }],
        }] }] }
        : { schema_version: '1.0', machines: [] };
  response.end(JSON.stringify(payload));
});

void (async () => {
  let desktop;
  try {
    await new Promise((resolve) => fixture.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${fixture.address().port}/`;
    const settingsFile = path.join(root, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ backendUrl: url }));
    await app.whenReady();
    desktop = await createDesktop({ settingsFile, initialize: false, show: true });
    desktop.window.webContents.on('console-message', (event) => console.log('renderer:', event.message));
    desktop.window.webContents.on('preload-error', (_event, _path, error) => console.error(error));
    const deadline = Date.now() + 15000;
    let rendered = false;
    while (Date.now() < deadline) {
      rendered = await desktop.window.webContents.executeJavaScript(`(() => {
        const jobs = document.getElementById('jobs-frame')?.contentDocument?.body?.textContent || '';
        const status = document.getElementById('status-frame')?.contentDocument?.body?.textContent || '';
        return jobs.includes('Desktop smoke job') && status.includes('demo');
      })()`);
      if (rendered) break;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    assert.equal(rendered, true, 'Shared job and cluster cards did not render');
    await assertClusterKeyboardNavigation(desktop.window.webContents);
    console.log('Cluster Status keyboard navigation passed.');
    await assertStorageLayout(desktop.window.webContents);
    console.log('Storage layout passed.');
    await desktop.window.webContents.executeJavaScript(`(async () => {
      const dialog = document.querySelector('#analysis-dialog');
      const open = () => document.querySelector('#status-frame').contentDocument.querySelector('.storage-scan').click();
      const waitButton = async (id) => {
        for (let i = 0; i < 80; i++) {
          const b = dialog.querySelector('iframe').contentDocument?.getElementById(id);
          if (dialog.open && b && !b.disabled) return b;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw new Error('Storage analysis did not enable ' + id);
      };
      open();
      (await waitButton('start')).click();
      await waitButton('stop');
      dialog.querySelector('#analysis-close').click();
      await new Promise(resolve => setTimeout(resolve, 100));
      open();
      (await waitButton('stop')).click();
      await waitButton('start');
      dialog.close();
    })()`);
    assert.equal(scanState, 'stopped');
    await assertCapacityLayout(desktop.window.webContents);
    console.log('Capacity layout passed.');
    await assertDashboardLayout(desktop.window.webContents);
    await assertDashboardTooltips(desktop.window.webContents);
    const messages = await desktop.window.webContents.executeJavaScript(`(() => {
      const frame = document.getElementById('jobs-frame');
      const send = (ref) => window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { source: 'cluster-watcher-browser-frame', view: 'jobs', message: { type: 'missingJob', ref } },
      }));
      send('first'); send('second'); send('second');
      const dialog = document.getElementById('browser-dialog');
      const result = {
        open: dialog.open,
        title: document.getElementById('browser-dialog-title').textContent,
        body: document.getElementById('browser-dialog-body').textContent,
      };
      dialog.close();
      send('fresh');
      result.fresh = document.getElementById('browser-dialog-body').textContent;
      dialog.close();
      return result;
    })()`);
    assert.equal(messages.open, true);
    assert.equal(messages.title, 'Cluster Watcher — 2 updates');
    assert.match(messages.body, /Job first is not in My Jobs/);
    assert.equal(messages.body.match(/Job second/g)?.length, 1);
    assert.equal(messages.fresh, 'Job fresh is not in My Jobs.');
    await desktop.window.webContents.executeJavaScript(`(() => {
      window.savedSmokeConfirm = window.confirm;
      window.confirm = () => true;
      document.getElementById('jobs-frame').contentDocument.querySelector('.hold-job').click();
    })()`);
    const holdDeadline = Date.now() + 5000;
    while (!holds.length && Date.now() < holdDeadline) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual(holds, [{ stop_running: true }], 'Desktop Hold must reach the backend with explicit running consent');
    await desktop.window.webContents.executeJavaScript('window.confirm = window.savedSmokeConfirm; delete window.savedSmokeConfirm');
    assert.equal(await desktop.window.webContents.executeJavaScript("document.getElementById('jobs-pane').open"), true);
    assert.deepEqual(await desktop.window.webContents.executeJavaScript(`({
      node: typeof require, bridge: typeof window.clusterWatcherDesktop,
      frameBridge: typeof document.getElementById('jobs-frame').contentWindow.clusterWatcherDesktop,
    })`), { node: 'undefined', bridge: 'object', frameBridge: 'undefined' });
    assert.equal(await desktop.window.webContents.executeJavaScript("fetch('/api/v1/commands').then(r=>r.status)"), 404);
    if (process.platform === 'linux' && process.env.DISPLAY) {
      try {
        const xid = `0x${desktop.window.getNativeWindowHandle().readUInt32LE().toString(16)}`;
        const wmClass = execFileSync('xprop', ['-id', xid, 'WM_CLASS'], { encoding: 'utf8' });
        assert.match(wmClass, /org\.clusterwatcher\.Desktop/, 'Window class must match the pin-able desktop entry');
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const cancellation = new CancellationTokenSource();
    const prompt = desktop.ui.window.showInputBox({ password: true, prompt: 'Simulated credential; do not enter a password' }, cancellation.token);
    cancellation.cancel();
    assert.equal(await prompt, undefined);
    const image = await desktop.window.webContents.capturePage();
    fs.writeFileSync(path.join(os.tmpdir(), 'cluster-watcher-desktop-smoke.png'), image.toPNG());
    await desktop.window.webContents.executeJavaScript(`document.getElementById('jobs-frame').contentDocument.querySelector('[data-command="clusterWatcher.archiveJob"]').click()`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await desktop.window.reload();
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.match(await desktop.window.webContents.executeJavaScript("document.getElementById('jobs-frame').contentDocument.body.textContent"), /Archive \(1\)/);
    // Simulate an SSH forward to the fixture; no real machine is contacted.
    const forward = new EventEmitter();
    forward.stderr = new EventEmitter();
    forward.exitCode = null;
    forward.signalCode = null;
    forward.kill = () => { forward.killed = true; };
    desktop.controller.tunnels = [{ name: 'test-tunnel', host: 'example.invalid', username: 'test', port: 22, remote_port: 8080 }];
    Object.assign(desktop.controller.tunnelManager, { allocatePort: async () => fixture.address().port,
      startForward: () => forward, forwardListening: async () => true,
      executeRemote: () => assert.fail('Existing service must be reused') });
    await desktop.controller.toggleTunnel('test-tunnel');
    let tunnelJobs = '';
    const tunnelDeadline = Date.now() + 5000;
    while (Date.now() < tunnelDeadline) {
      try { tunnelJobs = await desktop.window.webContents.executeJavaScript("document.getElementById('jobs-frame')?.contentDocument?.body?.innerText || ''"); } catch (_error) { /* Reload in progress. */ }
      if (/Running \(1\)/.test(tunnelJobs)) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.match(tunnelJobs, /Running \(1\)/, JSON.stringify(desktop.snapshot()));
    assert.match(tunnelJobs, /Archive \(0\)/, 'Archives must be separate across services');
    await new Promise((resolve) => { desktop.window.once('closed', resolve); desktop.window.close(); });
    assert.equal(forward.killed, true);
    assert.equal((await fetch(`${url}api/v1/service`)).status, 200, 'Closing desktop must preserve the server');
    console.log('Desktop smoke passed: shared cards, isolated renderer, restricted API, persistent service.');
    fixture.close();
    app.exit(0);
  } catch (error) {
    console.error(error);
    fixture.close();
    app.exit(1);
  }
})();
